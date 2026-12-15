import { and, inArray, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { currentSeason } from '@/db/season';
import { emails, sponsorships } from '@/db/schema';

export type Contact = 'none' | 'contacted' | 'replied';
export type Sponsor = 'prospect' | 'in_talks' | 'sponsor' | 'declined';
export type Cell = { contact: Contact; sponsor: Sponsor };
/** leadId → season → status. Contact is derived from emails; sponsor comes from `sponsorships` (no row = prospect). */
export type History = Map<string, Map<string, Cell>>;

export const CONTACT_LABEL: Record<Contact, string> = { none: 'Not contacted', contacted: 'Contacted', replied: 'Replied' };
export const SPONSOR_LABEL: Record<Sponsor, string> = { prospect: 'Prospect', in_talks: 'In talks', sponsor: 'Sponsor', declined: 'Declined' };
// Words first; the style only reinforces them.
export const CONTACT_CLASS: Record<Contact, string> = {
  replied: 'border border-tiger bg-tiger-tint text-[#2e1254]',
  contacted: 'border border-zinc-400 bg-white text-zinc-800',
  none: 'border border-dotted border-zinc-400 text-zinc-600',
};
export const SPONSOR_CLASS: Record<Sponsor, string> = {
  sponsor: 'rounded bg-gold px-1.5 font-bold text-zinc-900',
  declined: 'font-semibold text-red-800',
  in_talks: 'font-semibold text-tiger',
  prospect: 'text-zinc-600',
};

const EMPTY: Cell = { contact: 'none', sponsor: 'prospect' };

/** Season history for the given leads, or every lead when omitted. */
export async function loadHistory(leadIds?: string[]): Promise<History> {
  const [sent, sp] = await Promise.all([
    db
      .select({ leadId: emails.leadId, season: emails.season, status: emails.status })
      .from(emails)
      .where(and(isNotNull(emails.season), inArray(emails.status, ['sent', 'replied']), leadIds && inArray(emails.leadId, leadIds))),
    db
      .select({ leadId: sponsorships.leadId, season: sponsorships.season, status: sponsorships.status })
      .from(sponsorships)
      .where(leadIds && inArray(sponsorships.leadId, leadIds)),
  ]);
  const h: History = new Map();
  const cell = (leadId: string, season: string) => {
    const bySeason = h.get(leadId) ?? h.set(leadId, new Map()).get(leadId)!;
    return bySeason.get(season) ?? bySeason.set(season, { ...EMPTY }).get(season)!;
  };
  for (const e of sent) {
    const c = cell(e.leadId, e.season!);
    if (e.status === 'replied') c.contact = 'replied';
    else if (c.contact === 'none') c.contact = 'contacted';
  }
  for (const s of sp) cell(s.leadId, s.season).sponsor = s.status;
  return h;
}

export const at = (h: History, leadId: string, season: string): Cell => h.get(leadId)?.get(season) ?? EMPTY;

/** Every season with any record, plus the current one, newest first. */
export function seasonsIn(h: History): string[] {
  const all = new Set([currentSeason()]);
  for (const bySeason of h.values()) for (const s of bySeason.keys()) all.add(s);
  return [...all].sort().reverse();
}
