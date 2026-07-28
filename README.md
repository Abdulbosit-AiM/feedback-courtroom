# Feedback Courtroom

A Cloudflare Worker that triages product feedback as an adversarial trial. You paste or
upload feedback items, then convene a "trial": one LLM plays the **prosecution** and
argues the feedback represents a critical product failure, another plays the **defense**
and argues it isn't a priority right now. Both arguments are shown side by side, and a
verdict is recorded.

Built on Workers + D1 + Workflows + Workers AI, with the UI served inline from the
Worker (`getHTML()` in `src/index.ts`) — no build step and no frontend framework.

## Status

Prototype. The demo path works end to end — add feedback, convene a trial, watch two
genuinely LLM-generated opposing arguments appear — but the concept is not finished.
A version is deployed to Cloudflare (Worker `feedback-courtroom`, last updated Feb 2026).

**What works:** the UI, feedback ingest (`.txt` / `.csv` / `.json` or a pasted textarea),
listing with pagination, select/delete/clear, triggering the trial workflow, both
prosecution and defense arguments (`@cf/meta/llama-3-8b-instruct`), and verdict history.

**Not yet implemented:**

- **The verdict is hardcoded.** `src/trial-workflow.ts:37` returns the same sentence
  about "session timeout issues affecting multiple channels" for every input. Only the
  `CRITICAL` / `MEDIUM` label varies, and it does so via a substring check for
  "security" or "data loss" in the prosecution's prose. There is no judge LLM call.
- **Trials ignore your selection.** The workflow always runs
  `SELECT text FROM feedback_items LIMIT 5` with no `ORDER BY` and no parameters passed
  to `TRIAL_WORKFLOW.create()`. The checkboxes in the UI only drive delete. Feedback
  beyond those 5 arbitrary rows never reaches the AI.
- **Second and later trials may show stale results.** `runTrial()` polls `/verdict`,
  which returns the newest verdict overall rather than the one from this run, so the
  first poll can return the previous trial's output and declare "Trial complete". The
  `instanceId` returned by `/run-trial` is discarded rather than used to check status.
- **Tests are untouched template scaffolding.** `test/index.spec.ts` still asserts the
  `create-cloudflare` "Hello World!" snapshots and fails. There is no coverage of
  `parseCSV`, the routes, or the workflow.
- **No error handling.** A failed D1 or AI call surfaces as an unhandled 500.

## Running locally

Requires a Cloudflare account: **Workers AI has no local emulation**, so the `AI` binding
runs against the real account (and bills it) even under `wrangler dev`.

```sh
npm install
npx wrangler login          # or set CLOUDFLARE_API_TOKEN
```

The D1 schema is **not tracked in this repo** — it exists only in the deployed database.
Before the app will do anything locally, create the tables in the local D1:

```sh
npx wrangler d1 execute DB --local --command "CREATE TABLE feedback_items (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, source TEXT NOT NULL, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP); CREATE TABLE verdicts (id INTEGER PRIMARY KEY AUTOINCREMENT, prosecution TEXT NOT NULL, defense TEXT NOT NULL, verdict TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);"
```

Then:

```sh
npm run dev     # http://localhost:8787
```

Without those tables, the first page load fails on `no such table: feedback_items`, with
no error handling to soften it.

`npm test` currently aborts before running any test with *"You must be logged in to use
wrangler dev in remote mode"* — the `AI` binding forces a remote proxy session. Once
logged in, both tests run and fail on the stale snapshots described above.

`npx tsc --noEmit` reports 5 errors (`src/index.ts:112` and four in
`src/trial-workflow.ts`, all from untyped `unknown`). These have never blocked anything:
there is no `typecheck` script and `wrangler deploy` strips types with esbuild without
checking them.

## Database schema

Recovered from the live `feedback-courtroom-prod` database. There is no migrations
directory and no `.sql` file — this section is the only record of it.

```sql
CREATE TABLE feedback_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  source TEXT NOT NULL,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE verdicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prosecution TEXT NOT NULL,
  defense TEXT NOT NULL,
  verdict TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

## Routes

| Route | Method | Purpose |
| --- | --- | --- |
| `/` | GET | The courtroom UI |
| `/submit-feedback` | POST | Add feedback from the textarea or an uploaded file |
| `/feedback` | GET | All feedback items as JSON |
| `/delete-feedback` | POST | Delete by ID — `{"ids": [1, 2]}` |
| `/clear-all-feedback` | POST | Delete every feedback item |
| `/run-trial` | POST | Start a `TrialWorkflow` instance |
| `/verdict` | GET | The most recent verdict |
| `/verdicts` | GET | Full verdict history |

## Known issues

Beyond the unfinished features above, this has not been hardened and is not safe to
expose publicly as-is:

- Feedback text is injected into the page via `innerHTML` without escaping
  (`renderFeedback()` and `loadVerdictHistory()`), so uploaded content can execute.
- No auth, rate limiting, or CSRF protection — `/clear-all-feedback` wipes the table for
  any unauthenticated POST.
- Feedback text reaches the LLM prompts unmitigated, and directly influences the
  priority flag.
- `parseCSV` guesses columns by position and doesn't handle escaped quotes or CRLF.
- `wrangler.jsonc` declares a `DB_prod` binding that no code references.
