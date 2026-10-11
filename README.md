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

- **Series arc:** premise, comic engine, season questions, turning points, and long-term payoffs.
- **Characters:** wants, needs, comic flaws, voice, relationships, and growth.
- **World:** settings, rules, institutions, and recurring sources of friction.
- **Canon bible:** documents explicitly approved as canon, plus canon notes still being drafted.
- **Episodes:** A/B stories, cold open, acts, tags, and plain-text/Fountain-friendly writing.
- **Idea inbox:** fragments and AI suggestions you want to keep without accepting as fact.

Documents autosave after a short pause and retain previous versions. History can restore a version. Approving a document as canon makes its full contents available to the AI when “Include approved canon” is enabled. Draft canon notes are not treated as established facts. AI replies never directly edit your documents: use Add to document or Keep as idea.

The AI gets the current saved document, approved canon if selected, and the last 12 messages in this document's current browser-session conversation. It does not automatically receive every other draft. Conversations currently live in the browser tab's memory; keep important replies as ideas or documents before refreshing. Individual documents export to Markdown or `.fountain`; project backup exports the current documents as JSON. JSON import and full revision export are not implemented. For a full backup, stop the app and copy the `data/` directory.

## Architecture

`Browser → same-origin /api/ai → Node child_process.spawn → local CLI → NDJSON response`

The Node server also serves the frontend and stores documents and revisions in SQLite (WAL). A single generation runs at a time. Prompts travel via stdin, not shell interpolation. The browser cannot supply executable paths or arbitrary CLI arguments. Claude runs with built-in tools disabled and an empty MCP configuration. Codex runs in the read-only sandbox with shell tooling disabled, retaining the user's CLI provider/model configuration. This is not an isolation boundary from all user-configured Codex integrations; use a clean CLI configuration if you have additional integrations enabled.

Both providers run from `data/ai-workspace/`, outside the app source directories. Cancel closes the request and terminates the CLI process group; the backend also has a three-minute deadline. Claude returns text deltas; Codex returns completed assistant messages using its JSONL event interface.

Primary references: [Codex non-interactive execution](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude programmatic execution](https://code.claude.com/docs/en/headless). Flags were checked against the installed CLIs.

## Validate

```sh
npm run check
npm test
```

Tests cover chunked CLI events, duplicate suppression, provider errors, cancellation, model validation, document persistence across restart, revisions, export, deletion, and cross-origin rejection. They use temporary databases and fake CLI streams, so do not consume model usage. Live CLI connection checks are separate.

## Next design iterations

See [DESIGN.md](DESIGN.md) for the product direction and deliberately deferred capabilities.
