'use server';

import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { SPONSOR_STATUS, sponsorships } from '@/db/schema';
import { guard } from '../guard';

export type Result = { ok: true; message: string } | { ok: false; message: string };

/** Set one company's sponsor status for one season, recording who. "prospect" removes the row. */
export async function setSponsor(leadId: string, season: string, value: string): Promise<Result> {
  const me = await guard();
  if (!/^\d{4}-\d{2}$/.test(season)) return { ok: false, message: 'Not a season.' };
  if (value === 'prospect') {
    await db.delete(sponsorships).where(and(eq(sponsorships.leadId, leadId), eq(sponsorships.season, season)));
  } else if ((SPONSOR_STATUS as readonly string[]).includes(value)) {
    const status = value as (typeof SPONSOR_STATUS)[number];
    await db
      .insert(sponsorships)
      .values({ leadId, season, status, updatedBy: me.email })
      .onConflictDoUpdate({
        target: [sponsorships.leadId, sponsorships.season],
        set: { status, updatedBy: me.email, updatedAt: new Date() },
      });
  } else {
    return { ok: false, message: 'Not a sponsor status.' };
  }
  revalidatePath('/', 'layout');
  return { ok: true, message: 'Saved, recorded as you.' };
}
