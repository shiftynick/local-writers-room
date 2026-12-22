// Pure functions from data to HTML. Everything that came from a person or a model is escaped.
import { TOPICS, parseReply } from './shared.js';
import { diffWords } from './diff.js';
import { LANES, ROLES } from './story.js';

export const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const countWords = s => s.trim() ? s.trim().split(/\s+/).length : 0;
const time = iso => escape(new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
const diff = (before, after) => diffWords(before, after).map(({ type, text }) => type === 'same' ? escape(text) : `<${type}>${escape(text)}</${type}>`).join('');

// A model may name a document by id or by title.
const refer = (docs, ref) => ref && (docs.find(d => d.id === ref) || docs.find(d => d.title.toLowerCase() === ref.toLowerCase()));

function conflictCard(message, part, { docs, story }) {
  const doc = refer(docs, part.doc) || docs.find(d => d.id === message.thread), fact = story.facts.find(f => f.id === part.fact), against = refer(docs, part.against);
  return `<div class="proposal conflict"><div class="proposal-head"><span>Conflict</span><strong>${escape(doc?.title || 'Across the show')}</strong></div>
    <div class="proposal-body" tabindex="0">${part.quote ? `<q>${escape(part.quote)}</q>` : ''}<p>${escape(part.text)}</p>${fact ? `<p class="versus"><span>Canon</span>${escape(fact.text)}</p>` : part.againstQuote ? `<p class="versus"><span>${escape(against?.title || 'Elsewhere')}</span>${escape(part.againstQuote)}</p>` : ''}</div>
    <div class="proposal-actions">${doc && part.quote ? `<button data-passage="${escape(part.quote)}" data-in="${doc.id}">Show passage</button>` : ''}${fact ? `<button data-show-fact="${fact.id}">Show fact</button>` : ''}${against && part.againstQuote ? `<button data-passage="${escape(part.againstQuote)}" data-in="${against.id}">Show the other passage</button>` : ''}</div></div>`;
}

export function proposalCard(message, proposal, { docs, story, sectionName }, compact = false) {
  const decision = message.meta?.decisions?.[proposal.index];
  const creating = proposal.type === 'new-document', isFact = proposal.type === 'fact', isBeat = proposal.type === 'beat';
  const doc = creating || isFact || isBeat ? null : docs.find(d => d.id === (proposal.doc || message.thread));
  const episode = proposal.episode ? refer(docs, proposal.episode)?.title || proposal.episode : null;
  const laneName = isBeat && (LANES[proposal.lane] || refer(docs, proposal.lane)?.title || proposal.lane);
  const name = creating || isBeat ? proposal.title : isFact ? proposal.about.map(ref => refer(docs, ref)?.title).filter(Boolean).join(', ') || 'The show' : doc?.title || 'a deleted document';
  const heading = isFact ? 'Fact' : isBeat ? `${laneName} beat` : creating ? `New in ${sectionName(proposal.section)}${proposal.section === 'episodes' && proposal.season ? `, season ${proposal.season}` : ''}` : proposal.type === 'rewrite' ? 'Rewrite' : proposal.find ? 'Edit' : 'Add to the end';
  const head = `<div class="proposal-head"><span>${escape(heading)}</span><strong>${escape(name)}</strong></div>`;
  if (decision || compact) return `<div class="proposal ${decision ? 'decided' : ''}">${head}<p class="decision">${decision ? (decision === 'accepted' ? '✓ Accepted' : 'Dismissed') : 'Waiting for your decision'}</p></div>`;
  const replaced = isFact && story.facts.find(f => f.id === proposal.replaces);
  const content = isFact ? `${escape(proposal.text)}${proposal.quote ? `<q>${escape(proposal.quote)}</q>` : ''}${replaced ? `<p class="versus"><span>Replaces</span>${escape(replaced.text)}</p>` : ''}${episode ? `<p class="versus"><span>From</span>${escape(episode)}</p>` : ''}`
    : isBeat ? `${escape(proposal.note)}<p class="versus"><span>In</span>${escape(episode || 'not placed yet')}</p>${proposal.thread ? `<p class="versus"><span>${ROLES[proposal.role]}</span>${escape(proposal.thread)}</p>` : ''}`
    : creating ? escape(proposal.body)
    : proposal.type === 'rewrite' ? diff(doc?.body || '', proposal.body)
    : diff(proposal.find, proposal.replace);
  const button = (label, value, primary) => `<button data-decide="${value}" data-message="${message.id}" data-index="${proposal.index}" ${primary ? 'class="primary"' : ''}>${label}</button>`;
  // Unsaved replies have no id yet, so there is nothing to act on.
  const actions = message.id ? `<div class="proposal-actions">${isFact ? button('Approve', 'canon', true) + button('Save as draft', 'draft') : isBeat ? button('Add to board', 'accept', true) : creating ? button('Add as draft', 'draft', true) + button('Add as canon', 'canon') : button('Accept', 'accept', true)}${button('Dismiss', 'reject')}</div>` : '';
  return `<div class="proposal">${head}<div class="proposal-body" tabindex="0">${content}</div>${actions}</div>`;
}

export function messageHtml(message, { docs, story, sectionName, interview, last, busy }) {
  if (message.role === 'user') {
    const retry = last && !busy ? '<button data-retry>Get a reply</button>' : '';
    return `<div class="message user"><span class="message-label">You</span><div class="message-text">${escape(message.text)}</div>${retry}</div>`;
  }
  const { parts, pending } = parseReply(message.text, { streaming: message.running });
  const body = parts.map(part => part.type === 'text' ? `<div class="message-text">${escape(part.text)}</div>`
    : part.type === 'question' ? `<div class="message-text asked">${escape(part.text)}</div>`
    : part.type === 'conflict' ? conflictCard(message, part, { docs, story })
    : proposalCard(message, part, { docs, story, sectionName }, interview)).join('');
  const waiting = message.running ? `<div class="thinking">${pending ? 'Writing a suggestion…' : message.text ? '' : 'Thinking…'}</div>` : '';
  const others = (message.meta?.seen || []).filter(s => s.id !== message.thread).map(s => s.title);
  const seen = !message.running && !interview && others.length ? `<details class="seen"><summary>Read ${others.length} other document${others.length === 1 ? '' : 's'}</summary>${escape(others.join(', '))}</details>` : '';
  const actions = [];
  // Long lists shouldn't need a click each. Facts and additions are separate decisions.
  const open = message.id && !interview ? parts.filter(p => p.index !== undefined && !message.meta?.decisions?.[p.index]) : [];
  for (const [kind, label] of [['fact', n => `Approve all ${n} facts`], ['add', n => `Add all ${n}`]]) {
    const group = open.filter(p => kind === 'fact' ? p.type === 'fact' : ['beat', 'new-document'].includes(p.type));
    if (group.length > 2) actions.push(`<button data-decide-all="${group.map(p => p.index).join(',')}" data-message="${message.id}" data-as="${kind === 'fact' ? 'canon' : 'draft'}">${label(group.length)}</button>`);
  }
  if (message.error && last && !busy) actions.push('<button data-retry>Try again</button>');
  if (!message.error && !message.running && !interview && parts.some(p => p.type === 'text')) {
    if (last && !busy && !parts.some(p => p.index !== undefined || p.type === 'conflict')) actions.push('<button data-propose>Turn into edits</button>');
    actions.push(`<button data-save-idea="${message.id}">Keep as idea</button>`);
  }
  return `<div class="message assistant"><span class="message-label">${escape(message.label || 'Writing partner')}</span>${body}${waiting}${message.error ? `<div class="error">${escape(message.error)}</div>` : ''}${actions.length ? `<div class="message-actions">${actions.join('')}</div>` : ''}${seen}</div>`;
}

const welcomes = {
  document: ['Make room for<br>the next idea.', 'A sounding board for the world you’re building. Start with a question, a loose thread, or a what-if.', [['Help me find a starting point', 'Ask me three useful questions to develop this document. Don’t invent the premise.'], ['Find the comic engine', 'Identify the strongest recurring sources of comedy in this document. If there isn’t enough information, ask a focused question.'], ['Pressure-test this idea', 'Challenge this document: what is unclear, contradictory, or too easy? Suggest specific questions to resolve it.']]],
  board: ['Plan the season<br>out loud.', 'Your partner can see the whole board. Beats and episodes it suggests appear here for you to add or dismiss.', [['Sketch the season', 'Suggest episodes and the main beats for this season, based on what we have. Ask me first if something essential is missing.'], ['Break the next episode', 'Pick the least developed episode and suggest A, B and C story beats that affect each other.'], ['Check the character arcs', 'Which characters stall or repeat themselves across the season? Suggest beats that would move them.']]],
  canon: ['Settle what’s true.', 'Your partner can find facts in your documents and check them against each other. Nothing becomes canon until you approve it.', [['Find what’s missing', 'Which decisions will I need to make before writing scripts? List the gaps in canon, most important first.'], ['Question a shaky fact', 'Which canon facts will limit the stories we can tell, and why?']]],
};
export const welcomeHtml = view => { const [title, text, ideas] = welcomes[view] || welcomes.document; return `<div class="ai-welcome"><h2>${title}</h2><p>${text}</p>${ideas.map(([label, prompt]) => `<button class="suggestion" data-prompt="${escape(prompt)}">${label} <span>↗</span></button>`).join('')}</div>`; };

// One-click requests that stay within reach once a conversation is under way.
export const quickActions = {
  document: [['Find facts', 'Find the facts in this document worth keeping as canon.'], ['Check continuity', 'Check this document for contradictions with canon and the other documents.', 'Continuity']],
  board: [['Find loose threads', 'Find setups without payoffs, payoffs without setups, and dropped stories on the board. Suggest beats that would fix the most important ones.', 'Story editor']],
  canon: [['Find facts', 'Find the facts across all the documents worth keeping as canon.'], ['Check continuity', 'Check the canon facts, documents and arc board for contradictions with each other.', 'Continuity']],
};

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

export function interviewHtml(messages, { docs, story, sectionName, draft, busy, running }) {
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
  const waiting = pending.length ? `<section class="waiting"><h2>Ready for your bible</h2><p>Accept what’s right. You can edit it afterwards.</p>${pending.map(({ message, proposal }) => proposalCard(message, proposal, { docs, story, sectionName })).join('')}</section>` : '';
  return `<div class="topics" role="group" aria-label="Topics">${topics}</div><div class="stage">${stage}</div>${waiting}`;
}

export const revisionList = rows => rows.map(r => `<div class="revision"><div class="revision-head"><div><strong>${time(r.created)}</strong><small>${escape(r.reason || 'Saved version')} · ${escape(r.title)}</small></div><button data-view="${r.id}">View</button></div><div data-preview="${r.id}"></div></div>`).join('')
  || '<p>Earlier versions appear here once you’ve edited this document.</p>';
export const revisionPreview = (revision, current) => `<p class="dialog-note">Struck-through text is what you’d lose by restoring. Highlighted text is what you’d get back.</p><div class="revision-text" tabindex="0">${diff(current.body, revision.body)}</div><button class="primary" data-restore="${revision.id}">Restore this version</button>`;

const trashKinds = { facts: ['Fact', f => f.text], beats: ['Beat', b => b.title], threads: ['Thread', t => t.title] };
export function trashList(trash, sectionName) {
  const row = (name, detail, deleted, ref) => ({ deleted, html: `<div class="revision"><div class="revision-head"><div><strong>${escape(name)}</strong><small>${escape(detail)} · deleted ${time(deleted)}</small></div><button data-untrash="${ref}">Put back</button><button data-purge="${ref}">Delete forever</button></div></div>` });
  return [
    ...trash.documents.map(d => row(d.title || 'Untitled', `${sectionName(d.section)} · ${countWords(d.body)} words`, d.deleted, d.id)),
    ...Object.entries(trashKinds).flatMap(([table, [kind, name]]) => trash[table].map(item => row(name(item), kind, item.deleted, `${table}/${item.id}`))),
  ].sort((a, b) => (a.deleted < b.deleted ? 1 : -1)).map(r => r.html).join('') || '<p>The trash is empty.</p>';
}
