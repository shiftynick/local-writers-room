// Rules used by both the browser and the server, so they cannot drift apart.

export const SECTIONS = ['series', 'characters', 'world', 'canon', 'episodes', 'ideas'];
export const TOPICS = {
  premise: 'Premise',
  engine: 'Comic engine',
  characters: 'Characters',
  world: 'World',
  season: 'Season shape',
  pilot: 'Pilot',
};
export const CONTEXT_LIMIT = 400000; // characters, roughly 65,000 words

export function contextSize(docs, story) {
  const length = list => list.reduce((sum, text) => sum + (text?.length || 0), 0);
  return length(docs.map(d => d.body)) + length(story.facts.map(f => f.text)) + length(story.beats.flatMap(b => [b.title, b.note]));
}

// Everything except loose ideas is shared with the AI until the writer says otherwise.
export function inContext(doc) {
  if (doc.in_context !== null && doc.in_context !== undefined) return Boolean(doc.in_context);
  return doc.status === 'canon' || doc.section !== 'ideas';
}

const TAGS = 'edit|rewrite|new-document|fact|beat|conflict|question';
const BLOCK = new RegExp(`<(${TAGS})\\b((?:"[^"]*"|[^>"])*)>([\\s\\S]*?)</\\1>`, 'g');
const OPEN = new RegExp(`<(?:${TAGS})\\b`);

const decode = text => text.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const attributes = source => Object.fromEntries([...source.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], decode(m[2])]));
const inner = (source, tag) => source.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1].trim();

function block(tag, attrs, content) {
  if (tag === 'question') {
    const options = [...content.matchAll(/<option>([\s\S]*?)<\/option>/g)].map(m => m[1].trim()).filter(Boolean);
    const text = content.replace(/<option>[\s\S]*?<\/option>/g, '').trim();
    return text ? { type: 'question', topic: TOPICS[attrs.topic] ? attrs.topic : null, text, options } : null;
  }
  if (tag === 'edit') {
    const replace = inner(content, 'replace');
    if (replace === undefined) return null;
    return { type: 'edit', doc: attrs.doc || null, find: inner(content, 'find') || '', replace };
  }
  if (tag === 'fact' || tag === 'conflict') {
    const text = content.replace(/<(quote|against)>[\s\S]*?<\/\1>/g, '').trim(), quote = inner(content, 'quote') || '';
    if (!text) return null;
    return tag === 'fact'
      ? { type: 'fact', text, quote, about: (attrs.about || '').split(',').map(s => s.trim()).filter(Boolean), episode: attrs.episode || null, source: attrs.source || null, replaces: attrs.replaces || null }
      : { type: 'conflict', text, quote, doc: attrs.doc || null, fact: attrs.fact || null, against: attrs.against || null, againstQuote: inner(content, 'against') || '' };
  }
  if (tag === 'beat') {
    if (!attrs.title) return null;
    return { type: 'beat', title: attrs.title.slice(0, 200), note: content.trim(), episode: attrs.episode || null, lane: attrs.lane || 'A', thread: attrs.thread || null, role: ['setup', 'escalation', 'payoff'].includes(attrs.role) ? attrs.role : 'setup' };
  }
  if (!content.trim()) return null;
  if (tag === 'rewrite') return { type: 'rewrite', doc: attrs.doc || null, body: content.trim() };
  return SECTIONS.includes(attrs.section)
    ? { type: 'new-document', section: attrs.section, title: (attrs.title || 'Untitled').slice(0, 200), body: content.trim(), ...(/^[1-9]\d?$/.test(attrs.season) && { season: Number(attrs.season) }) }
    : null;
}

// Splits a reply into plain text and structured parts. Proposals are numbered in
// order of appearance; that number identifies them when the writer decides.
export function parseReply(source, { streaming = false } = {}) {
  // Models sometimes close a conflict block just before its last element.
  source = source.replace(/<\/conflict>\s*(<against>[\s\S]*?<\/against>)/g, '$1</conflict>');
  const parts = [];
  const addText = text => {
    const clean = text.replace(/^\s*```(?:xml|html)?\s*$/gm, '').trim();
    if (clean) parts.push({ type: 'text', text: clean });
  };
  let last = 0, proposals = 0, pending = false;
  for (const match of source.matchAll(BLOCK)) {
    addText(source.slice(last, match.index));
    const part = block(match[1], attributes(match[2]), match[3]);
    if (!part) addText(match[0]);
    else parts.push(['question', 'conflict'].includes(part.type) ? part : { ...part, index: proposals++ });
    last = match.index + match[0].length;
  }
  let tail = source.slice(last);
  if (streaming) {
    const open = tail.search(OPEN);
    if (open >= 0) { tail = tail.slice(0, open); pending = true; }
    else tail = tail.replace(/<[a-z-]*$/, '');
  }
  addText(tail);
  return { parts, pending };
}

export const proposalsIn = source => parseReply(source).parts.filter(p => p.index !== undefined);
export const plainText = source => parseReply(source).parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');

// Finds the one passage an edit refers to. Models often straighten curly quotes or
// reflow line breaks, so an exact miss is retried with those differences ignored.
export function locate(body, find) {
  const first = body.indexOf(find);
  if (first >= 0) return body.indexOf(find, first + 1) >= 0 ? { error: 'ambiguous' } : { start: first, end: first + find.length };
  const pattern = find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['‘’]/g, "['‘’]").replace(/["“”]/g, '["“”]').replace(/\s+/g, '\\s+');
  const matches = [...body.matchAll(new RegExp(pattern, 'g'))];
  if (matches.length !== 1) return { error: matches.length ? 'ambiguous' : 'missing' };
  return { start: matches[0].index, end: matches[0].index + matches[0][0].length };
}

export function applyEdit(body, { find, replace }) {
  if (!find) return { body: body.trimEnd() ? `${body.trimEnd()}\n\n${replace}` : replace };
  const place = locate(body, find);
  if (place.error === 'ambiguous') return { error: 'That passage appears more than once, so I can’t tell which one to change.' };
  if (place.error) return { error: 'That passage is no longer in the document.' };
  return { body: body.slice(0, place.start) + replace + body.slice(place.end) };
}
