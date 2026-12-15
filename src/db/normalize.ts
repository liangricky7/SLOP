/**
 * The only company-identity comparison in SLOP. Import and Discover must both
 * go through here, or the 336 workbook companies never match and Discovery
 * re-pays to find them.
 */

const SUFFIX = /\s+(inc|llc|co|corp|ltd)$/;

/** Lowercase, `&` → `and`, punctuation stripped, trailing Inc/LLC/Co/Corp/Ltd dropped. */
export function normalizeCompany(name: string): string {
  let s = name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  while (SUFFIX.test(s)) s = s.replace(SUFFIX, '').trim();
  return s;
}

/** Bare hostname without `www.`, or null when there's no usable website. */
export function normalizeDomain(website: string | null | undefined): string | null {
  const raw = website?.trim().toLowerCase();
  if (!raw) return null;
  try {
    const host = new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
}

export type CompanyIdentity = { nameKey: string; domain: string | null };

export function identityOf(name: string, website?: string | null): CompanyIdentity {
  return { nameKey: normalizeCompany(name), domain: normalizeDomain(website) };
}

/**
 * Same normalized name, and the domains don't disagree. A missing domain on
 * either side still matches: many workbook rows have no website, and Discover
 * must not re-insert them just because it found one.
 */
export function sameCompany(a: CompanyIdentity, b: CompanyIdentity): boolean {
  return a.nameKey === b.nameKey && (a.domain === null || b.domain === null || a.domain === b.domain);
}
