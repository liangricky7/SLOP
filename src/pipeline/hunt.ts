import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { normalizeDomain } from '@/db/normalize';
import { leads } from '@/db/schema';
import { ask, type Ask } from '@/lib/anthropic';
import { cheap, findEmails, type Page, type Renderer } from '@/lib/render';

export type Contact = {
  name: string | null;
  role: string | null;
  email: string | null;
  confidence: 'found' | 'guessed' | 'none';
  source: 'preview' | 'hunt';
};
type Deps = { render: Renderer; ask: Ask; stillAccepted: () => Promise<boolean> };

const NONE: Contact = { name: null, role: null, email: null, confidence: 'none', source: 'hunt' };
const MAX_SUBPAGES = 3;

/**
 * The ladder, cheapest first. Pure over its deps (no database writes). Before
 * each fetch or model call it asks whether the lead is still accepted; when it
 * isn't, it stops and returns null. That is how undo and manual entry cancel it.
 */
export async function climb(lead: { website: string | null; previewEmail: string | null }, deps: Deps): Promise<Contact | null> {
  // 0. Preview already read an address off the site: reuse it, capped at `found`.
  if (lead.previewEmail) return { ...NONE, email: lead.previewEmail.toLowerCase(), confidence: 'found', source: 'preview' };
  if (!lead.website) return NONE;

  // 1. Homepage: mailto links and visible addresses.
  if (!(await deps.stillAccepted())) return null;
  const home = await deps.render.render(lead.website);
  if (!home) return NONE;
  const pages = [home];
  let email = pickEmail(home.emails);
  if (email) return { ...NONE, email, confidence: 'found' };

  // 2. Obvious contact/about/team pages on the same site.
  for (const url of contactPages(home)) {
    if (!(await deps.stillAccepted())) return null;
    const page = await deps.render.render(url);
    if (!page) continue;
    pages.push(page);
    if ((email = pickEmail(page.emails))) return { ...NONE, email, confidence: 'found' };
  }

  // 3. Only now (no address anywhere): ask the model to read the pages for a person.
  if (!(await deps.stillAccepted())) return null;
  const found = await deps.ask<{ name: string | null; role: string | null; email: string | null }>({
    task: EXTRACT,
    input: pages.map((p) => `PAGE ${p.url}\n${p.text.slice(0, 6000)}`).join('\n\n'),
    schema: PERSON,
  });
  // Provenance: keep only what is actually written on the pages.
  const all = pages.map((p) => p.text).join(' ').toLowerCase();
  const onPage = (s: string | null) => (s && all.includes(s.trim().toLowerCase()) ? s.trim() : null);
  const name = onPage(found.name);
  const role = name ? onPage(found.role) : null;
  const written = found.email?.toLowerCase();
  if (written && findEmails(all).includes(written)) return { ...NONE, name, role, email: written, confidence: 'found' };
  const guess = name && guessEmail(name, normalizeDomain(lead.website));
  if (guess) return { ...NONE, name, role, email: guess, confidence: 'guessed' };
  return { ...NONE, name, role };
}

const EXTRACT = `You read a company's own web pages for LSU TigerRacing, which is looking for one person to email about sponsoring the team.
Pick the best person named on the pages: someone in marketing, community relations, partnerships or sponsorships, or for a small firm the owner or founder.
Return their name, their role and their email address exactly as written on the pages. Use null for anything that is not written there.
Never guess, construct or complete an email address, and never name someone who is not on the pages.`;

const nullable = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const PERSON = {
  type: 'object',
  properties: { name: nullable, role: nullable, email: nullable },
  required: ['name', 'role', 'email'],
  additionalProperties: false,
};

// Inboxes nobody reads for sponsorship asks.
const USELESS = /^(privacy|legal|abuse|webmaster|postmaster|dmca|unsubscribe|security|careers|jobs|hr|recruiting|billing|accounts?payable|ap)@/;
const RANK = [/sponsor/, /partner/, /marketing|community|outreach|events|pr@|media/, /^(info|contact|hello|hi|inquiries|general)@/, /./];

/** The address most likely to reach someone who handles sponsorship, or null. */
export function pickEmail(emails: string[]): string | null {
  const usable = emails.filter((e) => !USELESS.test(e));
  for (const re of RANK) {
    const hit = usable.find((e) => re.test(e));
    if (hit) return hit;
  }
  return null;
}

const CONTACTISH = /contact|about|team|staff|people|leadership|sponsor|partner|community|giving/i;
const host = (u: string) => new URL(u).hostname.replace(/^www\./, '');

/** Up to three same-site pages whose link or URL looks like contact/about/team, contact pages first. */
export function contactPages(home: Page): string[] {
  const urls = home.links
    .filter((l) => host(l.href) === host(home.url) && (CONTACTISH.test(l.text) || CONTACTISH.test(new URL(l.href).pathname)))
    .map((l) => l.href.split('#')[0])
    .filter((u) => u !== home.url.split('#')[0]);
  return [...new Set(urls)].sort((a, b) => Number(/contact/i.test(b)) - Number(/contact/i.test(a))).slice(0, MAX_SUBPAGES);
}

/** first.last@domain from a two-plus-word name. Always labelled `guessed`: SLOP never sees a bounce. */
export function guessEmail(name: string, domain: string | null): string | null {
  const parts = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s-]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  return domain && parts.length >= 2 ? `${parts[0]}.${parts[parts.length - 1]}@${domain}` : null;
}

/**
 * Hunt one accepted lead and write what it found. Re-reads the lead before each
 * expensive step; the final write is conditional, so a manual contact entered
 * meanwhile (which sets huntedAt) wins and this result is discarded.
 */
export async function hunt(leadId: string, deps: Pick<Deps, 'render' | 'ask'> = { render: cheap, ask }): Promise<string> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.status !== 'accepted') return 'Not hunted: the lead isn’t accepted.';
  if (lead.huntedAt) return 'Already hunted.';
  const stillAccepted = async () => {
    const [now] = await db.select({ status: leads.status, huntedAt: leads.huntedAt }).from(leads).where(eq(leads.id, leadId));
    return now?.status === 'accepted' && !now.huntedAt;
  };
  const c = await climb(lead, { ...deps, stillAccepted });
  if (!c) return 'Stopped: the lead changed while hunting.';
  const rows = await db
    .update(leads)
    .set({ contactName: c.name, contactRole: c.role, contactEmail: c.email, contactConfidence: c.confidence, contactSource: c.source, huntedAt: new Date() })
    .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), isNull(leads.huntedAt)))
    .returning({ id: leads.id });
  if (!rows.length) return 'Discarded: someone entered a contact first.';
  return { found: 'Found a contact on their site.', guessed: 'Guessed an address from a name on their site.', none: 'Dead end: no contact on their site.' }[c.confidence];
}
