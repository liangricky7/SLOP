/**
 * The only company-identity comparison in SLOP. Import and Discover must both
 * go through here, or the 336 workbook companies never match and Discovery
 * re-pays to find them.
 */

/** Lowercase, accents folded, `&` → `and`, punctuation stripped, trailing Inc/LLC/Co/Corp/Ltd (and `& Co`) dropped. */
/** Accents folded, lowercased: "Café" → "cafe". */
export const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export function normalizeCompany(name: string): string {
  return fold(name)
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\s(and\s)?(inc|llc|co|corp|ltd))+$/, '');
}

// A profile page on one of these says nothing about the company's own domain.
export const NOT_A_COMPANY_SITE = new Set([
  'facebook.com', 'fb.com', 'linkedin.com', 'instagram.com', 'x.com', 'twitter.com', 'yelp.com', 'google.com', 'g.page', 'goo.gl',
  'linktr.ee', 'yellowpages.com', 'bbb.org', 'nextdoor.com', 'etsy.com', 'youtube.com', 'tiktok.com',
]);
// Free site builders: the company is the subdomain (acme.wixsite.com), not the builder.
export const SITE_BUILDER = /^(wixsite\.com|business\.site|myshopify\.com|github\.io|blogspot\.com|squarespace\.com|wordpress\.com|weebly\.com|godaddysites\.com|square\.site)$/;

/**
 * The registrable domain (`locations.acme.com` → `acme.com`, `acme.co.uk` stays), or null
 * when there's no usable company website. Subdomains are the same company.
 */
export function normalizeDomain(website: string | null | undefined): string | null {
  const raw = website?.trim().toLowerCase();
  if (!raw) return null;
  try {
    const host = new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.replace(/^www\./, '').replace(/\.$/, '');
    const labels = host.split('.');
    // ponytail: two labels, three under a country suffix like co.uk; a public-suffix list if that ever misfires.
    if (/^[\d.]+$|^\[/.test(host)) return null; // an IP address isn't a company domain
    const keep = (labels.length > 2 && /^(co|com|org|net|ac|gov|edu)$/.test(labels.at(-2)!) && labels.at(-1)!.length === 2) || SITE_BUILDER.test(labels.slice(-2).join('.')) ? 3 : 2;
    const base = labels.slice(-keep).join('.');
    return labels.length > 1 && !NOT_A_COMPANY_SITE.has(base) ? base : null;
  } catch {
    return null;
  }
}

export type CompanyIdentity = { nameKey: string; domain: string | null };

/** Throws on a name that normalizes to nothing: two such rows would otherwise "match" each other. */
export function identityOf(name: string, website?: string | null): CompanyIdentity {
  const nameKey = normalizeCompany(name);
  if (!nameKey) throw new Error(`Company name "${name}" has no letters or digits to match on.`);
  return { nameKey, domain: normalizeDomain(website) };
}

/**
 * Same normalized name, and the domains don't disagree. A missing domain on
 * either side still matches: many workbook rows have no website, and Discover
 * must not re-insert them just because it found one.
 */
export function sameCompany(a: CompanyIdentity, b: CompanyIdentity): boolean {
  return a.nameKey === b.nameKey && (a.domain === null || b.domain === null || a.domain === b.domain);
}

const TITLE = /^(dr|mr|mrs|ms|mx|miss|prof|sir)$/i;
const SUFFIX = /^(jr|sr|ii|iii|iv|pe|phd|md|mba|cpa|esq|ceo|cfo|cto|coo)$/i;
/** A person's name as words, titles and suffixes dropped. Null when it isn't one person in "First Last" order ("Smith, John", "Mr. and Mrs. Smith"). */
export function personName(name: string): string[] | null {
  const [main, ...rest] = name.split(',');
  if (rest.some((r) => r.trim().split(/\s+/).some((w) => !SUFFIX.test(w.replace(/\./g, ''))))) return null;
  const words = main.trim().split(/\s+/).filter((w) => w && !TITLE.test(w.replace(/\./g, '')) && !SUFFIX.test(w.replace(/\./g, '')));
  return words.length && !words.some((w) => /^(and|&)$/i.test(w)) ? words : null;
}
