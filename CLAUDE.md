# CLAUDE.md

The whole spec for SLOP (Sponsorship Lead Outreach Pipeline). Read it before any non-trivial work. The planning history (PRD, architecture spine, reviews) lives in git at commit `befe55c` if you ever need the reasoning behind a rule. This file wins over it.

## What this is

An internal tool for **LSU TigerRacing** (Formula SAE Electric) that finds potential sponsor companies and drafts personalized cold outreach emails. **Single user** (the team's Software/PR lead), **runs locally on a laptop**, used in bursts during outreach campaigns. Not a product, not multi-tenant, not deployed.

It is a **CRM pipeline with a data spine, not a magic email button**: a company enters as a row and moves through stages until it exits as an approved email. The store — a memory of every company and what was decided about it — is the product; the email is the exit.

## Governing principle — do not violate

**AI at the edges, reliable machinery in the middle.** The LLM *plans* searches and *scores / extracts / writes*. Real APIs (Google Places, web search) and the team's spreadsheet do the *finding*. A model is a great writer and a decent judge of text; it is not a database and not a search engine.

Invariants — every feature is subordinate to these:
1. **Provenance.** No company enters the store unless a real API or the workbook produced it, and **no fact about a company originates with the model**. Every company-specific claim (in `whyRelevant` or a draft's hook) must trace to retrieved text: the fetched page or the API record. No retrieved fact → fall back to generic framing, never invent.
2. **Cheap before expensive.** Shallow work on everything; slow/costly/blockable work only on human-accepted leads, and it stops if acceptance is withdrawn.
3. **Confidence over certainty.** Label uncertainty instead of resolving it. A guessed email never looks verified, in data or UI.
4. **Permanent rejection.** A rejected company never resurfaces. The only reversal is the immediate undo.
5. **Human gates are real.** You decide what gets pursued (Curate) and what gets sent (Approve). Neither may be defaulted, batched, or auto-confirmed.
6. **Sending is manual.** SLOP never transmits email (deliverability + CAN-SPAM). Enforced by absence: no SMTP, mail API, or scheduler in the dependency tree.

## The flow

```
import-sheet ─┐
discover ─────┴─► preview ─► [YOU: Curate] ─► hunt ─► draft ─► [YOU: Approve] ─► copy → Gmail (manual)
```

**Pipes-and-filters over a durable store.** The lead row *is* the pipe; `leads.status` is the program counter. Each stage selects leads by state, does its work, writes **only its own fields**. **No stage imports another stage.** Stages never advance `status` — only the two insert paths and your keystrokes write it.

How stages run, split by cardinality:
- **Batch stages** (`import-sheet`, `discover`, `preview`) — terminal scripts: `npx tsx --env-file=.env.local src/pipeline/<x>.ts`. Each calls `boot()` first.
- **Per-lead stages** (`hunt`, `draft`) — triggered by server actions in the UI, using the key held by the Next server.

The Next server and tsx scripts are separate processes on one SQLite file; they cooperate only through the database.

### Stage by stage

- **Discover** — AI writes a *search plan* (queries grouped by bucket, never company names) from `context/team.md` → queries fire at Places (local buckets) and Tavily/Brave (national/firm buckets) → normalize, de-dup against **every** row regardless of status, insert as `discovered`. Batch default 20, adjustable; report a shortfall, never pad. **Hard exclusions are a code filter on the model's output**, never prompt text — a match is discarded whatever its score (the list itself is still TBD).
- **Preview** — cheap pass on every new lead: fetch the site (cheap renderer only), regex any listed email into `previewEmail`, set `category`, `relevance` 0–1, one-line `whyRelevant`. If the site can't be fetched, score from API metadata and set `previewBasis = 'metadata'`; the UI must mark those scores. No lead reaches Curate without a preview.
- **Curate** (`/curate`, gate 1) — see Frontend.
- **Hunt** — **starts automatically on accept** (the accept action kicks it off in the background; the keystroke never waits). Runs only on `accepted` leads and **re-reads status before each expensive step, aborting if it's no longer accepted** — that's how undo cancels it; no cancellation machinery. Ladder, cheapest first:
  0. `previewEmail` if Preview already found one (don't re-fetch)
  1. homepage fetch: `mailto:` links, visible addresses
  2. obvious contact/about/team pages on the same host
  3. model *extraction* over fetched HTML (name + role + email that are on the page)
  4. Playwright render — **manual only**, a per-lead button on a dead end; each use increments `escalations`

  Sets `huntedAt` when done. Nothing found → confidence `none` = **Dead End**: kept, flagged in `/drafts`, never hidden or dropped.
- **Draft** — only for leads you explicitly select. Template by `knowsFsae` (true = assumes FSAE familiarity; false = explains FSAE before the ask). Uses team narrative + sponsorship framing from `team.md`, plus `sponsorAsk`, `notes`, `locality`; addresses the contact by name when known; company hook from retrieved facts only. Must branch on `contactMethod` — a `Contact form` lead can't be cold-emailed. **Refuse any lead that already has a `sent` email** (prior outreach / current sponsor).
- **Approve** (`/drafts`, gate 2) — see Frontend.

### Contact confidence

| Label | Meaning |
|---|---|
| `verified` | **No producer yet.** Nothing — hunt or human — may write it until we define what earns it |
| `found` | Address appears literally on a page the company controls. Cap for anything built from `previewEmail` |
| `guessed` | Inferred pattern (`first.last@domain`). Common, often wrong |
| `none` | Nothing usable → Dead End (`huntedAt IS NOT NULL AND contactConfidence = 'none'` — derived, no flag column) |

Confidence is stored by whoever wrote the contact and **never recomputed or raised downstream**. When unsure between `found` and `guessed`, pick `guessed` — SLOP never sees a bounce, so nothing will ever correct it. You can enter a contact manually (`found`/`guessed`/`none` only, `contactSource = 'manual'`); **a manual contact ends hunting for that lead** — a hunt that finishes afterwards is discarded, not merged.

## Architecture rules

```
src/app  →  src/pipeline  →  src/lib  →  src/db        (nothing points back up)
```

- **Two insert paths only:** `discover.ts` and `import-sheet.ts` may `INSERT` into `leads`, and every insert writes non-null provenance. Everything else only `UPDATE`s.
- **One writer per field:**

  | Fields | Sole writer |
  |---|---|
  | `id`, `companyName`, `website`, `provenance`, `discoveredAt` | Discover or Import (insert) |
  | `sheetRow`, `notes`, `sponsorAsk`, `contactMethod`, `locality` | Import |
  | `relevance`, `whyRelevant`, `category`, `previewBasis`, `previewEmail` | Preview |
  | `status`, `knowsFsae`, `acceptedAt` | You (UI) |
  | `contactName`, `contactRole`, `contactEmail`, `contactConfidence`, `contactSource`, `huntedAt`, `escalations` | Hunt — or you, via manual entry |
  | `emails.subject`, `emails.body` (first write) | Draft — then never again |
  | email edits, `emails.status`, `approvedAt`, `copiedAt`, `sentAt` | You |

- **One DB connection owner:** `src/db/index.ts` is the only place a connection is built; it sets `journal_mode = WAL` and a non-zero `busy_timeout`. Nobody else calls `new Database()`.
- **One identity key:** `normalizeCompany()` and `normalizeDomain()` live in `src/db/` and are the only de-dup comparison. Company: lowercase, strip punctuation, drop trailing `Inc`/`LLC`/`Co`/`Corp`/`Ltd`. Key = normalized name + domain; name alone if no website. If Import and Discover normalize differently, the 336 sheet companies never match and Discovery re-pays for all of them.
- **Renderer port:** all page fetching goes through one `Renderer` interface in `src/lib/render.ts`. No pipeline module imports `fetch`/Cheerio/Playwright for pages directly. The cheap adapter is the only automatic one.
- **Team context is read per invocation:** every AI stage reads `context/team.md` when it runs — never cached in a module constant. Missing or empty file is a hard error naming the file.
- **Structured output everywhere:** every model call uses tool use / structured output and returns JSON. No stage parses prose.
- **Partial failure stays consistent:** a stage that dies partway commits what finished.
- **Scraping is polite:** honest user agent, rate limits, back off. Never bypass access controls, paywalls, or bot protection.

## Data model

Two tables, `leads` and `emails`. Ids are app-generated opaque strings; dates are ISO-8601 UTC strings. Schema ships via `npx drizzle-kit push` (no migration files).

- `leads.status`: `discovered | accepted | rejected` (no snooze).
- `provenance`: `{ source: 'places' | 'web' | 'sheet', query, bucket, retrievedAt, ref }` — `ref` = Places place_id, result URL, or sheet row.
- `previewBasis`: `fetched | metadata`. `contactSource`: `preview | hunt | manual`.
- `emails.status`: `drafted | approved | sent | replied`. A copied-but-deferred draft is `approved` + `copiedAt` set — that pair is the Unresolved Queue. Killing a draft deletes the row.
- Contact fields stay **flat on the lead**. No `contacts` table until hunt actually produces multiple keepable contacts per company.
- `acceptedAt`, `copiedAt`, `sentAt` are the metric timestamps — never backfilled.

## The spreadsheet (outreach history)

The team tracks outreach in a shared OneDrive workbook. It is the **source of prior contact**, not the store. **SQLite is the engine; the workbook is an interface.**

```
~/Library/CloudStorage/OneDrive-LouisianaStateUniversity/MIE Global-TigerRacing - 2027/
  Administration/Finances + Sponsorships/Sponsorship Forms/
  Sponsorships Excel + Packet/26-27 Sponsorships.xlsx
```

Sheet **`Potentail Sponsors`** — typo is real, match it exactly, never "fix" it. 336 companies, headers in row 1, columns A–N. Never touch `Sponsor Care Packages` or `Misc.` (Misc. + column AG feed a dropdown).

**v1 is import-only.** `import-sheet.ts` opens the workbook read-only (ExcelJS) and runs **before any discovery**, so de-dup is seeded from day one. Status is case-inconsistent — normalize on read:

| Sheet status | → lead | + email history row |
|---|---|---|
| `Need to reach out` (172) | `accepted` | — (pre-vetted, skips Curate) |
| `Reaching out` (148) | `accepted` | `sent`, `sentAt` = Date column |
| `Accepted` (8) | `accepted` | `sent` — **current sponsor, never cold-email** |
| `Rejected` (8) | `rejected` | — graveyard |

Only model columns the pipeline uses: `Notes` → `notes`, `Value` → `sponsorAsk` (best drafting input in the file), `Contact Method` → `contactMethod` (~100 are `Contact form`), `Local`/`National` → `locality`, plus `sheetRow`.

**Write-back (`sync-sheet.ts`) is deferred.** When it's built, three rules are load-bearing: (1) sync is an explicit batched command, never per-mutation — that's what stops OneDrive conflicted copies; (2) refuse to write while `~$26-27 Sponsorships.xlsx` lock file exists; (3) edit cells in place and write via temp file + atomic rename — never regenerate the workbook. Write back only `Status`, `Date`, `Primary Contact Information`, `Website`; store lead id in free column **O** for row identity. Prove dropdown validation survives ExcelJS before committing to it.

## Team context (`context/team.md`)

Hand-written, the single source of truth every AI step reads. Two shapes in one file, deliberately: **structured facts** for the query planner, **prose narrative** for the email writer.

Contents: identity (LSU TigerRacing, FSAE **Electric**, 12+ years, LSU's premier engineering team); roster and subteams; history and milestones; 501(c)(3) and tax-deductibility; what a sponsor gets (ROI) and ask tiers; brand narrative; **bucket definitions + prospect criteria** in prose with examples. Retune discovery by editing prose, not code. If you find yourself writing ever-more-emphatic prohibitions in it, that rule wants to be a code filter. Source assets: the sponsorship packet and the two cold-email templates (knows-FSAE / doesn't).

## API key gate

**Nothing runs until you type an Anthropic API key, and the key dies with the process.** Never written to disk, SQLite, logs, error messages, cookies, or the browser, and never read from the environment.

- `src/lib/keys.ts` — holds the key on `globalThis` (survives HMR) and **deletes `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from `process.env` at load**, so a stray `.env.local` entry or `ant auth login` profile can't satisfy the gate.
- `src/lib/anthropic.ts` — builds a client per call with an explicit `apiKey`. **Never cache the client in a module singleton** (it outlives `clearKey()`).
- `src/app/layout.tsx` — checks `hasKey()` per request in the root layout, so the gate covers every route.
- `src/lib/key-prompt.ts` — `boot()` prompts on a TTY with echo off; refuses piped stdin (shell history).

Each process holds its own key — the Next server and each tsx run prompt separately. That's the design. Tavily / Google Places keys stay in `.env.local`.

## Frontend

Server components to read, server actions to mutate. **No hand-built REST layer, no client data-fetching library.**

**`/curate`** (gate 1) — `status = 'discovered'` leads with a preview, sorted by `relevance` desc. Card: name, category, website, `whyRelevant`, relevance (tabular figures, degraded basis marked), source. Lives or dies on speed:
- `A` accept (`knowsFsae` false — the safe default), `F` accept (`knowsFsae` true), `R` reject, `J`/`K`/arrows move. Shortcuts visible; everything also mouse-reachable.
- One keystroke = one decision. No confirms, no modals. Undo, not "are you sure?".
- Optimistic clear on keypress; a failed mutation restores the row and says so.
- Empty state tells you how to run discover.

**`/drafts`** (gate 2) — accepted leads and their drafts.
- `contactConfidence` labeled on every lead by **more than color**; Dead Ends flagged, with the manual Playwright button and manual contact entry.
- You select leads to draft. Draft view: editable subject/body.
- **Approve** is explicit, per draft, never batched. **Copy email is disabled until approved.** Any edit to an approved draft returns it to `drafted`.
- After copy you must resolve: **Mark sent** (sets `sentAt`) or defer (stays in the visible Unresolved Queue). Optionally mark `replied` later.
- **Kill draft** deletes it (lead stays accepted). **Reject lead** sends it to the graveyard from here too.
- Buttons name their effect and keep that name throughout.

**Design:** internal power tool — dense, fast, legible, like an email client or ticket queue. Neutral base; LSU purple (`#461D7C`) / gold (`#FDD023`) as accents and state signals only. One utility typeface. Motion only where it does work. Visible focus, respects reduced motion. No hero, gradients, or ambient animation. Mobile is a non-goal.

## Stack

TypeScript/Node · Next.js App Router · Tailwind · shadcn/ui · SQLite via `better-sqlite3` · Drizzle · Anthropic SDK · Google Places · Tavily or Brave · fetch + Cheerio · Playwright/chromium (manual escalation only) · ExcelJS (workbook) · tsx.

Verified 2026-08: Next.js 16.3.0, better-sqlite3 13.0.3, Drizzle 0.45.2. Pin everything in `package.json` at scaffold time; it's the source of truth after that.

Models: small model for bulk work (query planning, preview scoring, contact extraction), strong model for drafting. Currently `claude-haiku-4-5` and `claude-sonnet-5` in `src/lib/anthropic.ts` — **re-verify at https://docs.claude.com/en/api/overview before building stages**; never append date suffixes to model ids.

## Layout

```
context/team.md                 hand-written context, inlined into every AI prompt
data/leads.db                   SQLite (gitignored); backup = copy this file
src/db/                         schema.ts, index.ts (sole connection owner), normalize
src/lib/                        keys, key-prompt, anthropic, search, render, sheet
src/pipeline/                   import-sheet, discover, preview, hunt, draft
src/app/                        /curate, /drafts, server actions, key gate
```

Stage files are verbs, ports (`src/lib`) are nouns.

## Do NOT

- Let the AI be the source of a company or any fact about one.
- Build automated sending, or add an SMTP/mail-API dependency.
- Add Docker, K8s, microservices, a job queue, Postgres, a vector DB/RAG, auth, or a cloud deploy.
- Move hunting before curation, or fire Playwright automatically.
- Write `verified`, or let a guessed email look found/verified.
- Have one stage import another, or write a field you don't own.
- Build a `contacts` table, snooze, or multi-user features before a real need.
- Persist or env-read the Anthropic key, or cache the client in a singleton.
- Write to the workbook in v1, rename `Potentail Sponsors`, or touch `Sponsor Care Packages` / `Misc.`.
- Cold-email a lead with a `sent` history row — especially a sheet `Accepted` (current sponsor).
- Design the UI like a marketing page.

Add complexity only when a real need shows up — never in anticipation.

## Open questions (ask before implementing)

1. **Hard exclusion list** — what must code always discard (geography, size, categories that never sponsor)? The enforcement point is fixed; the list isn't.
2. **What earns `verified`?** Until answered, nothing writes it.
3. **Hunting the imported leads** — ~170 `Need to reach out` rows land `accepted` without passing Curate, so auto-hunt-on-accept never fires for them. Hunt by selection in `/drafts`? In batches?
4. **Un-reject** — a mis-keyed `R` has no recovery after the undo window. Graveyard review screen?
5. **Spend ceiling** — nothing caps repeated discovery runs or auto-hunts.
6. **Relevance collapse** — if preview scores bunch around 0.5, sorting stops meaning anything. Detect it?
7. **Draft quality** — how do we judge "researched, not mail-merged"?

## Deferred (with revisit trigger)

- **Shared multi-member workspace** (hosting, sign-in, allowlist, lead ownership) — when a second person needs to triage.
- **Workbook write-back** — when the pipeline has statuses worth pushing back.
- **Automatic Playwright escalation** — when the `escalations` count shows the manual path is used a lot.
- Roles, activity view, reply tracking, analytics, contacts table, snooze.

## Current state (2026-12-14)

Only the API key gate exists (`src/lib/{keys,key-prompt,anthropic}.ts`, `src/app/{layout,key-gate}.tsx`, `src/app/actions/key.ts`), untested — **no `package.json`, Tailwind config, or `globals.css` yet**, so it doesn't run.

Build order:
1. Scaffold Next.js + Tailwind + shadcn; Drizzle schema, `src/db/index.ts` (WAL), normalize functions. Makes the gate runnable.
2. `import-sheet.ts` — before any discovery, or discovery burns Places calls re-finding the 336 known companies.
3. `context/team.md`.
4. `search.ts` + `render.ts` ports → `discover` → `preview` → `/curate` → `hunt` → `draft` → `/drafts`.
