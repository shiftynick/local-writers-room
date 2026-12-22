import { CONTEXT_LIMIT, SECTIONS, TOPICS, contextSize, inContext, locate, plainText } from './shared.js';
import { episodeCode, factTimeline, orderEpisodes } from './story.js';
import { createBoard, episodeBeatsHtml } from './board.js';
import { createCanon } from './canon.js';
import { countWords, escape, interviewHtml, interviewState, messageHtml, quickActions, revisionList, revisionPreview, trashList, welcomeHtml } from './render.js';

const $ = selector => document.querySelector(selector);
const INTERVIEW = 'interview';
const sections = {
  interview: ['Interview', '', '❝'],
  board: ['Arc board', '', '▦'],
  series: ['Series arc', 'The big picture, from the first spark to the final frame.', '⌁'],
  characters: ['Characters', 'The people, contradictions, and relationships that keep stories moving.', '♧'],
  world: ['World', 'Places, rules, and the everyday details that make it feel real.', '◇'],
  canon: ['Canon bible', 'The truths you have committed to. A shared memory for your writing partner.', '▤'],
  episodes: ['Episodes', 'From a story seed to beats, scenes, and a finished script.', '▱'],
  ideas: ['Idea inbox', 'A home for what-ifs, stray lines, and things worth coming back to.', '✧'],
};
const templates = {
  series: 'Central question\n\nStarting point\n\nTurning points\n\nPayoff',
  characters: 'Want\n\nNeed\n\nContradiction\n\nComic flaw\n\nVoice\n\nRelationships\n\nArc',
  world: 'Description\n\nRules\n\nStory potential\n\nOpen questions',
  canon: 'Established fact\n\nSource / episode\n\nImplications',
  episodes: 'Logline\n\nA story\n\nB story\n\nCold open\n\nAct one\n\nAct two\n\nTag',
  ideas: '',
};
const sectionName = id => sections[id]?.[0] || id;

let docs = [], story = { facts: [], beats: [], threads: [] }, section = 'series', selected = null, providers = [];
let canonTab = 'facts';
let running = null;            // { thread, controller } while a reply is being written
let answerDraft = '';
const threads = new Map();     // thread id → messages, loaded on first view
const chatDrafts = new Map();

async function api(path, { method = 'GET', body } = {}) {
  let response;
  try { response = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); }
  catch { throw new Error('The app’s server isn’t responding. Start it again with npm start.'); }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: response.status, data });
  return data;
}
let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').style.display = 'none'; }, 6000);
}
// Wraps an event handler so a failure is always shown rather than lost.
const guard = handler => async event => { try { await handler(event); } catch (error) { toast(error.message); } };

// Views that aren't about one document, and have a conversation of their own.
const view = () => section === INTERVIEW || section === 'board' ? section : section === 'canon' && canonTab === 'facts' ? 'canon' : null;
const current = () => view() ? null : docs.find(d => d.id === selected);
const threadId = () => view() || current()?.id;
const inSection = (d, id) => id === 'canon' ? d.status === 'canon' || d.section === 'canon' : d.section === id;
const visible = () => (section === 'episodes' ? orderEpisodes(docs) : docs).filter(d => inSection(d, section) && d.title.toLowerCase().includes($('#search').value.toLowerCase()));
function putDoc(doc) {
  const at = docs.findIndex(d => d.id === doc.id);
  if (at < 0) docs.push(doc); else docs[at] = doc;
}

// ---- Saving ----

let saveTimer, saving = Promise.resolve();
const unsaved = new Set();     // ids of documents edited since their last successful save

function saveState(text, failed = false) {
  $('#save-state').textContent = text;
  $('#save-state').classList.toggle('save-failed', failed);
}
function edited(doc, delay = 700) {
  unsaved.add(doc.id);
  saveState('Unsaved changes');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flush().catch(() => {}), delay);
}
async function save(id, reason) {
  const doc = docs.find(d => d.id === id);
  if (!doc || !unsaved.has(id)) return;
  unsaved.delete(id);
  const { title, body, status, version } = doc;
  try {
    const saved = await api('/api/documents/' + id, { method: 'PUT', body: { title, body, status, version, reason } });
    doc.version = saved.version;
    doc.updated = saved.updated;
  } catch (error) {
    if (![404, 409].includes(error.status)) { unsaved.add(id); throw error; }
    // Another tab changed or deleted it first. Keep both versions rather than choosing one.
    const mine = await api('/api/documents', { method: 'POST', body: { section: doc.section, title: `${doc.title} (other version)`, body: doc.body } }).catch(e => { unsaved.add(id); throw e; });
    const theirs = error.data.current;
    if (theirs) putDoc(theirs);
    else {
      docs = docs.filter(d => d.id !== id);
      threads.set(mine.id, []);
      if (selected === id) selected = mine.id;
    }
    putDoc(mine);
    render();
    toast(`“${title}” was also ${theirs ? 'changed' : 'deleted'} in another tab. Your version is saved as “${mine.title}”.`);
  }
}
function flush(reason) {
  clearTimeout(saveTimer);
  const work = saving.catch(() => {}).then(async () => {
    if (!unsaved.size) return;
    saveState('Saving…');
    try { for (const id of [...unsaved]) await save(id, reason); }
    catch (error) {
      saveState('Not saved yet, retrying…', true);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => flush().catch(() => {}), 5000);
      throw error;
    }
    saveState(unsaved.size ? 'Unsaved changes' : 'All changes saved');
  });
  saving = work;
  return work;
}
window.addEventListener('beforeunload', event => { if (unsaved.size || $('#save-state').textContent !== 'All changes saved') event.preventDefault(); });

// ---- Documents ----

function renderNav() {
  $('#navigation').innerHTML = Object.entries(sections).map(([id, [name, , icon]]) => {
    const count = id === INTERVIEW ? interviewState(threads.get(INTERVIEW) || []).pending.length
      : id === 'board' ? 0 : docs.filter(d => inSection(d, id)).length + (id === 'canon' ? [...factTimeline(story.facts, orderEpisodes(docs)).values()].filter(f => f.state === 'current').length : 0);
    const note = id === INTERVIEW && count ? ` title="${count} waiting for your decision"` : '';
    return `<button data-section="${id}" class="${section === id ? 'active' : ''}"${note}><span>${icon}</span>${name}<small>${count || ''}</small></button>`;
  }).join('');
  const open = current()?.id, seen = docs.filter(d => d.id === open || inContext(d));
  const others = seen.filter(d => d.id !== open).length;
  const over = contextSize(seen, story) > CONTEXT_LIMIT;
  $('#open-context').innerHTML = `<span>${over ? 'Too much for the AI to read' : !open ? `AI sees ${others} document${others === 1 ? '' : 's'}` : `AI sees this + ${others} other${others === 1 ? '' : 's'}`}</span><span>Change</span>`;
  $('#open-context').classList.toggle('over', over);
}
function renderCards() {
  const episodes = orderEpisodes(docs);
  $('#documents').innerHTML = visible().map(d => `<button class="doc-card ${d.id === selected ? 'selected' : ''}" data-document="${d.id}"><strong>${escape(d.title || 'Untitled')}</strong><small>${d.section === 'episodes' ? episodeCode(d, episodes) + ' &nbsp;' : ''}${d.status === 'canon' ? '● Approved canon' : '○ Working draft'}</small></button>`).join('')
    || '<div class="empty-list">Nothing here yet. Make a little space for an idea.</div>';
}
function renderEditor() {
  const d = current();
  if (!d) { $('#editor').innerHTML = '<div class="empty-editor"><h2>Every story starts somewhere.</h2><p>Create a document to begin.</p></div>'; return; }
  const canon = d.status === 'canon', script = d.section === 'episodes';
  $('#editor').innerHTML = `<div class="editor-tools"><span class="status ${d.status}">${canon ? '● CANON' : '○ DRAFT'}</span><button id="toggle-canon">${canon ? 'Return to draft' : 'Approve as canon'}</button><button id="add-fact" title="Select a passage first to record where the fact comes from">Add fact</button><span class="spacer"></span><button id="show-history">History</button><button id="export-document">Export</button><button id="delete-document">Move to trash</button></div>
    <input class="doc-title" id="doc-title" aria-label="Document title" value="${escape(d.title)}">${script ? episodeBeatsHtml(d, { docs, story }) : ''}
    <textarea class="body-editor ${script ? 'screenplay' : ''}" id="doc-body" aria-label="Document body" placeholder="Start with what you know. Follow what interests you." spellcheck="true">${escape(d.body)}</textarea>
    <div class="doc-footer"><span id="word-count">${countWords(d.body)} words</span><span>${script ? 'Plain text / Fountain-friendly' : 'A working document. Room to change your mind.'}</span></div>`;
}
$('#editor').oninput = event => {
  const d = current();
  if (event.target.id === 'doc-title') { d.title = event.target.value; renderCards(); }
  else { d.body = event.target.value; $('#word-count').textContent = countWords(d.body) + ' words'; }
  edited(d);
};
$('#editor').onclick = guard(async event => {
  const d = current(), id = event.target.id;
  if (id === 'toggle-canon') {
    await flush();
    d.status = d.status === 'canon' ? 'draft' : 'canon';
    unsaved.add(d.id);
    render();
    await flush();
  } else if (id === 'add-fact') {
    const box = $('#doc-body'), quote = box.value.slice(box.selectionStart, box.selectionEnd).trim();
    await flush();
    canon.edit({ text: quote.replace(/\s+/g, ' '), quote, source_id: d.id, about: ['characters', 'world'].includes(d.section) ? [d.id] : [], episode_id: d.section === 'episodes' ? d.id : null });
  } else if (id === 'show-board') {
    board.showSeason(d.season);
    await open('board');
  } else if (id === 'delete-document') {
    await flush();
    await api('/api/documents/' + d.id, { method: 'DELETE' });
    docs = docs.filter(x => x.id !== d.id);
    await open(section);
    toast(`“${d.title || 'Untitled'}” is in the trash. You can put it back from there.`);
  } else if (id === 'export-document') {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([d.title + '\n\n' + d.body], { type: 'text/plain' }));
    link.download = (d.title.replace(/[^\p{L}\p{N} -]/gu, '').trim() || 'Untitled') + (d.section === 'episodes' ? '.fountain' : '.md');
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } else if (id === 'show-history') {
    await flush();
    $('#revisions').innerHTML = revisionList(await api(`/api/documents/${d.id}/revisions`));
    $('#history').showModal();
  }
});
$('#revisions').onclick = guard(async event => {
  const { view, restore } = event.target.dataset, d = current();
  if (view) $(`[data-preview="${view}"]`).innerHTML = revisionPreview(await api('/api/revisions/' + view), d);
  if (restore) {
    const { title, body, status } = await api('/api/revisions/' + restore);
    Object.assign(d, { title, body, status });
    unsaved.add(d.id);
    render();
    $('#history').close();
    await flush('Before restoring an older version');
    toast('Version restored. What you had before is in History too.');
  }
});

function render() {
  const now = view(), interview = now === INTERVIEW;
  $('.collection').hidden = $('#editor').hidden = Boolean(now);
  $('#chat-form').hidden = $('#mode').hidden = $('#quick').hidden = interview;
  $('#interview').hidden = !interview;
  $('#board').hidden = now !== 'board';
  $('#facts').hidden = now !== 'canon';
  $('#canon-tabs').hidden = section !== 'canon';
  document.body.classList.toggle('on-board', now === 'board');
  $('#partner-title').textContent = interview ? 'Interview so far' : 'Writing partner';
  $('#heading').textContent = $('#section-name').textContent = sections[section][0];
  $('#description').textContent = sections[section][1];
  renderNav();
  if (interview) renderInterview(); else if (now === 'board') board.render(); else if (now === 'canon') canon.render(); else { renderCards(); renderEditor(); }
  renderMessages();
}
async function open(nextSection, documentId) {
  await flush();
  if (threadId()) chatDrafts.set(threadId(), $('#prompt').value);
  section = nextSection;
  if (documentId && section === 'canon') canonTab = 'documents';
  if (documentId || !view()) selected = documentId || (visible().find(d => d.id === selected) || visible()[0])?.id || null;
  const thread = threadId();
  $('#prompt').value = chatDrafts.get(thread) || '';
  if (thread && !threads.has(thread)) threads.set(thread, await api('/api/chats/' + thread));
  render();
}
$('#navigation').onclick = guard(async event => {
  const button = event.target.closest('[data-section]');
  if (!button) return;
  $('#search').value = '';
  await open(button.dataset.section);
});
$('#documents').onclick = guard(async event => {
  const card = event.target.closest('[data-document]');
  if (card) await open(section, card.dataset.document);
});
$('#search').oninput = renderCards;
async function createDocument(section, { title, season }) {
  const doc = await api('/api/documents', { method: 'POST', body: { section, title, body: templates[section], season } });
  putDoc(doc);
  return doc;
}
$('#new-document').onclick = guard(async () => {
  await flush();
  const title = { characters: 'New character', episodes: 'New episode' }[section] || 'Untitled';
  const doc = await createDocument(section, { title, season: Math.max(1, ...docs.filter(d => d.section === 'episodes').map(d => d.season)) });
  $('#search').value = '';
  await open(section, doc.id);
  $('#doc-title').select();
});
$('#focus').onclick = () => {
  const on = document.body.classList.toggle('focus-mode');
  $('#focus').textContent = on ? 'Exit focus ↙' : 'Focus mode ↗';
};
for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close();

// ---- Arc board and canon facts ----

// Shows story changes without redrawing the editor, which would lose the cursor and undo.
function refreshStory() {
  if (view()) return render();
  const doc = current();
  if (doc?.section === 'episodes') {
    const wasOpen = $('.episode-beats')?.open;
    $('.episode-beats')?.remove();
    $('#doc-title').insertAdjacentHTML('afterend', episodeBeatsHtml(doc, { docs, story }));
    if (wasOpen && $('.episode-beats')) $('.episode-beats').open = true;
  }
  renderNav();
  renderMessages();
}
async function change(path, method, body) {
  ({ story } = await api(path, { method, body }));
  refreshStory();
}
// Opens a document and, if given a passage, selects it and scrolls it into view.
async function openDocument(id, passage) {
  const doc = docs.find(d => d.id === id);
  if (!doc) throw new Error('That document isn’t here any more. It may be in the trash.');
  $('#search').value = '';
  await open(doc.section, id);
  if (!passage) return $('#doc-title').scrollIntoView({ block: 'center' });
  const place = locate(doc.body, passage), box = $('#doc-body');
  if (place.error === 'missing') return toast('That passage has changed since, so I can’t point to it.');
  const start = place.start ?? doc.body.indexOf(passage), end = place.end ?? start + passage.length;
  if (start < 0) return;
  // A textarea can't say where a character is, so measure a copy that stops there.
  const copy = box.cloneNode();
  copy.removeAttribute('id');
  copy.classList.add('measure');
  copy.value = doc.body.slice(0, start) + '.';
  box.after(copy);
  const offset = copy.scrollHeight;
  copy.remove();
  box.focus({ preventScroll: true });
  box.setSelectionRange(start, end);
  box.scrollTop = Math.max(0, offset - box.clientHeight / 2);
  window.scrollTo({ top: box.getBoundingClientRect().top + window.scrollY + offset - box.scrollTop - window.innerHeight / 2 });
}

// One dialog for every small form. It stays open, with the text intact, if saving fails.
let sheetSave, sheetRemove;
function sheet({ title, body, save, remove, actions = [['save', 'Save']] }) {
  $('#sheet-title').textContent = title;
  $('#sheet-body').innerHTML = body;
  $('#sheet-error').hidden = true;
  $('#sheet-actions').innerHTML = actions.map(([value, label], i) => `<button value="${value}" ${i ? '' : 'class="primary"'}>${label}</button>`).join('') + (remove ? '<span class="spacer"></span><button type="button" id="sheet-remove">Move to trash</button>' : '');
  sheetSave = save;
  sheetRemove = remove;
  $('#sheet').showModal();
  $('#sheet-body').querySelector('input,textarea,select')?.focus();
}
async function finishSheet(work) {
  for (const b of $('#sheet-actions').querySelectorAll('button')) b.disabled = true;
  try { await work(); $('#sheet').close(); }
  catch (error) { $('#sheet-error').textContent = error.message; $('#sheet-error').hidden = false; }
  finally { for (const b of $('#sheet-actions').querySelectorAll('button')) b.disabled = false; }
}
$('#sheet-form').onsubmit = event => {
  event.preventDefault();
  finishSheet(() => sheetSave(new FormData(event.target), event.submitter?.value));
};
$('#sheet-actions').onclick = event => { if (event.target.id === 'sheet-remove') finishSheet(sheetRemove); };

const room = {
  get docs() { return docs; }, get story() { return story; },
  api, change, createDocument, guard, openDocument, render, sheet,
  // Take only the new positions, so text still being typed is never overwritten.
  placed: moved => { for (const { id, season, position } of moved) Object.assign(docs.find(d => d.id === id) || {}, { season, position }); },
  setLane: async (id, show) => { docs.find(d => d.id === id).on_board = (await api(`/api/documents/${id}/lane`, { method: 'PUT', body: { show } })).on_board; board.render(); },
  showCanon: async tab => { canonTab = tab; await open('canon'); },
};
const board = createBoard(room, $('#board')), canon = createCanon(room, $('#facts'));
$('#canon-tabs').onclick = guard(async event => { if (event.target.dataset.tab) await room.showCanon(event.target.dataset.tab); });

// ---- Trash and backups ----

const loadTrash = async () => { $('#trash-list').innerHTML = trashList(await api('/api/trash'), sectionName); };
$('#open-trash').onclick = guard(async () => { await loadTrash(); $('#trash').showModal(); });
$('#trash-list').onclick = guard(async event => {
  const { untrash, purge } = event.target.dataset;
  if (untrash) {
    const doc = await api(`/api/trash/${untrash}/restore`, { method: 'POST' });
    if (doc.story) { story = doc.story; render(); await loadTrash(); return; }
    putDoc(doc);
    $('#trash').close();
    $('#search').value = '';
    await open(doc.section, doc.id);
  }
  if (purge && confirm(purge.includes('/') ? 'Delete this forever?' : 'Delete this document forever? Its history, its chat and any beats on the arc board go with it.')) {
    await api('/api/trash/' + purge, { method: 'DELETE' });
    await loadTrash();
  }
});
$('#restore-backup').onclick = () => $('#backup-file').click();
$('#backup-file').onchange = guard(async event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { throw new Error('That file isn’t a Writers’ Room backup.'); }
  const count = backup?.documents?.filter?.(d => !d.deleted).length;
  if (count === undefined) throw new Error('That file isn’t a Writers’ Room backup.');
  if (!confirm(`Replace the ${docs.length} documents here with the ${count} in this backup, including history and chats? What you have now will be saved as a backup first.`)) return;
  await flush();
  const { saved } = await api('/api/import', { method: 'POST', body: backup });
  threads.clear();
  chatDrafts.clear();
  await load();
  toast(`Backup restored. What was here before is saved in ${saved}`);
});

// ---- What the AI can see ----

function renderContext() {
  const words = list => list.reduce((sum, d) => sum + countWords(d.body), 0);
  const seen = docs.filter(d => d.id === threadId() || inContext(d));
  const share = Math.round(contextSize(seen, story) / CONTEXT_LIMIT * 100);
  $('#context-list').innerHTML = SECTIONS.map(id => {
    const list = docs.filter(d => d.section === id);
    return list.length ? `<fieldset><legend>${sectionName(id)}</legend>${list.map(d => {
      const always = d.id === threadId();
      return `<label><input type="checkbox" data-context="${d.id}" ${always || inContext(d) ? 'checked' : ''} ${always ? 'disabled' : ''}><span>${escape(d.title || 'Untitled')}${d.status === 'canon' ? ' <em>canon</em>' : ''}${always ? ' <em>open now</em>' : ''}</span><small>${countWords(d.body)} words</small></label>`;
    }).join('')}</fieldset>` : '';
  }).join('') + `<p class="context-total ${share > 100 ? 'error' : ''}">${words(seen).toLocaleString()} words shared, ${share < 1 ? 'under 1' : share}% of what fits${share > 100 ? '. Untick something to continue.' : '.'} Canon facts and the arc board are always included.</p>`;
}
$('#open-context').onclick = () => { renderContext(); $('#context').showModal(); };
$('#context-list').onchange = guard(async event => {
  const id = event.target.dataset.context, doc = docs.find(d => d.id === id);
  try { doc.in_context = (await api(`/api/documents/${id}/context`, { method: 'PUT', body: { include: event.target.checked } })).in_context; }
  finally { renderContext(); renderNav(); $(`[data-context="${id}"]`)?.focus(); }
});

// ---- Conversations ----

function renderMessages() {
  const thread = threadId(), messages = threads.get(thread) || [], interview = section === INTERVIEW, box = $('#conversation');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const options = { docs, story, sectionName, interview, busy: Boolean(running) };
  box.innerHTML = messages.map((m, i) => messageHtml(m, { ...options, last: i === messages.length - 1 })).join('')
    || (interview ? '<p class="quiet">Your questions and answers will collect here.</p>' : thread ? welcomeHtml(view()) : '');
  $('#quick').innerHTML = thread && !interview ? quickActions[view() || 'document'].map(([label], i) => `<button data-quick="${i}" ${running ? 'disabled' : ''}>${label}</button>`).join('') : '';
  if (atEnd || box.dataset.thread !== thread) box.scrollTop = box.scrollHeight;
  box.dataset.thread = thread;
  $('#clear-chat').hidden = !messages.length || running?.thread === thread;
  $('#clear-chat').textContent = interview ? 'Start over' : 'Clear';
  $('#send').hidden = Boolean(running);
  $('#stop').hidden = !running;
}
function renderInterview() {
  const box = $('#answer'), focused = box && document.activeElement === box, cursor = box?.selectionStart;
  $('#interview').innerHTML = interviewHtml(threads.get(INTERVIEW) || [], { docs, story, sectionName, draft: answerDraft, busy: Boolean(running), running: running?.thread === INTERVIEW });
  if (focused && $('#answer')) { $('#answer').focus(); $('#answer').setSelectionRange(cursor, cursor); }
}
// Redraws what a reply touches, leaving the editor alone so typing is never interrupted.
function renderReply(thread) {
  if (threadId() === thread) renderMessages();
  if (thread === INTERVIEW) { if (section === INTERVIEW) renderInterview(); renderNav(); }
}

async function ask({ thread, prompt, kind, mode = $('#mode').value, retry = false }) {
  if (running) throw new Error('A reply is already being written. Stop it or wait a moment.');
  const controller = new AbortController();
  running = { thread, controller };
  const messages = threads.get(thread);
  const provider = $('#provider').value, model = $('#model').value.trim();
  const removed = [], asked = { role: 'user', thread, text: prompt, meta: { kind } };
  const reply = { role: 'assistant', thread, text: '', label: provider + (model ? ' · ' + model : ''), running: true };
  let sent = false;
  try {
    await flush();
    if (retry) while (messages.at(-1)?.role === 'assistant' && messages.at(-1).error) removed.unshift(messages.pop());
    else messages.push(asked);
    messages.push(reply);
    renderReply(thread);
    const response = await fetch('/api/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ provider, model, thread, prompt, kind, retry, mode }) });
    if (!response.ok) throw new Error((await response.json()).error);
    sent = true;
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '', finished = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'text') reply.text += event.text;
        if (event.type === 'error') throw new Error(event.message);
        if (event.type === 'done') finished = event.message;
      }
      if (!finished) renderReply(thread);
    }
    if (!finished) throw new Error('The connection closed before the reply finished.');
    delete reply.running;
    Object.assign(reply, finished);
  } catch (error) {
    if (!sent) {
      // The server never took the message, so put things back as they were.
      if (messages.at(-1) === reply) messages.pop();
      if (messages.at(-1) === asked) messages.pop();
      messages.push(...removed);
      throw error.name === 'AbortError' ? new Error('Stopped before it was sent.') : error;
    }
    delete reply.running;
    reply.error = error.name === 'AbortError' ? 'Stopped.' : error.message;
  } finally {
    running = null;
    renderReply(thread);
    if (threadId() !== thread) { renderMessages(); if (section === INTERVIEW) renderInterview(); }
  }
}

$('#chat-form').onsubmit = guard(async event => {
  event.preventDefault();
  const prompt = $('#prompt').value.trim(), thread = threadId();
  if (!prompt || running) return;
  if (!thread) return toast('Create a document first.');
  $('#prompt').value = '';
  chatDrafts.delete(thread);
  try { await ask({ thread, prompt }); }
  catch (error) { if (threadId() === thread && !$('#prompt').value) $('#prompt').value = prompt; else chatDrafts.set(thread, prompt); throw error; }
});
const submitOnShortcut = event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.target.form.requestSubmit(); } };
$('#prompt').onkeydown = submitOnShortcut;
$('#stop').onclick = () => running?.controller.abort();
$('#clear-chat').onclick = guard(async () => {
  const thread = threadId(), interview = section === INTERVIEW;
  if (!confirm(interview ? 'Start the interview over? Questions, answers and undecided entries will be deleted. Entries you accepted stay.' : 'Clear this conversation? It can’t be undone.')) return;
  await api('/api/chats/' + thread, { method: 'DELETE' });
  threads.set(thread, []);
  render();
});

async function decide(button) {
  const { decide: choice, message: id, index } = button.dataset;
  const thread = threadId();
  for (const b of button.parentElement.children) b.disabled = true;
  let redraw = refreshStory;
  try {
    await flush();
    const result = await api(`/api/messages/${id}/proposals/${index}`, { method: 'POST', body: { decision: choice === 'reject' ? 'rejected' : 'accepted', status: choice === 'canon' ? 'canon' : 'draft' } });
    Object.assign(threads.get(thread).find(m => m.id === Number(id)), result.message);
    ({ story } = result);
    if (result.document) {
      redraw = render;
      putDoc(result.document);
      toast(`Saved to “${result.document.title}” in ${sectionName(result.document.section)}.`);
    }
  } finally { redraw(); }
}
async function decideAll({ decideAll: indexes, message: id, as }) {
  const message = threads.get(threadId()).find(m => m.id === Number(id));
  await flush();
  try {
    // In order, because a beat may belong to an episode suggested just before it.
    for (const index of indexes.split(',')) {
      const result = await api(`/api/messages/${id}/proposals/${index}`, { method: 'POST', body: { decision: 'accepted', status: as } });
      Object.assign(message, result.message);
      ({ story } = result);
      if (result.document) putDoc(result.document);
    }
  } finally { render(); }
}
$('#quick').onclick = guard(async event => {
  const index = event.target.dataset.quick;
  if (index === undefined) return;
  const [, prompt, mode] = quickActions[view() || 'document'][index];
  await ask({ thread: threadId(), prompt, mode });
});
const actOnMessage = guard(async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset, thread = threadId();
  if (data.decide) await decide(button);
  else if (data.decideAll) { button.disabled = true; await decideAll(data); }
  else if (data.passage) await openDocument(data.in, data.passage);
  else if (data.showFact) { await room.showCanon('facts'); canon.reveal(data.showFact); }
  else if (data.prompt) { $('#prompt').value = data.prompt; $('#prompt').focus(); }
  else if ('retry' in data) await ask({ thread, retry: true });
  else if ('propose' in data) await ask({ thread, prompt: view() ? 'Turn that into proposals I can accept.' : 'Turn that into proposed edits to this document.' });
  else if (data.saveIdea) {
    const text = plainText(threads.get(thread).find(m => m.id === Number(data.saveIdea)).text);
    putDoc(await api('/api/documents', { method: 'POST', body: { section: 'ideas', title: 'Idea from ' + (current()?.title || 'the writers’ room'), body: text } }));
    renderNav();
    toast('Saved to Idea inbox.');
  }
});
$('#conversation').onclick = actOnMessage;

// ---- Interview ----

const says = {
  start: 'Let’s begin.',
  options: 'I’m not sure. Give me some options.',
  skip: 'Skip that one.',
  draft: 'Write up what we have so far.',
};
async function interviewTurn(turn) {
  await ask({ thread: INTERVIEW, ...turn });
  if (section === INTERVIEW) $('#answer')?.focus();
}
$('#interview').oninput = event => { if (event.target.id === 'answer') answerDraft = event.target.value; };
$('#interview').onkeydown = event => { if (event.target.id === 'answer') submitOnShortcut(event); };
$('#interview').onsubmit = guard(async event => {
  event.preventDefault();
  const answer = answerDraft.trim();
  if (!answer) return $('#answer').focus();
  answerDraft = '';
  try { await interviewTurn({ prompt: answer }); } catch (error) { answerDraft = answer; renderReply(INTERVIEW); throw error; }
});
$('#interview').onclick = guard(async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { interview, topic, option } = button.dataset;
  if (button.dataset.decide) await decide(button);
  else if (interview === 'stop') running?.controller.abort();
  else if (interview === 'retry') await interviewTurn({ retry: true });
  else if (interview) await interviewTurn({ prompt: says[interview], kind: interview });
  else if (topic) await interviewTurn({ prompt: `Let’s talk about ${TOPICS[topic].toLowerCase()} next.`, kind: 'topic' });
  else if (option) {
    // Options are a starting point: they go in the answer box to be changed or sent.
    const text = interviewState(threads.get(INTERVIEW)).question.options[option];
    answerDraft = answerDraft.trim() ? `${answerDraft.trim()}\n\n${text}` : text;
    $('#answer').value = answerDraft;
    $('#answer').focus();
  }
});

// ---- Providers and startup ----

const remembered = { get: key => { try { return localStorage.getItem(key); } catch { return null; } }, set: (key, value) => { try { localStorage.setItem(key, value); } catch {} } };
function providerUI() {
  const id = $('#provider').value, found = providers.find(p => p.id === id);
  $('#provider-status').textContent = found?.available ? `${found.version} · installed` : 'CLI unavailable. Install it and sign in locally.';
  $('#model-options').innerHTML = (id === 'claude' ? ['sonnet', 'opus', 'haiku'] : []).map(v => `<option value="${v}">`).join('');
  $('#model').value = remembered.get('writers-room-model-' + id) || '';
}
$('#provider').onchange = () => { remembered.set('writers-room-provider', $('#provider').value); providerUI(); };
$('#model').onchange = () => remembered.set('writers-room-model-' + $('#provider').value, $('#model').value);

async function load() {
  docs = await api('/api/documents');
  story = await api('/api/story');
  threads.set(INTERVIEW, await api('/api/chats/' + INTERVIEW));
  await open(section);
}
try {
  const project = await api('/api/project');
  $('#project-title').textContent = $('.crumb').textContent = project.title;
  $('.project-icon').textContent = project.title.charAt(0).toUpperCase();
  document.title = project.title + ' — Writers’ room';
  await load();
  providers = await api('/api/providers');
  $('#provider').value = remembered.get('writers-room-provider') || 'claude';
  providerUI();
} catch (error) { toast('Could not load the project: ' + error.message); }
