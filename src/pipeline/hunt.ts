import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { fold, normalizeDomain, personName, SITE_BUILDER } from '@/db/normalize';
import { leads } from '@/db/schema';
import { ask, nullable, type Ask } from '@/lib/anthropic';
import { bare, browser, BrowserMissing, channels, cheap, findEmails, pickEmail, type Page, type Renderer } from '@/lib/render';

export type Contact = {
  name: string | null;
  role: string | null;
  email: string | null;
  confidence: 'found' | 'guessed' | 'none'; // the email's
  source: 'preview' | 'hunt';
  phone: string | null;
  formUrl: string | null;
  formKind: 'contact' | 'donation' | null;
};
type Deps = { render: Renderer; ask: Ask; stillAccepted: () => Promise<boolean> };

const NONE: Contact = { name: null, role: null, email: null, confidence: 'none', source: 'hunt', phone: null, formUrl: null, formKind: null };
const MAX_SUBPAGES = 3;

/**
 * The ladder, cheapest first. Pure over its deps (no database writes). Before
 * each fetch or model call it asks whether the lead is still accepted; when it
 * isn't, it returns 'stopped'. That is how undo and manual entry cancel it.
 * 'unreachable' = the homepage couldn't be read (maybe only for now): write nothing.
 */
export async function climb(lead: { website: string | null; previewEmail: string | null; previewPhone?: string | null; previewFormUrl?: string | null; previewFormKind?: 'contact' | 'donation' | null }, deps: Deps): Promise<Contact | 'stopped' | 'unreachable'> {
  // 0. Preview already read an address off the site: reuse it, capped at `found`.
  if (lead.previewEmail)
    return { ...NONE, email: lead.previewEmail.toLowerCase(), confidence: 'found', source: 'preview', phone: lead.previewPhone ?? null, formUrl: lead.previewFormUrl ?? null, formKind: lead.previewFormUrl ? (lead.previewFormKind ?? 'contact') : null };
  if (!lead.website || !normalizeDomain(lead.website)) return NONE; // no site, or only a Facebook/Yelp profile: not theirs to read

  // 1. Homepage: mailto links and visible addresses.
  if (!(await deps.stillAccepted())) return 'stopped';
  const home = await deps.render.render(lead.website);
  if (!home) return 'unreachable'; // a timeout or 503 today must not become a permanent Dead End
  const pages = [home];
  let email = pickEmail(home.emails, home.url);
  const done = (c: Partial<Contact>): Contact => ({ ...NONE, ...channels(pages), ...c }); // keep any phone or form read so far
  if (email) return done({ email, confidence: 'found' });

  // 2. Obvious contact/about/team pages on the same site.
  for (const url of contactPages(home)) {
    if (!(await deps.stillAccepted())) return 'stopped';
    const page = await deps.render.render(url);
    if (!page) continue;
    pages.push(page);
    if ((email = pickEmail(page.emails, page.url))) return done({ email, confidence: 'found' });
  }

  // 3. Only now (no address anywhere): ask the model to read the pages for a person.
  if (!(await deps.stillAccepted())) return 'stopped';
  const found = await deps
    .ask<{ name: string | null; role: string | null; email: string | null }>({
      task: EXTRACT,
      input: pages.map((p) => `PAGE ${p.url}\n${p.text.slice(0, 6000)}`).join('\n\n'),
      schema: PERSON,
    })
    .catch((e) => {
      // A failed model call (bad key, overloaded) must not lose a phone or form the code already read.
      if (done({}).phone || done({}).formUrl) return { name: null, role: null, email: null };
      throw e;
    });
  // Provenance: keep only what is actually written on the pages.
  const all = pages.map((p) => p.text).join(' ').toLowerCase();
  // Whole words only: "Ann Lee" is not on a page that says "Joann Leeds".
  const onPage = (s: string | null) => {
    const t = s?.trim();
    return t && new RegExp(`(^|[^\\p{L}\\p{N}])${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(all) ? t : null;
  };
  const name = onPage(found.name);
  const role = name ? onPage(found.role) : null;
  const written = found.email?.toLowerCase();
  if (written && pickEmail([written], home.url) && findEmails(all).includes(written)) return done({ name, role, email: written, confidence: 'found' });
  const guess = name && guessEmail(name, normalizeDomain(lead.website));
  if (guess) return done({ name, role, email: guess, confidence: 'guessed' });
  return done({ name, role });
}

const EXTRACT = `You read a company's own web pages for LSU TigerRacing, which is looking for one person to email about sponsoring the team.
Pick the best person named on the pages: someone in marketing, community relations, partnerships or sponsorships, or for a small firm the owner or founder.
Return their name, their role and their email address exactly as written on the pages. Use null for anything that is not written there.
Never guess, construct or complete an email address, and never name someone who is not on the pages.`;

const PERSON = {
  type: 'object',
  properties: { name: nullable, role: nullable, email: nullable },
  required: ['name', 'role', 'email'],
  additionalProperties: false,
};


const CONTACTISH = /contact|about|team|staff|people|leadership|sponsor|partner|community|giving|donat|charit|grant/i;
/** Up to three same-site pages whose link or URL looks like contact/about/team, contact pages first. */
export function contactPages(home: Page): string[] {
  const urls = home.links
    .filter((l) => bare(l.href) === bare(home.url) && (CONTACTISH.test(l.text) || CONTACTISH.test(new URL(l.href).pathname)))
    .map((l) => l.href.split('#')[0])
    .filter((u) => u !== home.url.split('#')[0]);
  return [...new Set(urls)].sort((a, b) => Number(/contact/i.test(b)) - Number(/contact/i.test(a))).slice(0, MAX_SUBPAGES);
}

/** first.last@domain from a two-plus-word name. Always labelled `guessed`: SLOP never sees a bounce. */
export function guessEmail(name: string, domain: string | null): string | null {
  const parts = (personName(name) ?? [])
    .map((w) => fold(w).replace(/[^a-z-]/g, ''))
    .filter(Boolean);
  // joes.wixsite.com takes no mail: nothing to guess at.
  return domain && !SITE_BUILDER.test(domain.split('.').slice(-2).join('.')) && parts.length >= 2 ? `${parts[0]}.${parts[parts.length - 1]}@${domain}` : null;
}

/** A hunt's result as lead columns: the one shape both hunt() and escalate() write. */
const written = (c: Contact) => ({
  contactName: c.name,
  contactRole: c.role,
  contactEmail: c.email,
  contactConfidence: c.confidence,
  contactSource: c.source,
  contactPhone: c.phone,
  contactFormUrl: c.formUrl,
  contactFormKind: c.formKind,
  huntedAt: new Date(),
});

/**
 * Hunt one accepted lead and write what it found. Re-reads the lead before each
 * expensive step; the final write is conditional, so a manual contact entered
 * meanwhile (which sets huntedAt) wins and this result is discarded.
 */
export async function hunt(leadId: string): Promise<{ ok: boolean; message: string }> {
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.status !== 'accepted') return { ok: false, message: 'Not hunted: the lead isn’t accepted.' };
  if (lead.huntedAt) return { ok: false, message: 'Already hunted.' };
  const stillAccepted = async () => {
    const [now] = await db.select({ status: leads.status, huntedAt: leads.huntedAt }).from(leads).where(eq(leads.id, leadId));
    return now?.status === 'accepted' && !now.huntedAt;
  };
  const c = await climb(lead, { render: cheap, ask, stillAccepted });
  if (c === 'stopped') return { ok: false, message: 'Stopped: the lead changed while hunting.' };
  if (c === 'unreachable') return { ok: false, message: 'Couldn’t read their website just now. Try again later, or enter a contact by hand.' };
  const rows = await db
    .update(leads)
    .set(written(c))
    .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), isNull(leads.huntedAt)))
    .returning({ id: leads.id });
  if (!rows.length) return { ok: false, message: 'Discarded: the lead changed while searching (a contact was entered, it was rejected, or the browser search finished first).' };
  const none = c.phone || c.formUrl ? 'No email, but found another way to reach them on their site.' : 'Dead end: no contact on their site.';
  return { ok: true, message: { found: 'Found a contact on their site.', guessed: 'Guessed an address from a name on their site.', none }[c.confidence] };
}

/**
 * Rung 4, manual only: render the site in a real browser and climb rungs 1-3 again on what it shows.
 * For a lead with no contact and a site of its own: a Dead End the hunt left (not a manual entry), or
 * one the plain search couldn't open (a site that always times out never becomes a Dead End).
 * Every finished use counts in `escalations`, found or not; the contact write is conditional on it
 * still having no contact. A browser that won't start throws before anything is counted.
 */
export async function escalate(leadId: string): Promise<{ ok: boolean; message: string }> {
  const deadEnd = and(
    eq(leads.id, leadId),
    eq(leads.status, 'accepted'),
    isNull(leads.contactEmail),
    isNull(leads.contactPhone),
    isNull(leads.contactFormUrl),
    or(isNull(leads.contactSource), ne(leads.contactSource, 'manual')),
  );
  const [lead] = await db.select({ website: leads.website, huntedAt: leads.huntedAt }).from(leads).where(deadEnd);
  if (!lead) return { ok: false, message: 'Not run: this lead has a contact now.' };
  if (!normalizeDomain(lead.website ?? '')) return { ok: false, message: 'Not run: they have no website of their own to open.' };
  const stillDead = async () => (await db.select({ id: leads.id }).from(leads).where(deadEnd)).length > 0;
  const count = () => db.update(leads).set({ escalations: sql`${leads.escalations} + 1` }).where(eq(leads.id, leadId));
  const c = await climb({ website: lead.website, previewEmail: null }, { render: browser, ask, stillAccepted: stillDead }).catch(async (e) => {
    if (!(e instanceof BrowserMissing)) await count(); // the browser ran; a model error after it still used it
    throw e;
  });
  await count();
  if (c === 'stopped') return { ok: false, message: 'Stopped: the lead changed meanwhile.' };
  if (c === 'unreachable') return { ok: false, message: 'The browser couldn’t open their site either. Enter a contact by hand.' };
  if (!c.email && !c.phone && !c.formUrl && lead.huntedAt) return { ok: true, message: 'Rendered their site in a browser: still nothing to reach them by.' };
  const rows = await db
    .update(leads)
    .set(written(c))
    .where(deadEnd)
    .returning({ id: leads.id });
  if (!rows.length) return { ok: false, message: 'Discarded: the lead changed while the browser ran (a contact was entered, it was rejected, or another search finished first).' };
  return { ok: true, message: c.email ? 'Found a contact once the page was rendered.' : c.phone || c.formUrl ? 'No email, but found another way to reach them once the page was rendered.' : 'Rendered their site in a browser: nothing to reach them by. It’s a Dead End now.' };
}
