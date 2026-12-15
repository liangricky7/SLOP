import { and, inArray, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { currentSeason } from '@/db/season';
import { emails, sponsorships } from '@/db/schema';
import type { Cell } from './ui';

/** leadId → season → status. Contact is derived from emails; sponsor comes from `sponsorships` (no row = prospect). */
export type History = Map<string, Map<string, Cell>>;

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
