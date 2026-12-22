import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { SECTIONS, applyEdit, proposalsIn } from '../public/shared.js';
import { LANES } from '../public/story.js';
import { StoreError } from './errors.js';
import { STORY_SCHEMA, STORY_TABLES, openStory, validRow } from './story.js';

const CHECKPOINT_MS = 10 * 60 * 1000;
const DAILY_BACKUPS = 14;
const STARTERS = [
  ['series', 'The heart of the show', 'What is the series about?\n\nPremise\n\nThe recurring situation that generates stories\n\nWhy these people need each other\n\nTone and comedic point of view\n\nWhat changes over the series — and what never does'],
  ['series', 'Season one', 'Season question\n\nWhere everyone starts\n\nTurning points\n\nThe finale\n\nWhat carries into season two'],
  ['world', 'Rules of the world', 'What is ordinary here?\n\nWhat is possible — and impossible?\n\nWhere do the characters keep colliding?\n\nWhat does the audience know that the characters do not?'],
  ['episodes', 'Pilot', 'Logline\n\nA story\n\nB story\n\nCold open\n\nAct one\n\nAct two\n\nTag'],
];

export const hashBody = body => createHash('sha256').update(body).digest('hex').slice(0, 16);

export function openStore(dir, now = () => Date.now()) {
  const backups = join(dir, 'backups');
  mkdirSync(backups, { recursive: true });
  const db = new DatabaseSync(join(dir, 'writers-room.sqlite'));
  db.exec('PRAGMA journal_mode=WAL');
  const time = () => new Date(now()).toISOString();
  const transaction = work => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
  };

  if (db.prepare('PRAGMA user_version').get().user_version < 1) transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, section TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', position INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY, document_id TEXT, title TEXT, body TEXT, status TEXT, created TEXT);
    ALTER TABLE documents ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE documents ADD COLUMN in_context INTEGER;
    ALTER TABLE documents ADD COLUMN deleted TEXT;
    ALTER TABLE revisions ADD COLUMN saved TEXT;
    ALTER TABLE revisions ADD COLUMN reason TEXT;
    UPDATE revisions SET saved = created;
    CREATE INDEX revisions_document ON revisions(document_id, id);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, thread TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, label TEXT, error TEXT, meta TEXT NOT NULL DEFAULT '{}', created TEXT NOT NULL);
    CREATE INDEX messages_thread ON messages(thread, id);
    PRAGMA user_version = 1;`));
  if (db.prepare('PRAGMA user_version').get().user_version < 2) transaction(() => db.exec(STORY_SCHEMA + 'PRAGMA user_version = 2;'));

  const documents = () => db.prepare('SELECT * FROM documents WHERE deleted IS NULL ORDER BY position, rowid').all();
  const trash = () => db.prepare('SELECT * FROM documents WHERE deleted IS NOT NULL ORDER BY deleted DESC').all();
  const find = id => db.prepare('SELECT * FROM documents WHERE id=?').get(id);
  const live = id => {
    const doc = find(id);
    if (!doc || doc.deleted) throw new StoreError(404, 'That document no longer exists. It may be in the trash.');
    return doc;
  };

  const story = openStory(db, { time, documents, find });

  function create({ section, title, body = '', status = 'draft', season = 1 }) {
    if (!SECTIONS.includes(section)) throw new StoreError(400, 'Invalid section');
    const id = randomUUID();
    db.prepare('INSERT INTO documents(id,section,title,body,status,position,updated,season) VALUES (?,?,?,?,?,(SELECT COALESCE(MAX(position),0)+1 FROM documents),?,?)')
      .run(id, section, String(title || 'Untitled').slice(0, 200), String(body), status === 'canon' ? 'canon' : 'draft', time(), Number.isInteger(season) && season > 0 && season < 100 ? season : 1);
    return find(id);
  }

  // Autosave runs every few seconds, so saving a version each time would bury real
  // history. Keep the outgoing text at most every ten minutes, and always before a
  // deliberate change or a large deletion.
  function checkpointReason(doc, next, reason) {
    if (reason) return reason;
    if (next.status !== doc.status) return next.status === 'canon' ? 'Before approving as canon' : 'Before returning to draft';
    const lost = doc.body.length - next.body.length;
    if (lost > 500 || (lost > 80 && lost > doc.body.length * 0.3)) return 'Before a large cut';
    const latest = db.prepare('SELECT saved FROM revisions WHERE document_id=? ORDER BY id DESC LIMIT 1').get(doc.id);
    return !latest || now() - Date.parse(latest.saved) >= CHECKPOINT_MS ? 'Autosaved' : null;
  }
  function write(doc, next, reason) {
    const title = next.title.slice(0, 200);
    if (title === doc.title && next.body === doc.body && next.status === doc.status) return doc;
    const label = checkpointReason(doc, next, reason);
    if (label) db.prepare('INSERT INTO revisions(document_id,title,body,status,created,saved,reason) VALUES (?,?,?,?,?,?,?)').run(doc.id, doc.title, doc.body, doc.status, doc.updated, time(), label);
    db.prepare('UPDATE documents SET title=?,body=?,status=?,updated=?,version=version+1 WHERE id=?').run(title, next.body, next.status, time(), doc.id);
    return find(doc.id);
  }
  function update(id, next) {
    if (typeof next.title !== 'string' || typeof next.body !== 'string' || !['draft', 'canon'].includes(next.status)) throw new StoreError(400, 'Invalid document');
    return transaction(() => {
      const doc = live(id);
      if (next.version !== doc.version) throw new StoreError(409, 'This document was changed somewhere else.', { current: doc });
      return write(doc, next, next.reason ? String(next.reason).slice(0, 100) : null);
    });
  }

  const message = row => row && { ...row, meta: JSON.parse(row.meta) };
  const messages = thread => db.prepare('SELECT * FROM messages WHERE thread=? ORDER BY id').all(thread).map(message);
  function addMessage({ thread, role, text, label = null, error = null, meta = {} }) {
    const { lastInsertRowid } = db.prepare('INSERT INTO messages(thread,role,text,label,error,meta,created) VALUES (?,?,?,?,?,?,?)').run(thread, role, text, label, error, JSON.stringify(meta), time());
    return message(db.prepare('SELECT * FROM messages WHERE id=?').get(lastInsertRowid));
  }

  // Models refer to documents by id, or by title when they have only just proposed one.
  const refer = (ref, section) => {
    const options = documents().filter(d => !section || d.section === section);
    return options.find(d => d.id === ref) || options.find(d => d.title.toLowerCase() === ref.toLowerCase());
  };
  const referEpisode = ref => {
    if (!ref) return null;
    const found = refer(ref, 'episodes');
    if (!found) throw new StoreError(409, `There is no episode called “${ref}” yet. Add it first.`);
    return found.id;
  };
  function acceptFact(proposal, thread, status) {
    const source = proposal.source ? refer(proposal.source) : find(thread);
    return story.saveFact(null, {
      text: proposal.text, quote: proposal.quote, status: status === 'canon' ? 'approved' : 'draft',
      about: proposal.about.map(ref => refer(ref)?.id).filter(Boolean), episode_id: referEpisode(proposal.episode), source_id: source?.id,
      replaces: story.story().facts.some(f => f.id === proposal.replaces) ? proposal.replaces : null,
    });
  }
  function acceptBeat(proposal) {
    const named = Object.keys(LANES).find(id => [id, LANES[id]].some(name => name.toLowerCase() === proposal.lane.toLowerCase()));
    const lane = named || refer(proposal.lane, 'characters')?.id;
    if (!lane) throw new StoreError(409, `There is no lane for “${proposal.lane}” yet. Add that character first.`);
    return story.saveBeat(null, { title: proposal.title, note: proposal.note, lane, episode_id: referEpisode(proposal.episode), threads: proposal.thread ? [{ title: proposal.thread, role: proposal.role }] : [] });
  }

  function decide(messageId, index, decision, status) {
    if (!['accepted', 'rejected'].includes(decision)) throw new StoreError(400, 'Invalid decision');
    return transaction(() => {
      const source = message(db.prepare("SELECT * FROM messages WHERE id=? AND role='assistant'").get(messageId));
      const proposal = source && proposalsIn(source.text)[index];
      if (!proposal) throw new StoreError(404, 'Suggestion not found');
      if (source.meta.decisions?.[index]) throw new StoreError(409, 'You already decided on this suggestion.');
      let document = null;
      if (decision === 'accepted') {
        if (proposal.type === 'new-document') document = create({ ...proposal, status });
        else if (proposal.type === 'fact') acceptFact(proposal, source.thread, status);
        else if (proposal.type === 'beat') acceptBeat(proposal);
        else {
          const doc = live(proposal.doc || source.thread);
          let result;
          if (proposal.type === 'edit') result = applyEdit(doc.body, proposal);
          else if (source.meta.seen?.find(s => s.id === doc.id)?.hash !== hashBody(doc.body)) result = { error: 'You’ve changed this document since the rewrite was suggested. Ask for a fresh one so nothing of yours is lost.' };
          else result = { body: proposal.body };
          if (result.error) throw new StoreError(409, result.error);
          document = write(doc, { ...doc, body: result.body }, 'Before an AI suggestion');
        }
      }
      source.meta.decisions = { ...source.meta.decisions, [index]: decision };
      db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(source.meta), source.id);
      return { message: source, document, story: story.story() };
    });
  }

  function purge(id) {
    transaction(() => {
      if (!find(id)?.deleted) throw new StoreError(404, 'That document is not in the trash.');
      db.prepare('DELETE FROM documents WHERE id=?').run(id);
      db.prepare('DELETE FROM revisions WHERE document_id=?').run(id);
      db.prepare('DELETE FROM messages WHERE thread=?').run(id);
      story.forgetDocument(id);
    });
  }

  const all = table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  const exportAll = () => ({ version: 3, exported: time(), ...Object.fromEntries(['documents', 'revisions', 'messages', ...STORY_TABLES].map(table => [table, all(table)])) });
  function snapshot(name) {
    const path = join(backups, name), partial = path + '.partial';
    writeFileSync(partial, JSON.stringify(exportAll(), null, 2));
    renameSync(partial, path);
    return path;
  }
  function dailyBackup() {
    const name = `daily-${time().slice(0, 10)}.json`;
    if (existsSync(join(backups, name))) return;
    snapshot(name);
    const daily = readdirSync(backups).filter(f => /^daily-\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
    for (const old of daily.slice(0, -DAILY_BACKUPS)) unlinkSync(join(backups, old));
  }

  // Replaces the whole project, after saving what is here now as its own backup file.
  function importAll(backup) {
    const text = value => typeof value === 'string';
    const rows = key => { const value = backup[key] ?? []; if (!Array.isArray(value)) throw new StoreError(400, `This backup has invalid ${key}.`); return value; };
    if (![1, 2, 3].includes(backup?.version) || !Array.isArray(backup.documents)) throw new StoreError(400, 'This is not a Writers’ Room backup file.');
    const docs = backup.documents, revisions = rows('revisions'), chats = rows('messages');
    const ok = docs.every(d => text(d?.id) && /^[\w-]+$/.test(d.id) && SECTIONS.includes(d.section) && text(d.title) && text(d.body) && ['draft', 'canon'].includes(d.status))
      && revisions.every(r => text(r?.document_id) && text(r.title) && text(r.body) && ['draft', 'canon'].includes(r.status) && !Number.isNaN(Date.parse(r.created)))
      && chats.every(m => { try { return text(m?.thread) && ['user', 'assistant'].includes(m.role) && text(m.text) && typeof JSON.parse(m.meta) === 'object'; } catch { return false; } })
      && STORY_TABLES.every(table => rows(table).every(validRow[table]));
    if (!ok) throw new StoreError(400, 'This backup is damaged, so nothing was changed.');
    const saved = snapshot(`before-restore-${time().replace(/[:.]/g, '-')}.json`);
    transaction(() => {
      db.exec('DELETE FROM documents; DELETE FROM revisions; DELETE FROM messages;' + STORY_TABLES.map(table => `DELETE FROM ${table};`).join(''));
      const doc = db.prepare('INSERT INTO documents(id,section,title,body,status,position,updated,version,in_context,deleted,season,on_board) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      docs.forEach((d, i) => doc.run(d.id, d.section, d.title, d.body, d.status, d.position ?? i, d.updated || time(), d.version ?? 1, d.in_context ?? null, d.deleted ?? null, d.season ?? 1, d.on_board ?? 1));
      const revision = db.prepare('INSERT INTO revisions(document_id,title,body,status,created,saved,reason) VALUES (?,?,?,?,?,?,?)');
      for (const r of revisions) revision.run(r.document_id, r.title, r.body, r.status, r.created, r.saved || r.created, r.reason ?? null);
      const chat = db.prepare('INSERT INTO messages(thread,role,text,label,error,meta,created) VALUES (?,?,?,?,?,?,?)');
      for (const m of chats) chat.run(m.thread, m.role, m.text, m.label ?? null, m.error ?? null, m.meta, m.created || time());
      for (const table of STORY_TABLES) for (const row of rows(table)) {
        const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map(c => c.name).filter(name => row[name] !== undefined);
        const values = { created: time(), updated: time(), ...Object.fromEntries(columns.map(name => [name, row[name]])) };
        db.prepare(`INSERT INTO ${table}(${Object.keys(values)}) VALUES (${Object.keys(values).map(() => '?')})`).run(...Object.values(values));
      }
    });
    return saved;
  }

  if (!db.prepare('SELECT id FROM documents LIMIT 1').get()) for (const [section, title, body] of STARTERS) create({ section, title, body });
  dailyBackup();

  return {
    documents, live, create, update, messages, addMessage, decide, purge, exportAll, importAll, dailyBackup,
    story: story.story, saveFact: (id, input) => transaction(() => story.saveFact(id, input)), saveBeat: (id, input) => transaction(() => story.saveBeat(id, input)),
    saveThread: (id, input) => transaction(() => story.saveThread(id, input)), moveBeat: (id, to) => transaction(() => story.moveBeat(id, to)), placeEpisode: (id, to) => transaction(() => story.placeEpisode(id, to)),
    removeItem: story.remove, untrashItem: story.untrash, purgeItem: story.purge,
    trash: () => ({ documents: trash(), ...story.trash() }),
    setLane: (id, show) => { live(id); db.prepare('UPDATE documents SET on_board=? WHERE id=?').run(show ? 1 : 0, id); return find(id); },
    remove: id => { live(id); db.prepare('UPDATE documents SET deleted=? WHERE id=?').run(time(), id); },
    untrash: id => { if (!find(id)?.deleted) throw new StoreError(404, 'That document is not in the trash.'); db.prepare('UPDATE documents SET deleted=NULL WHERE id=?').run(id); return find(id); },
    setContext: (id, include) => { live(id); db.prepare('UPDATE documents SET in_context=? WHERE id=?').run(include ? 1 : 0, id); return find(id); },
    revisions: id => db.prepare('SELECT id,title,status,created,reason,length(body) AS size FROM revisions WHERE document_id=? ORDER BY id DESC').all(id),
    revision: id => { const row = db.prepare('SELECT * FROM revisions WHERE id=?').get(id); if (!row) throw new StoreError(404, 'Version not found'); return row; },
    removeMessage: id => db.prepare('DELETE FROM messages WHERE id=?').run(id),
    clearThread: thread => db.prepare('DELETE FROM messages WHERE thread=?').run(thread),
    close: () => db.close(),
  };
}
