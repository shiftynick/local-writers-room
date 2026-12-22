# Local Writers’ Room

A local web app for developing a sitcom before and during script writing. No hosting service, API SDK, build step, or runtime npm dependencies.

## Run

Requires Node 22.13+ and a current `claude` and/or `codex` executable on PATH.

```sh
npm start
# http://127.0.0.1:4317
```

Use `npm run dev` to restart the backend automatically during development. `PORT=4318 npm start` selects another port. `WRITERS_ROOM_DATA_DIR=/absolute/path` moves the SQLite data directory. The server binds only to 127.0.0.1 and checks Host and Origin headers; it is designed for one writer on one computer, not public hosting.

## Your private project

The public source contains generic templates only. Documents, revision history, and the project title belong in the ignored `data/` directory. To name your project, create `data/project.json` and restart the server:

```json
{"title": "My series"}
```

Without this file the app displays “My series”. Screenshots in `docs/`, private material in `private/` or `local/`, database files, and environment files are ignored by Git. Keep story-specific assets and exports in those private directories rather than under `public/`. Git ignores prevent accidental staging; they do not sanitize a file you explicitly force-add or paste into tracked source.

## Local AI setup

Sign in to your desired CLI from a terminal using its normal login flow. The app uses that CLI's existing authentication. Select Claude or Codex and optionally enter an exact model ID supported by your account; an empty field uses the CLI default. Claude also accepts aliases such as `sonnet` and `opus`. Installed status is not an authentication or model-access check. Provider errors appear in the conversation.

Your web app and database run locally. The CLIs still send the selected writing context to their configured AI providers; these are not offline models.

## Writing workflow

- **Interview:** a guided conversation that turns your answers into bible entries.
- **Series arc:** premise, comic engine, season questions, turning points, and long-term payoffs.
- **Characters:** wants, needs, comic flaws, voice, relationships, and growth.
- **World:** settings, rules, institutions, and recurring sources of friction.
- **Arc board:** episodes across, story lanes and character arcs down, with beats, setups and payoffs.
- **Canon bible:** individual facts you have approved, each with its source, plus whole documents approved as canon.
- **Episodes:** A/B stories, cold open, acts, tags, and plain-text/Fountain-friendly writing.
- **Idea inbox:** fragments and AI suggestions you want to keep without accepting as fact.

### Interview

**Interview** asks one question at a time about the premise, comic engine, characters, world, season and pilot. You can answer, ask for options, skip, or switch topic. Once a topic has enough material, or when you choose “Write up what we have”, it proposes bible entries that you accept as draft or canon, or dismiss. The interview is saved after every turn, so you can leave and come back.

### Canon facts

A fact is one sentence that is true in your show. It can link to characters and places, remember the passage it came from, and start in a particular episode. Add one in the Canon bible, select a passage in any document and choose “Add fact”, or ask the AI to “Find facts” and approve the ones you want.

- **Change later…** replaces a fact from a chosen episode onwards. The old fact stays true for the episodes before it. Choosing “Every episode” means the old fact was never true. Deleting the replacement brings the old fact back.
- **What's true in** shows canon as it stands in one episode.
- A fact whose source passage has since been rewritten is marked in red.
- **Check continuity** compares a document with canon. Each conflict shows the passage and the fact it contradicts, with buttons to jump to both. It is an AI reading, not a guarantee.

### Arc board

Each season is a grid: episodes across the top; A, B and C stories, a runner, and one lane per character down the side. Drag beats between cells, or drag an episode heading to reorder. Every move is also available from the beat's form or the episode's “Move” button, so dragging is optional. “Not placed yet” holds beats without an episode.

Connect a beat to a **thread** as its setup, a step that builds it, or its payoff. The list under the board shows threads that are never set up, never paid off, or out of order. An episode's beats also appear above its script.

Deleting an episode hides its beats until you restore it. Deleting it forever removes them.

### What the AI can see

The AI reads the open document plus every other document except the Idea inbox. “AI sees…” in the partner panel shows the full list and lets you change it. Canon facts and the arc board are always included. Each reply records which documents it read. The limit is 400,000 characters (roughly 65,000 words); past that, the app asks you to choose fewer documents instead of dropping any silently.

AI replies never change a document directly. The AI proposes edits, rewrites, new documents, facts or beats, shown as marked-up changes to accept or dismiss one by one. An edit is refused if its passage has changed or is ambiguous, and a rewrite is refused if you changed the document after it was suggested.

### Keeping your work safe

- **Autosave** runs after a short pause and keeps retrying if the server stops. If two tabs edit the same document, both versions are kept.
- **History** keeps a version at most every ten minutes while you write, and always before an AI suggestion, a large cut, a canon change or a restore. Versions are not deleted.
- **Trash** holds deleted documents, with their history and chats, until you delete them forever.
- **Chats** are stored in the database, per document.
- **Backups:** a daily backup goes to `data/backups/`, keeping the latest 14. “Export project backup” downloads the same format: documents, facts, the arc board, trash, history and chats. “Restore from backup” replaces the whole project after saving what is there now to `data/backups/`. The project title in `data/project.json` is not included.

These backups are on the same disk as the app. Export one somewhere else from time to time.

Individual documents export to Markdown or `.fountain`.

## Architecture

`Browser → same-origin /api/ai → Node child_process.spawn → local CLI → NDJSON response`

The Node server also serves the frontend and stores documents and revisions in SQLite (WAL). A single generation runs at a time. Prompts travel via stdin, not shell interpolation. The browser cannot supply executable paths or arbitrary CLI arguments. Claude runs with built-in tools disabled and an empty MCP configuration. Codex runs in the read-only sandbox with shell tooling disabled, retaining the user's CLI provider/model configuration. This is not an isolation boundary from all user-configured Codex integrations; use a clean CLI configuration if you have additional integrations enabled.

Both providers run from `data/ai-workspace/`, outside the app source directories. Cancel closes the request and terminates the CLI process group; the backend also has a ten-minute deadline. Claude returns text deltas; Codex returns completed assistant messages using its JSONL event interface.

| File | Job |
| --- | --- |
| `server/index.js` | HTTP routes and running a generation |
| `server/store.js` | Documents, history, trash, chats, suggestions, backups |
| `server/story.js` | Facts, beats, threads and episode order |
| `server/prompts.js` | What the AI is told |
| `server/ai.js` | Starting the CLIs and reading their output |
| `public/shared.js` | Rules the browser and server share: reading replies, applying edits, AI context |
| `public/story.js` | Rules the browser and server share: when facts are true, what a thread is missing |
| `public/board.js`, `public/canon.js` | The arc board and canon facts |
| `public/render.js`, `public/diff.js`, `public/app.js` | Interface |

Primary references: [Codex non-interactive execution](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude programmatic execution](https://code.claude.com/docs/en/headless). Flags were checked against the installed CLIs.

## Validate

```sh
npm run check
npm test
```

Tests cover the CLI bridge, upgrading older databases, history, tab conflicts, trash, backups, AI context, applying suggestions, fact timelines, the arc board, retrying failed replies, and cross-origin rejection. They use temporary databases and a fake CLI, so they do not consume model usage.

## Next design iterations

See [DESIGN.md](DESIGN.md) for the product direction and deliberately deferred capabilities.
