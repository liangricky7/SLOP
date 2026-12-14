---
name: 'SLOP'
type: architecture-spine
purpose: build-substrate
altitude: initiative
paradigm: 'pipes-and-filters over a durable store'
scope: 'Whole-system invariants for SLOP v1 — local, single-operator sponsorship lead pipeline. Governs every pipeline stage, both UI surfaces, and the workbook import.'
status: final
created: '2026-08-03'
updated: '2026-08-25'
binds:
  - 'FR-1..FR-4 (Team Context)'
  - 'FR-5..FR-10, FR-35 (Discovery + Provenance)'
  - 'FR-11..FR-13 (Preview)'
  - 'FR-14..FR-20 (Curate)'
  - 'FR-21..FR-25, FR-36 (Contact Hunt)'
  - 'FR-26..FR-28 (Draft)'
  - 'FR-29..FR-31, FR-37 (Approve + Hand-off)'
  - 'INV-1..INV-6'
sources:
  - '_bmad-output/planning-artifacts/prds/prd-SLOP-2026-07-27/prd.md'
  - '_bmad-output/planning-artifacts/prds/prd-SLOP-2026-07-27/addendum.md'
  - 'CLAUDE.md'
  - 'CLAUDE-CONTEXT.md'
  - 'src/ (landed key gate, 2026-08-13)'
companions: []
---

# Architecture Spine — SLOP

## Design Paradigm

**Pipes-and-filters over a durable store.** The lead row *is* the pipe. `leads.status` is the program counter. Each stage selects the leads in a given state, does its work, writes its results, and advances the state. No stage ever calls another stage.

This is what lets a terminal-run batch stage and a UI-triggered per-lead stage cooperate through the database without either importing the other — the two halves of SLOP's execution model never meet in code.

| Layer | Lives in |
| --- | --- |
| Filters (stages) | `src/pipeline/` |
| Pipe (store + schema) | `src/db/` |
| Ports (external world) | `src/lib/` |
| Gates (human surfaces) | `src/app/` |

## Invariants & Rules

```mermaid
graph TD
  app["src/app — UI, server actions"]
  pipeline["src/pipeline — stages"]
  lib["src/lib — ports: anthropic, search, render, sheet"]
  db["src/db — schema + client"]
  ctx["context/team.md"]

  app --> pipeline
  app --> db
  pipeline --> lib
  pipeline --> db
  pipeline --> ctx
  lib --> db

  pipeline -.->|FORBIDDEN| app
  db -.->|FORBIDDEN| lib
  db -.->|FORBIDDEN| pipeline
```

Dependencies point one way: surfaces → stages → ports → store. Nothing below reaches up.

### AD-1 — Leads have exactly two insert paths, both carrying provenance

- **Binds:** all lead creation; FR-7, FR-8, FR-9, FR-35; INV-1
- **Prevents:** a model-suggested company reaching the store as if it were found; an unattributable row nobody can trace back
- **Rule:** only `src/pipeline/discover.ts` (real search-API result) and `src/pipeline/import-sheet.ts` (existing workbook row) may `INSERT` into `leads`. Every insert writes a non-null provenance recording which source produced it. No other module inserts — Preview, Hunt, and Draft may only `UPDATE`.

### AD-2 — Status is the program counter; stages never call stages

- **Binds:** every stage in `src/pipeline/`
- **Prevents:** a hidden pipeline buried inside a call chain, where state lives in a running function instead of a queryable table
- **Rule:** a stage selects the leads it is responsible for by `status`, does its work, and writes **only the fields AD-3 assigns it**. No module in `src/pipeline/` may import another module in `src/pipeline/`. Work in progress is visible by querying the table, never only by watching a process.
- **Note:** advancing `status` is *not* a stage's job in v1 — only the two insert paths and the operator write it (AD-3). Preview leaves a lead `discovered`; Hunt and Draft leave it `accepted`. A stage that wants the next stage to run says so by writing its own output fields, not by moving the program counter.

### AD-3 — One writer per field

- **Binds:** all stages and all server actions
- **Prevents:** two processes racing on the same column, which WAL does not protect against
- **Rule:** each field has exactly one writer.

| Fields | Sole writer |
| --- | --- |
| `id`, `companyName`, `website`, `provenance`, `discoveredAt` | Discovery *or* Import (insert only) |
| `sheetRow`, `notes`, `sponsorAsk`, `contactMethod`, `locality` | Import |
| `relevance`, `whyRelevant`, `category`, `previewBasis`, `previewEmail` | Preview |
| `status`, `knowsFsae`, `acceptedAt` | Operator keystroke (UI) |
| `contactName`, `contactEmail`, `contactConfidence`, `contactSource`, `huntedAt` | Hunt — unless AD-8 applies |
| `emails.subject`, `emails.body` (first write) | Draft |
| `emails.subject`, `emails.body` (edits), `emails.status`, `copiedAt`, `sentAt` | Operator |

Ownership of an email row transfers exactly once: Draft writes it at `status = 'drafted'` and never touches it again. Every later write is the operator's.

**`previewEmail` is Preview's, not Hunt's.** FR-11 has Preview keep any address already visible on the fetched page so Hunt never re-fetches it (INV-2) — but the contact fields belong to Hunt, so Preview cannot write them. It writes `previewEmail` instead; Hunt reads it as a starting point and is still the only writer of `contactEmail`. A contact built from it is labeled no stronger than `found`.

### AD-4 — Every connection opens WAL with a busy timeout

- **Binds:** every process that opens `data/leads.db`
- **Prevents:** a unit opening the file in default rollback-journal mode and locking the other process out — the Next server and a `tsx` script are separate processes on one file
- **Rule:** `src/db/index.ts` is the only place a connection is constructed. It sets `journal_mode = WAL` and a non-zero `busy_timeout` on every connection. No module may call `new Database(...)` directly.

### AD-5 — Page rendering sits behind a port; the expensive adapter is manual-only

- **Binds:** FR-22, FR-24; Preview and Hunt
- **Prevents:** Playwright leaking into stage code, and the browser rung firing without a human behind it
- **Rule:** all page fetching goes through a single `Renderer` interface in `src/lib/`. No pipeline module may import Playwright, Cheerio, or `fetch` for page retrieval directly. The cheap adapter (fetch + Cheerio) is the only one reachable automatically. The Playwright adapter is reachable **only** from an explicit per-lead operator action on a Dead End.
- **Dead End is a derived state, not a flag:** `huntedAt IS NOT NULL AND contactConfidence = 'none'`. `huntedAt` exists to separate *not yet hunted* from *hunted and found nothing* — without it, `none` means both, and the UI cannot tell which leads the escalation action applies to. No boolean `deadEnd` column.
- Each escalation is recorded on the lead, so how often the manual path is used is queryable. That count is the evidence that decides whether automatic escalation is ever worth building (see Deferred).

### AD-6 — Expensive stages run only on accepted leads, and stop when acceptance is withdrawn

- **Binds:** FR-21, FR-36; INV-2, INV-5
- **Prevents:** cost and blocking risk being spent on leads no human chose, and undo leaving orphaned work running
- **Rule:** Hunt and Draft select only `status = 'accepted'`. Hunt re-reads the lead's status before each expensive step and aborts if it is no longer `accepted`. No cancellation channel exists or is needed — undo writes the status back and the hunt notices.

### AD-7 — Confidence is stored, never inferred, and never upgraded downstream

- **Binds:** FR-23, FR-25, FR-29; INV-3
- **Prevents:** two surfaces computing confidence differently, and a guessed address rendering as a verified one
- **Rule:** `contactConfidence` is written once by whoever wrote the contact. No consumer may recompute, infer, or raise it. `verified` has **no producer in v1** — PRD §13 Q5 is unanswered, so no code path may write that value until it is.

### AD-8 — A manually entered contact ends hunting for that lead

- **Binds:** FR-25; INV-3
- **Prevents:** a machine silently overwriting something a person typed
- **Rule:** writing a manual contact is terminal for that lead's hunt. A running hunt aborts on its next status check; if it completes first, its result is **discarded**, not merged and not compared on confidence.

### AD-9 — The Anthropic key is per-process, in memory, for one process lifetime [ADOPTED]

- **Binds:** every process; already implemented in `src/lib/keys.ts`
- **Prevents:** a stage silently satisfying the gate from a stray `.env.local` entry or an on-disk auth profile
- **Rule:** `src/lib/keys.ts` is the only source of the key, and deletes `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from `process.env` at load. Clients are constructed per call with an explicit `apiKey` and never cached in a module singleton. The key is never written to disk, SQLite, a log line, an error message, or the browser.

### AD-10 — De-duplication spans every status, including rejected

- **Binds:** FR-9, FR-17; INV-4
- **Prevents:** a rejected company quietly returning on the next Discovery run — the failure that makes the Graveyard worthless
- **Rule:** the de-dup check queries `leads` with **no status filter**. Rejection is permanent; the only reversal is the immediate undo in FR-18.

### AD-11 — The workbook is read-only in v1

- **Binds:** the OneDrive workbook; import-sheet
- **Prevents:** an unproven write path spawning OneDrive conflicted copies or destroying dropdown validation on a file the team depends on
- **Rule:** `import-sheet.ts` opens the workbook read-only. No module writes to the `.xlsx`. The sheet name `Potentail Sponsors` is matched exactly, typo included. `Sponsor Care Packages` and `Misc.` are never read or touched.

### AD-12 — SLOP never transmits email

- **Binds:** all; INV-6, PRD §10.1
- **Prevents:** the compliance and deliverability posture the whole design rests on being lost to one convenience commit
- **Rule:** no SMTP client, mail API, scheduler, or send integration may enter the dependency tree. Hand-off is the operator copying text. Enforced by absence.

### AD-13 — Both insert paths share one identity key

- **Binds:** AD-1's two insert paths; FR-9; the workbook import
- **Prevents:** the failure that makes importing the sheet pointless — Discovery normalizing `Acme Inc.` one way and Import normalizing it another, so the 336 known companies never match and Discovery re-finds and re-pays for every one of them
- **Rule:** one exported `normalizeCompany()` and one `normalizeDomain()` live in `src/db/`, and every de-dup comparison and uniqueness constraint uses them. Company normalization is lowercase, punctuation stripped, and the trailing legal suffixes `Inc` / `LLC` / `Co` / `Corp` / `Ltd` removed. The identity key is the normalized name **plus** the normalized website domain; a lead with no website falls back to name alone. Neither insert path may hand-roll its own comparison.

### AD-14 — Team Context is read per invocation and fails loudly

- **Binds:** FR-1, FR-2; every AI-invoking stage
- **Prevents:** one stage caching `context/team.md` at module load while another re-reads it — so an edit takes effect in some stages and not others, invisibly. And the worse failure: a stage proceeding with an empty prompt when the file is missing, which turns every INV-1 guarantee into a model writing from nothing.
- **Rule:** each AI-invoking stage reads `context/team.md` at invocation. No module caches it, and no module holds it in a module-level constant. A missing or empty file is a hard error naming the file — never a silent fallback to an empty prompt. Discovery reads the structured facts and bucket definitions; Draft reads the prose narrative and sponsorship framing; both come from the one file.

### AD-15 — Hard exclusions are a filter after the model, never an instruction inside it

- **Binds:** FR-4; Discovery, Preview
- **Prevents:** exclusions living only in prompt text, where a model that finds a compelling reason will override them — the exact failure the PRD separates prose judgment from code rules to avoid
- **Rule:** hard exclusions run in code on the model's output, after it returns. A company matching one is discarded regardless of the score it was given. The exclusion set is enumerable and testable without invoking a model. Prose criteria in the Team Context express *soft* judgment only; anything that must never be violated lives here instead.
- **Note:** the exclusion list itself is unanswered (PRD §13 Q1) — the enforcement *point* is fixed now so the list can drop in later without moving.

### AD-16 — Editing an approved draft returns it to `drafted`

- **Binds:** FR-37, FR-31; INV-5
- **Prevents:** the approved text and the read text drifting apart — a Member approves, edits, copies, and sends something no human ever approved, which defeats human gate #2 while appearing to satisfy it
- **Rule:** any write to `subject` or `body` sets `status` back to `drafted`. Copy is unavailable while `drafted`. Approval is per-draft and explicit — never defaulted, never batched, never a side effect of generation. Killing a draft deletes the row rather than moving it to a status; its lead stays `accepted` and can be drafted again.

## Consistency Conventions

| Concern | Convention |
| --- | --- |
| Naming | Stage files are verbs: `discover.ts`, `preview.ts`, `hunt.ts`, `draft.ts`, `import-sheet.ts`. Ports are nouns: `anthropic.ts`, `search.ts`, `render.ts`, `sheet.ts`. DB columns camelCase, matching Drizzle schema fields. |
| Ids | Lead and email ids are application-generated opaque strings, stable across a sheet re-import. |
| Provenance | One shape for all three sources, so a reader never parses per-source variants: `{ source: 'places' \| 'web' \| 'sheet', query, retrievedAt, ref }` — `ref` is the Places place_id, the result URL, or the sheet row number. Never null (AD-1). |
| Dates | Stored as ISO-8601 UTC strings. `acceptedAt`, `sentAt`, `copiedAt` are the metric-bearing timestamps and are never backfilled. |
| Status enums | `leads.status`: `discovered \| accepted \| rejected`. `emails.status`: `drafted \| approved \| sent \| replied`. `contactConfidence`: `verified \| found \| guessed \| none`. Normalize sheet status casing on read. |
| AI output | Every model call uses tool use / structured output and returns parsed JSON. No stage parses prose. Bulk work (query planning, Preview scoring) uses the small model; Draft uses the strong one. |
| Errors | A stage that fails partway commits what completed and leaves the store consistent. No lead reaches a Deck without a Preview. |
| Config | Service keys (`TAVILY_API_KEY`, `GOOGLE_MAPS_API_KEY`) in `.env.local`. The Anthropic key is never in env — see AD-9. |
| Scraping | Requests identify themselves honestly, respect rate limits, and back off. No bypassing access controls, paywalls, or bot protection. |
| Accessibility | Visible keyboard focus throughout; reduced motion respected; confidence distinguished by more than color alone. |

## Stack

| Name | Version |
| --- | --- |
| Next.js (App Router) | 16.3.0 |
| better-sqlite3 | 13.0.3 |
| Drizzle ORM | 0.45.2 |
| Model ids — `claude-haiku-4-5` (bulk), `claude-sonnet-5` (drafting) | exact strings; never date-suffixed |
| TypeScript / Node, Tailwind, shadcn/ui, drizzle-kit, @anthropic-ai/sdk, ExcelJS, Cheerio, Playwright, tsx | **not pinned** — resolve at scaffold time |

The four pinned rows were verified against the live registry on 2026-08-15; the model ids against the Claude API catalog on 2026-08-16. The rest are deliberately unpinned rather than asserted from memory — pin them in `package.json` when Epic 1 scaffolds, and treat that file as the source of truth thereafter.

## Structural Seed

### Pipeline

```mermaid
stateDiagram-v2
  [*] --> discovered: discover.ts (search APIs)
  [*] --> accepted: import-sheet.ts (vetted sheet rows)
  [*] --> rejected: import-sheet.ts (sheet Rejected)
  discovered --> discovered: preview.ts scores
  discovered --> accepted: operator accepts
  discovered --> rejected: operator rejects
  accepted --> accepted: hunt.ts, then draft.ts
  accepted --> discovered: operator undo
  rejected --> [*]: permanent (AD-10)
```

Sheet rows land as `accepted` and skip Curate — they are already human-vetted. `Accepted` in the sheet means *current sponsor*: imported, never cold-emailed.

### Entities

```mermaid
erDiagram
  LEADS ||--o| EMAILS : "drafted for"
  LEADS {
    string id PK
    string companyName
    string website
    string provenance
    string status
    real relevance
    string previewEmail
    string contactEmail
    string contactConfidence
    string huntedAt
    int sheetRow
    string sponsorAsk
    string contactMethod
    string locality
  }
  EMAILS {
    string id PK
    string leadId FK
    string subject
    string body
    string status
  }
```

Contact fields stay **flat on the lead**. A `contacts` table is forbidden until Hunt actually produces multiple keepable candidates per company.

### Tree

```text
SLOP/
  context/team.md          # hand-written, inlined into every AI prompt
  data/leads.db            # SQLite, gitignored
  src/db/                  # schema.ts, index.ts (sole connection owner — AD-4)
  src/lib/                 # keys, key-prompt, anthropic, search, render, sheet
  src/pipeline/            # discover, preview, hunt, draft, import-sheet
  src/app/                 # /curate, /drafts, server actions, key gate
```

### Operational envelope

Runs on one laptop under `next dev`. No deploy, no CI, no container, no hosted database, no background scheduler. Batch stages are invoked from a terminal (`npx tsx --env-file=.env.local src/pipeline/<x>.ts`) and prompt for the key on stdin; per-lead stages are server actions using the key held by the server's own gate. Both halves talk only through `data/leads.db`. Backup is copying that file.

## Capability → Architecture Map

| Capability | Lives in | Governed by |
| --- | --- | --- |
| Team Context (FR-1..4) | `context/team.md` | AD-14, AD-15 |
| Discovery + Provenance (FR-5..10, 35) | `pipeline/discover.ts` | AD-1, AD-2, AD-10, AD-13, AD-15 |
| Workbook import | `pipeline/import-sheet.ts`, `lib/sheet.ts` | AD-1, AD-11, AD-13 |
| Preview (FR-11..13) | `pipeline/preview.ts` | AD-3, AD-5, AD-14, AD-15 |
| Curate — gate 1 (FR-14..20) | `app/curate` | AD-3, AD-6, AD-10 |
| Contact Hunt (FR-21..25, 36) | `pipeline/hunt.ts`, `lib/render.ts` | AD-5, AD-6, AD-7, AD-8 |
| Draft (FR-26..28) | `pipeline/draft.ts` | AD-2, AD-6, AD-14 |
| Approve + hand-off — gate 2 (FR-29..31, 37) | `app/drafts` | AD-7, AD-12, AD-16 |
| API key gate | `lib/keys.ts`, `lib/key-prompt.ts`, `app/layout.tsx` | AD-9 |

## Deferred

- **Shared multi-member workspace** — FR-32, FR-33, FR-34, FR-38, FR-39 and everything they imply: hosting, a hosted store, LSU Google sign-in, an allowlist, lead ownership, release, takeover, and claim concurrency. Cut for v1 on PRD §7.1's own instruction that sharing is the layer to cut last and that a build dropping it should revisit the §12 overturns. **Revisit when** a second person needs to triage leads. That is the trigger, and it reopens host and store together.
- **Workbook write-back** (`sync-sheet.ts`) — nothing to sync until the pipeline produces changes. Carries the whole risky half: lock-file detection, in-place cell edits, temp-file atomic rename, row identity via column O. **Revisit when** v1 has produced statuses worth pushing back — and prove dropdown-validation survival in ExcelJS before committing.
- **Automatic browser escalation** — Playwright ships wired to a manual action only (AD-5). **Revisit when** SM-5 contact coverage shows the manual path is being used often enough to be worth automating.
- **`verified` confidence** — the enum value has no producer until PRD §13 Q5 defines what earns it (AD-7).
- **Un-reject / Graveyard review surface** — PRD §13 Q6. Rejection is permanent with only immediate undo; a mis-keyed `R` currently has no recovery.
- **Spend ceiling** — PRD §13 Q2. Nothing caps repeated Discovery runs. Lower risk at single-operator scale than the PRD assumed, since the one person spending is the one paying attention.
- **Hard exclusions in code** — FR-4 needs its actual list; PRD §13 Q1.
- **Roles, activity view, reply tracking, per-bucket analytics, a contacts table, snooze** — PRD §7.2, unchanged.
