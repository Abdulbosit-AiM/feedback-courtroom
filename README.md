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
listing with pagination, select/delete/clear, triggering the trial workflow, all three
LLM roles — prosecution, defense, and judge (`@cf/meta/llama-3-8b-instruct`) — and
verdict history.

The judge is a third inference call that receives the feedback and both arguments and
returns a priority (`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`), its reasoning, and a
recommended action. Its response is parsed leniently in `parseJudgment`; when the model
drops a field the raw ruling is stored rather than a substitute, and an unrecognised
priority falls back to `MEDIUM`.

The UI tracks each trial by its Workflow instance ID rather than watching the verdicts
table, so concurrent or back-to-back trials can't show each other's results, and a
failed workflow reports its error instead of silently timing out.

Trials run on the feedback you tick. Selection is held in the page rather than in the
checkboxes themselves, so it survives paging — you can pick items on page 1 and page 4
and try them together, and **Select All** covers the whole cluster, not just the visible
page. Ticking nothing puts everything on trial, so the button still works without
choosing anything first. Because the entire cluster is pasted into three prompts and the
model's context is 8k, the workflow judges at most 20 items; when that bites, the status
line says how many of how many were judged rather than dropping the rest quietly.

**Not yet implemented:**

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

`npx tsc --noEmit` reports one error — `src/index.ts:106`, where `await request.json()`
is `unknown` under `strict`. It has never blocked anything: there is no `typecheck`
script and `wrangler deploy` strips types with esbuild without checking them.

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
| `/run-trial` | POST | Start a `TrialWorkflow` instance, returns its `instanceId`. Optional `{"ids": [1, 2]}` limits the trial to those items; omit or send `[]` to try everything |
| `/trial-status` | GET | Status and result of one instance — `?id=<instanceId>` |
| `/verdict` | GET | The most recent verdict |
| `/verdicts` | GET | Full verdict history |

## Known issues

Beyond the unfinished features above, this has not been hardened and is not safe to
expose publicly as-is:

- Feedback text is injected into the page via `innerHTML` without escaping
  (`renderFeedback()` and `loadVerdictHistory()`), so uploaded content can execute.
- No auth, rate limiting, or CSRF protection — `/clear-all-feedback` wipes the table for
  any unauthenticated POST.
- Feedback text is interpolated straight into all three prompts. The judge prompt tells
  the model to treat feedback as evidence and ignore instructions inside it, but that is
  a prompt-level mitigation, not a guarantee — crafted feedback can still influence the
  priority it returns.
- `parseCSV` guesses columns by position and doesn't handle escaped quotes or CRLF.
- `wrangler.jsonc` declares a `DB_prod` binding that no code references.
