'use server';

import { and, eq, gt, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { emails, leads } from '@/db/schema';
import type { Result } from './companies';
import { guard, UNDO_WINDOW } from '../guard';
import { huntLater } from '../hunt-later';

export type Decision = 'accept' | 'fsae' | 'reject';

/** Gate 1. Conditional on the lead still being undecided; accepting makes you its owner. */
export async function decide(leadId: string, kind: Decision): Promise<Result> {
  const me = await guard();
  const undecided = and(eq(leads.id, leadId), eq(leads.status, 'discovered'), isNotNull(leads.relevance));
  const rows = await db
    .update(leads)
    .set(
      kind === 'reject'
        ? { status: 'rejected', rejectedAt: sql`now()`, rejectedBy: me.email } // the DB clock, same as UNDO_WINDOW
        : { status: 'accepted', knowsFsae: kind === 'fsae', acceptedAt: sql`now()`, acceptedBy: me.email, ownerEmail: me.email },
    )
    .where(undecided)
    .returning({ id: leads.id });
  if (!rows.length) {
    const [now] = await db.select({ status: leads.status, by: leads.acceptedBy, rejectedBy: leads.rejectedBy }).from(leads).where(eq(leads.id, leadId));
    return { ok: false, message: now?.status === 'accepted' ? `Already accepted by ${now.by ?? 'someone'}.` : now?.status === 'rejected' ? `Already rejected by ${now.rejectedBy ?? 'someone'}.` : 'This lead is gone.' };
  }
  if (kind !== 'reject') huntLater(leadId); // accepting starts the hunt; undo stops it (hunt re-reads status)
  revalidatePath('/', 'layout');
  return { ok: true, message: kind === 'reject' ? 'Rejected. It won’t come back after this.' : 'Accepted. It’s yours.' };
}

/** The immediate undo: only your own Curate decision, within the window, and not after a contact was entered by hand or a draft written.
 * A hunt's result stays on the lead (it's still true, and saves a re-hunt if it's accepted again). */
export async function undoDecision(leadId: string, kind: Decision): Promise<Result> {
  const me = await guard();
  const rows =
    kind === 'reject'
      ? await db
          .update(leads)
          .set({ status: 'discovered', rejectedAt: null, rejectedBy: null })
          .where(and(eq(leads.id, leadId), eq(leads.status, 'rejected'), eq(leads.rejectedBy, me.email), gt(leads.rejectedAt, UNDO_WINDOW), isNull(leads.acceptedAt), isNull(leads.sheetRow)))
          .returning({ id: leads.id })
      : await db
          .update(leads)
          .set({ status: 'discovered', knowsFsae: false, acceptedAt: null, acceptedBy: null, ownerEmail: null })
          .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), eq(leads.acceptedBy, me.email), eq(leads.ownerEmail, me.email), gt(leads.acceptedAt, UNDO_WINDOW), or(isNull(leads.contactSource), ne(leads.contactSource, 'manual')),
            // A draft (maybe copied, maybe sent) would be orphaned and the company left open to a second member.
            notExists(db.select({ id: emails.id }).from(emails).where(eq(emails.leadId, leads.id)))))
          .returning({ id: leads.id });
  if (!rows.length) return { ok: false, message: 'Can’t undo: over 10 minutes passed, it has a draft now, or the lead changed since.' };
  revalidatePath('/', 'layout');
  return { ok: true, message: 'Undone.' };
}
