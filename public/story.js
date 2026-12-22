// How facts and the arc board work. Used by both the browser and the server.

export const LANES = { A: 'A story', B: 'B story', C: 'C story', runner: 'Runner' };
export const ROLES = { setup: 'Setup', escalation: 'Builds', payoff: 'Payoff' };

export const orderEpisodes = docs => docs.filter(d => d.section === 'episodes').sort((a, b) => a.season - b.season || a.position - b.position);
export function episodeCode(episode, episodes) {
  return `S${episode.season} E${episodes.filter(e => e.season === episode.season).indexOf(episode) + 1}`;
}

// Works out when each fact is true. A fact holds from its episode (or always) until an
// approved replacement takes over. A replacement that starts no later than the original
// means the original was never true.
//   draft: not approved   current: true at the end of the series so far
//   past: true earlier, replaced later   dropped: replaced outright
export function factTimeline(facts, episodes) {
  const place = new Map(episodes.map((e, i) => [e.id, i]));
  const from = fact => place.get(fact.episode_id) ?? -1;
  const replacement = new Map();
  for (const f of facts) if (f.status === 'approved' && f.replaces && !replacement.has(f.replaces)) replacement.set(f.replaces, f);
  const ends = (fact, visited = new Set()) => {
    const next = replacement.get(fact.id);
    if (!next || visited.has(fact.id)) return Infinity;
    visited.add(fact.id);
    // If the replacement was itself dropped, whatever replaced it takes over instead.
    const nextEnds = ends(next, visited);
    return nextEnds <= from(next) ? nextEnds : from(next);
  };
  return new Map(facts.map(fact => {
    const until = fact.status === 'approved' ? ends(fact) : Infinity;
    const state = fact.status !== 'approved' ? 'draft' : until === Infinity ? 'current' : until <= from(fact) ? 'dropped' : 'past';
    return [fact.id, { fact, from: from(fact), until, state, replacedBy: fact.status === 'approved' ? replacement.get(fact.id) || null : null }];
  }));
}
export const holdsAt = ({ state, from, until }, episodeIndex) => state !== 'draft' && from <= episodeIndex && episodeIndex < until;

// Beats belonging to a trashed episode wait with it, out of sight.
export function visibleBeats(beats, episodes) {
  const ids = new Set(episodes.map(e => e.id));
  return beats.filter(b => !b.episode_id || ids.has(b.episode_id));
}

export function threadTimeline(thread, beats, episodes) {
  const place = new Map(episodes.map((e, i) => [e.id, i]));
  const order = Object.keys(ROLES);
  const steps = visibleBeats(beats, episodes)
    .flatMap(beat => beat.threads.filter(t => t.thread === thread.id).map(({ role }) => ({ beat, role, at: place.get(beat.episode_id) ?? Infinity })))
    .sort((a, b) => (a.at === b.at ? order.indexOf(a.role) - order.indexOf(b.role) : a.at < b.at ? -1 : 1));
  const first = role => Math.min(...steps.filter(s => s.role === role && s.at !== Infinity).map(s => s.at));
  const has = role => steps.some(s => s.role === role);
  let state, label;
  if (!steps.length) [state, label] = ['open', 'Not on the board yet'];
  else if (!has('setup')) [state, label] = ['problem', 'Never set up'];
  else if (first('payoff') < first('setup')) [state, label] = ['problem', 'Pays off before it’s set up'];
  else if (first('escalation') < first('setup')) [state, label] = ['problem', 'Builds before it’s set up'];
  else if (has('payoff')) [state, label] = ['done', 'Paid off'];
  else if (thread.open_ended) [state, label] = ['done', 'Left open on purpose'];
  else [state, label] = ['open', 'No payoff yet'];
  return { steps, state, label };
}
