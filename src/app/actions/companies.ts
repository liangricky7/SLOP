'use server';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { emails, leads, SPONSOR_STATUS, sponsorships } from '@/db/schema';
import { guard } from '../guard';
import { huntLater } from '../hunt-later';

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

/**
 * Bring a rejected company back, on purpose. Rejected in Search (never accepted): it goes back to
 * Search, undecided, as Search's own Undo does. Otherwise it counts as an accept by you: you own it,
 * it's recorded as yours, and its hunt starts if it never ran. Conditional on it still being rejected.
 */
export async function unReject(leadId: string): Promise<Result> {
  const me = await guard();
  const back = await db.transaction(async (tx) => {
    const [was] = await tx.select({ owner: leads.ownerEmail, hunted: leads.huntedAt, accepted: leads.acceptedAt, sheetRow: leads.sheetRow }).from(leads).where(and(eq(leads.id, leadId), eq(leads.status, 'rejected'))).for('update');
    if (!was) return null;
    if (!was.accepted && was.sheetRow == null) {
      await tx.update(leads).set({ status: 'discovered', rejectedAt: null, rejectedBy: null }).where(eq(leads.id, leadId));
      return { ...was, toSearch: true };
    }
    // rejectedAt/By stay: the record, and what keeps Undo accept from sending it back to Search.
    await tx.update(leads).set({ status: 'accepted', acceptedAt: sql`now()`, acceptedBy: me.email, ownerEmail: me.email }).where(eq(leads.id, leadId));
    // Someone else's unsent draft is signed and approved by them: it goes, as on Take over.
    if (was.owner !== me.email) await tx.delete(emails).where(and(eq(emails.leadId, leadId), inArray(emails.status, ['drafted', 'approved'])));
    return { ...was, toSearch: false };
  });
  if (!back) {
    const [now] = await db.select({ status: leads.status, by: leads.acceptedBy }).from(leads).where(eq(leads.id, leadId));
    return { ok: false, message: now?.status === 'accepted' ? `Already brought back by ${now.by ?? 'someone'}.` : now?.status === 'discovered' ? 'Already back in Search.' : 'Not rejected any more. Refresh.' };
  }
  if (!back.toSearch && !back.hunted) huntLater(leadId);
  revalidatePath('/', 'layout');
  return { ok: true, message: back.toSearch ? 'Back in Search, waiting for a decision.' : 'Back in Accepted leads, owned by you.' };
}
