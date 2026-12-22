import { randomUUID } from 'node:crypto';
import { LANES, ROLES, orderEpisodes } from '../public/story.js';
import { StoreError } from './errors.js';

export const STORY_SCHEMA = `
  ALTER TABLE documents ADD COLUMN season INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE documents ADD COLUMN on_board INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE facts (id TEXT PRIMARY KEY, text TEXT NOT NULL, status TEXT NOT NULL, about TEXT NOT NULL DEFAULT '[]', episode_id TEXT, source_id TEXT, quote TEXT NOT NULL DEFAULT '', replaces TEXT, created TEXT NOT NULL, updated TEXT NOT NULL, deleted TEXT);
  CREATE TABLE beats (id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', episode_id TEXT, lane TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, threads TEXT NOT NULL DEFAULT '[]', created TEXT NOT NULL, updated TEXT NOT NULL, deleted TEXT);
  CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', open_ended INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, updated TEXT NOT NULL, deleted TEXT);`;
export const STORY_TABLES = ['facts', 'beats', 'threads'];
const LISTS = { facts: 'about', beats: 'threads' }; // columns holding JSON arrays
const NAMES = { facts: 'fact', beats: 'beat', threads: 'thread' };

export function openStory(db, { time, documents, find }) {
  const unpack = (table, row) => row && (LISTS[table] ? { ...row, [LISTS[table]]: JSON.parse(row[LISTS[table]]) } : { ...row });
  const list = (table, deleted = false) => db.prepare(`SELECT * FROM ${table} WHERE deleted IS ${deleted ? 'NOT ' : ''}NULL ORDER BY ${table === 'beats' ? 'position, ' : ''}rowid`).all().map(row => unpack(table, row));
  const get = (table, id) => unpack(table, db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id));
  const live = (table, id) => {
    const row = get(table, id);
    if (!row || row.deleted) throw new StoreError(404, `That ${NAMES[table]} no longer exists. It may be in the trash.`);
    return row;
  };
  function put(table, row) {
    const values = { ...row, updated: time() };
    if (LISTS[table]) values[LISTS[table]] = JSON.stringify(values[LISTS[table]]);
    const keys = Object.keys(values);
    db.prepare(`INSERT INTO ${table}(${keys}) VALUES (${keys.map(() => '?')}) ON CONFLICT(id) DO UPDATE SET ${keys.map(k => `${k}=excluded.${k}`)}`).run(...Object.values(values));
    return get(table, row.id);
  }
  const fresh = table => ({ id: `${table[0]}_${randomUUID().slice(0, 13)}`, created: time(), deleted: null });
  const words = (value, limit, name) => {
    if (typeof value !== 'string') throw new StoreError(400, `Invalid ${name}`);
    return value.trim().slice(0, limit);
  };
  const required = (value, limit, name) => {
    const text = words(value, limit, name);
    if (!text) throw new StoreError(400, `Write the ${name} first.`);
    return text;
  };
  const episode = id => {
    if (!id) return null;
    if (find(id)?.section !== 'episodes') throw new StoreError(400, 'That episode doesn’t exist.');
    return id;
  };
  const lane = value => {
    if (Object.hasOwn(LANES, value) || find(value)?.section === 'characters') return value;
    throw new StoreError(400, 'That lane doesn’t exist.');
  };

  function saveFact(id, input) {
    const base = id ? live('facts', id) : { ...fresh('facts'), status: 'draft', about: [], episode_id: null, source_id: null, quote: '', replaces: null };
    const next = { ...base, ...input };
    const status = next.status;
    if (!['draft', 'approved'].includes(status)) throw new StoreError(400, 'Invalid fact status');
    let replaces = next.replaces || null;
    if (replaces) {
      live('facts', replaces);
      for (let at = replaces, steps = 0; at; at = get('facts', at)?.replaces, steps++) if (at === base.id || steps > 1000) throw new StoreError(400, 'A fact can’t replace itself.');
    }
    return put('facts', {
      ...base, status, replaces,
      text: required(next.text, 2000, 'fact'),
      about: [...new Set(Array.isArray(next.about) ? next.about : [])].filter(ref => typeof ref === 'string' && find(ref)),
      episode_id: 'episode_id' in input ? episode(next.episode_id) : base.episode_id,
      source_id: next.source_id && find(next.source_id) ? next.source_id : null,
      quote: words(next.quote ?? '', 5000, 'passage'),
    });
  }

  function saveThread(id, input) {
    const base = id ? live('threads', id) : { ...fresh('threads'), note: '', open_ended: 0 };
    const next = { ...base, ...input };
    const title = required(next.title, 200, 'thread name');
    if (list('threads').some(t => t.id !== base.id && t.title.toLowerCase() === title.toLowerCase())) throw new StoreError(409, `There is already a thread called “${title}”.`);
    return put('threads', { ...base, title, note: words(next.note, 5000, 'note'), open_ended: next.open_ended ? 1 : 0 });
  }
  // Threads can be named by title, so a beat can start one without a separate step.
  function threadLinks(input) {
    const links = [];
    for (const item of Array.isArray(input) ? input : []) {
      if (!Object.hasOwn(ROLES, item?.role)) throw new StoreError(400, 'Invalid thread role');
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      if (!item.thread && !title) continue;
      const thread = item.thread ? live('threads', item.thread).id : (list('threads').find(t => t.title.toLowerCase() === title.toLowerCase()) || saveThread(null, { title })).id;
      if (!links.some(l => l.thread === thread && l.role === item.role)) links.push({ thread, role: item.role });
    }
    return links;
  }

  function saveBeat(id, input) {
    const base = id ? live('beats', id) : { ...fresh('beats'), title: '', note: '', episode_id: null, lane: 'A', position: 0, threads: [] };
    const beat = put('beats', {
      ...base,
      title: required(input.title ?? base.title, 200, 'beat'),
      note: words(input.note ?? base.note, 10000, 'note'),
      // A deleted thread or character may still be referenced; only new values are checked.
      threads: input.threads === undefined ? base.threads : threadLinks(input.threads),
      lane: id ? base.lane : lane(input.lane ?? 'A'),
      episode_id: id ? base.episode_id : episode(input.episode_id),
    });
    const target = { episode_id: input.episode_id === undefined ? beat.episode_id : input.episode_id || null, lane: input.lane ?? beat.lane };
    return !id || target.episode_id !== beat.episode_id || target.lane !== beat.lane ? moveBeat(beat.id, target) : beat;
  }
  function moveBeat(id, { episode_id, lane: to, before = null }) {
    const beat = live('beats', id);
    const place = { episode_id: episode(episode_id), lane: to === beat.lane ? to : lane(to) };
    const cell = list('beats').filter(b => b.id !== id && b.episode_id === place.episode_id && b.lane === place.lane);
    const at = cell.findIndex(b => b.id === before);
    cell.splice(at < 0 ? cell.length : at, 0, { ...beat, ...place });
    const update = db.prepare('UPDATE beats SET episode_id=?,lane=?,position=?,updated=? WHERE id=?');
    cell.forEach((b, i) => { if (b.id === id || b.position !== i) update.run(place.episode_id, place.lane, i, b.id === id ? time() : b.updated, b.id); });
    return get('beats', id);
  }

  function placeEpisode(id, { season, index }) {
    if (!Number.isInteger(season) || season < 1 || season > 99 || !Number.isInteger(index) || index < 0) throw new StoreError(400, 'Invalid episode position');
    const doc = find(id);
    if (!doc || doc.deleted || doc.section !== 'episodes') throw new StoreError(404, 'Episode not found');
    const others = orderEpisodes(documents()).filter(d => d.id !== id);
    const here = others.filter(d => d.season === season);
    here.splice(index, 0, { ...doc, season });
    const order = [...others.filter(d => d.season < season), ...here, ...others.filter(d => d.season > season)];
    order.forEach((d, i) => db.prepare('UPDATE documents SET season=?,position=? WHERE id=?').run(d.season, i, d.id));
    return order.map(d => find(d.id));
  }

  return {
    saveFact, saveBeat, saveThread, moveBeat, placeEpisode,
    story: () => ({ facts: list('facts'), beats: list('beats'), threads: list('threads') }),
    trash: () => Object.fromEntries(STORY_TABLES.map(table => [table, list(table, true)])),
    remove: (table, id) => { live(table, id); db.prepare(`UPDATE ${table} SET deleted=? WHERE id=?`).run(time(), id); },
    untrash: (table, id) => {
      const row = get(table, id);
      if (!row?.deleted) throw new StoreError(404, `That ${NAMES[table]} is not in the trash.`);
      if (table === 'threads' && list('threads').some(t => t.title.toLowerCase() === row.title.toLowerCase())) throw new StoreError(409, `There is already a thread called “${row.title}”. Rename it first.`);
      db.prepare(`UPDATE ${table} SET deleted=NULL WHERE id=?`).run(id);
    },
    purge: (table, id) => {
      if (!get(table, id)?.deleted) throw new StoreError(404, `That ${NAMES[table]} is not in the trash.`);
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
    },
    forgetDocument: id => { db.prepare('DELETE FROM beats WHERE episode_id=?').run(id); db.prepare('UPDATE facts SET episode_id=NULL WHERE episode_id=?').run(id); },
  };
}

const string = value => typeof value === 'string', optional = value => value === null || value === undefined || string(value);
const array = (value, check) => { try { const items = JSON.parse(value); return Array.isArray(items) && items.every(check); } catch { return false; } };
const id = value => string(value) && /^[\w-]+$/.test(value);
export const validRow = {
  facts: f => id(f?.id) && string(f.text) && ['draft', 'approved'].includes(f.status) && array(f.about, id) && [f.episode_id, f.source_id, f.replaces].every(optional) && string(f.quote),
  beats: b => id(b?.id) && string(b.title) && string(b.note) && optional(b.episode_id) && id(b.lane) && Number.isInteger(b.position) && array(b.threads, t => id(t?.thread) && Object.hasOwn(ROLES, t.role)),
  threads: t => id(t?.id) && string(t.title) && string(t.note),
};
