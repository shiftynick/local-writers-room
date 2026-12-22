import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../server/store.js';
import { chatPrompt } from '../server/prompts.js';
import { parseReply } from '../public/shared.js';
import { factTimeline, holdsAt, orderEpisodes, threadTimeline } from '../public/story.js';
import { boardHtml } from '../public/board.js';
import { canonHtml } from '../public/canon.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'writers-room-story-')), store = openStore(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const pilot = store.documents().find(d => d.section === 'episodes');
  const [two, three] = ['Two', 'Three'].map(title => store.create({ section: 'episodes', title }));
  const dee = store.create({ section: 'characters', title: 'Dee', body: 'Dee is an ex-cop.' });
  return { store, pilot, two, three, dee };
}
const titles = store => orderEpisodes(store.documents()).map(d => `${d.season}:${d.title}`);
const say = (store, thread, text) => store.addMessage({ thread, role: 'assistant', text }).id;

test('facts hold from their episode until something replaces them', () => {
  const episodes = [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }], fact = (id, extra) => ({ id, status: 'approved', episode_id: null, replaces: null, ...extra });
  const states = facts => { const line = factTimeline(facts, episodes); return facts.map(f => [line.get(f.id).state, episodes.map((_, i) => Number(holdsAt(line.get(f.id), i))).join('')]); };
  assert.deepEqual(states([fact('a'), fact('b', { replaces: 'a', episode_id: 'e2' })]), [['past', '100'], ['current', '011']]);
  assert.deepEqual(states([fact('a'), fact('b', { replaces: 'a' })]), [['dropped', '000'], ['current', '111']]);
  assert.deepEqual(states([fact('a'), fact('b', { replaces: 'a', episode_id: 'e2', status: 'draft' })]), [['current', '111'], ['draft', '000']]);
  // b was itself dropped in favour of c, so a runs until c, leaving no gap.
  assert.deepEqual(states([fact('a'), fact('b', { replaces: 'a', episode_id: 'e2' }), fact('c', { replaces: 'b', episode_id: 'e2' })]), [['past', '100'], ['dropped', '000'], ['current', '011']]);
  assert.equal(states([fact('a', { replaces: 'b' }), fact('b', { replaces: 'a' })]).length, 2); // a damaged loop must not hang
});
test('replacing a fact is undone by deleting the replacement', t => {
  const { store, two, dee } = setup(t);
  const cop = store.saveFact(null, { text: 'Dee is an ex-cop.', status: 'approved', about: [dee.id, dee.id, 'nobody'] });
  assert.deepEqual(cop.about, [dee.id]);
  const spy = store.saveFact(null, { text: 'Dee was never a cop.', status: 'approved', replaces: cop.id, episode_id: two.id });
  const state = id => factTimeline(store.story().facts, orderEpisodes(store.documents())).get(id).state;
  assert.equal(state(cop.id), 'past');
  assert.throws(() => store.saveFact(cop.id, { replaces: spy.id }), /replace itself/);
  assert.throws(() => store.saveFact(cop.id, { text: ' ' }), /Write the fact/);
  store.removeItem('facts', spy.id);
  assert.equal(state(cop.id), 'current');
  store.untrashItem('facts', spy.id);
  assert.equal(state(cop.id), 'past');
});
test('beats move between cells and keep their order', t => {
  const { store, pilot, two, dee } = setup(t);
  const [a, b, c] = ['a', 'b', 'c'].map(title => store.saveBeat(null, { title, episode_id: pilot.id, lane: 'A' }));
  const cell = (episode, lane) => store.story().beats.filter(x => x.episode_id === episode && x.lane === lane).map(x => x.title).join('');
  store.moveBeat(c.id, { episode_id: pilot.id, lane: 'A', before: a.id });
  assert.equal(cell(pilot.id, 'A'), 'cab');
  store.moveBeat(a.id, { episode_id: two.id, lane: dee.id });
  store.saveBeat(b.id, { episode_id: null });
  assert.deepEqual([cell(pilot.id, 'A'), cell(two.id, dee.id), cell(null, 'A')], ['c', 'a', 'b']);
  assert.throws(() => store.moveBeat(a.id, { episode_id: two.id, lane: 'Z' }), /lane/);
  assert.throws(() => store.moveBeat(a.id, { episode_id: dee.id, lane: 'A' }), /episode/);
});
test('episodes reorder within and between seasons', t => {
  const { store, pilot, three } = setup(t);
  store.placeEpisode(three.id, { season: 1, index: 0 });
  assert.deepEqual(titles(store), ['1:Three', '1:Pilot', '1:Two']);
  store.placeEpisode(pilot.id, { season: 2, index: 99 });
  assert.deepEqual(titles(store), ['1:Three', '1:Two', '2:Pilot']);
  assert.equal(store.live(pilot.id).version, pilot.version); // moving never conflicts with writing
  assert.throws(() => store.placeEpisode(pilot.id, { season: 0, index: 0 }), { status: 400 });
});
test('threads report what is missing', t => {
  const { store, pilot, two, three } = setup(t);
  const beat = (episode, role) => store.saveBeat(null, { title: role, episode_id: episode?.id, threads: [{ title: 'the BADGE', role }] });
  const thread = store.saveThread(null, { title: 'The badge' });
  const label = () => { const { threads, beats } = store.story(); assert.equal(threads.length, 1); return threadTimeline(threads[0], beats, orderEpisodes(store.documents())).label; };
  assert.equal(label(), 'Not on the board yet');
  beat(two, 'payoff');
  assert.equal(label(), 'Never set up');
  const late = beat(three, 'setup');
  assert.equal(label(), 'Pays off before it’s set up');
  const early = beat(pilot, 'escalation');
  store.moveBeat(late.id, { episode_id: two.id, lane: 'A' });
  assert.equal(label(), 'Builds before it’s set up');
  store.removeItem('beats', early.id);
  store.moveBeat(late.id, { episode_id: pilot.id, lane: 'A' });
  assert.equal(label(), 'Paid off');
  store.remove(two.id);
  assert.equal(label(), 'No payoff yet');
  store.saveThread(thread.id, { open_ended: true });
  assert.equal(label(), 'Left open on purpose');
  store.untrash(two.id);
  assert.equal(label(), 'Paid off');
  assert.throws(() => store.saveThread(null, { title: 'THE BADGE' }), { status: 409 });
});
test('deleting an episode forever takes its beats, and never strands the rest', t => {
  const { store, pilot, dee } = setup(t);
  store.saveBeat(null, { title: 'gone', episode_id: pilot.id });
  store.saveBeat(null, { title: 'kept', lane: dee.id });
  const fact = store.saveFact(null, { text: 'x', episode_id: pilot.id });
  for (const id of [pilot.id, dee.id]) { store.remove(id); store.purge(id); }
  const story = store.story();
  assert.deepEqual(story.beats.map(b => b.title), ['kept']);
  assert.equal(story.facts.find(f => f.id === fact.id).episode_id, null);
  assert.match(boardHtml({ docs: store.documents(), story, season: 1 }), /Deleted character[\s\S]*kept/);
});
test('the AI can propose facts, episodes and beats, which only apply when accepted', t => {
  const { store, pilot, dee } = setup(t);
  const facts = say(store, dee.id, `<fact about="${dee.id}" episode="pilot"><quote>ex-cop</quote>Dee was a cop.</fact><fact episode="Nowhere">x</fact>`);
  store.decide(facts, 0, 'accepted', 'canon');
  const [fact] = store.story().facts;
  assert.deepEqual([fact.text, fact.quote, fact.status, fact.source_id, fact.episode_id, fact.about], ['Dee was a cop.', 'ex-cop', 'approved', dee.id, pilot.id, [dee.id]]);
  assert.throws(() => store.decide(facts, 1, 'accepted'), /no episode called “Nowhere”/);
  const plan = say(store, 'board', '<new-document section="episodes" season="2" title="The Sale">Logline</new-document><beat episode="The Sale" lane="b story" title="Marv signs" thread="The sale" role="payoff">Oops</beat><beat lane="Dee" title="Packs a bag"></beat><beat lane="Nobody" title="x">y</beat>');
  assert.throws(() => store.decide(plan, 1, 'accepted'), /Add it first/);
  for (const i of [0, 1, 2]) store.decide(plan, i, 'accepted');
  assert.throws(() => store.decide(plan, 3, 'accepted'), /no lane/);
  assert.equal(titles(store).at(-1), '2:The Sale');
  const { beats, threads } = store.story();
  assert.deepEqual(beats.map(b => [b.title, b.lane]).sort(), [['Marv signs', 'B'], ['Packs a bag', dee.id]]);
  assert.deepEqual(beats.find(b => b.lane === 'B').threads, [{ thread: threads[0].id, role: 'payoff' }]);
});
test('conflicts are reports, not proposals', () => {
  const { parts } = parseReply('<conflict doc="d" fact="f"><quote>badge</quote>She has none.</conflict><edit><find>a</find><replace>b</replace></edit>');
  assert.deepEqual([parts[0].type, parts[0].quote, parts[0].text, parts[0].index, parts[1].index], ['conflict', 'badge', 'She has none.', undefined, 0]);
  assert.deepEqual(parseReply('<conflict against="d"><quote>a</quote>b</conflict>\n<against>c</against>').parts.map(p => [p.type, p.againstQuote]), [['conflict', 'c']]);
});
test('the prompt says when facts are true and what is on the board', t => {
  const { store, pilot, two, dee } = setup(t);
  const cop = store.saveFact(null, { text: 'Dee is broke.', status: 'approved', about: [dee.id] });
  store.saveFact(null, { text: 'Dee is rich.', status: 'approved', replaces: cop.id, episode_id: two.id });
  store.saveBeat(null, { title: 'Finds the ticket', episode_id: pilot.id, lane: dee.id, threads: [{ title: 'Lottery', role: 'setup' }] });
  const docs = store.documents(), prompt = chatPrompt({ project: { title: 'T' }, docs: [], allDocs: docs, story: store.story(), thread: 'board', messages: [], mode: 'Continuity', request: 'Go' });
  assert.match(prompt, /about="Dee" changes-in="Two">Dee is broke\./);
  assert.match(prompt, /from="Two">Dee is rich\./);
  assert.match(prompt, /S1 E1 “Pilot”[^\n]*\n- Dee’s arc: Finds the ticket \[setup for “Lottery”\]/);
  assert.match(prompt, /- Lottery: No payoff yet/);
});
test('facts and the board survive a backup, and hostile names stay text', t => {
  const { store, pilot, dee } = setup(t), evil = '<img src=x onerror=alert(1)>';
  store.update(pilot.id, { ...pilot, title: evil });
  store.update(dee.id, { ...dee, title: evil });
  store.saveFact(null, { text: evil, status: 'approved', about: [dee.id], quote: evil, source_id: dee.id });
  store.saveBeat(null, { title: evil, note: evil, episode_id: pilot.id, lane: dee.id, threads: [{ title: evil, role: 'setup' }] });
  store.removeItem('beats', store.saveBeat(null, { title: 'binned' }).id);
  store.setLane(dee.id, false);
  const before = JSON.parse(JSON.stringify(store.exportAll()));
  store.saveBeat(null, { title: 'later' });
  store.importAll(before);
  const after = JSON.parse(JSON.stringify(store.exportAll()));
  for (const table of ['documents', 'facts', 'beats', 'threads']) assert.deepEqual(after[table], before[table]);
  assert.throws(() => store.importAll({ ...before, beats: [{ ...before.beats[0], threads: '[{"thread":"x","role":"evil"}]' }] }), { status: 400 });
  const docs = store.documents(), story = store.story();
  assert.ok(!(boardHtml({ docs, story, season: 1 }) + canonHtml({ docs, story, filter: { search: '', about: '', at: '' } })).includes('<img'));
});
