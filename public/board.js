import { escape } from './render.js';
import { LANES, ROLES, episodeCode, orderEpisodes, threadTimeline, visibleBeats } from './story.js';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function boardHtml({ docs, story, season, adding, highlighted }) {
  const episodes = orderEpisodes(docs), here = episodes.filter(e => e.season === season);
  const beats = visibleBeats(story.beats, episodes);
  const characters = docs.filter(d => d.section === 'characters'), shown = characters.filter(c => c.on_board), hidden = characters.filter(c => !c.on_board);
  const lanes = [...Object.entries(LANES).map(([id, name]) => ({ id, name })), ...shown.map(c => ({ id: c.id, name: c.title || 'Untitled', character: true }))];
  // Beats must never disappear just because their character was deleted.
  const known = new Set([...Object.keys(LANES), ...characters.map(c => c.id)]);
  for (const id of new Set(beats.map(b => b.lane).filter(lane => !known.has(lane)))) lanes.push({ id, name: 'Deleted character', orphan: true });
  const seasons = Math.max(season, 1, ...episodes.map(e => e.season));
  const threadName = id => story.threads.find(t => t.id === id)?.title;

  const card = beat => {
    const links = beat.threads.filter(t => threadName(t.thread));
    const dim = highlighted && !links.some(t => t.thread === highlighted);
    return `<div class="beat ${dim ? 'dim' : ''}" draggable="true" data-beat="${beat.id}"><button data-edit-beat="${beat.id}">${escape(beat.title)}</button>${beat.note ? `<p>${escape(beat.note)}</p>` : ''}${links.map(t => `<span class="link ${t.role}">${ROLES[t.role]}: ${escape(threadName(t.thread))}</span>`).join('')}</div>`;
  };
  const cell = (episode, lane) => {
    const inside = beats.filter(b => b.episode_id === (episode?.id || null) && b.lane === lane.id);
    const place = `data-episode-id="${episode?.id || ''}" data-lane="${escape(lane.id)}"`;
    const open = adding && adding.lane === lane.id && adding.episode === (episode?.id || '');
    const where = `${lane.name}, ${episode ? episode.title : 'not placed yet'}`;
    const add = lane.orphan ? '' : open
      ? `<form class="quick-beat"><input id="quick-beat" maxlength="200" aria-label="New beat in ${escape(where)}" placeholder="What happens?"></form>`
      : `<button class="add-beat" data-add-beat ${place} aria-label="Add a beat to ${escape(where)}">+</button>`;
    return `<td data-cell ${place}>${inside.map(card).join('')}${add}</td>`;
  };
  const columns = [...here, null];
  const head = columns.map(e => e
    ? `<th scope="col" draggable="true" data-episode="${e.id}"><small>${episodeCode(e, episodes)}</small><button class="episode-name" data-open-doc="${e.id}">${escape(e.title || 'Untitled')}</button><button class="more" data-place-episode="${e.id}" aria-label="Move ${escape(e.title)}">Move</button></th>`
    : '<th scope="col" class="unplaced"><small>Any season</small><span class="episode-name">Not placed yet</span></th>').join('');
  const rows = lanes.map(lane => `<tr class="${lane.character ? 'character' : ''}"><th scope="row">${lane.character ? `<button data-open-doc="${lane.id}">${escape(lane.name)}</button><button class="more" data-hide-lane="${lane.id}" aria-label="Hide ${escape(lane.name)}’s lane">Hide</button>` : escape(lane.name)}</th>${columns.map(e => cell(e, lane)).join('')}</tr>`).join('');

  const threads = story.threads.map(thread => {
    const { steps, state, label } = threadTimeline(thread, story.beats, episodes);
    const path = steps.map(s => `<button class="link ${s.role}" data-edit-beat="${s.beat.id}">${ROLES[s.role]}: ${s.at === Infinity ? 'not placed' : escape(`${episodeCode(episodes[s.at], episodes)} ${episodes[s.at].title}`)}</button>`).join('');
    return `<li class="${highlighted === thread.id ? 'active' : ''}"><div><strong>${escape(thread.title)}</strong><span class="thread-state ${state}">${label}</span></div>${thread.note ? `<p>${escape(thread.note)}</p>` : ''}<div class="path">${path}</div><div class="row-actions"><button data-highlight="${thread.id}" aria-pressed="${highlighted === thread.id}">${highlighted === thread.id ? 'Show all beats' : 'Show on board'}</button><button data-edit-thread="${thread.id}">Edit</button></div></li>`;
  }).join('');

  return `<div class="view-head"><h1>Arc board</h1><div class="view-actions"><button data-new-episode class="primary">+ Episode</button></div></div>
    <div class="topics" role="group" aria-label="Season">${Array.from({ length: seasons }, (_, i) => `<button data-season="${i + 1}" class="${season === i + 1 ? 'active' : ''}" aria-pressed="${season === i + 1}">Season ${i + 1}</button>`).join('')}<button data-season="${seasons + 1}">+ Season</button></div>
    <div class="board-scroll" tabindex="0" role="region" aria-label="Season ${season} board"><table class="board"><thead><tr><td></td>${head}</tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">${here.length ? 'Drag beats between lanes and episodes, or drag an episode’s heading to reorder it.' : `Season ${season} has no episodes yet. Add one, or collect beats under “Not placed yet”.`}${characters.length ? '' : ' Each character you create gets a lane here.'}</p>
    ${hidden.length ? `<p class="hint">Hidden lanes: ${hidden.map(c => `<button data-show-lane="${c.id}">Show ${escape(c.title)}${beats.some(b => b.lane === c.id) ? ` (${plural(beats.filter(b => b.lane === c.id).length, 'beat')})` : ''}</button>`).join(' ')}</p>` : ''}
    <section class="threads"><div class="view-head"><h2>Setups and payoffs</h2><button data-edit-thread="">+ Thread</button></div>${threads ? `<ul>${threads}</ul>` : '<p class="hint">Follow a running joke, secret or promise from its setup to its payoff. Open a beat to connect it to a thread.</p>'}</section>`;
}

const option = (value, label, selected) => `<option value="${escape(value)}" ${selected ? 'selected' : ''}>${escape(label)}</option>`;
export const episodeOptions = (docs, selected, none) => { const episodes = orderEpisodes(docs); return option('', none, !selected) + episodes.map(e => option(e.id, `${episodeCode(e, episodes)} · ${e.title}`, e.id === selected)).join(''); };

function threadRow({ thread, role } = {}, story) {
  return `<div class="thread-row"><input name="thread" list="thread-names" aria-label="Thread" placeholder="Name a thread, or pick one" value="${escape(story.threads.find(t => t.id === thread)?.title || '')}"><select name="role" aria-label="What this beat does for the thread">${Object.entries(ROLES).map(([id, name]) => option(id, name, id === role)).join('')}</select></div>`;
}
function beatForm(beat, { docs, story }) {
  const links = beat.threads.filter(t => story.threads.some(x => x.id === t.thread));
  const lanes = [...Object.entries(LANES), ...docs.filter(d => d.section === 'characters').map(d => [d.id, `${d.title}’s arc`])];
  if (!lanes.some(([id]) => id === beat.lane)) lanes.push([beat.lane, 'Deleted character']);
  return `<label>What happens<input name="title" required maxlength="200" value="${escape(beat.title)}"></label>
    <label>Notes<textarea name="note" rows="5">${escape(beat.note)}</textarea></label>
    <div class="pair"><label>Episode<select name="episode_id">${episodeOptions(docs, beat.episode_id, 'Not placed yet')}</select></label><label>Lane<select name="lane">${lanes.map(([id, name]) => option(id, name, id === beat.lane)).join('')}</select></label></div>
    <fieldset><legend>Setups and payoffs</legend>${links.map(l => threadRow(l, story)).join('')}${threadRow(undefined, story)}<datalist id="thread-names">${story.threads.map(t => `<option value="${escape(t.title)}">`).join('')}</datalist></fieldset>`;
}

// `room` is the app: its documents, story, saving and dialogs.
export function createBoard(room, root) {
  let season = 1, adding = null, highlighted = null, dragging = null;

  function render() {
    const focused = document.activeElement?.id === 'quick-beat', scroll = root.querySelector('.board-scroll');
    const { scrollLeft = 0, scrollTop = 0 } = scroll || {};
    const text = root.querySelector('#quick-beat')?.value || '';
    if (highlighted && !room.story.threads.some(t => t.id === highlighted)) highlighted = null;
    root.innerHTML = boardHtml({ docs: room.docs, story: room.story, season, adding, highlighted });
    Object.assign(root.querySelector('.board-scroll'), { scrollLeft, scrollTop });
    const quick = root.querySelector('#quick-beat');
    if (quick) { quick.value = text; if (focused) quick.focus(); }
  }

  function editBeat(id) {
    const beat = room.story.beats.find(b => b.id === id);
    if (!beat) return;
    room.sheet({
      title: 'Beat', body: beatForm(beat, room),
      remove: () => room.change('/api/beats/' + id, 'DELETE'),
      save: form => {
        const names = form.getAll('thread'), roles = form.getAll('role');
        return room.change('/api/beats/' + id, 'PUT', {
          title: form.get('title'), note: form.get('note'), episode_id: form.get('episode_id') || null, lane: form.get('lane'),
          threads: names.map((title, i) => ({ title, role: roles[i] })),
        });
      },
    });
  }
  function editThread(id) {
    const thread = room.story.threads.find(t => t.id === id);
    room.sheet({
      title: thread ? 'Thread' : 'New thread',
      body: `<label>What needs paying off<input name="title" required maxlength="200" value="${escape(thread?.title || '')}"></label><label>Notes<textarea name="note" rows="4">${escape(thread?.note || '')}</textarea></label><label class="check"><input type="checkbox" name="open_ended" ${thread?.open_ended ? 'checked' : ''}>Leave this open on purpose</label>`,
      remove: thread && (() => room.change('/api/threads/' + id, 'DELETE')),
      save: form => room.change('/api/threads' + (thread ? '/' + id : ''), thread ? 'PUT' : 'POST', { title: form.get('title'), note: form.get('note'), open_ended: form.has('open_ended') }),
    });
  }
  async function placeEpisode(id, to) {
    room.placed(await room.api(`/api/documents/${id}/place`, { method: 'PUT', body: to }));
    season = to.season;
    room.render();
  }
  function moveEpisode(id) {
    const episodes = orderEpisodes(room.docs), episode = episodes.find(e => e.id === id);
    room.sheet({
      title: `Move “${episode.title}”`,
      body: `<div class="pair"><label>Season<input name="season" type="number" min="1" max="99" required value="${episode.season}"></label><label>Episode number<input name="number" type="number" min="1" max="999" required value="${episodes.filter(e => e.season === episode.season).indexOf(episode) + 1}"></label></div>`,
      save: form => placeEpisode(id, { season: Number(form.get('season')), index: Number(form.get('number')) - 1 }),
    });
  }

  root.onclick = room.guard(async event => {
    const button = event.target.closest('button'), data = button?.dataset;
    if (!data) return;
    if (data.season) { season = Number(data.season); adding = null; render(); root.querySelector(`[data-season="${season}"]`)?.focus(); }
    else if ('addBeat' in data) { adding = { episode: data.episodeId, lane: data.lane }; render(); root.querySelector('#quick-beat').focus(); }
    else if (data.editBeat) editBeat(data.editBeat);
    else if ('editThread' in data) editThread(data.editThread);
    else if (data.highlight) { highlighted = highlighted === data.highlight ? null : data.highlight; render(); root.querySelector(`[data-highlight="${data.highlight}"]`)?.focus(); }
    else if (data.placeEpisode) moveEpisode(data.placeEpisode);
    else if (data.openDoc) await room.openDocument(data.openDoc);
    else if (data.hideLane || data.showLane) await room.setLane(data.hideLane || data.showLane, Boolean(data.showLane));
    else if ('newEpisode' in data) room.sheet({
      title: `New episode in season ${season}`,
      body: '<label>Title<input name="title" required maxlength="200"></label>',
      save: async form => {
        const doc = await room.createDocument('episodes', { title: form.get('title'), season });
        await placeEpisode(doc.id, { season, index: 999 });
      },
    });
  });
  root.onsubmit = room.guard(async event => {
    event.preventDefault();
    const input = event.target.querySelector('#quick-beat'), title = input.value.trim();
    if (!title) return;
    input.value = '';
    try { await room.change('/api/beats', 'POST', { title, episode_id: adding.episode || null, lane: adding.lane }); }
    catch (error) { const box = root.querySelector('#quick-beat'); if (box) box.value = title; throw error; }
  });
  root.onkeydown = event => {
    if (event.key !== 'Escape' || event.target.id !== 'quick-beat') return;
    const { episode, lane } = adding;
    adding = null;
    render();
    root.querySelector(`[data-add-beat][data-episode-id="${episode}"][data-lane="${lane}"]`)?.focus();
  };
  // Leaving an empty quick-add box closes it.
  root.addEventListener('focusout', event => {
    if (event.target.id === 'quick-beat' && !event.target.value.trim()) setTimeout(() => { if (adding && document.activeElement?.id !== 'quick-beat' && !root.querySelector('#quick-beat')?.value) { adding = null; if (!dragging) render(); } }, 150);
  });

  const clearMarks = () => { for (const el of root.querySelectorAll('.drop-before,.drop-after,.drop-in')) el.classList.remove('drop-before', 'drop-after', 'drop-in'); };
  // Finds where a drag would land: a cell and the beat to go before, or an episode slot.
  function target(event) {
    if (dragging?.beat) {
      const cell = event.target.closest?.('[data-cell]');
      if (!cell) return null;
      const before = [...cell.querySelectorAll('.beat')].filter(el => el.dataset.beat !== dragging.beat).find(el => { const box = el.getBoundingClientRect(); return event.clientY < box.top + box.height / 2; });
      return { cell, before };
    }
    const head = dragging?.episode && event.target.closest?.('th[data-episode]');
    if (!head) return null;
    const box = head.getBoundingClientRect();
    return { head, after: event.clientX > box.left + box.width / 2 };
  }
  root.addEventListener('dragstart', event => {
    const beat = event.target.closest?.('.beat'), head = event.target.closest?.('th[data-episode]');
    if (!beat && !head) return;
    dragging = beat ? { beat: beat.dataset.beat } : { episode: head.dataset.episode };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', (beat || head).innerText);
    (beat || head).classList.add('dragging');
  });
  root.addEventListener('dragover', event => {
    const to = target(event);
    clearMarks();
    if (!to) return;
    event.preventDefault();
    if (to.cell) (to.before || to.cell).classList.add(to.before ? 'drop-before' : 'drop-in');
    else to.head.classList.add(to.after ? 'drop-after' : 'drop-before');
  });
  root.addEventListener('drop', room.guard(async event => {
    const to = target(event), moved = dragging;
    dragging = null; // The dragged element is about to be redrawn, so dragend may never arrive.
    if (!to) return;
    event.preventDefault();
    clearMarks();
    if (to.cell) return room.change(`/api/beats/${moved.beat}/move`, 'POST', { episode_id: to.cell.dataset.episodeId || null, lane: to.cell.dataset.lane, before: to.before?.dataset.beat });
    const others = orderEpisodes(room.docs).filter(e => e.season === season && e.id !== moved.episode);
    const at = others.findIndex(e => e.id === to.head.dataset.episode);
    if (at >= 0) await placeEpisode(moved.episode, { season, index: at + (to.after ? 1 : 0) });
  }));
  root.addEventListener('dragend', () => { dragging = null; clearMarks(); root.querySelector('.dragging')?.classList.remove('dragging'); });

  return { render, showSeason: value => { season = value; } };
}

// The board's plan for one episode, shown beside its script.
export function episodeBeatsHtml(doc, { docs, story }) {
  const beats = story.beats.filter(b => b.episode_id === doc.id);
  if (!beats.length) return '';
  const names = { ...LANES, ...Object.fromEntries(docs.filter(d => d.section === 'characters').map(d => [d.id, d.title])) };
  const lanes = [...new Set([...Object.keys(names), ...beats.map(b => b.lane)])].filter(lane => beats.some(b => b.lane === lane));
  return `<details class="episode-beats"><summary>${plural(beats.length, 'beat')} on the arc board</summary>${lanes.map(lane => `<h3>${escape(names[lane] || 'Deleted character')}</h3><ul>${beats.filter(b => b.lane === lane).map(b => `<li>${escape(b.title)}${b.note ? `<p>${escape(b.note)}</p>` : ''}</li>`).join('')}</ul>`).join('')}<button id="show-board">Open the board</button></details>`;
}
