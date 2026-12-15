import { and, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { fold, normalizeDomain, personName, SITE_BUILDER } from '@/db/normalize';
import { leads } from '@/db/schema';
import { ask, nullable, type Ask } from '@/lib/anthropic';
import { bare, cheap, findEmails, pickEmail, type Page, type Renderer } from '@/lib/render';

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
export async function climb(lead: { website: string | null; previewEmail: string | null }, deps: Deps): Promise<Contact | 'stopped' | 'unreachable'> {
  // 0. Preview already read an address off the site: reuse it, capped at `found`.
  if (lead.previewEmail) return { ...NONE, email: lead.previewEmail.toLowerCase(), confidence: 'found', source: 'preview' };
  if (!lead.website || !normalizeDomain(lead.website)) return NONE; // no site, or only a Facebook/Yelp profile: not theirs to read

  // 1. Homepage: mailto links and visible addresses.
  if (!(await deps.stillAccepted())) return 'stopped';
  const home = await deps.render.render(lead.website);
  if (!home) return 'unreachable'; // a timeout or 503 today must not become a permanent Dead End
  const pages = [home];
  let email = pickEmail(home.emails, home.url);
  if (email) return { ...NONE, ...channels(pages), email, confidence: 'found' };

  // 2. Obvious contact/about/team pages on the same site.
  for (const url of contactPages(home)) {
    if (!(await deps.stillAccepted())) return 'stopped';
    const page = await deps.render.render(url);
    if (!page) continue;
    pages.push(page);
    if ((email = pickEmail(page.emails, page.url))) return { ...NONE, ...channels(pages), email, confidence: 'found' };
  }

  const other = channels(pages); // a phone or form still makes this lead reachable

  // 3. Only now (no address anywhere): ask the model to read the pages for a person.
  if (!(await deps.stillAccepted())) return 'stopped';
  const found = await deps.ask<{ name: string | null; role: string | null; email: string | null }>({
    task: EXTRACT,
    input: pages.map((p) => `PAGE ${p.url}\n${p.text.slice(0, 6000)}`).join('\n\n'),
    schema: PERSON,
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
  if (written && pickEmail([written], home.url) && findEmails(all).includes(written)) return { ...NONE, ...other, name, role, email: written, confidence: 'found' };
  const guess = name && guessEmail(name, normalizeDomain(lead.website));
  if (guess) return { ...NONE, ...other, name, role, email: guess, confidence: 'guessed' };
  return { ...NONE, ...other, name, role };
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
// A company's own route for donation or sponsorship asks: a request page or a giving portal it links to.
const DONATION = /(donation|sponsorship|giving|grant)s?[\s_-]*(request|application|form|inquir)|request[\s_-]*(a[\s_-]*)?(donation|sponsorship)|(community|corporate|charitable)[\s_-]*(giving|investment)/i;
const PORTAL = /(^|\.)(benevity\.(org|com)|cybergrants\.com|yourcause\.com|submittable\.com|smapply\.(io|org|ca)|fluxx\.io)$/i;

/**
 * Phone and form channels written on the pages read so far (all on the company's site).
 * A donation/sponsorship request link beats a contact form: it's the route they asked for.
 */
export function channels(pages: Page[]): Pick<Contact, 'phone' | 'formUrl' | 'formKind'> {
  const phone = pages.flatMap((p) => p.phones)[0] ?? null;
  const ask = pages.flatMap((p) => p.links).find((l) => {
    const u = new URL(l.href);
    return PORTAL.test(u.hostname) || DONATION.test(l.text) || DONATION.test(u.pathname);
  });
  if (ask) return { phone, formUrl: ask.href.split('#')[0], formKind: 'donation' };
  const form = pages.find((p) => p.hasForm);
  return { phone, formUrl: form?.url ?? null, formKind: form ? 'contact' : null };
}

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
    .set({
      contactName: c.name,
      contactRole: c.role,
      contactEmail: c.email,
      contactConfidence: c.confidence,
      contactSource: c.source,
      contactPhone: c.phone,
      contactFormUrl: c.formUrl,
      contactFormKind: c.formKind,
      huntedAt: new Date(),
    })
    .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), isNull(leads.huntedAt)))
    .returning({ id: leads.id });
  if (!rows.length) return { ok: false, message: 'Discarded: someone entered a contact first.' };
  const other =
    c.formKind === 'donation' ? 'their sponsorship/donation request page' : c.formKind === 'contact' ? 'a contact form' : c.phone ? 'a phone number' : null;
  if (c.confidence === 'none') return { ok: true, message: other ? `No email on their site, but found ${other}.` : 'Dead end: no contact on their site.' };
  const said = c.confidence === 'found' ? 'Found a contact on their site.' : 'Guessed an address from a name on their site.';
  return { ok: true, message: other ? `${said} Also found ${other}.` : said };
}
