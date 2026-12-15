import { normalizeCompany } from '@/db/normalize';

/**
 * Hard exclusions (CLAUDE.md, decided 2026-12-15). A code filter on what the API
 * record already says, run in Discover before insert, so an excluded company never
 * costs a preview. A match is discarded whatever anyone would score it.
 * Add a rule here when discovery shows something slipping through; never as prompt text.
 */

// Schools, universities, student and FSAE teams: peers, not sponsors.
const SCHOOL_TYPES = new Set(['school', 'primary_school', 'secondary_school', 'university', 'preschool', 'library']);
// Not "academy" (Academy Sports) or bare "club" (Sam's Club): Places types catch those schools.
const SCHOOL_NAME = /\b(university|college|school|student|students|formula sae|fsae|racing team|tiger ?racing|baja (sae|team)|solar car|(electric )?vehicle team|(robotics|racing|motorsports?|engineering|automotive) (club|team|society)|first robotics)\b/i;
// Government and nonprofits: rarely sponsor student teams.
const GOV_TYPES = new Set(['local_government_office', 'city_hall', 'courthouse', 'embassy', 'police', 'fire_station', 'post_office', 'church', 'place_of_worship', 'mosque', 'synagogue', 'hindu_temple']);
// Foundation/Association/Society only as a nonprofit's name ("X Foundation", "Society of Y"), so "Foundation Repair" passes.
// "City of X" only at the start; no "state of" ("State of the Art Machining"; state agencies come with .gov or Places types); churches by Places type, not name ("Church & Dwight").
// Tested on the normalized name, so a legal suffix ("Acme Foundation, Inc.") doesn't hide it.
const GOV_NAME = /^(city|county|parish|town) of\b|\b(charity|ministries|department of|united way)\b|\b(foundation|association|society)(\s+(of|for)\b|$)/;
const NONPROFIT_TLD = /\.(edu|gov|mil|org)$|\.k12\./;
const hostOf = (w?: string | null) => {
  try {
    return w ? new URL(/^https?:\/\//i.test(w) ? w : `https://${w}`).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
};

/** Why this company is excluded, or null if it may be inserted. */
export function excluded(c: { name: string; domain: string | null; website?: string | null; types: string[] }): string | null {
  // The raw host too: normalizeDomain('stpsb.k12.la.us') is 'la.us', which says nothing.
  const hosts = [c.domain ?? '', hostOf(c.website)];
  if (hosts.some((h) => /\.edu$|\.k12\./.test(h))) return 'school (.edu domain)';
  if (c.types.some((t) => SCHOOL_TYPES.has(t)) || SCHOOL_NAME.test(c.name)) return 'school or student team';
  if (hosts.some((h) => NONPROFIT_TLD.test(h))) return 'government or nonprofit domain';
  if (c.types.some((t) => GOV_TYPES.has(t)) || GOV_NAME.test(normalizeCompany(c.name))) return 'government or nonprofit';
  return null;
}
