import { escape } from './render.js';
import { episodeOptions } from './board.js';
import { locate } from './shared.js';
import { factTimeline, holdsAt, orderEpisodes } from './story.js';

export function span({ from, until, state }, episodes) {
  const starts = from >= 0 ? episodes[from].title : null, ends = Number.isFinite(until) && until >= 0 ? episodes[until].title : null;
  if (state === 'dropped') return 'No longer true at any point';
  if (starts && ends) return `From ${starts}, changes in ${ends}`;
  if (ends) return `Changes in ${ends}`;
  return starts ? `From ${starts}` : '';
}

export function canonHtml({ docs, story, filter }) {
  const episodes = orderEpisodes(docs), timeline = factTimeline(story.facts, episodes);
  const title = id => docs.find(d => d.id === id)?.title;
  const search = filter.search.toLowerCase();
  const matches = ({ fact }) => (!filter.about || (filter.about === 'none' ? !fact.about.some(title) : fact.about.includes(filter.about)))
    && [fact.text, ...fact.about.map(id => title(id) || '')].some(text => text.toLowerCase().includes(search));
  const all = [...timeline.values()], shown = all.filter(matches);
  const point = filter.at ? episodes.findIndex(e => e.id === filter.at) : -1;
  const approved = shown.filter(f => point >= 0 ? holdsAt(f, point) : f.state === 'current');
  const drafts = shown.filter(f => f.state === 'draft');

  const row = entry => {
    const { fact } = entry, source = docs.find(d => d.id === fact.source_id);
    const moved = source && fact.quote && locate(source.body, fact.quote).error === 'missing';
    const about = fact.about.filter(title).map(id => `<button class="chip" data-open-doc="${id}">${escape(title(id))}</button>`).join('');
    const earlier = [];
    for (let at = timeline.get(fact.replaces), seen = new Set(); at && !seen.has(at.fact.id); at = timeline.get(at.fact.replaces)) { seen.add(at.fact.id); earlier.push(at); }
    const replacing = fact.status === 'draft' && earlier.length ? `<p class="fact-note">Would replace: ${escape(earlier[0].fact.text)}</p>` : '';
    const later = entry.replacedBy && entry.state === 'past' ? `<p class="fact-note">Then: ${escape(entry.replacedBy.text)}</p>` : '';
    const before = fact.status === 'approved' && earlier.length ? `<details class="fact-note"><summary>Changed ${earlier.length === 1 ? 'once' : `${earlier.length} times`}</summary>${earlier.map(e => `<p>${escape(e.fact.text)} <small>${escape(span(e, episodes))}</small> <button data-edit-fact="${e.fact.id}">Edit</button></p>`).join('')}</details>` : '';
    return `<li class="fact" data-fact="${fact.id}" tabindex="-1"><p class="fact-text">${escape(fact.text)}</p>
      <div class="fact-meta">${about}${span(entry, episodes) ? `<span>${escape(span(entry, episodes))}</span>` : ''}${source ? `<button class="source ${moved ? 'moved' : ''}" data-source="${fact.id}">${moved ? `Source passage changed in ${escape(source.title)}` : `Source: ${escape(source.title)}`}</button>` : ''}<span class="fact-actions">${fact.status === 'draft' ? `<button class="primary" data-approve="${fact.id}">Approve</button>` : `<button data-replace="${fact.id}">Change later…</button>`}<button data-edit-fact="${fact.id}">Edit</button></span></div>${replacing}${later}${before}</li>`;
  };
  // A fact about several people is listed once, under the first of them.
  const groups = new Map();
  for (const entry of approved) { const key = entry.fact.about.find(title) || ''; groups.set(key, [...(groups.get(key) || []), entry]); }
  const ordered = [...docs.filter(d => groups.has(d.id)).map(d => [d.title, groups.get(d.id)]), ...(groups.has('') ? [['The show', groups.get('')]] : [])];
  const subjects = docs.filter(d => story.facts.some(f => f.about.includes(d.id)));

  const list = ordered.map(([name, entries]) => `<section class="fact-group"><h2>${escape(name)}</h2><ul>${entries.map(row).join('')}</ul></section>`).join('');
  const empty = all.length ? '<p class="hint">No facts match.</p>' : '<p class="hint">Canon is what you’ve decided is true: one fact at a time, each with where it came from. Add one here, select a passage in any document and choose “Add fact”, or ask your writing partner to find them.</p>';
  return `<div class="view-head"><h1>Canon bible</h1><div class="view-actions"><button data-new-fact class="primary">+ Fact</button></div></div>
    <div class="topics" role="group" aria-label="Canon"><button class="active" aria-pressed="true">Facts</button><button data-tab="documents" aria-pressed="false">Documents</button></div>
    ${all.length ? `<div class="filters"><label>Find<input id="fact-search" value="${escape(filter.search)}"></label><label>About<select id="fact-about"><option value="">Anyone or anything</option>${subjects.map(d => `<option value="${d.id}" ${filter.about === d.id ? 'selected' : ''}>${escape(d.title)}</option>`).join('')}<option value="none" ${filter.about === 'none' ? 'selected' : ''}>The show</option></select></label><label>What’s true in<select id="fact-at">${episodeOptions(docs, filter.at, 'The series so far')}</select></label></div>` : ''}
    ${drafts.length ? `<section class="fact-group drafts"><h2>Waiting for your approval</h2><ul>${drafts.map(row).join('')}</ul></section>` : ''}
    ${list || (drafts.length ? '' : empty)}`;
}

export function createCanon(room, root) {
  const filter = { search: '', about: '', at: '' };

  function render() {
    const active = root.contains(document.activeElement) ? document.activeElement : null, { id, selectionStart } = active || {};
    for (const key of ['about', 'at']) if (filter[key] && filter[key] !== 'none' && !room.docs.some(d => d.id === filter[key])) filter[key] = '';
    root.innerHTML = canonHtml({ docs: room.docs, story: room.story, filter });
    if (id) { const again = root.querySelector('#' + id); again?.focus(); if (id === 'fact-search') again?.setSelectionRange(selectionStart, selectionStart); }
  }

  // Used for new facts, edits, and facts that change partway through the series.
  function edit(fact, { replacing } = {}) {
    const existing = fact.id && !replacing;
    const choices = room.docs.filter(d => ['characters', 'world'].includes(d.section) || fact.about?.includes(d.id));
    room.sheet({
      title: replacing ? 'Change this fact' : existing ? 'Fact' : 'New fact',
      body: `${replacing ? `<p class="dialog-note">Now: ${escape(fact.text)}</p>` : ''}
        <label>${replacing ? 'What becomes true instead' : 'What’s true'}<textarea name="text" rows="3" required maxlength="2000">${escape(replacing ? '' : fact.text || '')}</textarea></label>
        ${fact.quote && !replacing ? `<p class="dialog-note">From “${escape(room.docs.find(d => d.id === fact.source_id)?.title || 'a deleted document')}”: <q>${escape(fact.quote.length > 300 ? fact.quote.slice(0, 300) + '…' : fact.quote)}</q></p>` : ''}
        <label>${replacing ? 'Changes in' : 'Becomes true in'}<select name="episode_id">${episodeOptions(room.docs, replacing ? '' : fact.episode_id, replacing ? 'Every episode (the old fact was never true)' : 'Always true')}</select></label>
        ${choices.length ? `<fieldset><legend>About</legend><div class="checks">${choices.map(d => `<label class="check"><input type="checkbox" name="about" value="${d.id}" ${fact.about?.includes(d.id) ? 'checked' : ''}>${escape(d.title)}</label>`).join('')}</div></fieldset>` : ''}`,
      actions: [['approved', 'Save as canon'], ['draft', 'Save as draft']],
      remove: existing && (() => room.change('/api/facts/' + fact.id, 'DELETE')),
      save: (form, status) => {
        const body = { text: form.get('text'), episode_id: form.get('episode_id') || null, about: form.getAll('about'), status };
        if (existing) return room.change('/api/facts/' + fact.id, 'PUT', body);
        return room.change('/api/facts', 'POST', { ...body, ...(replacing ? { replaces: fact.id } : { source_id: fact.source_id, quote: fact.quote || '' }) });
      },
    });
  }
  const find = id => room.story.facts.find(f => f.id === id);

  root.onclick = room.guard(async event => {
    const data = event.target.closest('button')?.dataset;
    if (!data) return;
    if (data.tab) await room.showCanon('documents');
    else if ('newFact' in data) edit({ about: filter.about && filter.about !== 'none' ? [filter.about] : [] });
    else if (data.editFact) edit(find(data.editFact));
    else if (data.replace) edit(find(data.replace), { replacing: true });
    else if (data.approve) await room.change('/api/facts/' + data.approve, 'PUT', { status: 'approved' });
    else if (data.openDoc) await room.openDocument(data.openDoc);
    else if (data.source) { const fact = find(data.source); await room.openDocument(fact.source_id, fact.quote); }
  });
  root.oninput = event => {
    const key = { 'fact-search': 'search', 'fact-about': 'about', 'fact-at': 'at' }[event.target.id];
    if (key) { filter[key] = event.target.value; render(); }
  };

  return {
    render, edit,
    reveal: id => {
      Object.assign(filter, { search: '', about: '', at: '' });
      render();
      const el = root.querySelector(`[data-fact="${id}"]`) || root.querySelector(`[data-edit-fact="${id}"]`)?.closest('.fact');
      el?.querySelector('details')?.setAttribute('open', '');
      el?.scrollIntoView({ block: 'center' });
      el?.focus();
    },
  };
}
