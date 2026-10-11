# Design direction

The app should feel like a writing desk, with a writers’ room within reach. The editor stays primary. Planning and AI should make returning to the page easier.

## The central loop

Capture an idea → explore the alternatives → make a decision → approve the relevant facts → outline an episode → write → check continuity → update the bible.

Drafts and canon have different jobs. A promising model response is a proposal; canon is a decision the writer makes. The app should preserve the source of a decision and make revisions visible, especially when an established fact changes.

## First working slice

Six document collections, a quiet editor with focus mode, version history, explicit canon approval, and a local Claude/Codex bridge. Starter documents ask questions and leave the actual show open. Four AI roles share the same interface:

- Brainstorm: develop possibilities and ask useful questions.
- Story editor: test motivation, conflict, structure, and payoff.
- Continuity: compare the current document with approved canon, citing conflicting passages.
- Draft partner: propose prose, scene alternatives, and dialogue without overwriting the writer.

Current continuity review is an LLM assessment, not a deterministic fact checker. The current model picker accepts aliases and exact IDs; it does not promise account-specific model discovery.

## Next: turn documents into connected story structure

1. **Arc board:** series → seasons → episodes, with draggable beats and separate character-arc lanes. Track setups, escalation, payoff, and unresolved threads. Keep the underlying text editable.
2. **Character relationships:** directional relationships, status imbalance, comic friction, secrets, and contrasting points of view. Show how relationships change across episodes.
3. **Fact-level canon:** individual facts with source passages, effective episode, draft/approved/superseded states, and links to characters and locations. Avoid approving an entire exploratory document just to accept one fact.
4. **Episode breaking:** A/B/C story lanes, cold open, act breaks, runner, tag, and a beat-to-scene transition. A screenplay editor can follow once the planning model is useful.
5. **AI proposal review:** save conversations, show a context manifest, choose extra documents, compare model takes manually, and preview proposed edits as a diff. Preserve model and source attribution when accepting suggestions.
6. **Recovery and portability:** backup import, trash, revision-aware exports, and conflict detection for multiple tabs.

Useful sitcom-specific prompts: What generates another episode? Why can't this character take the obvious way out? Who has the status in this scene? Does the B story complicate the A story? Is the tag a payoff or merely another joke? What changed by the end, and what resets?

## Visual language

Warm paper, muted green, serif titles and prose, compact sans-serif navigation. No fabricated story details, gamified word-count targets, or busy dashboard metrics. Desktop uses navigation / writing / partner columns; narrow screens stack the partner below the editor. Focus mode leaves only the document and essential controls.
