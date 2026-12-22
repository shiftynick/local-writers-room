import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CONTEXT_LIMIT, contextSize, inContext } from '../public/shared.js';
import { runAI, command } from './ai.js';
import { MODES, chatPrompt, interviewPrompt } from './prompts.js';
import { StoreError } from './errors.js';
import { openStore, hashBody } from './store.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const data = process.env.WRITERS_ROOM_DATA_DIR || join(root, 'data');
const port = Number(process.env.PORT || 4317);
const REQUEST_LIMIT = 2_000_000, IMPORT_LIMIT = 200_000_000;
const INTERVIEW = 'interview';
const SPACES = [INTERVIEW, 'board', 'canon']; // conversations that belong to a view, not a document

await mkdir(join(data, 'ai-workspace'), { recursive: true });
const project = { title: 'My series' };
try {
  const config = JSON.parse(await readFile(join(data, 'project.json'), 'utf8'));
  if (typeof config.title === 'string' && config.title.trim()) project.title = config.title.trim().slice(0, 200);
} catch (error) { if (error.code !== 'ENOENT') throw new Error('Could not read data/project.json: ' + error.message); }

const store = openStore(data);
setInterval(() => { try { store.dailyBackup(); } catch (error) { console.error('Daily backup failed:', error.message); } }, 60 * 60 * 1000).unref();

const files = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'],
  ...Object.fromEntries(['app', 'render', 'shared', 'diff', 'story', 'board', 'canon'].map(name => [`/${name}.js`, [`${name}.js`, 'text/javascript']])),
};
const json = (res, status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
async function body(req, limit = REQUEST_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new StoreError(413, 'That is too large to save.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new StoreError(400, 'Invalid JSON'); }
}

let busy = false;
async function generate(req, res) {
  const p = await body(req);
  command(p.provider, p.model || '');
  if (busy) throw new StoreError(409, 'A generation is already running.');
  const interview = p.thread === INTERVIEW;
  if (!SPACES.includes(p.thread)) store.live(p.thread);

  let earlier = store.messages(p.thread), request, kind, mode = Object.hasOwn(MODES, p.mode) ? p.mode : 'Brainstorm', failed = [];
  if (p.retry) {
    // Answer the last thing the writer said again, replacing the failed reply.
    const at = earlier.findLastIndex(m => m.role === 'user');
    if (at < 0) throw new StoreError(400, 'There is nothing to retry.');
    failed = earlier.slice(at + 1);
    if (failed.some(m => !m.error)) throw new StoreError(409, 'That message already has a reply.');
    ({ text: request, meta: { kind } } = earlier[at]);
    mode = earlier[at].meta.mode || mode;
    earlier = earlier.slice(0, at);
  } else {
    if (typeof p.prompt !== 'string' || !p.prompt.trim() || p.prompt.length > 20000) throw new StoreError(400, 'Write a message under 20,000 characters.');
    request = p.prompt.trim();
    kind = ['start', 'options', 'skip', 'draft', 'topic'].includes(p.kind) ? p.kind : undefined;
  }

  const docs = store.documents().filter(d => d.id === p.thread || inContext(d));
  const story = store.story();
  if (contextSize(docs, story) > CONTEXT_LIMIT) throw new StoreError(400, 'The AI can’t read this much at once. Choose fewer documents under “What the AI can see”.');
  const prompt = interview
    ? interviewPrompt({ project, docs, story, allDocs: store.documents(), messages: earlier, kind, request })
    : chatPrompt({ project, docs, story, allDocs: store.documents(), thread: p.thread, messages: earlier, mode, request });

  for (const message of failed) store.removeMessage(message.id);
  if (!p.retry) store.addMessage({ thread: p.thread, role: 'user', text: request, meta: { kind, mode } });
  const label = p.provider + (p.model ? ' · ' + p.model : '');
  const meta = { seen: docs.map(d => ({ id: d.id, title: d.title, hash: hashBody(d.body) })) };
  let text = '';
  busy = true;
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  const send = event => { if (!res.destroyed) res.write(JSON.stringify(event) + '\n'); };
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  try { runAI({
    provider: p.provider, model: p.model || '', prompt, cwd: join(data, 'ai-workspace'), signal: controller.signal,
    send: event => {
      if (event.type === 'text') { text += event.text; return send(event); }
      busy = false;
      // Saved here, not in the browser, so a refresh or closed tab keeps the conversation.
      try { send({ type: 'done', message: store.addMessage({ thread: p.thread, role: 'assistant', text, label, error: event.type === 'error' ? event.message : null, meta }) }); }
      catch (error) { send({ type: 'error', message: 'The reply could not be saved: ' + error.message }); }
      res.end();
    },
  }); } catch (error) { busy = false; send({ type: 'error', message: error.message }); res.end(); }
}

const save = { facts: store.saveFact, beats: store.saveBeat, threads: store.saveThread };
// One change can affect others (replacing a fact, reordering beats), so send them all back.
const changed = item => ({ item, story: store.story() });
const routes = [
  ['GET', /^\/api\/project$/, () => project],
  ['GET', /^\/api\/documents$/, () => store.documents()],
  ['POST', /^\/api\/documents$/, async req => { const d = await body(req); return store.create({ section: d.section, title: d.title, body: d.body, season: d.season }); }],
  ['PUT', /^\/api\/documents\/([\w-]+)$/, async (req, id) => store.update(id, await body(req))],
  ['DELETE', /^\/api\/documents\/([\w-]+)$/, (req, id) => { store.remove(id); return { ok: true }; }],
  ['PUT', /^\/api\/documents\/([\w-]+)\/context$/, async (req, id) => store.setContext(id, Boolean((await body(req)).include))],
  ['PUT', /^\/api\/documents\/([\w-]+)\/lane$/, async (req, id) => store.setLane(id, Boolean((await body(req)).show))],
  ['PUT', /^\/api\/documents\/([\w-]+)\/place$/, async (req, id) => store.placeEpisode(id, await body(req))],
  ['GET', /^\/api\/story$/, () => store.story()],
  ['POST', /^\/api\/(facts|beats|threads)$/, async (req, table) => changed(save[table](null, await body(req)))],
  ['PUT', /^\/api\/(facts|beats|threads)\/([\w-]+)$/, async (req, table, id) => changed(save[table](id, await body(req)))],
  ['DELETE', /^\/api\/(facts|beats|threads)\/([\w-]+)$/, (req, table, id) => changed(store.removeItem(table, id))],
  ['POST', /^\/api\/beats\/([\w-]+)\/move$/, async (req, id) => changed(store.moveBeat(id, await body(req)))],
  ['GET', /^\/api\/documents\/([\w-]+)\/revisions$/, (req, id) => store.revisions(id)],
  ['GET', /^\/api\/revisions\/(\d+)$/, (req, id) => store.revision(Number(id))],
  ['GET', /^\/api\/trash$/, () => store.trash()],
  ['POST', /^\/api\/trash\/(facts|beats|threads)\/([\w-]+)\/restore$/, (req, table, id) => changed(store.untrashItem(table, id))],
  ['DELETE', /^\/api\/trash\/(facts|beats|threads)\/([\w-]+)$/, (req, table, id) => changed(store.purgeItem(table, id))],
  ['POST', /^\/api\/trash\/([\w-]+)\/restore$/, (req, id) => store.untrash(id)],
  ['DELETE', /^\/api\/trash\/([\w-]+)$/, (req, id) => { store.purge(id); return { ok: true }; }],
  ['GET', /^\/api\/chats\/([\w-]+)$/, (req, thread) => store.messages(thread)],
  ['DELETE', /^\/api\/chats\/([\w-]+)$/, (req, thread) => {
    if (busy) throw new StoreError(409, 'Wait for the current reply to finish, or stop it first.');
    store.clearThread(thread); return { ok: true };
  }],
  ['POST', /^\/api\/messages\/(\d+)\/proposals\/(\d+)$/, async (req, id, index) => { const p = await body(req); return store.decide(Number(id), Number(index), p.decision, p.status); }],
  ['POST', /^\/api\/import$/, async req => {
    if (busy) throw new StoreError(409, 'Wait for the current reply to finish, or stop it first.');
    return { saved: store.importAll(await body(req, IMPORT_LIMIT)) };
  }],
  ['GET', /^\/api\/providers$/, () => Promise.all(['codex', 'claude'].map(async id => {
    try { return { id, available: true, version: (await promisify(execFile)(id, ['--version'], { timeout: 5000 })).stdout.trim() }; } catch { return { id, available: false }; }
  }))],
];

const server = http.createServer(async (req, res) => {
  try {
    const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!allowed.has(req.headers.host) || (req.headers.origin && !allowed.has(new URL(req.headers.origin).host))) return json(res, 403, { error: 'Local, same-origin access only.' });
    const { pathname } = new URL(req.url, `http://127.0.0.1:${port}`);
    if (req.method === 'POST' && pathname === '/api/ai') return await generate(req, res);
    if (req.method === 'GET' && pathname === '/api/export') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="writers-room-${new Date().toISOString().slice(0, 10)}.json"` });
      return res.end(JSON.stringify(store.exportAll(), null, 2));
    }
    for (const [method, pattern, handler] of routes) {
      const match = method === req.method && pathname.match(pattern);
      if (match) return json(res, 200, await handler(req, ...match.slice(1)));
    }
    if (req.method === 'GET' && Object.hasOwn(files, pathname)) {
      const [file, type] = files[pathname];
      const content = await readFile(join(root, 'public', file));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" });
      return res.end(content);
    }
    json(res, 404, { error: 'Not found' });
  } catch (error) {
    if (res.headersSent) return res.end();
    json(res, error.status || 400, { error: error.message, ...error.extra });
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Local Writers’ Room → http://127.0.0.1:${port}`));
