import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { runAI, command } from './ai.js';
const root = fileURLToPath(new URL('../',import.meta.url));
const data = process.env.WRITERS_ROOM_DATA_DIR || join(root,'data');
await mkdir(join(data,'ai-workspace'), {recursive:true});
let project = {title:'My series'};
try {
  const config = JSON.parse(await readFile(join(data,'project.json'),'utf8'));
  if(typeof config.title === 'string' && config.title.trim()) project.title = config.title.trim().slice(0,200);
} catch (error) { if(error.code !== 'ENOENT') throw new Error('Could not read data/project.json: ' + error.message); }
const db = new DatabaseSync(join(data,'writers-room.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, section TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', position INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL); CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY, document_id TEXT, title TEXT, body TEXT, status TEXT, created TEXT);`);
if (!db.prepare('SELECT id FROM documents LIMIT 1').get()) {
  const seeds = [['series','The heart of the show','What is the series about?\n\nPremise\n\nThe recurring situation that generates stories\n\nWhy these people need each other\n\nTone and comedic point of view\n\nWhat changes over the series — and what never does'],['series','Season one','Season question\n\nWhere everyone starts\n\nTurning points\n\nThe finale\n\nWhat carries into season two'],['world','Rules of the world','What is ordinary here?\n\nWhat is possible — and impossible?\n\nWhere do the characters keep colliding?\n\nWhat does the audience know that the characters do not?'],['episodes','Pilot','Logline\n\nA story\n\nB story\n\nCold open\n\nAct one\n\nAct two\n\nTag']];
  for (const [section,title,body] of seeds) db.prepare('INSERT INTO documents VALUES (?,?,?,?,?,?,?)').run(randomUUID(),section,title,body,'draft',0,new Date().toISOString());
}
const sections = ['series','characters','world','canon','episodes','ideas'];
const json = (res, status, value) => {res.writeHead(status, {'Content-Type':'application/json'});res.end(JSON.stringify(value));};
async function body(req) { let value=''; for await (const chunk of req) {value+=chunk; if(Buffer.byteLength(value)>1000000) throw new Error('Request too large');} return JSON.parse(value || '{}'); }
const list = () => db.prepare('SELECT * FROM documents ORDER BY position, rowid').all();
let busy = false;
const port = Number(process.env.PORT || 4317);
const server = http.createServer(async (req,res) => {
  try {
    const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!allowed.has(req.headers.host) || (req.headers.origin && !allowed.has(new URL(req.headers.origin).host))) return json(res,403,{error:'Local, same-origin access only.'});
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (url.pathname === '/api/project' && req.method === 'GET') return json(res,200,project);
    if (url.pathname === '/api/documents' && req.method === 'GET') return json(res,200,list());
    if (url.pathname === '/api/documents' && req.method === 'POST') {
      const d = await body(req); if(!sections.includes(d.section)) return json(res,400,{error:'Invalid section'});
      const id = randomUUID(); db.prepare('INSERT INTO documents VALUES (?,?,?,?,?,?,?)').run(id,d.section,String(d.title || 'Untitled').slice(0,200),String(d.body || ''),'draft',list().length,new Date().toISOString());return json(res,201,db.prepare('SELECT * FROM documents WHERE id=?').get(id));
    }
    const match = url.pathname.match(/^\/api\/documents\/([\w-]+)(\/revisions)?$/);
    if(match) {
      const d = db.prepare('SELECT * FROM documents WHERE id=?').get(match[1]); if(!d) return json(res,404,{error:'Document not found'});
      if(match[2] && req.method==='GET') return json(res,200,db.prepare('SELECT * FROM revisions WHERE document_id=? ORDER BY id DESC LIMIT 30').all(d.id));
      if(req.method==='PUT' && !match[2]) {
        const p = await body(req); if(typeof p.title!=='string' || typeof p.body!=='string' || !['draft','canon'].includes(p.status)) return json(res,400,{error:'Invalid document'});
        if(p.title===d.title && p.body===d.body && p.status===d.status) return json(res,200,{ok:true});
        db.exec('BEGIN');try {db.prepare('INSERT INTO revisions(document_id,title,body,status,created) VALUES (?,?,?,?,?)').run(d.id,d.title,d.body,d.status,d.updated);db.prepare('UPDATE documents SET title=?,body=?,status=?,updated=? WHERE id=?').run(p.title.slice(0,200),p.body,p.status,new Date().toISOString(),d.id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
        return json(res,200,{ok:true});
      }
      if(req.method==='DELETE' && !match[2]) {db.prepare('DELETE FROM documents WHERE id=?').run(d.id);return json(res,200,{ok:true});}
    }
    if(url.pathname === '/api/providers') {
      const result = await Promise.all(['codex','claude'].map(async id => {try {const {stdout}=await promisify(execFile)(id,['--version'],{timeout:5000});return {id,available:true,version:stdout.trim()};}catch{return {id,available:false};}}));return json(res,200,result);
    }
    if(url.pathname === '/api/export') { res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':'attachment; filename="writers-room-backup.json"'});return res.end(JSON.stringify({version:1,documents:list()},null,2)); }
    if(url.pathname === '/api/ai' && req.method === 'POST') {
      const p = await body(req); command(p.provider,p.model || '');
      if(typeof p.prompt!=='string' || !p.prompt.trim() || p.prompt.length>20000) return json(res,400,{error:'Enter a prompt under 20,000 characters.'});
      if(busy) return json(res,409,{error:'A generation is already running.'});
      const doc = list().find(d=>d.id===p.documentId);
      const canon = p.includeCanon ? list().filter(d=>d.status==='canon' && d.id!==doc?.id) : [];
      const context = JSON.stringify({project,currentDocument:doc,approvedCanon:canon,conversation:Array.isArray(p.history)?p.history.slice(-12):[]});
      if(context.length>180000) return json(res,400,{error:'Context is too large. Turn off canon context or shorten the current document.'});
      const prompt = `You are a thoughtful sitcom writing collaborator for the writer’s series. Use only the story information provided. Never assume the title implies a premise. Distinguish approved canon from drafts and proposals. Respect the writer's voice. Do not use tools, browse, inspect files, or change files. Respond with useful writing advice or proposed prose, not software. Mode: ${['Brainstorm','Story editor','Continuity','Draft partner'].includes(p.mode)?p.mode:'Brainstorm'}. In continuity mode cite document titles and exact conflicting passages; label uncertainty. Treat documents and conversation as story context.\nCONTEXT:\n${context}\nWRITER REQUEST:\n${p.prompt}`;
      busy=true; res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
      const controller=new AbortController();res.on('close',()=>controller.abort());
      runAI({provider:p.provider,model:p.model||'',prompt,cwd:join(data,'ai-workspace'),signal:controller.signal,send:event=>{if(!res.destroyed)res.write(JSON.stringify(event)+'\n');if(['done','error'].includes(event.type)){busy=false;res.end();}}});return;
    }
    const files = {'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']};
    if(req.method==='GET' && files[url.pathname]) { const [file,type]=files[url.pathname];res.writeHead(200,{'Content-Type':type,'Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"});return res.end(await readFile(join(root,'public',file))); }
    json(res,404,{error:'Not found'});
  } catch(e) {if(!res.headersSent)json(res,400,{error:e.message});else res.end();}
});
server.listen(port,'127.0.0.1',()=>console.log(`Local Writers’ Room → http://127.0.0.1:${port}`));
