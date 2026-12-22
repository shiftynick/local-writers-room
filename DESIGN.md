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

Continuity review is an LLM assessment, not a deterministic fact checker. The current model picker accepts aliases and exact IDs; it does not promise account-specific model discovery.

## Second slice: safe, informed, and a way in

- **Safe to write in:** time-based history, trash, saved chats, conflict detection, and backups that restore.
- **The AI knows the show:** it reads the whole project by default, with a visible list the writer controls. Changes arrive as proposals to accept or dismiss, never as silent edits.
- **Development interview:** one question at a time, then written-up entries. It records only what the writer said, and lists what is still open. Options are offered only when asked for, and land in the answer box to be rewritten.

## Third slice: connected story structure

- **Arc board:** seasons, episodes, story lanes, character arcs, and threads that follow a setup to its payoff.
- **Fact-level canon:** one decision at a time, with its source and the episode where it becomes true. Whether a fact has been replaced is worked out from its replacement rather than stored, so undoing a change restores the old truth.
- **Continuity that points:** each conflict names the passage and the fact it breaks.

## Next

1. **Character relationships:** directional relationships, status imbalance, comic friction, secrets, and contrasting points of view. Show how relationships change across episodes.
2. **Episode breaking:** cold open, act breaks and tag, and a step from beats to scenes. A screenplay editor can follow.
3. **Writers' room and table read:** compare takes from different models side by side, and hear a scene read in the characters' voices.

Useful sitcom-specific prompts: What generates another episode? Why can't this character take the obvious way out? Who has the status in this scene? Does the B story complicate the A story? Is the tag a payoff or merely another joke? What changed by the end, and what resets?

## Visual language

Warm paper, muted green, serif titles and prose, compact sans-serif navigation. No fabricated story details, gamified word-count targets, or busy dashboard metrics. Desktop uses navigation / writing / partner columns; narrow screens stack the partner below the editor. Focus mode leaves only the document and essential controls.
