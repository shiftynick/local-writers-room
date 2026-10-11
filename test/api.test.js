import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
test('documents persist, revisions restore, and foreign origins cannot access the bridge',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'writers-room-test-'));const port=14317;let child;
 const start=async()=>{child=spawn(process.execPath,['server/index.js'],{env:{...process.env,PORT:String(port),WRITERS_ROOM_DATA_DIR:dir},stdio:['ignore','pipe','pipe']});await once(child.stdout,'data');};
 const request=async(path,method='GET',data)=>{const r=await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});assert.ok(r.ok,await r.clone().text());return r.json();};
 try{await start();assert.equal((await request('/api/project')).title,'My series');let docs=await request('/api/documents');assert.equal(docs.length,4);const doc=await request('/api/documents','POST',{section:'characters',title:'Test character',body:'Want: belonging'});await request('/api/documents/'+doc.id,'PUT',{...doc,body:'Want: control',status:'canon'});let revisions=await request('/api/documents/'+doc.id+'/revisions');assert.equal(revisions[0].body,'Want: belonging');await request('/api/documents/'+doc.id,'PUT',{...doc,body:'Want: control',status:'canon'});assert.equal((await request('/api/documents/'+doc.id+'/revisions')).length,1);assert.equal((await fetch(`http://127.0.0.1:${port}/api/documents`,{headers:{Origin:'https://evil.example'}})).status,403);const closed=once(child,'close');child.kill();await closed;await start();docs=await request('/api/documents');assert.equal(docs.find(d=>d.id===doc.id).status,'canon');assert.equal((await request('/api/export')).documents.length,5);await request('/api/documents/'+doc.id,'DELETE');assert.equal((await request('/api/documents')).length,4);
 }finally{if(child){const closed=once(child,'close');child.kill();await closed;}await rm(dir,{recursive:true,force:true});}
});
