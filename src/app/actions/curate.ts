'use server';

import { and, eq, gt, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { emails, leads } from '@/db/schema';
import type { Result } from './companies';
import { guard, UNDO_WINDOW } from '../guard';
import { huntLater } from '../hunt-later';
import { discover } from '@/pipeline/discover';
import { previewNew } from '@/pipeline/preview';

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
          // isNull(sheetRow, rejectedAt): a workbook lead or an un-rejected one has no Curate decision to undo.
          .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), eq(leads.acceptedBy, me.email), eq(leads.ownerEmail, me.email), gt(leads.acceptedAt, UNDO_WINDOW), isNull(leads.sheetRow), isNull(leads.rejectedAt), or(isNull(leads.contactSource), ne(leads.contactSource, 'manual')),
            // A draft (maybe copied, maybe sent) would be orphaned and the company left open to a second member.
            notExists(db.select({ id: emails.id }).from(emails).where(eq(emails.leadId, leads.id)))))
          .returning({ id: leads.id });
  if (!rows.length) return { ok: false, message: 'Can’t undo: over 10 minutes passed, it has a draft now, or the lead changed since.' };
  revalidatePath('/', 'layout');
  return { ok: true, message: 'Undone.' };
}

// globalThis, not a module variable: survives dev hot reloads, like the key.
const g = globalThis as { slopSearching?: string };

export type SearchStep = 'plan' | 'search' | 'rate';
/** One update on the search stream: a step change and/or a detail line, then a final `done`. */
export type SearchEvent = { step?: SearchStep; line: string } | { done: Result };

/**
 * The Search button: discover, then preview what it found, in this server process with the held key.
 * Returns at once with a stream of progress events; the work runs behind it (a minute or two) and the
 * last event is the result. One search at a time per server: de-dup reads one snapshot, so two at once
 * could insert the same company twice.
 */
export async function search(count: number): Promise<ReadableStream<SearchEvent>> {
  const me = await guard();
  return new ReadableStream<SearchEvent>({
    async start(out) {
      // The page may close mid-search: the search still finishes, it just stops reporting.
      const send = (e: SearchEvent) => {
        try {
          out.enqueue(e);
        } catch {}
      };
      const log = (line: string, step?: SearchStep) => send({ step, line: line.trim() });
      let done: Result;
      if (g.slopSearching) done = { ok: false, message: `${g.slopSearching} is already running a search. Wait for it to finish.` };
      else {
        g.slopSearching = me.email;
        try {
          const found = await discover(count, log);
          const scored = await previewNew(log);
          done = { ok: found.inserted > 0, message: `${found.summary} ${scored}` };
        } catch (e) {
          const why = (e as { status?: number }).status === 401 ? 'the API key was refused. Lock SLOP and enter the key again.' : e instanceof Error ? e.message : 'unknown error.';
          done = { ok: false, message: `Search stopped: ${why} Anything found before that is kept.` };
        } finally {
          g.slopSearching = undefined;
        }
      }
      send({ done });
      try {
        out.close();
      } catch {}
    },
  });
}
