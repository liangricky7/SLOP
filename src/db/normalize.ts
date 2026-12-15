/**
 * The only company-identity comparison in SLOP. Import and Discover must both
 * go through here, or the 336 workbook companies never match and Discovery
 * re-pays to find them.
 */

/** Lowercase, accents folded, `&` → `and`, punctuation stripped, trailing Inc/LLC/Co/Corp/Ltd (and `& Co`) dropped. */
export function normalizeCompany(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’.]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\s(and\s)?(inc|llc|co|corp|ltd))+$/, '');
}

// A profile page on one of these says nothing about the company's own domain.
const NOT_A_COMPANY_SITE = new Set(['facebook.com', 'linkedin.com', 'instagram.com', 'x.com', 'twitter.com', 'yelp.com', 'google.com']);

/** Bare hostname without `www.` or a trailing dot, or null when there's no usable company website. */
export function normalizeDomain(website: string | null | undefined): string | null {
  const raw = website?.trim().toLowerCase();
  if (!raw) return null;
  try {
    const host = new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.replace(/^www\./, '').replace(/\.$/, '');
    return host.includes('.') && ![...NOT_A_COMPANY_SITE].some((d) => host === d || host.endsWith(`.${d}`)) ? host : null;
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
