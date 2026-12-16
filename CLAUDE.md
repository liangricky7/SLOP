# CLAUDE.md

The whole spec for SLOP (Sponsorship Lead Outreach Pipeline). Read it before any non-trivial work. The planning history (PRD, architecture spine, reviews) lives in git at commit `befe55c` if you ever need the reasoning behind a rule. This file wins over it.

## What this is

An internal tool for **LSU TigerRacing** (Formula SAE Electric) that finds potential sponsor companies, drafts personalized outreach emails, and keeps the team's **year-over-year record of who was contacted and who sponsored**. **One organization, a few members** (the sponsorship/PR people), used in bursts during outreach campaigns. Not a product, not multi-tenant.

It is expected to **merge into a larger TigerRacing software system**. So identity and hosting are borrowed, not owned: sign-in here is a dev-only stand-in (see Identity), and nothing outside `src/lib/auth.ts` may know how a user signed in.

It is a **CRM pipeline with a data spine, not a magic email button**: a company enters as a row and moves through stages until it exits as an approved email. The store — a memory of every company, every season's outreach, and what was decided about it — is the product; the email is the exit.

## Governing principle — do not violate

**AI at the edges, reliable machinery in the middle.** The LLM *plans* searches and *scores / extracts / writes*. Real APIs (Google Places, web search) and the team's spreadsheet do the *finding*. A model is a great writer and a decent judge of text; it is not a database and not a search engine.

Invariants — every feature is subordinate to these:
1. **Provenance.** No company enters the store unless a real API or the workbook produced it, and **no fact about a company originates with the model**. Every company-specific claim (in `whyRelevant` or a draft's hook) must trace to retrieved text: the fetched page or the API record. No retrieved fact → fall back to generic framing, never invent.
2. **Cheap before expensive.** Shallow work on everything; slow/costly/blockable work only on human-accepted leads, and it stops if acceptance is withdrawn.
3. **Confidence over certainty.** Label uncertainty instead of resolving it. A guessed email never looks verified, in data or UI.
4. **Permanent rejection.** A rejected company never resurfaces on its own. Two reversals only: the immediate undo (by the member who rejected it, within 10 minutes), and a deliberate **Un-reject** on `/companies`. A company rejected in Search goes back to Search, undecided. Any other (accepted first, or imported) comes back as an accept by the member who presses it (they own it, it's recorded as theirs, its hunt starts).
5. **Human gates are real.** A member decides what gets pursued (Curate) and what gets sent (Approve). Neither may be defaulted, batched, or auto-confirmed. Every gate decision records **who** made it.
6. **Sending is manual.** SLOP never transmits email (deliverability + CAN-SPAM). Enforced by absence: no SMTP, mail API, or scheduler in the dependency tree.
7. **One voice per company.** Two members must never email the same company in the same season. Every accepted lead has one owner; only the owner drafts, approves and marks sent.

## The flow

```
import-sheet ─┐
discover ─────┴─► preview ─► [MEMBER: Curate] ─► hunt ─► draft ─► [OWNER: Approve] ─► copy → Gmail (manual) ─► mark sent (season recorded)
```

**Pipes-and-filters over a durable store.** The lead row *is* the pipe; `leads.status` is the program counter. Each stage selects leads by state, does its work, writes **only its own fields**. **No stage imports another stage.** Stages never advance `status` — only the two insert paths and members' actions write it.

How stages run, split by cardinality:
- **Batch stages** (`import-sheet`, `discover`, `preview`) — terminal scripts: `npx tsx --env-file=.env.local src/pipeline/<x>.ts`. Each calls `boot()` first. `discover` + `preview` also run from the **Search for companies** button on `/curate` (server action `search`, the server's key, one search at a time per server).
- **Per-lead stages** (`hunt`, `draft`) — triggered by server actions in the UI, using the key held by the Next server.

The Next server and tsx scripts are separate processes on one Postgres database (Supabase); they cooperate only through the database.

### Stage by stage

- **Discover** — AI writes a *search plan* (queries grouped by bucket, never company names) from `context/team.md` → queries fire at Places (local buckets) and Tavily (national/firm buckets) → normalize, de-dup against **every** row regardless of status, insert as `discovered`. Batch default 20, adjustable; report a shortfall, never pad. **Hard exclusions are a code filter**, never prompt text, and they run **in discover, before insert**, on what the API record already says (location, Places types, domain) — so an excluded company never costs a preview call. Only a rule that needs Preview's `category` runs after Preview. A match is discarded whatever its score. The list (decided 2026-12-15) lives in `src/pipeline/exclusions.ts`: **schools, universities and student/FSAE teams** (peers, not sponsors) and **government and nonprofits** (`.edu`, `.gov`, `.mil`, `.org` domains; Places school/government/worship types; names like *University*, *Foundation*, *Association*).
- **Preview** — cheap pass on every new lead: fetch the site (cheap renderer only), regex any listed email into `previewEmail` and any phone, contact form or donation/sponsorship request link into `previewPhone` / `previewFormUrl` / `previewFormKind` (same `channels()` rules as Hunt, homepage only; the Search screen shows them), set `category`, `relevance` 0–1, one-line `whyRelevant`. If the site can't be fetched, score from API metadata and set `previewBasis = 'metadata'`; the UI must mark those scores. No lead reaches Curate without a preview.
- **Curate** (`/curate`, gate 1) — see Frontend. Accepting makes you the lead's owner.
- **Hunt** — **starts automatically on accept, and on Take over of a lead that hasn't been hunted** (the action kicks it off in the background; the click never waits). Take over is how the imported leads, which skip Curate, get hunted. Runs only on `accepted` leads and **re-reads status before each expensive step, aborting if it's no longer accepted** — that's how undo cancels it; no cancellation machinery. Ladder, cheapest first:
  0. `previewEmail` if Preview already found one (don't re-fetch); Preview's phone/form come along with it
  1. homepage fetch: `mailto:` links, visible addresses
  2. obvious contact/about/team/sponsorship/giving pages the homepage links to on the same host (link-only; SLOP never probes unlinked paths)
  3. model *extraction* over fetched HTML (name + role + email that are on the page) — **only if rungs 0–2 found no address**; a found address ends the ladder
  4. Playwright render — **manual only**, a per-lead button on a dead end (or a lead whose site the plain search couldn't open); each use increments `escalations`

  On every page it reads, hunt also keeps a **phone** and one **web form**, by code only, never the model. A **donation/sponsorship request route** (a request or giving page on their own site, or a known giving portal it links to) beats a same-site **contact form**: it's the route the company asked for. A found address still ends the ladder; channels from the pages read so far are kept with it. Rung 0 fetches nothing, so it finds none.

  Sets `huntedAt` when done. No email, phone or form → **Dead End**: kept, flagged in `/drafts`, never hidden or dropped.
- **Draft** — only for leads the owner explicitly selects. **Fill-in-the-blank templates, not free writing.** Hand-written templates live in `context/templates/`, read per invocation like `team.md`: fixed text (introduction, value pitch, sponsor-packet offer) with a few named slots. There is one template per value pitch, each in a knows-FSAE and a doesn't-know version; code picks the version by `knowsFsae` (true = assumes FSAE familiarity; false = explains FSAE before the ask). The model sees team narrative from `team.md`, the company's retrieved text, `sponsorAsk`, `notes` and `locality`, and returns JSON: which value-pitch template fits, plus a one- or two-sentence `hook` about the company. Code fills the slots (contact name when known, company name, hook) and assembles the email — **the model never writes the rest of it**. Hook from retrieved facts only; no usable fact → the template's generic line stays. The model also reads `context/writing.md` (how a hook should read, distilled from the humanizer and stop-slop skills); a hook with a known AI tell (`AI_TELLS` in `draft.ts`: dashes, "not just", praise words) is dropped for the generic line too. Must branch on `contactMethod`: a `Contact form` lead is drafted only once its form link is known (`contactFormUrl`, from hunt or typed by the owner), and that draft goes into the form, not Gmail. **Refuse any lead with a `sent` email in the current season, and any lead whose sponsor status this season is `sponsor` or `declined`.** A company with an earlier season is a **renewal**: every template carries a `{{history}}` slot in front of the hook, and code fills it from `context/renewal.md` with the line for the company's state: `in_talks` this season first, else its latest earlier season (sponsor > declined > in talks > replied > contacted); empty on a first contact. The state comes from the database, never the model; `standing()` in `draft.ts` decides, and the rollover test drives it across August 1.
- **Approve** (`/drafts`, gate 2) — see Frontend.

### Contact confidence

| Label | Meaning |
|---|---|
| `verified` | **No producer yet.** Nothing — hunt or human — may write it until we define what earns it. The database check constraint refuses it until then |
| `found` | Address appears literally on a page the company controls. Cap for anything built from `previewEmail` |
| `guessed` | Inferred pattern (`first.last@domain`). Common, often wrong |
| `none` | No usable address |

Confidence labels the **email only**. `contactPhone` and `contactFormUrl` carry no label: they are stored only as written on a company page (or a portal it links to) or as typed by a member, never guessed. **Dead End** is derived, no flag column: `huntedAt IS NOT NULL AND contactEmail, contactPhone, contactFormUrl are all null`. A lead with a phone or form but no email is reachable, not a Dead End.

Confidence is stored by whoever wrote the contact and **never recomputed or raised downstream**. When unsure between `found` and `guessed`, pick `guessed` — SLOP never sees a bounce, so nothing will ever correct it. A member can enter a contact manually (`found`/`guessed`/`none` only, plus an optional phone and form link, `contactSource = 'manual'`); **a manual contact ends hunting for that lead** — a hunt that finishes afterwards is discarded, not merged.

### Seasons

A **season** is TigerRacing's outreach year, labelled like the workbook: `2026-27`. It starts **August 1**; changing that is a one-line edit. `seasonOf(date)` in `src/db/season.ts` is the only place that turns a date into a season; nothing else does date math on seasons.

Per company, per season, two things are tracked:
- **Contact status** — derived, never stored: `not contacted` (no sent email that season) → `contacted` (a sent email) → `replied` (an email marked replied).
- **Sponsor status** — stored in `sponsorships`, one row per company per season, only when there's something to say: `in_talks | sponsor | declined`. No row = prospect.

## Architecture rules

```
src/app  →  src/pipeline  →  src/lib  →  src/db        (nothing points back up)
```

- **Two insert paths into `leads`:** `discover.ts` and `import-sheet.ts`, and every insert writes non-null provenance. Everything else only `UPDATE`s leads.
- **One writer per field:**

  | Fields | Sole writer |
  |---|---|
  | `id`, `companyName`, `website`, `nameKey`, `domain`, `provenance`, `discoveredAt` | Discover or Import (insert) |
  | `sheetRow`, `notes`, `sponsorAsk`, `contactMethod`, `locality` | Import |
  | `relevance`, `whyRelevant`, `category`, `previewBasis`, `previewEmail`, `previewPhone`, `previewFormUrl`, `previewFormKind` | Preview |
  | `status`, `knowsFsae`, `acceptedAt`, `acceptedBy`, `rejectedAt`, `rejectedBy` | A member (UI) |
  | `ownerEmail` | Set to the accepter on accept; changed only by an explicit **Take over** (UI) |
  | `contactName`, `contactRole`, `contactEmail`, `contactConfidence`, `contactSource`, `contactPhone`, `contactFormUrl`, `contactFormKind`, `huntedAt`, `escalations` | Hunt — or a member, via manual entry |
  | `emails.subject`, `emails.body` (first write) | Draft — then never again |
  | email edits, `emails.status`, `approvedAt`, `approvedBy`, `copiedAt`, `sentAt`, `sentBy`, `emails.season` | The owner (UI) — or Import for history rows |
  | `sponsorships.*` | Import (2026-27 rows from the sheet), then members (UI) |

- **Concurrent members:** every gate write is a conditional update on the state the member saw (`UPDATE … WHERE status = 'discovered'`). Zero rows updated means someone else got there first: the UI drops the row and says who decided, never overwrites.
- **One DB connection owner:** `src/db/index.ts` is the only place a connection is built (Drizzle over `postgres`, one pool per process, `DATABASE_URL` from `.env.local`; with Supabase's transaction pooler set `prepare: false`). Schema pushes go through Supabase's session pooler instead (`drizzle.config.ts`), because drizzle-kit needs prepared statements. Nobody else opens a connection or imports a Supabase client for data. Multi-row writes that must land together use a transaction.
- **Database is server-only.** The browser never talks to Supabase for data. **Enable RLS on every table with no policies**, so Supabase's auto-generated public API can read nothing; the app connects as the database owner, which bypasses RLS.
- **One identity rule:** `normalizeCompany()`, `normalizeDomain()` and `sameCompany()` in `src/db/normalize.ts` are the only de-dup comparison. Company: lowercase, fold accents, `&` → `and`, delete apostrophes and periods, other punctuation → space, drop trailing `Inc`/`LLC`/`Co`/`Corp`/`Ltd`. Every lead stores `nameKey` and `domain` (the registrable domain: `locations.acme.com` → `acme.com`). Two companies are the same when their `nameKey`s match and their domains don't disagree — a missing domain on either side still matches, because many workbook rows have no website. A social or directory profile (Facebook, LinkedIn, Yelp…) counts as no domain. If Import and Discover compare differently, the 336 sheet companies never match and Discovery re-pays for all of them.
- **Renderer port:** all page fetching goes through one `Renderer` interface in `src/lib/render.ts`. No pipeline module imports `fetch`/Cheerio/Playwright for pages directly. The cheap adapter is the only automatic one.
- **Identity port:** `src/lib/auth.ts` exports `currentMember(): Promise<{ email, name } | null>` and is the **only** module that knows how sign-in works. Everything else identifies people by **email** (stored as text, no users table), so swapping in the TigerRacing system's identity later is a one-file change.
- **Team context is read per invocation:** every AI stage reads `context/team.md` when it runs — never cached in a module constant. Missing or empty file is a hard error naming the file.
- **Structured output everywhere:** every model call uses tool use / structured output and returns JSON. No stage parses prose.
- **Pay only for thinking that helps:** thinking bills as output, the expensive side. SLOP is meant to be functionally free, so **every** call — query planning, preview scoring, contact extraction, the draft hook — runs with thinking **disabled**. Turn it on for one stage only if a test shows that stage needs it.
- **Prompt order is cache order:** `team.md` goes **first** in every prompt, byte-identical, with a `cache_control` breakpoint after it; everything per-lead comes after. Batch stages call the model **one lead at a time**, not in parallel — a cache entry only becomes readable once the first request has started answering, so parallel calls all pay full price. (The prompt cache lives at Anthropic; it doesn't break "read per invocation".)
- **Partial failure stays consistent:** a stage that dies partway commits what finished.
- **Scraping is polite:** honest user agent, rate limits, back off. Never bypass access controls, paywalls, or bot protection.

## Data model

Three tables: `leads`, `emails`, `sponsorships`. Ids are app-generated opaque strings; timestamps are `timestamptz` (UTC); people are referenced by email. Schema ships via `npx drizzle-kit push` (no migration files).

- `leads.status`: `discovered | accepted | rejected` (no snooze). `leads.ownerEmail` null until accepted; imported leads start unowned.
- `provenance` (`jsonb`): `{ source: 'places' | 'web' | 'sheet', query, bucket, retrievedAt, ref, record? }` — `ref` = Places place_id, result URL, or sheet row; `record` = the API result's own title and excerpt (Discover only), the retrieved text Preview may quote when the site can't be read.
- `previewBasis`: `fetched | metadata`. `contactSource`: `preview | hunt | manual`.
- `contactFormKind`: `contact | donation` (donation = their own donation/sponsorship request page or portal, the preferred route). Set exactly when `contactFormUrl` is (check constraint).
- `emails.status`: `drafted | approved | sent | replied`. A copied-but-deferred draft is `approved` + `copiedAt` set — that pair is the Unresolved Queue. Killing a draft deletes the row. History rows from Import have no subject or body. `emails.season` is written when the email is marked sent (`seasonOf(sentAt)`), or by Import for history rows (the workbook's season, even when its Date cell is blank).
- `sponsorships`: `{ id, leadId, season, status: 'in_talks' | 'sponsor' | 'declined', note, updatedAt, updatedBy }`, unique on `(leadId, season)`.
- Contact fields stay **flat on the lead**: one email, one phone, one form link. No `contacts` table until hunt actually produces multiple keepable contacts per company.
- `acceptedAt`, `copiedAt`, `sentAt` are the metric timestamps — never backfilled.

## The spreadsheet (outreach history)

The team tracks outreach in a shared OneDrive workbook. It is the **source of prior contact**, not the store. **Postgres is the engine; the workbook is an interface.**

```
~/Library/CloudStorage/OneDrive-LouisianaStateUniversity/MIE Global-TigerRacing - 2027/
  Administration/Finances + Sponsorships/Sponsorship Forms/
  Sponsorships Excel + Packet/26-27 Sponsorships.xlsx
```

Sheet **`Potentail Sponsors`** — typo is real, match it exactly, never "fix" it. 336 companies, headers in row 1, columns A–N. Never touch `Sponsor Care Packages` or `Misc.` (Misc. + column AG feed a dropdown).

**v1 is import-only.** `import-sheet.ts` opens the workbook read-only (ExcelJS) on the laptop that has it and runs **before any discovery**, so de-dup is seeded from day one. Every row it writes belongs to season `2026-27` (from the file name). Status is case-inconsistent — normalize on read:

| Sheet status | → lead | + email history row | + sponsorship (2026-27) |
|---|---|---|---|
| `Need to reach out` (172) | `accepted`, unowned | — (pre-vetted, skips Curate) | — |
| `Reaching out` (148) | `accepted`, unowned | `sent`, `sentAt` = Date column | — |
| `Accepted` (8) | `accepted`, unowned | `sent` | `sponsor` — **current sponsor, never cold-email** |
| `Rejected` (8) | `accepted`, unowned | `sent` (they were asked) | `declined` — the company said no; not draftable this season, back in play next season |

Only model columns the pipeline uses: `Notes` → `notes`, `Value` → `sponsorAsk` (best drafting input in the file), `Contact Method` → `contactMethod` (~100 are `Contact form`), `Local`/`National` → `locality`, plus `sheetRow`.

**Write-back (`sync-sheet.ts`) is deferred.** When it's built, three rules are load-bearing: (1) sync is an explicit batched command, never per-mutation — that's what stops OneDrive conflicted copies; (2) refuse to write while `~$26-27 Sponsorships.xlsx` lock file exists; (3) edit cells in place and write via temp file + atomic rename — never regenerate the workbook. Write back only `Status`, `Date`, `Primary Contact Information`, `Website`; store lead id in free column **O** for row identity. Prove dropdown validation survives ExcelJS before committing to it.

## Team context (`context/team.md`)

Hand-written, the single source of truth every AI step reads. Two shapes in one file, deliberately: **structured facts** for the query planner, **prose narrative** for the email writer.

Contents: identity (LSU TigerRacing, FSAE **Electric**, 12+ years, LSU's premier engineering team); roster and subteams; history and milestones; 501(c)(3) and tax-deductibility; what a sponsor gets (ROI) and ask tiers; brand narrative; **bucket definitions + prospect criteria** in prose with examples. Retune discovery by editing prose, not code. If you find yourself writing ever-more-emphatic prohibitions in it, that rule wants to be a code filter. Source assets: the sponsorship packet and the two cold-email templates (knows-FSAE / doesn't), which become the first files in `context/templates/`.

## Identity (dev-only sign-in)

Members sign in so gate decisions and ownership have a name on them. **The sign-in mechanism is temporary scaffolding** until SLOP merges into the TigerRacing system, which will supply identity.

- Dev: Supabase Auth with Google OAuth, via `@supabase/ssr`, **server-side only**. Allowed members = the comma-separated `ALLOWED_EMAILS` in `.env.local`, signed in through **Google** with a confirmed address; anyone else is refused after sign-in. Keep Supabase's Email provider off.
- All of it lives in `src/lib/auth.ts` plus the callback route `src/app/auth/callback/route.ts`; `src/proxy.ts` only calls `refreshSession()` from it (server components can't write the refreshed session cookie). Nothing else imports Supabase Auth. Until `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set, `auth.ts` falls back to a stand-in: the first `ALLOWED_EMAILS` entry is the member. No roles, no invites, no profile pages, no member table.
- The root layout checks `currentMember()` per request (after the key gate) to show the sign-in screen; the data-layer guard enforces it, as for the key.
- Batch scripts run as the person at the terminal and record no member; their provenance is enough.

## API key gate

**Nothing runs until an Anthropic API key is typed into the running process, and the key dies with the process.** Never written to disk, the database, logs, error messages, cookies, or the browser, and never read from the environment.

- `src/lib/keys.ts` — holds the key on `globalThis` (survives HMR) and **deletes `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from `process.env` at load**, so a stray `.env.local` entry or `ant auth login` profile can't satisfy the gate.
- `src/lib/anthropic.ts` — builds a client per call with an explicit `apiKey`. **Never cache the client in a module singleton** (it outlives `clearKey()`).
- `src/app/layout.tsx` — checks `hasKey()` per request and shows the gate instead of the UI. **That is the UI only**: a Next layout doesn't stop pages or server actions from running or from sending data. Every data read and every server action calls one guard in the data layer that requires the key (and, once sign-in exists, the member) before touching the database.
- `src/lib/key-prompt.ts` — `boot()` prompts on a TTY with echo off; refuses piped stdin (shell history).

Each process holds its own key — the Next server and each tsx run prompt separately. On a shared server the first member to unlock it unlocks it for everyone until restart. This only works on a **long-running** Node server, not serverless (see open questions). Tavily / Google Places keys, `DATABASE_URL` and the Supabase Auth keys stay in `.env.local`.

## Frontend

Server components to read, server actions to mutate. **No hand-built REST layer, no client data-fetching library, no Supabase client in the browser.**

**`/curate`** (gate 1) — `status = 'discovered'` leads with a preview, sorted by `relevance` desc. Card: name, category, website, `whyRelevant`, relevance (tabular figures, degraded basis marked), source. Lives or dies on speed:
- `A` accept (`knowsFsae` false — the safe default), `F` accept (`knowsFsae` true), `R` reject, `J`/`K`/arrows move. Shortcuts visible; everything also mouse-reachable.
- One keystroke = one decision. No confirms, no modals. Undo, not "are you sure?".
- Optimistic clear on keypress; a failed mutation restores the row and says so. A lead another member already decided disappears with "Already accepted by <name>".
- Empty state tells you how to run discover.

**`/drafts`** (gate 2) — accepted leads and their drafts. Defaults to **My leads**; a toggle shows everyone's, with the owner on each row.
- `contactConfidence` labeled on every lead by **more than color**; Dead Ends flagged, with the manual Playwright button and manual contact entry.
- Unowned leads (all imports start here) show **Take over**; drafting needs an owner. Taking over someone else's lead names the previous owner in the confirmation toast.
- The draft view shows the company's **season history** (contact and sponsor status per season) above the editor.
- The owner selects leads to draft. Draft view: editable subject/body. **Editing is the main path**: a lead is drafted once, and changes are made by hand in the editor. Regenerating is a deliberate secondary action (it costs a new model call), never the default way to fix a draft.
- **Approve** is explicit, per draft, never batched. **Copy email is disabled until approved.** Any edit to an approved draft returns it to `drafted`.
- After copy the owner must resolve: **Mark sent** (sets `sentAt`, `sentBy`, `season`) or defer (stays in the visible Unresolved Queue). Optionally mark `replied` later.
- A draft goes into their **web form** instead of Gmail when the sheet says `Contact form`, when the form is a donation/sponsorship request page, or when there's no address. The editor says so and offers **Open their contact form / donation request page** beside Copy email; Mark sent then means submitted.
- A Dead End's **Search their site in a real browser** runs rung 4 (Playwright via the `browser` renderer), owner only, and counts each use in `escalations`.
- **Kill draft** deletes it (lead stays accepted). **Reject lead** sends it to the graveyard from here too.
- Buttons name their effect and keep that name throughout.

**`/companies`** — the year-over-year record. Read-mostly. Two tabs: **Following** (default: accepted companies, the ones members care about; the shown season and the one before) and **All companies** (the archive: every company in the store, whatever its pipeline status, every season). Two views: a compact **Table** (one line per company) and a **Board** (a column per sponsor status in the shown season).
- One row per company: name, owner, pipeline status (archive only), and one column per season (newest first) showing contact status and sponsor status in words.
- A **season picker** (default: current season) drives the summary counts — contacted, replied, sponsors, declined, not contacted — and each count is a filter.
- Filter by contact status, sponsor status, pipeline status and owner; search by name; sort by name, last contacted, or sponsor status; group by sponsor status or contact status.
- Sponsor status is editable inline per season (writes `sponsorships`, records who). Contact status is not editable — it's derived from emails.
- The **graveyard** is All companies filtered to pipeline `Rejected`. Each rejected row has **Un-reject** (one click, a conditional update on `status = 'rejected'`). Rejected in Search and never accepted: back to Search as `discovered`, rejection cleared as by Search's Undo, and you land on Search. Otherwise: an accept by you, so you own it and its hunt starts. Another member's leftover unsent draft is deleted, as on Take over. `rejectedAt`/`rejectedBy` stay as the record, which also keeps Undo accept from sending it back to Search.
- It's a data table: real `<table>`, sticky header, tabular figures, wide tables scroll horizontally inside their box.

**Design:** internal power tool — dense, fast, legible, like an email client or ticket queue. Neutral base; LSU purple (`#461D7C`) / gold (`#FDD023`) as accents and state signals only. One utility typeface. Motion only where it does work. Visible focus, respects reduced motion. No hero, gradients, or ambient animation. Mobile is a non-goal.

## Stack

TypeScript/Node · Next.js App Router · Tailwind · shadcn/ui · **Supabase** (Postgres; Auth for dev sign-in only) · Drizzle over `postgres` (postgres-js) · `@supabase/ssr` (dev auth only) · Anthropic SDK · Google Places · Tavily · fetch + Cheerio · Playwright/chromium (manual escalation only) · ExcelJS (workbook) · tsx.

Pinned at scaffold (2026-12): Next.js 16.5.1, React 19.3.1, TypeScript 7.0.2, Tailwind 4.3.5, Drizzle 0.45.4, postgres 4.3.0. `package.json` is the source of truth; pin `@supabase/ssr` exactly when it's added.

**Supabase stays on the free tier** — at most ~1k companies a season, mostly repeats, so Pro is not needed. Free projects **pause after about a week idle** and the team works in bursts: after a break, someone restores it from the dashboard (no data lost). Backup = `pg_dump` before anything risky.

Models: **one small model for every stage**, because drafting only writes the hook. Currently `claude-haiku-5-5` ($0.10 / $0.50 per million tokens in / out), `MODEL` in `src/lib/anthropic.ts`. A stronger model only if the draft blind test (open question 7) says the hooks fall short — **re-verify at https://docs.claude.com/en/api/overview before building stages**; never append date suffixes to model ids.

## Layout

```
context/team.md                 hand-written context, inlined into every AI prompt
context/templates/              hand-written email templates with slots; Draft fills the slots
context/renewal.md              hand-written renewal lines, one per last-season state; Draft fills {{history}}
context/writing.md              hand-written style rules for the draft hook; Draft reads it per invocation
src/db/                         schema.ts, index.ts (sole connection owner), normalize, season
src/lib/                        keys, key-prompt, anthropic, auth (dev-only identity), search, render, spend, sheet
src/pipeline/                   import-sheet, discover, preview, hunt, draft
src/app/                        /curate, /drafts, /companies, server actions, key gate, auth/callback (dev)
```

Stage files are verbs, ports (`src/lib`) are nouns.

## Do NOT

- Let the AI be the source of a company or any fact about one.
- Build automated sending, or add an SMTP/mail-API dependency.
- Add Docker, K8s, microservices, a job queue, a vector DB/RAG, multi-tenancy, or roles/permissions.
- Grow auth past the dev-only seam: no member table, invites, roles, or Supabase Auth outside `src/lib/auth.ts`.
- Query Supabase from the browser, or leave a table without RLS enabled.
- Move hunting before curation, or fire Playwright automatically.
- Write `verified`, or let a guessed email look found/verified.
- Have one stage import another, or write a field you don't own.
- Build a `contacts` table or snooze before a real need.
- Persist or env-read the Anthropic key, or cache the client in a singleton.
- Write to the workbook in v1, rename `Potentail Sponsors`, or touch `Sponsor Care Packages` / `Misc.`.
- Cold-email a lead already contacted this season, or one that sponsors or declined this season.
- Let two members own or email the same company in one season.
- Design the UI like a marketing page.

Add complexity only when a real need shows up — never in anticipation.

## Open questions (ask before implementing)

1. ~~**Hard exclusion list**~~ — decided 2026-12-15: schools/student teams and government/nonprofits (see Discover). Add rules as discovery shows what slips through.
2. **What earns `verified`?** Until answered, nothing writes it.
3. ~~**Hunting the imported leads**~~ — decided 2026-12-15: hunt on **Take over** (see Hunt).
4. ~~**Un-reject**~~ — decided 2026-12-15: Un-reject on `/companies` → All companies, as an accept by the member; a company rejected in Search goes back to Search instead (see invariant 4 and Frontend).
5. **Spend ceiling** — nothing caps repeated discovery runs or auto-hunts, and now several members can trigger them. Decided 2026-12-15: **no caps for now** (every call is Haiku 5.5 with thinking off). Spend is now counted per process at list price (`src/lib/spend.ts`), shown on the Search screen and printed after terminal runs; add a cap only if those numbers ask for one.
6. ~~**Relevance collapse**~~ — decided 2026-12-15: when five or more waiting leads all score within 0.1 of each other, the Search screen says the order means little. Tune the threshold on real scores.
7. **Draft quality** — how do we judge "researched, not mail-merged"? First check: draft 10 real leads and have the PR lead judge them blind.
8. ~~**Renewals**~~ — decided 2026-12-15: a flag on the existing templates, not a third set: one `{{history}}` slot filled by code from `context/renewal.md` (see Draft). The lines are starter drafts; the team rewrites them.
9. **Hosting and the key** — the in-memory key gate needs a long-running server. If the TigerRacing system runs on serverless, the key needs a secret store, which breaks "never env-read". Decide when the host is known.
10. **Host system identity** — what the TigerRacing system will hand `currentMember()`, and whether its people are keyed by email.

11. ~~**Form and portal leads**~~ — decided 2026-12-15: drafted like any other lead once the form link is known, labelled "paste into their form", Mark sent = submitted (see Draft and Frontend).

## Deferred (with revisit trigger)

- **Workbook write-back** — when the pipeline has statuses worth pushing back.
- **Automatic Playwright escalation** — when the `escalations` count shows the manual path is used a lot.
- **Real identity** — replace the dev sign-in when SLOP merges into the TigerRacing system.
- Roles, activity view, reply tracking beyond `replied`, analytics, contacts table, snooze.

## Current state (2026-12-15)

Done: v0.1–v0.3 (scaffold, key gate, sign-in, schema on Supabase, normalize/season, all three screens, hunt with phone/form channels, draft, search, discover, preview, the Search button) and **v0.4**: form and portal leads drafted for their form, renewals via `{{history}}` and `context/renewal.md` with a rollover test, Un-reject on `/companies`, the spend counter, the relevance-bunching note, and the manual Playwright rung (each machine that runs the Next server needs `npx playwright install chromium` once). **`context/team.md`, `context/templates/` and `context/renewal.md` are starter drafts** written from this spec only — replace them from the sponsorship packet and the team's templates before the first real draft. Shelved: workbook import (branch `v0.1-import`, waiting for the OneDrive file to download). Stand-in: `src/lib/auth.ts` treats the first `ALLOWED_EMAILS` entry as the member until Google sign-in lands. AI stages are tested with the model stubbed; the first live call happens when a member unlocks with a real key.

Build order lives in [`ROADMAP.md`](ROADMAP.md): five usable versions — v0.1 the record (foundation, import, `/companies`), v0.2 work the backlog (`team.md`, render, hunt, draft, `/drafts`), v0.3 find new sponsors (search, discover, preview, `/curate`), v0.4 team-ready hardening, v1.0 merge into the TigerRacing system. Import still runs before any discovery, or discovery burns Places calls re-finding the 336 known companies.
