import * as cheerio from 'cheerio';

/** What a stage gets back from a page: its readable text, its links, and any email addresses on it. */
export type Page = { url: string; text: string; links: { href: string; text: string }[]; emails: string[] };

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

async function politeWait(host: string) {
  const wait = (lastHit.get(host) ?? 0) + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit.set(host, Date.now());
}

/** The cheap adapter: plain fetch + Cheerio. The only one that ever runs automatically. */
// ponytail: no robots.txt check; add one if a site ever objects (the rate limit and honest UA are the politeness today).
export const cheap: Renderer = {
  async render(raw) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      return null;
    }
    await politeWait(url.host);
    try {
      const res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
      // 429/403/503 and friends: back off by giving up on this page. No retries, no workarounds.
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('html')) return null;
      const html = await res.text();
      if (html.length > MAX_BYTES) return null;
      return parse(res.url || url.href, html);
    } catch {
      return null;
    }
  },
};

/** Pure: turn HTML into text, same-page links and email addresses. Exported for its check. */
export function parse(url: string, html: string): Page {
  const $ = cheerio.load(html);
  const mailtos = $('a[href^="mailto:"]')
    .map((_, a) => decodeURIComponent(($(a).attr('href') ?? '').slice(7).split('?')[0]))
    .get();
  $('script, style, noscript, svg, template').remove();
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
  return { url, text, links, emails: findEmails(`${mailtos.join(' ')} ${text}`) };
}

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
// Things shaped like addresses that aren't anyone's inbox.
const JUNK = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|domain|email|sentry|wixpress|sentry-next)\.|^(no-?reply|donotreply)@/i;

/** Every distinct address written on the page, including "name [at] site [dot] com". Lowercased. */
export function findEmails(text: string): string[] {
  const plain = text.replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@').replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
  const found = (plain.match(EMAIL) ?? []).map((e) => e.toLowerCase().replace(/\.$/, ''));
  return [...new Set(found)].filter((e) => !JUNK.test(e));
}
