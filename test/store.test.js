import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashBody, openStore } from '../server/store.js';

const MINUTE = 60000;
function setup(t, prepare = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'writers-room-store-'));
  prepare(dir);
  const clock = { now: Date.parse('2026-01-01T09:00:00Z') };
  const store = openStore(dir, () => clock.now);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, clock, store };
}

test('a database from the first release upgrades without losing anything', t => {
  const { store } = setup(t, dir => {
    const old = new DatabaseSync(join(dir, 'writers-room.sqlite'));
    old.exec(`CREATE TABLE documents (id TEXT PRIMARY KEY, section TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', position INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL); CREATE TABLE revisions (id INTEGER PRIMARY KEY, document_id TEXT, title TEXT, body TEXT, status TEXT, created TEXT);
      INSERT INTO documents VALUES ('a','world','Bar','Now','canon',0,'2025-01-02T00:00:00Z'); INSERT INTO revisions VALUES (1,'a','Bar','Then','draft','2025-01-01T00:00:00Z');`);
    old.close();
  });
  assert.equal(store.documents().length, 1);
  assert.equal(store.update('a', { ...store.live('a'), body: 'Later' }).body, 'Later');
  assert.deepEqual(store.revisions('a').map(r => store.revision(r.id).body), ['Now', 'Then']);
});
test('a long writing session cannot push earlier drafts out of history', t => {
  const { store, clock } = setup(t);
  let doc = store.create({ section: 'episodes', title: 'Pilot', body: 'Yesterday' });
  for (let i = 0; i < 1000; i++) { clock.now += 3000; doc = store.update(doc.id, { ...doc, body: doc.body + ' word' }); }
  const history = store.revisions(doc.id);
  assert.equal(history.length, 5); // 50 minutes of typing
  assert.equal(store.revision(history.at(-1).id).body, 'Yesterday');
  const full = doc.body;
  doc = store.update(doc.id, { ...doc, body: '' });
  assert.equal(store.revision(store.revisions(doc.id)[0].id).body, full);
});
test('a stale tab cannot overwrite newer writing', t => {
  const { store } = setup(t);
  const doc = store.create({ section: 'world', title: 'Bar' });
  store.update(doc.id, { ...doc, body: 'New' });
  assert.throws(() => store.update(doc.id, { ...doc, body: 'Stale' }), error => error.status === 409 && error.extra.current.body === 'New');
});
test('deleted documents come back whole, and purging removes everything', t => {
  const { store } = setup(t);
  const doc = store.create({ section: 'world', title: 'Bar', body: 'x' });
  store.addMessage({ thread: doc.id, role: 'user', text: 'Hi' });
  store.remove(doc.id);
  assert.ok(!store.documents().some(d => d.id === doc.id));
  assert.throws(() => store.update(doc.id, doc), { status: 404 });
  assert.equal(store.untrash(doc.id).body, 'x');
  assert.equal(store.messages(doc.id).length, 1);
  assert.throws(() => store.purge(doc.id), { status: 404 });
  store.remove(doc.id); store.purge(doc.id);
  assert.equal(store.trash().documents.length + store.messages(doc.id).length, 0);
});
test('accepting suggestions edits documents once, with a way back', t => {
  const { store, clock } = setup(t);
  const doc = store.create({ section: 'world', title: 'Bar', body: 'A dive bar.' });
  const seen = [{ id: doc.id, hash: hashBody(doc.body) }];
  const say = text => store.addMessage({ thread: doc.id, role: 'assistant', text, meta: { seen } }).id;
  const edit = say('<edit><find>dive</find><replace>wine</replace></edit><new-document section="characters" title="Mo">Owner</new-document>');
  const rewrite = say(`<rewrite doc="${doc.id}">Gone</rewrite>`);
  clock.now += MINUTE;
  assert.equal(store.decide(edit, 0, 'accepted').document.body, 'A wine bar.');
  assert.equal(store.revision(store.revisions(doc.id)[0].id).body, 'A dive bar.');
  assert.throws(() => store.decide(edit, 0, 'accepted'), { status: 409 });
  assert.equal(store.decide(edit, 1, 'accepted', 'canon').document.status, 'canon');
  assert.throws(() => store.decide(rewrite, 0, 'accepted'), /changed this document/);
  assert.equal(store.live(doc.id).body, 'A wine bar.');
  assert.deepEqual(store.decide(rewrite, 0, 'rejected').message.meta.decisions, { 0: 'rejected' });
  assert.throws(() => store.decide(rewrite, 4, 'accepted'), { status: 404 });
});
test('backups restore everything, and a bad file changes nothing', t => {
  const { store, dir } = setup(t);
  const doc = store.create({ section: 'world', title: 'Bar', body: 'One' });
  store.update(doc.id, { ...doc, body: 'Two' });
  store.setContext(doc.id, false);
  store.addMessage({ thread: 'interview', role: 'user', text: 'Hello', meta: { kind: 'start' } });
  store.remove(store.documents()[0].id);
  const backup = JSON.parse(JSON.stringify(store.exportAll()));
  store.update(doc.id, { ...store.live(doc.id), body: 'Three' });
  const saved = store.importAll(backup);
  const strip = ({ documents, revisions, messages }) => ({ documents, revisions, messages });
  assert.deepEqual(JSON.parse(JSON.stringify(strip(store.exportAll()))), strip(backup));
  assert.ok(JSON.parse(readFileSync(saved)).documents.some(d => d.body === 'Three'));
  for (const bad of [{}, null, { version: 1 }, { version: 2, documents: [{ id: 'x"', section: 'world', title: '', body: '', status: 'draft' }] }, { version: 2, documents: [], messages: [{ thread: 't', role: 'user', text: '', meta: '{' }] }]) assert.throws(() => store.importAll(bad), { status: 400 });
  assert.equal(store.live(doc.id).body, 'Two');
  store.importAll({ version: 1, documents: [{ id: 'old', section: 'ideas', title: 'T', body: 'B', status: 'draft', position: 0, updated: '2025-01-01T00:00:00Z' }] });
  assert.equal(store.documents()[0].body, 'B');
});
test('daily backups keep two weeks', t => {
  const { store, clock, dir } = setup(t);
  for (let i = 0; i < 20; i++) { clock.now += 24 * 60 * MINUTE; store.dailyBackup(); }
  const files = readdirSync(join(dir, 'backups')).sort();
  assert.equal(files.length, 14);
  assert.equal(files.at(-1), 'daily-2026-01-21.json');
});
