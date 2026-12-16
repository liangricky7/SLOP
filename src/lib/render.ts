import * as cheerio from 'cheerio';
import { normalizeDomain } from '@/db/normalize';

/** What a stage gets back from a page: its readable text, its links, any email addresses and phone numbers on it, and whether it has a message form. */
export type Page = { url: string; text: string; links: { href: string; text: string }[]; emails: string[]; phones: string[]; hasForm: boolean };

/**
 * The renderer port. Every page fetch in the pipeline goes through one of these;
 * no stage imports fetch or Cheerio for pages. Returns null when the page can't
 * be read (dead, blocked, not HTML) -- callers treat that as "no evidence".
 */
export interface Renderer {
  render(url: string): Promise<Page | null>;
}

// Honest: says who we are and why. No contact address of a person on purpose.
const USER_AGENT = 'SLOP/0.2 (LSU TigerRacing Formula SAE team; sponsorship research; one request per second per site)';
const MIN_GAP_MS = 1000; // per host
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2_000_000;
const lastHit = new Map<string, number>();

export const bare = (u: string) => new URL(u).hostname.replace(/^www\./, '');
/** The company a URL belongs to: its registrable domain (us.acme.com and acme.com are one site). */
const site = (u: string) => normalizeDomain(u) ?? bare(u);

/** Reserve this host's next slot before sleeping, so concurrent fetches queue a second apart. */
async function politeWait(host: string) {
  const at = Math.max(Date.now(), (lastHit.get(host) ?? 0) + MIN_GAP_MS);
  lastHit.set(host, at);
  await new Promise((r) => setTimeout(r, at - Date.now()));
}

/** A website as stored (maybe without a scheme) as a URL, or null when it isn't one. */
function toUrl(raw: string): URL | null {
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/** The cheap adapter: plain fetch + Cheerio. The only one that ever runs automatically. */
// ponytail: no robots.txt check; add one if a site ever objects (the rate limit and honest UA are the politeness today).
export const cheap: Renderer = {
  async render(raw) {
    const url = toUrl(raw);
    if (!url) return null;
    await politeWait(site(url.href)); // www.acme.com and acme.com share one slot
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
      // 429/403/503 and friends: back off by giving up on this page. No retries, no workarounds.
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('html')) return null;
      // Redirected off the company's site (parked or resold domain): not a page they control.
      if (res.url && site(res.url) !== site(url.href)) return null;
      const html = await res.text();
      if (html.length > MAX_BYTES) return null;
      return parse(res.url || url.href, html);
    } catch {
      return null;
    }
  },
};

/**
 * The browser adapter: a real Chromium render, for sites that build their page in JavaScript.
 * Manual only (a member's button on a Dead End), never automatic. Same user agent, rate limit and
 * off-site rule as the cheap one; a blocked or failed page is null, never retried or worked around.
 */
/** The browser adapter can't start on this machine (Chromium not installed): nothing ran, so nothing is counted. */
export class BrowserMissing extends Error {}

// ponytail: one browser launch per page (about a second each); keep one open per hunt if this gets used a lot.
export const browser: Renderer = {
  async render(raw) {
    const url = toUrl(raw);
    if (!url) return null;
    await politeWait(site(url.href));
    const { chromium } = await import('playwright'); // loaded only when a member presses the button
    const b = await chromium.launch().catch(() => {
      throw new BrowserMissing('The browser for this isn’t installed on the server. Run: npx playwright install chromium');
    });
    try {
      const page = await b.newPage({ userAgent: USER_AGENT });
      const res = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      if (!res?.ok() || !(res.headers()['content-type'] ?? '').includes('html')) return null;
      // Let scripts run, capped: a hung image never fires load, and chat widgets never go idle.
      await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
      // Checked after the wait: a meta-refresh or script redirect to a parked or resold domain is not their page.
      if (site(page.url()) !== site(url.href)) return null;
      const html = await page.content();
      return html.length > MAX_BYTES ? null : parse(page.url(), html);
    } catch {
      return null;
    } finally {
      await b.close();
    }
  },
};

/** Pure: turn HTML into text, same-page links and email addresses. Exported for its check. */
export function parse(url: string, html: string): Page {
  const $ = cheerio.load(html);
  const mailtos = $('a[href^="mailto:"]')
    .map((_, a) => {
      const raw = ($(a).attr('href') ?? '').slice(7).split('?')[0];
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw; // a malformed escape must not cost us the whole page
      }
    })
    .get();
  const tels = $('a[href^="tel:"]')
    .map((_, a) => {
      const raw = ($(a).attr('href') ?? '').slice(4).split(/[,;]/)[0]; // drop extensions and pauses
      try {
        return decodeURIComponent(raw).trim();
      } catch {
        return raw.trim();
      }
    })
    .get();
  // A message box: a form with a textarea (not search or newsletter), or an embedded third-party form.
  const hasForm = $('form:not([role="search"]) textarea').length > 0 || $('iframe[src]').filter((_, f) => FORM_HOST.test($(f).attr('src') ?? '')).length > 0;
  $('script, style, noscript, svg, template').remove();
  // .text() glues neighbouring elements together ("info@acme.com<br>Baton" -> "info@acme.combaton"): space them first.
  $('br').replaceWith(' ');
  $('body *').prepend(' ').append(' '); // linear, unlike before/after; inline tags too: "<b>Email:</b>info@acme.com<b>Phone</b>" must not read "info@acme.comphone"

  const links = $('a[href]')
    .map((_, a) => {
      try {
        return { href: new URL($(a).attr('href')!, url).href, text: $(a).text().replace(/\s+/g, ' ').trim() };
      } catch {
        return null;
      }
    })
    .get()
    .filter((l): l is Page['links'][number] => !!l && /^https?:/.test(l.href));
  const text = $('body').text().replace(/\s+/g, ' ').trim();
  return { url, text, links, emails: findEmails(`${mailtos.join(' ')} ${text}`), phones: findPhones(tels, text), hasForm };
}

const FORM_HOST = /docs\.google\.com\/forms|forms\.gle|jotform|typeform|hsforms|formstack|cognitoforms|forms\.office\.com|wufoo/i;
// North American numbers with separators, so order numbers and zip+4 don't read as phones.
const PHONE = /(?:\+?1[\s.-]?)?(?:\([2-9]\d{2}\)\s?|\b[2-9]\d{2}[\s.-])[2-9]\d{2}[\s.-]\d{4}\b/g;

/** Distinct phone numbers: tel: links first, then numbers written on the page, as written. Fax lines are skipped. */
function findPhones(tels: string[], text: string): string[] {
  const written = [...text.matchAll(PHONE)].filter((m) => !/fax/i.test(text.slice(Math.max(0, m.index - 25), m.index + m[0].length + 8))).map((m) => m[0].trim());
  const seen = new Set<string>();
  return [...tels, ...written].filter((p) => {
    const digits = p.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    if (digits.length !== 10 || seen.has(digits)) return false;
    seen.add(digits);
    return true;
  });
}

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
// Things shaped like addresses that aren't anyone's inbox.
const JUNK = /\.(png|jpe?g|gif|svg|webp|avif|css|js)$|@(example|domain|email|sentry|wixpress|sentry-next)\.|\.sentry\.io$|^(no[-_]?reply|donotreply|mailer-daemon)@/i;

/** Every distinct address written on the page, including "name [at] site [dot] com". Lowercased. */
export function findEmails(text: string): string[] {
  const plain = text.replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
  const found = (plain.match(EMAIL) ?? []).map((e) => e.toLowerCase().replace(/\.$/, ''));
  return [...new Set(found)].filter((e) => !JUNK.test(e));
}

// Inboxes nobody reads for sponsorship asks.
const USELESS = /^(privacy|legal|abuse|webmaster|postmaster|dmca|unsubscribe|security|careers|jobs|hr|recruiting|billing|accounts?payable|ap)@/;
const RANK = [/sponsor/, /partner/, /marketing|community|outreach|events|^pr@|media/, /^(info|contact|hello|hi|inquiries|general)@/, /./];

const FREEMAIL = /@(gmail|yahoo|outlook|hotmail|icloud|aol|me|live|msn|att|bellsouth|cox|comcast)\.(com|net)$/;

/**
 * The address most likely to reach someone who handles sponsorship, or null. Shared by Preview and Hunt.
 * With `pageUrl`, only the company's own domain or a personal mailbox (a small shop's Gmail) counts,
 * not another business's address (the web designer's in the footer, the site builder's).
 */
export function pickEmail(emails: string[], pageUrl?: string): string | null {
  const own = pageUrl && normalizeDomain(pageUrl);
  const usable = emails.filter((e) => !USELESS.test(e) && (!own || normalizeDomain(e.split('@')[1]) === own || FREEMAIL.test(e)));
  for (const re of RANK) {
    const hit = usable.find((e) => re.test(e));
    if (hit) return hit;
  }
  return null;
}

// A company's own route for donation or sponsorship asks: a request or giving page on its own site, or a giving portal it links to.
const DONATION = /(donation|sponsorship|giving|grant)s?[\s_-]*(request|application|form|inquir)|request(ing)?[\s_-]*(for[\s_-]*)?(a[\s_-]*)?(donation|sponsorship)|(community|corporate|charitable)[\s_-]*giving/i;
const PORTAL = /(^|\.)(benevity\.(org|com)|cybergrants\.com|yourcause\.com|submittable\.com|smapply\.(io|org|ca)|fluxx\.io)$/i;

/**
 * Phone and form channels written on the pages read so far (all on the company's site).
 * A donation/sponsorship request link beats a contact form: it's the route they asked for.
 */
export function channels(pages: Page[]): { phone: string | null; formUrl: string | null; formKind: 'contact' | 'donation' | null } {
  const phone = pages.flatMap((p) => p.phones)[0] ?? null;
  // Wording only counts on their own site: a link to the United Way's donation page isn't this company's route.
  const ask = pages
    .flatMap((p) => p.links.map((l) => ({ ...l, own: normalizeDomain(l.href) === normalizeDomain(p.url) })))
    .find((l) => PORTAL.test(new URL(l.href).hostname) || (l.own && (DONATION.test(l.text) || DONATION.test(new URL(l.href).pathname))));
  if (ask) return { phone, formUrl: ask.href.split('#')[0], formKind: 'donation' };
  const form = pages.find((p) => p.hasForm);
  return { phone, formUrl: form?.url ?? null, formKind: form ? 'contact' : null };
}
