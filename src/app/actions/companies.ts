'use server';

import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { leads, SPONSOR_STATUS, sponsorships } from '@/db/schema';
import { guard } from '../guard';

export type Result = { ok: boolean; message: string };

/**
 * Set one company's sponsor status for one season, recording who. "prospect" removes the row.
 * Conditional on the status the member saw: if someone changed it meanwhile, say so, never overwrite.
 */
export async function setSponsor(leadId: string, season: string, value: string, seen: string): Promise<Result> {
  const me = await guard();
  const m = /^(\d{4})-(\d{2})$/.exec(season);
  if (!m || (+m[1] + 1) % 100 !== +m[2]) return { ok: false, message: 'Not a season.' };
  if (value !== 'prospect' && !(SPONSOR_STATUS as readonly string[]).includes(value)) return { ok: false, message: 'Not a sponsor status.' };
  const [lead] = await db.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId));
  if (!lead) return { ok: false, message: 'That company is gone.' };
  const status = value as (typeof SPONSOR_STATUS)[number];
  const here = and(eq(sponsorships.leadId, leadId), eq(sponsorships.season, season));
  const rows =
    seen === 'prospect'
      ? value === 'prospect'
        ? [1]
        : await db.insert(sponsorships).values({ leadId, season, status, updatedBy: me.email }).onConflictDoNothing().returning({ id: sponsorships.id })
      : value === 'prospect'
        ? await db.delete(sponsorships).where(and(here, eq(sponsorships.status, seen as typeof status))).returning({ id: sponsorships.id })
        : await db.update(sponsorships).set({ status, updatedBy: me.email, updatedAt: new Date() }).where(and(here, eq(sponsorships.status, seen as typeof status))).returning({ id: sponsorships.id });
  revalidatePath('/', 'layout');
  if (!rows.length) {
    const [now] = await db.select({ status: sponsorships.status, by: sponsorships.updatedBy }).from(sponsorships).where(here);
    return { ok: false, message: `Not saved: ${now ? `${now.by} set it to ${now.status.replace('_', ' ')}` : 'someone cleared it'} meanwhile. Refreshed.` };
  }
  return { ok: true, message: 'Saved, recorded as you.' };
}
