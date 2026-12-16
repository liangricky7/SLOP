# SLOP roadmap

Five versions. **Each one is usable on its own**: when it's done, the team can do something real with it that they couldn't before. Build them in order; each version leans on the one before.

`CLAUDE.md` is the spec (what the system must do and never do). This file is the plan (what to build next, and how you know it's done). If they disagree, the spec wins and this file gets fixed.

| Version | Name | What the team can do when it ships | AI cost |
|---|---|---|---|
| **v0.1** | The record | See every company in the workbook, by season, filter by contact and sponsor status, and record sponsor decisions together | $0 |
| **v0.2** | Work the backlog | Take the ~170 pre-vetted `Need to reach out` companies, find a contact, draft, approve and send | under $1 |
| **v0.3** | Find new sponsors | Discover and score new companies, swipe through them, and push accepted ones into the same draft flow | under $1 per 100 leads |
| **v0.4** | Team-ready | Draft form and portal leads, roll into next season hands-free with renewal emails instead of cold ones, recover mis-rejected companies, and see what discovery costs | small |
| **v1.0** | Merge-ready | Hand SLOP to the TigerRacing system: its identity, its hosting, its key handling | — |

## Why this order

- **Data before AI.** v0.1 uses no model at all. It proves the hardest-to-change parts (schema, de-dup keys, seasons, multiple members on Supabase) on the real workbook, while nothing costs money and mistakes are cheap to redo.
- **Existing leads before new ones.** The workbook already holds ~170 vetted companies nobody has emailed. Drafting for them gets emails out weeks before discovery would, and builds the draft stage against real `Notes` and `Value` columns.
- **Discovery last among the stages.** It's the most expensive and least predictable stage. By the time it's built, everything downstream of it already works, so its output has somewhere to go.
- **Hardening after real use.** v0.4's features (spend caps, un-reject, renewals) answer problems you'll only see once members are using v0.2 and v0.3. Building them earlier would be guessing.

Each version below lists: the **steps** in build order (each one small enough to see working), **done when** (how you check it), **checks** (the one runnable test the risky logic leaves behind), **decide first** (open questions from `CLAUDE.md` that block it), and **you'll learn** (the idea it teaches).

---

## v0.1 — The record

**Usable for:** the team's shared history. Everyone signs in, sees all 336 companies with their 2026-27 status, filters "who have we contacted", "who sponsors", and marks sponsor status as deals happen. Replaces scrolling the spreadsheet.

**Steps:**
1. **Scaffold.** Next.js App Router + Tailwind + shadcn, pinned in `package.json`. The existing key gate files from `src/` move in and render. *Done: `npm run dev` shows the key gate.*
2. **Supabase project + connection.** Create the project. `DATABASE_URL` goes in `.env.local`. Write `src/db/index.ts` as the only connection owner. *Done: a one-line script reads `select 1` through it.*
3. **Schema.** Write `src/db/schema.ts` with `leads`, `emails` and `sponsorships`, then `npx drizzle-kit push`. Enable RLS with no policies on all three. *Done: the tables exist, and Supabase's public API returns nothing for them.*
4. **Identity keys.** Write `normalizeCompany()`, `normalizeDomain()` and `seasonOf()` in `src/db/`. *Done: their checks pass.*
5. **Dev sign-in.** Write `src/lib/auth.ts` (Supabase Auth + Google, `ALLOWED_EMAILS`) and the callback route. The root layout checks key, then member. *Done: an allowed email gets in; any other email is refused with a clear message.*
6. **Import.** Write `src/pipeline/import-sheet.ts` to read the workbook read-only, map statuses per the spec table, and write leads, history emails and 2026-27 sponsorships. Re-running it must not duplicate anything. *Done: 336 leads (none rejected — the sheet's `Rejected` companies land accepted with a 2026-27 `declined`), ~156 sent history emails, 8 sponsors, 8 declined, and a second run changes nothing.*
7. **`/companies`.** Build the season picker, summary counts as filters, the table with a column per season, filters, sort and group-by, and inline sponsor-status edits that record who changed them. *Done: two members, signed in at the same time, see each other's sponsor edits after a refresh.*

**Checks:**
- `normalize` — `Acme Inc.`, `ACME, LLC` and `acme` collapse to one key, and different domains stay apart.
- `seasonOf` — the day before and the day of the season boundary land in different seasons.
- `import-sheet` — a small fixture workbook of one row per status maps exactly per the spec table, and a second import is a no-op.

**You'll learn:**
- How a schema and its constraints carry the rules: unique keys, one writer per field.
- Why the de-dup key has to be decided before any data exists.
- How a server component reads and a server action writes, with nothing in between.

---

## v0.2 — Work the backlog

**Usable for:** sending real emails. A member opens `/drafts` and clicks **Take over** on an imported company. SLOP hunts for a contact, then drafts an email from the team story and the sheet's notes. The member edits, approves, copies to Gmail and marks it sent. The sent email shows up in `/companies` under 2026-27.

**Decide first:**
- How imported leads get hunted (Q3). This plan assumes **hunt starts on Take over**, the same trigger as accepting in Curate.
- How you'll judge draft quality (Q7). The minimum is that the PR lead judges the first 10 drafts blind before anyone else uses it.

**Steps:**
1. **`context/team.md` + `context/templates/`.** Write `team.md` by hand from the sponsorship packet. Turn the two cold-email templates into slot templates, one per value pitch, in knows-FSAE and doesn't-know versions. *Done: a member who isn't you reads them and says they sound like the team.*
2. **Model wiring.** Re-verify model ids, then write `src/lib/anthropic.ts` (per-call client, structured output). *Done: a tiny script returns a JSON object from the small model.*
3. **Renderer port.** Write `src/lib/render.ts` with the cheap adapter only: fetch + Cheerio, honest user agent, rate limit. *Done: it returns text and links for a real company site, and fails cleanly on a dead one.*
4. **Hunt.** Write `src/pipeline/hunt.ts` with ladder rungs 0–3. It re-reads status before each expensive step, sets `huntedAt`, and labels confidence honestly. *Done: run on 10 imported leads, every one ends `found`, `guessed` or Dead End, and none is labelled better than its evidence.*
5. **Ownership.** Add the **Take over** action: conditional update, record the owner, start the hunt. *Done: two members clicking Take over on the same lead leaves one owner, and the other is told who got it.*
6. **Draft.** Write `src/pipeline/draft.ts`. It picks the template version by `knowsFsae`, asks the model only for the value-pitch choice and a one- or two-sentence hook, fills the slots in code, branches on `contactMethod`, takes the hook only from retrieved facts, and refuses companies already contacted, sponsoring or declined this season. *Done: refusals happen for the 148 `Reaching out` rows, the 8 sponsors and the 8 declined; drafts for the others cite a real fact or use generic framing.*
7. **`/drafts`.** Build My leads / Everyone, confidence badges, Dead Ends with manual contact entry, season history, the editor, Approve → Copy → Mark sent, the Unresolved queue, Kill draft and Reject lead. *Done: one lead goes from Take over to marked sent with no step skipped, and `/companies` shows it as Contacted.*

**Checks:**
- `hunt` — it aborts without writing if the lead stops being accepted mid-hunt, and a manual contact entered during a hunt wins.
- `draft` — it refuses a lead with a current-season sent email, and refuses a current sponsor.
- **Gate rules** — Copy stays disabled until Approve, and editing an approved draft drops it back to drafted.

**You'll learn:**
- How a port (`render.ts`) keeps a messy outside world behind one interface.
- How "re-read before each step" replaces cancellation machinery.
- How to make a model write only from facts you hand it.

**Cost:** ~170 hunts plus drafts, all on Haiku 5.5 with thinking off. Under $1: a hunt costs about a tenth of a cent, and a draft hook about a fiftieth of a cent.

---

## v0.3 — Find new sponsors

**Usable for:** growing the list. Someone runs discover and preview in a terminal. Members swipe through the new companies in `/curate`. Accepted ones are owned by the accepter, hunted automatically, and flow into the v0.2 draft flow unchanged.

**Decide first:**
- The hard exclusion list (Q1). Discovery isn't safe to run without it.
- A spend ceiling (Q5). Several members can now trigger hunts, so cap discover batch size and auto-hunts per day before the first run.
- What happens to a mis-swiped reject (Q4). Swiping makes `R` cheap, so this becomes urgent.

**Steps:**
1. **Search port.** Write `src/lib/search.ts` for Google Places (local buckets) and Tavily (national buckets), with the field mask kept to what preview needs. *Done: one query per bucket returns real results, and the logged cost per query matches the pricing page.*
2. **Discover.** Write `src/pipeline/discover.ts`. The model writes the search plan from `team.md`, real APIs do the finding, then normalize, de-dup against every row, apply the exclusion filter in code, and insert as `discovered`. *Done: a batch of 20 adds only companies not already among the 336, and a shortfall is reported, never padded.*
3. **Preview.** Write `src/pipeline/preview.ts`: cheap fetch, email regex, category, relevance and one-line `whyRelevant`. Leads it couldn't read are marked `metadata`. *Done: every new lead has a preview, and every `whyRelevant` traces to the page or the API record.*
4. **`/curate`.** Build swipe cards as the default and the expanded list on `L`. A/F/R work in both views, with undo, optimistic clear, and "already decided by" for two members on one lead. *Done: 20 leads curated in under 2 minutes by keyboard, and a failed save puts the card back with a message.*
5. **Auto-hunt on accept.** The accept action starts the v0.2 hunt in the background. *Done: the keystroke never waits, and undoing within the window stops the hunt before it spends anything.*

**Checks:**
- **De-dup** — a discovered company that matches a sheet company by normalized key is never inserted.
- **Exclusions** — an excluded match is discarded whatever its score.
- **Decisions** — a lead decided by another member can't be decided again, and the conditional update returns 0 rows.

**You'll learn:**
- Why the model plans and real APIs find (provenance).
- How a code filter beats ever-louder prompt text.
- How optimistic UI and conditional writes keep a fast screen honest.

**Cost:** under $1 per 100 leads previewed on Haiku 5.5 with thinking off. Places and Tavily stay inside their free monthly allowances at this volume.

---

## v0.4 — Team-ready (built 2026-12-15)

**Status:** all seven steps are built. The decisions below are recorded in `CLAUDE.md` (open questions 4, 6, 8 and 11). The renewal and rollover checks live in `src/pipeline/draft.test.ts`; the un-reject race and the form-lead refusal rest on conditional updates and a refusal in `draft.ts`, with no database in the test run. Still to do by hand: one real campaign week (the "done when" below), and the team rewriting `context/renewal.md`.

**Usable for:** running a whole campaign as a team, this season and the next. Every reachable lead can be drafted, including the ones that take a contact form. On August 1 the new season starts without anyone touching anything, and last season's companies get a follow-up, not a cold email. A mis-rejected company can be brought back, and the team can see what discovery is costing.

**Why now:** two gaps block real use. Draft refuses every sheet lead whose `Contact Method` is `Contact form` (about 100 of the 336). It also refuses every company contacted in an earlier season (`src/pipeline/draft.ts`, "renewal emails aren't designed yet"). This season that only affects a few rows. On **2027-08-01** it covers nearly every company in the store, so renewals have a hard deadline. The rest of this version is cheap insurance, built in order of how much real use asks for it.

**Decide first:**
- **Form and portal leads (Q11).** Recommended: draft them like any other lead, label the draft "Paste into their form", and have Copy open `contactFormUrl`. Mark sent then means "submitted". The two gates and the season record don't change.
- **Renewals (Q8).** Recommended: a flag on the existing templates, not a third set. Each template gets one `{{history}}` slot. Code fills it from the database (they sponsored last season / we wrote last season / they replied), and the model still writes only the hook. A third template set would double the files the team has to keep in step.
- **Un-reject (Q4).** Recommended: un-rejecting is an accept by you. You become the owner, the hunt starts, and your name goes on `acceptedBy`. This changes invariant 4 in `CLAUDE.md`. Rejected leads already show, struck through, on `/companies` → All companies, so that tab can be the graveyard and no new screen is needed.
- **Spend (Q5).** Still "no caps". Measure first; add a cap only if the numbers ask for one.

**Steps** (in this order; each is small):
1. **Form and portal leads.** Draft stops refusing `Contact form` leads that have a `contactFormUrl` (found by hunt or entered by hand). The draft view says where it goes: "Paste into their contact form" or "Paste into their sponsorship request page". Copy opens the form link next to copying the text. A lead with only a phone gets no draft and shows the number. *Done: a sheet `Contact form` lead goes from Take over to marked sent, and `/companies` shows it as Contacted.*
2. **Renewals.** Add the `{{history}}` slot to every template in `context/templates/`. Code picks the line from the lead's past seasons: sponsored, declined, replied or just contacted. With no past contact the slot is empty, which gives today's cold email. Remove the "contacted in an earlier season" refusal from `draft.ts` and the matching message in `/drafts`. The current-season refusals stay exactly as they are. *Done: a 2026-27 sponsor drafted in 2027-28 thanks them for last season. A company that declined isn't pitched as if it never heard from us.*
3. **Season rollover test.** Everything already asks `currentSeason()` per request, so the switch itself is free. What's missing is proof. The drafting rule is a pure `standing(sent, sponsors, season)`, and one test drives it with `seasonOf()` of 2027-07-31 and 2027-08-01: the same lead goes from "already contacted" (refused) to "renewal" (drafted). *Done: the test passes, and no date math was added outside `src/db/season.ts`.*
4. **Graveyard / un-reject.** Add a **Rejected** filter on `/companies` → All companies, plus an **Un-reject** button on rejected rows. One click and a confirm toast name the company. It's deliberately slower than `R`, which is one key. It runs as a conditional update (`WHERE status = 'rejected'`), sets you as owner and accepter, and starts the hunt. (Changed after testing: a company rejected in Search goes back to Search instead.) *Done: two members un-rejecting the same company leaves one owner, and the other is told who got there first.*
5. **Spend counter.** Keep today's model tokens, Places calls and Tavily credits on `globalThis` in the Next server (where Search, hunt and draft run), and show the dollar total on the Search screen. `tsx` runs print their own totals when they finish. *Done: after one Search the number matches the provider dashboards to within a cent.*
6. **Relevance check.** After a Search, if the batch's relevance scores sit within a narrow band (say a spread under 0.1), say so on the Search screen. Then the sort order isn't trusted blindly. Build it only if real scores show the problem (Q6).
7. **Manual Playwright.** Make the disabled "Render site in browser" button real: a Playwright adapter behind the `Renderer` port, rungs 1–3 run again on the rendered page, `escalations` + 1. It comes last because phone and form channels now turn most would-be Dead Ends into reachable leads. Build it when the Dead End count says the button would get used.

**Checks:**
- **Renewal line** — for each past-season state (sponsor, declined, replied, contacted, none), compose picks the right `{{history}}` line, and the model's answer can't change it.
- **Rollover** — one lead, two dates a day apart: refused on 07-31, drafted as a renewal on 08-01.
- **Un-reject race** — two un-rejects on one lead: exactly one returns a row.
- **Form leads** — a `Contact form` lead with no form link is still refused, with a message saying how to get one.

**You'll learn:**
- How a time boundary is tested by passing in the clock, not by waiting for August.
- Why a fact the database knows (they sponsored last year) goes into the email through code, not through the model.
- How turning a rule around ("rejection is permanent") is a spec change first and a code change second.

**Done when:** a campaign week runs with two or more members, every reachable lead can be drafted (email or form), nothing is lost to a mis-swipe, and the rollover test proves next August needs no hands.

**Cost:** about the same as v0.2. Renewal lines come from the database and cost nothing, and form drafts are ordinary drafts.

---

## v1.0 — Merge-ready

**Usable for:** becoming part of the TigerRacing system instead of a separate app.

**Decide first:**
- What identity the host system provides (Q10).
- Where it runs, and so how the Anthropic key is held (Q9).

**Steps:**
1. Replace `src/lib/auth.ts` with the host system's identity. Delete the dev sign-in route and `ALLOWED_EMAILS`. *Done: no other file changed.*
2. Move the key gate to whatever the host's runtime supports: a long-running server keeps the in-memory gate; serverless needs a secret store, which is a spec change.
3. Decide whether workbook write-back (`sync-sheet.ts`) is still wanted, or whether `/companies` has replaced the spreadsheet.

**Done when:** a TigerRacing member uses SLOP without knowing it was ever a separate app.

---

## Not on the roadmap (until a real need shows up)

These stay deferred in `CLAUDE.md`: automatic Playwright, a contacts table, snooze, roles, analytics beyond `/companies`, and automated sending (never).
