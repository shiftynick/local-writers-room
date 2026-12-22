import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdit, inContext, parseReply, proposalsIn } from '../public/shared.js';
import { diffWords } from '../public/diff.js';
import { interviewState, messageHtml, proposalCard } from '../public/render.js';

test('replies split into text, questions and numbered proposals', () => {
  const { parts } = parseReply('Hm.\n<new-document section="characters" title="The &quot;Boss&quot; > all">Wants > needs</new-document>\n```xml\n<edit doc="d1"><find>a</find><replace></replace></edit>\n```\n<question topic="engine">Why stay?<option>Money</option></question>');
  assert.deepEqual(parts, [
    { type: 'text', text: 'Hm.' },
    { type: 'new-document', section: 'characters', title: 'The "Boss" > all', body: 'Wants > needs', index: 0 },
    { type: 'edit', doc: 'd1', find: 'a', replace: '', index: 1 },
    { type: 'question', topic: 'engine', text: 'Why stay?', options: ['Money'] },
  ]);
});
test('half-written blocks stay hidden while streaming but are never lost afterwards', () => {
  const source = 'Try this. <edit doc="d1"><find>old';
  assert.deepEqual(parseReply(source, { streaming: true }), { parts: [{ type: 'text', text: 'Try this.' }], pending: true });
  assert.deepEqual(parseReply('Try <new-doc', { streaming: true }).parts, [{ type: 'text', text: 'Try' }]);
  assert.equal(parseReply(source).parts[0].text, source);
  assert.equal(proposalsIn('<new-document section="nowhere" title="x">y</new-document>').length, 0);
});
test('edits change one passage or refuse', () => {
  assert.equal(applyEdit('She says “it’s\nfine” twice.', { find: '"it\'s fine"', replace: '“no”' }).body, 'She says “no” twice.');
  assert.equal(applyEdit('Cost', { find: 'Cost', replace: '$& $1' }).body, '$& $1');
  assert.equal(applyEdit('Tag\n', { find: '', replace: 'End' }).body, 'Tag\n\nEnd');
  assert.match(applyEdit('no no', { find: 'no', replace: 'x' }).error, /more than once/);
  assert.match(applyEdit('yes', { find: 'no', replace: 'x' }).error, /no longer/);
});
test('ideas stay out of AI context unless chosen', () => {
  assert.equal(inContext({ section: 'characters', status: 'draft', in_context: null }), true);
  assert.equal(inContext({ section: 'ideas', status: 'draft', in_context: null }), false);
  assert.equal(inContext({ section: 'ideas', status: 'draft', in_context: 1 }), true);
  assert.equal(inContext({ section: 'series', status: 'canon', in_context: 0 }), false);
});
test('diffs rebuild both sides', () => {
  const before = 'the cat sat on the mat', after = 'the dog sat quietly on a mat';
  const parts = diffWords(before, after), side = skip => parts.filter(p => p.type !== skip).map(p => p.text).join('');
  assert.equal(side('ins'), before);
  assert.equal(side('del'), after);
  assert.deepEqual(diffWords('The recurring situation that generates stories', 'The overnight crew that runs it').map(p => p.type), ['same', 'del', 'ins']);
  assert.deepEqual(diffWords('same', 'same'), [{ type: 'same', text: 'same' }]);
});
test('model output cannot inject markup', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const message = { id: 1, thread: 't', role: 'assistant', text: `${evil}<new-document section="world" title="${'"'}">${evil}</new-document><new-document section="world" title="${evil}">${evil}</new-document><fact about="${evil}" episode="${evil}"><quote>${evil}</quote>${evil}</fact><beat lane="${evil}" title="${evil}" thread="${evil}" episode="${evil}">${evil}</beat><conflict><quote>${evil}</quote>${evil}<against>${evil}</against></conflict>`, meta: {} };
  const room = { docs: [], story: { facts: [], beats: [], threads: [] }, sectionName: x => x };
  const html = messageHtml(message, room) + proposalCard(message, proposalsIn(message.text)[0], room);
  assert.ok(!html.includes('<img'));
});
test('interview state counts real answers and falls back when a question is untagged', () => {
  const q = { role: 'assistant', text: 'Ha.<new-document section="series" title="A">b</new-document><question topic="premise">Who?</question>', meta: {} };
  const state = interviewState([q, { role: 'user', text: 'Skip', meta: { kind: 'skip' } }, q, { role: 'user', text: 'Me', meta: {} }, { ...q, meta: { decisions: { 0: 'accepted' } } }]);
  assert.deepEqual(state.answered, { premise: 1 });
  assert.equal(state.pending.length, 2);
  assert.equal(state.question.lead, 'Ha.');
  assert.equal(interviewState([{ role: 'assistant', text: 'Plain question?', meta: {} }]).question.text, 'Plain question?');
});
