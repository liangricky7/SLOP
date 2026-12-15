'use server';

import { and, eq, gt, inArray, isNotNull, isNull, notInArray, or } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { CONFIDENCE, emails, leads } from '@/db/schema';
import { currentSeason, seasonOf } from '@/db/season';
import { guard, UNDO_WINDOW } from '../guard';
import { draft } from '@/pipeline/draft';
import { hunt } from '@/pipeline/hunt';
import { huntLater } from '../hunt-later';
import type { Result } from './companies';

// Every write here is conditional on the state the member saw. Zero rows = someone got there first: say so, never overwrite.

const done = (message: string): Result => {
  revalidatePath('/', 'layout');
  return { ok: true, message };
};

/** Make the lead yours. Conditional on the owner you saw, so two members can't both take it. */
export async function takeOver(leadId: string, seenOwner: string | null): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(leads)
    .set({ ownerEmail: me.email })
    .where(
      and(
        eq(leads.id, leadId),
        eq(leads.status, 'accepted'),
        seenOwner ? eq(leads.ownerEmail, seenOwner) : isNull(leads.ownerEmail),
        // One voice: a copied-but-unmarked draft may already be in the company's inbox.
        notInArray(leads.id, db.select({ id: emails.leadId }).from(emails).where(and(eq(emails.status, 'approved'), isNotNull(emails.copiedAt)))),
      ),
    )
    .returning({ hunted: leads.huntedAt });
  if (!rows.length) {
    const [copied] = await db.select({ id: emails.id }).from(emails).where(and(eq(emails.leadId, leadId), eq(emails.status, 'approved'), isNotNull(emails.copiedAt)));
    if (copied) return { ok: false, message: `${seenOwner ?? 'Someone'} copied a draft and hasn't marked it sent. Ask them to resolve it first.` };
    const [now] = await db.select({ owner: leads.ownerEmail, status: leads.status }).from(leads).where(eq(leads.id, leadId));
    return { ok: false, message: now?.status !== 'accepted' ? 'This lead is no longer accepted.' : `Already taken by ${now.owner ?? 'nobody'}. Refresh to see it.` };
  }
  if (!rows[0].hunted) huntLater(leadId); // how imported leads, which skip Curate, get hunted
  return done(`${seenOwner ? `Took over from ${seenOwner}. It's yours now.` : "It's yours now."}${rows[0].hunted ? '' : ' Looking for a contact on their site.'}`);
}

/** Send an accepted lead to the graveyard. Only its owner, or anyone while it's unowned. */
export async function rejectLead(leadId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(leads)
    .set({ status: 'rejected', rejectedAt: new Date(), rejectedBy: me.email })
    .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), or(isNull(leads.ownerEmail), eq(leads.ownerEmail, me.email))))
    .returning({ id: leads.id });
  return rows.length ? done('Rejected. It won’t come back after this.') : { ok: false, message: 'Not rejected: someone else owns it or already decided.' };
}

/** The immediate undo, and the only way back from a rejection: yours, within the window. */
export async function undoReject(leadId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(leads)
    .set({ status: 'accepted', rejectedAt: null, rejectedBy: null })
    .where(and(eq(leads.id, leadId), eq(leads.status, 'rejected'), eq(leads.rejectedBy, me.email), gt(leads.rejectedAt, UNDO_WINDOW), or(isNotNull(leads.acceptedAt), isNotNull(leads.sheetRow))))
    .returning({ id: leads.id });
  return rows.length ? done('Undone. The lead is back.') : { ok: false, message: 'Can’t undo: the lead changed since.' };
}

/** A member's own contact. It ends hunting for this lead (huntedAt set), and is labelled as manual. */
export async function saveContact(leadId: string, form: FormData): Promise<Result> {
  const me = await guard();
  const text = (k: string) => String(form.get(k) ?? '').trim() || null;
  const confidence = text('confidence');
  const email = text('email');
  if (!(CONFIDENCE as readonly string[]).includes(confidence ?? '')) return { ok: false, message: 'Pick how sure you are.' };
  if (confidence !== 'none' && !email?.includes('@')) return { ok: false, message: 'Enter an email address, or pick "No usable contact".' };
  const rows = await db
    .update(leads)
    .set({
      contactName: text('name'),
      contactRole: text('role'),
      contactEmail: confidence === 'none' ? null : email,
      contactConfidence: confidence as (typeof CONFIDENCE)[number],
      contactSource: 'manual',
      huntedAt: new Date(),
    })
    .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), eq(leads.ownerEmail, me.email)))
    .returning({ id: leads.id });
  return rows.length ? done('Contact saved. Hunting stops for this lead.') : { ok: false, message: 'Only the owner can set the contact. Take it over first.' };
}

// Draft actions: only the owner of the draft's lead may touch it.
const mine = (email: string) =>
  inArray(emails.leadId, db.select({ id: leads.id }).from(leads).where(and(eq(leads.status, 'accepted'), eq(leads.ownerEmail, email))));

/** Any edit sends an approved draft back to drafted. */
export async function saveDraft(emailId: string, subject: string, body: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(emails)
    .set({ subject, body, status: 'drafted', approvedAt: null, approvedBy: null })
    .where(and(eq(emails.id, emailId), inArray(emails.status, ['drafted', 'approved']), isNull(emails.copiedAt), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done('Saved. It needs approval again.') : { ok: false, message: 'Not saved: the draft changed or isn’t yours.' };
}

/** Approve exactly the text on screen. */
export async function approveDraft(emailId: string, subject: string, body: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(emails)
    .set({ subject, body, status: 'approved', approvedAt: new Date(), approvedBy: me.email })
    .where(and(eq(emails.id, emailId), eq(emails.status, 'drafted'), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done('Approved. Copy email is unlocked.') : { ok: false, message: 'Not approved: the draft changed or isn’t yours.' };
}

// ponytail: takeOver and markCopied each check the other table without a row lock, so a
// millisecond-wide race remains; lock the lead row (FOR UPDATE) if two members ever hit it.
export async function markCopied(emailId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(emails)
    .set({ copiedAt: new Date() })
    .where(and(eq(emails.id, emailId), eq(emails.status, 'approved'), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done('Copied. Paste it into Gmail, send it there, then mark it sent.') : { ok: false, message: 'Copy not recorded: the draft changed.' };
}

export async function markSent(emailId: string): Promise<Result> {
  const me = await guard();
  const sentAt = new Date();
  const rows = await db
    .update(emails)
    .set({ status: 'sent', sentAt, sentBy: me.email, season: seasonOf(sentAt) })
    .where(and(eq(emails.id, emailId), eq(emails.status, 'approved'), isNotNull(emails.copiedAt), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done(`Marked sent for ${seasonOf(sentAt)}.`) : { ok: false, message: 'Not marked: copy it first, or it changed.' };
}

export async function killDraft(emailId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .delete(emails)
    .where(and(eq(emails.id, emailId), inArray(emails.status, ['drafted', 'approved']), isNull(emails.copiedAt), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done('Draft deleted. The lead stays accepted.') : { ok: false, message: 'Not deleted: it changed or isn’t yours.' };
}

/** The company wrote back to this season's email. */
export async function markReplied(leadId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(emails)
    .set({ status: 'replied' })
    .where(and(eq(emails.leadId, leadId), eq(emails.status, 'sent'), eq(emails.season, currentSeason()), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done('Marked replied.') : { ok: false, message: 'Nothing to mark: no sent email this season, or the lead isn’t yours.' };
}

/** Hunt now and wait for it: for a lead whose automatic hunt never ran (or a server restart dropped it). Owner only. */
export async function findContact(leadId: string): Promise<Result> {
  const me = await guard();
  const [l] = await db.select({ owner: leads.ownerEmail }).from(leads).where(eq(leads.id, leadId));
  if (l?.owner !== me.email) return { ok: false, message: 'Only the owner can hunt this lead. Take it over first.' };
  const message = await hunt(leadId);
  revalidatePath('/', 'layout');
  return { ok: !/^(Not|Stopped|Discarded)/.test(message), message };
}

/** Draft this lead (one model call for the template choice and hook). The draft stage enforces every refusal. */
export async function writeDraft(leadId: string): Promise<Result> {
  const me = await guard();
  const r = await draft(leadId, me);
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
