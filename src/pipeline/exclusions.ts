/**
 * Hard exclusions (CLAUDE.md, decided 2026-12-15). A code filter on what the API
 * record already says, run in Discover before insert, so an excluded company never
 * costs a preview. A match is discarded whatever anyone would score it.
 * Add a rule here when discovery shows something slipping through; never as prompt text.
 */

// Schools, universities, student and FSAE teams: peers, not sponsors.
const SCHOOL_TYPES = new Set(['school', 'primary_school', 'secondary_school', 'university', 'preschool', 'library']);
const SCHOOL_NAME = /\b(university|college|school|academy|student|students|formula sae|fsae|racing team)\b/i;
// Government and nonprofits: rarely sponsor student teams.
const GOV_TYPES = new Set(['local_government_office', 'city_hall', 'courthouse', 'embassy', 'police', 'fire_station', 'post_office', 'church', 'place_of_worship', 'mosque', 'synagogue', 'hindu_temple']);
// Foundation/Association/Society only as a nonprofit's name ("X Foundation", "Society of Y"), so "Foundation Repair" passes.
const GOV_NAME = /\b(charity|ministry|ministries|church|department of|city of|parish of|county of|state of|united way)\b|\b(foundation|association|society)(\s+(of|for)\b|\W*$)/i;
const NONPROFIT_TLD = /\.(edu|gov|mil|org)$|\.k12\./;

/** Why this company is excluded, or null if it may be inserted. */
export function excluded(c: { name: string; domain: string | null; types: string[] }): string | null {
  if (c.domain && /\.edu$|\.k12\./.test(c.domain)) return 'school (.edu domain)';
  if (c.types.some((t) => SCHOOL_TYPES.has(t)) || SCHOOL_NAME.test(c.name)) return 'school or student team';
  if (c.domain && NONPROFIT_TLD.test(c.domain)) return 'government or nonprofit domain';
  if (c.types.some((t) => GOV_TYPES.has(t)) || GOV_NAME.test(c.name)) return 'government or nonprofit';
  return null;
}
