import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { once } from 'node:events';

const port = 14317, origin = `http://127.0.0.1:${port}`;

// Stands in for the real CLI: records its prompt, then does what the prompt's last line says.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('--version')) { console.log('fake 1.0'); process.exit(); }
const prompt = fs.readFileSync(0, 'utf8');
fs.writeFileSync(process.env.PROMPT_FILE, prompt);
const say = text => console.log(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text } } }));
const request = prompt.trim().split('\\n').at(-1);
if (request === 'fail' && !fs.existsSync(process.env.PROMPT_FILE + '.failed')) { fs.writeFileSync(process.env.PROMPT_FILE + '.failed', ''); console.error('Not signed in'); process.exit(1); }
if (request === 'hang') { say('Partial'); setInterval(() => {}, 1000); }
else say('Reply to ' + request);
`;

async function start(t) {
  const dir = await mkdtemp(join(tmpdir(), 'writers-room-test-')), bin = join(dir, 'bin'), promptFile = join(dir, 'prompt.txt');
  await mkdir(bin);
  await writeFile(join(bin, 'claude'), FAKE_CLAUDE);
  await chmod(join(bin, 'claude'), 0o755);
  let child;
  const app = {
    boot: async () => { child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PATH: bin + delimiter + process.env.PATH, PROMPT_FILE: promptFile, PORT: String(port), WRITERS_ROOM_DATA_DIR: join(dir, 'data') }, stdio: ['ignore', 'pipe', 'inherit'] }); await once(child.stdout, 'data'); },
    halt: async () => { const closed = once(child, 'close'); child.kill(); await closed; },
    raw: (path, method = 'GET', body, headers = {}) => fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) }),
    request: async (...args) => { const r = await app.raw(...args); assert.ok(r.ok, await r.clone().text()); return r.json(); },
    ask: async body => (await (await app.raw('/api/ai', 'POST', { provider: 'claude', model: '', ...body })).text()).trim().split('\n').map(l => JSON.parse(l)),
    prompt: () => readFile(promptFile, 'utf8'),
  };
  t.after(async () => { await app.halt(); await rm(dir, { recursive: true, force: true }); });
  await app.boot();
  return app;
}

test('writing survives a restart, and foreign origins cannot reach the bridge', async t => {
  const app = await start(t);
  assert.equal((await app.request('/api/project')).title, 'My series');
  assert.equal((await app.request('/api/documents')).length, 4);
  const doc = await app.request('/api/documents', 'POST', { section: 'characters', title: 'Test character', body: 'Want: belonging' });
  await app.request('/api/documents/' + doc.id, 'PUT', { ...doc, body: 'Want: control', status: 'canon' });
  assert.equal((await app.raw('/api/documents/' + doc.id, 'PUT', doc)).status, 409);
  const [revision] = await app.request(`/api/documents/${doc.id}/revisions`);
  assert.equal((await app.request('/api/revisions/' + revision.id)).body, 'Want: belonging');
  for (const [path, method] of [['/api/documents', 'GET'], ['/api/import', 'POST'], ['/api/ai', 'POST']]) assert.equal((await app.raw(path, method, method === 'POST' ? {} : undefined, { Origin: 'https://evil.example' })).status, 403);
  await app.halt(); await app.boot();
  assert.equal((await app.request('/api/documents')).find(d => d.id === doc.id).status, 'canon');
  await app.request('/api/documents/' + doc.id, 'DELETE');
  assert.equal((await app.request('/api/trash')).documents.length, 1);
  const backup = await app.request('/api/export');
  await app.request('/api/import', 'POST', backup);
  await app.request(`/api/trash/${doc.id}/restore`, 'POST');
  assert.equal((await app.request('/api/documents')).length, 5);
  for (const path of ['/', '/app.js', '/render.js', '/shared.js', '/diff.js', '/story.js', '/board.js', '/canon.js', '/style.css']) assert.equal((await app.raw(path)).status, 200);
  assert.equal((await app.raw('/../server/index.js')).status, 404);
});

test('the AI sees chosen documents and the saved conversation', async t => {
  const app = await start(t);
  const doc = await app.request('/api/documents', 'POST', { section: 'episodes', title: 'Ep', body: 'EPISODE TEXT' });
  const mo = await app.request('/api/documents', 'POST', { section: 'characters', title: 'Mo', body: 'MO TEXT' });
  await app.request('/api/documents', 'POST', { section: 'ideas', title: 'Loose', body: 'IDEA TEXT' });
  const [, done] = await app.ask({ thread: doc.id, prompt: 'first' });
  assert.equal(done.message.text, 'Reply to first');
  assert.ok(done.message.meta.seen.some(s => s.title === 'Mo'));
  let prompt = await app.prompt();
  assert.ok(prompt.includes('MO TEXT') && prompt.includes('EPISODE TEXT') && !prompt.includes('IDEA TEXT'));
  await app.request(`/api/documents/${mo.id}/context`, 'PUT', { include: false });
  await app.halt(); await app.boot();
  await app.ask({ thread: doc.id, prompt: 'second' });
  prompt = await app.prompt();
  assert.ok(!prompt.includes('MO TEXT') && prompt.includes('WRITER: first') && prompt.includes('YOU: Reply to first'));
  assert.equal((await app.request('/api/chats/' + doc.id)).length, 4);
  await app.request('/api/chats/' + doc.id, 'DELETE');
  assert.equal((await app.request('/api/chats/' + doc.id)).length, 0);
});

test('failed and stopped replies are kept, and can be retried without repeating the question', async t => {
  const app = await start(t);
  const failed = await app.ask({ thread: 'interview', prompt: 'fail' });
  assert.match(failed.at(-1).message.error, /Not signed in/);
  const retried = await app.ask({ thread: 'interview', retry: true });
  assert.equal(retried.at(-1).message.text, 'Reply to fail');
  assert.deepEqual((await app.request('/api/chats/interview')).map(m => m.role), ['user', 'assistant']);
  assert.equal((await app.raw('/api/ai', 'POST', { provider: 'claude', thread: 'interview', retry: true })).status, 409);

  const controller = new AbortController();
  const response = await fetch(origin + '/api/ai', { method: 'POST', signal: controller.signal, body: JSON.stringify({ provider: 'claude', thread: 'interview', prompt: 'hang' }) });
  await response.body.getReader().read();
  assert.equal((await app.raw('/api/ai', 'POST', { provider: 'claude', thread: 'interview', prompt: 'x' })).status, 409);
  controller.abort();
  let last;
  for (let i = 0; i < 40 && last?.text !== 'Partial'; i++) { await new Promise(r => setTimeout(r, 25)); last = (await app.request('/api/chats/interview')).at(-1); }
  assert.deepEqual([last.text, last.error], ['Partial', 'Generation stopped.']);
  assert.equal((await app.ask({ thread: 'interview', prompt: 'again' })).at(-1).message.text, 'Reply to again');
});
