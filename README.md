# SLOP — Sponsorship Lead Outreach Pipeline

An internal tool for **LSU TigerRacing** (Formula SAE Electric) that finds companies worth asking for sponsorship, drafts a personalized outreach email for each, and keeps the team's year-over-year record of who was contacted and who sponsored.

It is a small CRM, not a magic email button. A company enters as a row, a member decides whether to pursue it, SLOP finds a contact and drafts an email, the lead's owner approves it, and then sends it by hand from Gmail. SLOP never sends email itself.

## How it works

```
import-sheet ─┐
discover ─────┴─► preview ─► [Curate] ─► hunt ─► draft ─► [Approve] ─► copy → Gmail (manual) ─► mark sent
```

| Stage | What it does |
|---|---|
| **Import** | Reads the team's outreach workbook so SLOP starts with every company already known |
| **Discover** | The model plans searches from `context/team.md`; Google Places and Tavily find the companies |
| **Preview** | Fetches each site and scores how good a fit the company is |
| **Curate** (`/curate`) | A member accepts or rejects each new lead, one keystroke each. Accepting makes you the owner |
| **Hunt** | Looks for an email, phone or contact form on the company's own site |
| **Draft** | Fills a hand-written template; the model only writes a one- or two-sentence hook from facts on the company's page |
| **Approve** (`/drafts`) | The owner edits, approves, copies and marks sent |
| **Record** (`/companies`) | Every company, every season: contact status and sponsor status |

The rule behind all of it: **AI at the edges, reliable machinery in the middle.** Real APIs and the workbook find companies; the model plans, scores and writes. No company and no fact about a company comes from the model.

## Setup

You need Node 22+, a [Supabase](https://supabase.com) project (free tier is enough), and an Anthropic API key.

```bash
npm install
```

```bash
cp .env.example .env.local
```

Fill in `.env.local`:

| Variable | What it's for |
|---|---|
| `DATABASE_URL` | Supabase Postgres connection string (transaction pooler, port 6543) |
| `ALLOWED_EMAILS` | Comma-separated **Gmail addresses** of the members allowed in. Members sign in with their personal Google accounts, not LSU Outlook: LSU blocks app registration in its Microsoft tenant (decided 2026-12-17). Use the same Gmail addresses for owners when importing the sheet |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Google sign-in. Leave blank and the first `ALLOWED_EMAILS` entry is signed in automatically (dev only) |
| `TAVILY_API_KEY` | Web search for Discover |
| `GOOGLE_PLACES_API_KEY` | Local map search for Discover. Optional: without it, every search goes to the web |

**The Anthropic key never goes in `.env.local`.** SLOP deletes it from the environment on purpose. You type it into the running app (or the terminal prompt), and it's gone when the process stops.

Create the tables. This also turns on Row Level Security with no policies on each one, so Supabase's public API reads nothing (the app connects as the owner and bypasses it):

```bash
npm run db:push
```

For the manual "search their site in a real browser" button, once per machine:

```bash
npx playwright install chromium
```

## Running

```bash
npm run dev
```

Open http://localhost:3000, type the Anthropic key, and sign in.

- `/curate` — new leads to accept or reject. **Search for companies** runs Discover + Preview from here.
- `/drafts` — your accepted leads, contacts and drafts.
- `/companies` — the record, by season. Rejected companies live under All companies.

Batch stages also run from the terminal (each asks for the key). **Import the workbook first**, before any discovery, so Discover doesn't re-find (and re-pay for) the companies the team already knows. It reads the OneDrive path in `src/lib/sheet.ts` unless you pass one:

```bash
npm run import-sheet
```

```bash
npm run discover
```

```bash
npm run preview
```

## Tuning it

Most of what SLOP says comes from hand-written files in `context/`, read fresh on every run, so you change behavior by editing prose, not code:

- `context/team.md` — who TigerRacing is, what sponsors get, and what kinds of companies to look for
- `context/templates/` — the email templates the drafts are built from
- `context/renewal.md` — the opening line for companies contacted in an earlier season
- `context/writing.md` — style rules for the model-written hook

These are starter drafts. Replace them with the real sponsorship packet and the team's own templates before drafting real emails.

## Development

```bash
npm test
```

```bash
npm run typecheck
```

Code is layered `src/app → src/pipeline → src/lib → src/db`, and nothing points back up. Pipeline stages are verbs (`discover.ts`, `hunt.ts`), ports in `src/lib` are nouns (`render.ts`, `search.ts`).

[`ROADMAP.md`](ROADMAP.md) is the build plan.
