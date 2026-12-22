// Pure functions from data to HTML. Everything that came from a person or a model is escaped.
import { TOPICS, parseReply } from './shared.js';
import { diffWords } from './diff.js';

export const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const countWords = s => s.trim() ? s.trim().split(/\s+/).length : 0;
const time = iso => escape(new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
const diff = (before, after) => diffWords(before, after).map(({ type, text }) => type === 'same' ? escape(text) : `<${type}>${escape(text)}</${type}>`).join('');

export function proposalCard(message, proposal, docs, sectionName, compact = false) {
  const decision = message.meta?.decisions?.[proposal.index];
  const creating = proposal.type === 'new-document';
  const doc = creating ? null : docs.find(d => d.id === (proposal.doc || message.thread));
  const name = creating ? proposal.title : doc?.title || 'a deleted document';
  const heading = creating ? `New in ${sectionName(proposal.section)}` : proposal.type === 'rewrite' ? 'Rewrite' : proposal.find ? 'Edit' : 'Add to the end';
  const head = `<div class="proposal-head"><span>${escape(heading)}</span><strong>${escape(name)}</strong></div>`;
  if (decision || compact) return `<div class="proposal ${decision ? 'decided' : ''}">${head}<p class="decision">${decision ? (decision === 'accepted' ? '✓ Accepted' : 'Dismissed') : 'Waiting for your decision'}</p></div>`;
  const content = creating ? escape(proposal.body)
    : proposal.type === 'rewrite' ? diff(doc?.body || '', proposal.body)
    : diff(proposal.find, proposal.replace);
  const button = (label, value, primary) => `<button data-decide="${value}" data-message="${message.id}" data-index="${proposal.index}" ${primary ? 'class="primary"' : ''}>${label}</button>`;
  // Unsaved replies have no id yet, so there is nothing to act on.
  const actions = message.id ? `<div class="proposal-actions">${creating ? button('Add as draft', 'draft', true) + button('Add as canon', 'canon') : button('Accept', 'accept', true)}${button('Dismiss', 'reject')}</div>` : '';
  return `<div class="proposal">${head}<div class="proposal-body" tabindex="0">${content}</div>${actions}</div>`;
}

export function messageHtml(message, { docs, sectionName, interview, last, busy }) {
  if (message.role === 'user') {
    const retry = last && !busy ? '<button data-retry>Get a reply</button>' : '';
    return `<div class="message user"><span class="message-label">You</span><div class="message-text">${escape(message.text)}</div>${retry}</div>`;
  }
  const { parts, pending } = parseReply(message.text, { streaming: message.running });
  const body = parts.map(part => part.type === 'text' ? `<div class="message-text">${escape(part.text)}</div>`
    : part.type === 'question' ? `<div class="message-text asked">${escape(part.text)}</div>`
    : proposalCard(message, part, docs, sectionName, interview)).join('');
  const waiting = message.running ? `<div class="thinking">${pending ? 'Writing a suggestion…' : message.text ? '' : 'Thinking…'}</div>` : '';
  const others = (message.meta?.seen || []).filter(s => s.id !== message.thread).map(s => s.title);
  const seen = !message.running && !interview && others.length ? `<details class="seen"><summary>Read ${others.length} other document${others.length === 1 ? '' : 's'}</summary>${escape(others.join(', '))}</details>` : '';
  const actions = [];
  if (message.error && last && !busy) actions.push('<button data-retry>Try again</button>');
  if (!message.error && !message.running && !interview && parts.some(p => p.type === 'text')) {
    if (last && !busy && !parts.some(p => p.index !== undefined)) actions.push('<button data-propose>Turn into edits</button>');
    actions.push(`<button data-save-idea="${message.id}">Keep as idea</button>`);
  }
  return `<div class="message assistant"><span class="message-label">${escape(message.label || 'Writing partner')}</span>${body}${waiting}${message.error ? `<div class="error">${escape(message.error)}</div>` : ''}${actions.length ? `<div class="message-actions">${actions.join('')}</div>` : ''}${seen}</div>`;
}

export const welcomeHtml = `<div class="ai-welcome"><h2>Make room for<br>the next idea.</h2><p>A sounding board for the world you’re building. Start with a question, a loose thread, or a what-if.</p>
${[['Help me find a starting point', 'Ask me three useful questions to develop this document. Don’t invent the premise.'], ['Find the comic engine', 'Identify the strongest recurring sources of comedy in this document. If there isn’t enough information, ask a focused question.'], ['Pressure-test this idea', 'Challenge this document: what is unclear, contradictory, or too easy? Suggest specific questions to resolve it.']].map(([label, prompt]) => `<button class="suggestion" data-prompt="${escape(prompt)}">${label} <span>↗</span></button>`).join('')}</div>`;

// Works out where the interview stands from its saved messages alone.
export function interviewState(messages) {
  const answered = {};
  let question = null;
  for (const message of messages) {
    if (message.role === 'assistant' && !message.error && !message.running) {
      const { parts } = parseReply(message.text);
      question = parts.findLast(p => p.type === 'question')
        || { topic: null, options: [], text: parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n') || 'What would you like to talk about next?' };
      question.lead = parts.filter(p => p.type === 'text' && p.text !== question.text).map(p => p.text).join('\n\n');
    } else if (message.role === 'user' && question?.topic && !message.meta?.kind) answered[question.topic] = (answered[question.topic] || 0) + 1;
  }
  const pending = messages.filter(m => m.role === 'assistant' && !m.running && !m.error).flatMap(message => parseReply(message.text).parts
    .filter(p => p.index !== undefined && !message.meta?.decisions?.[p.index]).map(proposal => ({ message, proposal })));
  return { answered, question, pending };
}

export function interviewHtml(messages, { docs, sectionName, draft, busy, running }) {
  if (!messages.length) return `<div class="interview-start"><h1>Let’s find the show.</h1><p>One question at a time about the premise, the comic engine, the characters and the world. Answer as roughly as you like. When a topic takes shape, you’ll get a written-up entry to accept, dismiss or edit.</p><button class="primary large" data-interview="start" ${busy ? 'disabled' : ''}>Start the interview</button></div>`;
  const { answered, question, pending } = interviewState(messages);
  const last = messages.at(-1);
  const stuck = !running && (last.role === 'user' || last.error);
  const topics = Object.entries(TOPICS).map(([id, name]) => `<button data-topic="${id}" class="${question?.topic === id ? 'active' : ''}" ${busy ? 'disabled' : ''}>${answered[id] ? '<span aria-hidden="true">✓</span> ' : ''}${name}${answered[id] ? `<span class="sr-only"> (${answered[id]} answered)</span>` : ''}</button>`).join('');
  let stage;
  if (running) stage = `<p class="question quiet" role="status">${parseReply(last.text, { streaming: true }).pending ? 'Writing up what you’ve told me…' : 'Thinking about that…'}</p><button data-interview="stop">Stop</button>`;
  else if (stuck) stage = `<p class="question quiet">I didn’t get to the next question.</p>${last.error ? `<p class="error">${escape(last.error)}</p>` : ''}<p class="hint">Your answer is saved.</p><button class="primary" data-interview="retry" ${busy ? 'disabled' : ''}>Try again</button>`;
  else stage = `${question.lead ? `<p class="lead">${escape(question.lead)}</p>` : ''}<h1 class="question">${escape(question.text)}</h1>
    ${question.options.length ? `<div class="options">${question.options.map((o, i) => `<button data-option="${i}">${escape(o)}</button>`).join('')}</div>` : ''}
    <form id="answer-form"><textarea id="answer" rows="5" aria-label="Your answer" placeholder="Say it however it comes out.">${escape(draft)}</textarea>
    <div class="answer-actions"><button class="primary" type="submit" ${busy ? 'disabled' : ''}>Answer</button><button type="button" data-interview="options" ${busy ? 'disabled' : ''}>Give me options</button><button type="button" data-interview="skip" ${busy ? 'disabled' : ''}>Skip</button><span class="spacer"></span><button type="button" data-interview="draft" ${busy ? 'disabled' : ''}>Write up what we have</button></div></form>`;
  const waiting = pending.length ? `<section class="waiting"><h2>Ready for your bible</h2><p>Accept what’s right. You can edit it afterwards.</p>${pending.map(({ message, proposal }) => proposalCard(message, proposal, docs, sectionName)).join('')}</section>` : '';
  return `<div class="topics" role="group" aria-label="Topics">${topics}</div><div class="stage">${stage}</div>${waiting}`;
}

export const revisionList = rows => rows.map(r => `<div class="revision"><div class="revision-head"><div><strong>${time(r.created)}</strong><small>${escape(r.reason || 'Saved version')} · ${escape(r.title)}</small></div><button data-view="${r.id}">View</button></div><div data-preview="${r.id}"></div></div>`).join('')
  || '<p>Earlier versions appear here once you’ve edited this document.</p>';
export const revisionPreview = (revision, current) => `<p class="dialog-note">Struck-through text is what you’d lose by restoring. Highlighted text is what you’d get back.</p><div class="revision-text" tabindex="0">${diff(current.body, revision.body)}</div><button class="primary" data-restore="${revision.id}">Restore this version</button>`;

export const trashList = (docs, sectionName) => docs.map(d => `<div class="revision"><div class="revision-head"><div><strong>${escape(d.title || 'Untitled')}</strong><small>${escape(sectionName(d.section))} · ${countWords(d.body)} words · deleted ${time(d.deleted)}</small></div><button data-untrash="${d.id}">Put back</button><button data-purge="${d.id}">Delete forever</button></div></div>`).join('')
  || '<p>The trash is empty.</p>';
