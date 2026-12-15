# SLOP roadmap

Five versions. **Each one is usable on its own**: when it's done, the team can do something real with it that they couldn't before. Build them in order; each version leans on the one before.

`CLAUDE.md` is the spec (what the system must do and never do). This file is the plan (what to build next, and how you know it's done). If they disagree, the spec wins and this file gets fixed.

| Version | Name | What the team can do when it ships | AI cost |
|---|---|---|---|
| **v0.1** | The record | See every company in the workbook, by season, filter by contact and sponsor status, and record sponsor decisions together | $0 |
| **v0.2** | Work the backlog | Take the ~170 pre-vetted `Need to reach out` companies, find a contact, draft, approve and send | under $1 |
| **v0.3** | Find new sponsors | Discover and score new companies, swipe through them, and push accepted ones into the same draft flow | under $1 per 100 leads |
| **v0.4** | Team-ready | Run campaigns with several members without overspending, losing mis-rejected companies, or sending renewals as cold emails | small |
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

## v0.4 — Team-ready

**Usable for:** running a whole campaign as a team. Spending is visible and capped, mistakes are recoverable, and next season's renewals don't go out as cold emails.

**Decide first:**
- The renewal template (Q8).
- Whether to detect relevance scores bunching up (Q6) — look at real v0.3 scores first.

**Steps** (pick from this list by what v0.2–v0.3 use showed; each is small):
1. **Spend ceiling** — a running Claude, Places and Tavily cost per day, shown in the UI, and a hard stop at the cap.
2. **Graveyard** — a screen of rejected companies with a deliberate, logged un-reject. It's deliberately slower than `R`.
3. **Renewals** — a third template for companies contacted or sponsoring in an earlier season, using their season history.
4. **Manual Playwright** — the "Render site in browser" button on Dead Ends, counting `escalations`.
5. **Relevance check** — warn when a batch's scores bunch up, so the sort order stops pretending.
6. **Season rollover** — on the first day of a new season, `/companies` and drafting rules switch over with nothing to do by hand. Test it with a fixed date.

**Done when:** one real campaign week runs with two or more members and stays within its spending cap, with no company emailed twice and nothing lost to a mis-swipe.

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
