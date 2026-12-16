'use server';

import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { db } from '@/db';
import { CONFIDENCE, emails, FORM_KIND, leads, sponsorships } from '@/db/schema';
import { currentSeason, seasonOf } from '@/db/season';
import { guard, UNDO_WINDOW } from '../guard';
import { draft } from '@/pipeline/draft';
import { logoDataUrl, readProfile } from '../profile';
import { emailHtml, signatureText } from '../signature';
import { escalate, hunt } from '@/pipeline/hunt';
import { huntLater } from '../hunt-later';
import type { Result } from './companies';

// Every write here is conditional on the state the member saw. Zero rows = someone got there first: say so, never overwrite.

const done = (message: string): Result => {
  revalidatePath('/', 'layout');
  return { ok: true, message };
};

/** Leads with a copied-but-unmarked draft: it may already be in the company's inbox (one voice). */
const copiedUnresolved = () => db.select({ id: emails.leadId }).from(emails).where(and(eq(emails.status, 'approved'), isNotNull(emails.copiedAt)));

/** Make the lead yours. Conditional on the owner you saw, so two members can't both take it. */
export async function takeOver(leadId: string, seenOwner: string | null): Promise<Result> {
  const me = await guard();
  const rows = await db.transaction(async (tx) => {
    // Lock the lead first (markCopied does too), so a copy can't land between the checks and the delete below.
    await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, leadId)).for('update');
    const taken = await tx
      .update(leads)
      .set({ ownerEmail: me.email })
      .where(
        and(
          eq(leads.id, leadId),
          eq(leads.status, 'accepted'),
          seenOwner ? eq(leads.ownerEmail, seenOwner) : isNull(leads.ownerEmail),
          notInArray(leads.id, copiedUnresolved()),
        ),
      )
      .returning({ hunted: leads.huntedAt });
    // The previous owner's uncopied draft is signed by them and was approved by them: it goes, so yours passes gate 2 yourself.
    if (!taken.length) return [];
    const dropped = await tx.delete(emails).where(and(eq(emails.leadId, leadId), inArray(emails.status, ['drafted', 'approved']), isNull(emails.copiedAt))).returning({ id: emails.id });
    return taken.map((t) => ({ ...t, dropped: dropped.length }));
  });
  if (!rows.length) {
    const [copied] = await db.select({ id: emails.id }).from(emails).where(and(eq(emails.leadId, leadId), eq(emails.status, 'approved'), isNotNull(emails.copiedAt)));
    if (copied) return { ok: false, message: `${seenOwner ?? 'Someone'} copied a draft and hasn't marked it sent. Ask them to resolve it first.` };
    const [now] = await db.select({ owner: leads.ownerEmail, status: leads.status }).from(leads).where(eq(leads.id, leadId));
    return { ok: false, message: now?.status !== 'accepted' ? 'This lead is no longer accepted.' : `Already taken by ${now.owner ?? 'nobody'}. Refresh to see it.` };
  }
  if (!rows[0].hunted) huntLater(leadId); // how imported leads, which skip Curate, get hunted
  return done(`${seenOwner ? `Took over from ${seenOwner}.${rows[0].dropped ? ' Their unsent draft was deleted.' : ''} It's yours now.` : "It's yours now."}${rows[0].hunted ? '' : ' Looking for a contact on their site.'}`);
}

/** Send an accepted lead to the graveyard. Only its owner, or anyone while it's unowned. */
export async function rejectLead(leadId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(leads)
    .set({ status: 'rejected', rejectedAt: sql`now()`, rejectedBy: me.email }) // the DB clock, same as UNDO_WINDOW
    .where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), or(isNull(leads.ownerEmail), eq(leads.ownerEmail, me.email)), notInArray(leads.id, copiedUnresolved())))
    .returning({ id: leads.id });
  return rows.length
    ? done('Rejected. It won’t come back after this.')
    : { ok: false, message: 'Not rejected: someone else owns it, it was already decided, or a copied draft is waiting to be marked sent.' };
}

/** The immediate undo, and the only way back from a rejection: yours, within the window. */
export async function undoReject(leadId: string): Promise<Result> {
  const me = await guard();
  const rows = await db
    .update(leads)
    .set({ status: 'accepted' }) // rejectedAt/By stay: they keep Undo accept from sending it to Search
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
  if (confidence !== 'none' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email ?? '')) return { ok: false, message: 'Enter an email address, or pick "No usable email".' };
  const phone = text('phone');
  if (phone && !(/^[\d\s().+-]+$/.test(phone) && phone.replace(/\D/g, '').length >= 7)) return { ok: false, message: 'Enter the phone number with digits only, or leave it blank.' };
  const formUrl = text('formUrl');
  if (formUrl && !/^https?:\/\/\S+$/i.test(formUrl)) return { ok: false, message: 'The form link must start with http:// or https://.' };
  const formKind = formUrl ? (text('formKind') ?? 'contact') : null;
  if (formKind && !(FORM_KIND as readonly string[]).includes(formKind)) return { ok: false, message: 'Pick what kind of form it is.' };
  const rows = await db
    .update(leads)
    .set({
      contactName: text('name'),
      contactRole: text('role'),
      contactEmail: confidence === 'none' ? null : email,
      contactConfidence: confidence as (typeof CONFIDENCE)[number],
      contactPhone: phone,
      contactFormUrl: formUrl,
      contactFormKind: formKind as (typeof FORM_KIND)[number] | null,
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

/** Not closed this season: no sponsor or declined row, no email sent. A draft written before such a decision must not go out. */
const openThisSeason = () => {
  const season = currentSeason();
  return and(
    notInArray(emails.leadId, db.select({ id: sponsorships.leadId }).from(sponsorships).where(and(eq(sponsorships.season, season), inArray(sponsorships.status, ['sponsor', 'declined'])))),
    notInArray(emails.leadId, db.select({ id: emails.leadId }).from(emails).where(and(eq(emails.season, season), inArray(emails.status, ['sent', 'replied'])))),
  );
};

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
  if (!subject.trim() || !body.trim()) return { ok: false, message: 'Not approved: the subject and body can’t be empty.' };
  const rows = await db
    .update(emails)
    .set({ subject, body, status: 'approved', approvedAt: new Date(), approvedBy: me.email })
    .where(and(eq(emails.id, emailId), eq(emails.status, 'drafted'), mine(me.email), openThisSeason()))
    .returning({ id: emails.id });
  return rows.length ? done('Approved. Copy email is unlocked.') : { ok: false, message: 'Not approved: the draft changed, isn’t yours, or the company is closed for this season (sponsor, declined or already emailed).' };
}

/** Records the copy and returns the approved text, so a stale tab can't copy words nobody approved. */
export async function markCopied(emailId: string): Promise<Result & { text?: string; html?: string }> {
  const me = await guard();
  const rows = await db.transaction(async (tx) => {
    // Same lead-row lock as takeOver: one of the two waits for the other, then sees its result.
    await tx.select({ id: leads.id }).from(leads).where(inArray(leads.id, tx.select({ id: emails.leadId }).from(emails).where(eq(emails.id, emailId)))).for('update');
    return tx
      .update(emails)
      .set({ copiedAt: sql`coalesce(${emails.copiedAt}, now())` }) // first copy is the metric; never moved
      .where(and(eq(emails.id, emailId), eq(emails.status, 'approved'), mine(me.email), openThisSeason()))
      .returning({ subject: emails.subject, body: emails.body });
  });
  if (!rows.length) return { ok: false, message: 'Not copied: the draft changed, or the company is closed for this season (sponsor, declined or already emailed).' };
  // The member's signature goes after the body: as plain text for forms, and with the logo for Gmail.
  const sig = await readProfile(me.email);
  const { subject, body } = rows[0];
  const text = `Subject: ${subject}\n\n${body}${sig ? `\n\n${signatureText(sig)}` : ''}`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px">Subject: ${subject!.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</div><br>${emailHtml(body!, sig, await logoDataUrl())}`;
  return {
    ...done(sig ? 'Copied with your signature. Paste it where it goes (Gmail or their form), send it there, then mark it sent.' : 'Copied, without a signature: add your details in Settings → My signature. Paste it where it goes, send it, then mark it sent.'),
    text,
    html,
  };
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

/** The company wrote back to the latest sent email, whatever its season (a reply can land after Aug 1). */
export async function markReplied(leadId: string): Promise<Result> {
  const me = await guard();
  const latest = db.select({ id: emails.id }).from(emails).where(and(eq(emails.leadId, leadId), eq(emails.status, 'sent'))).orderBy(desc(emails.season), desc(emails.sentAt)).limit(1);
  const rows = await db
    .update(emails)
    .set({ status: 'replied' })
    .where(and(inArray(emails.id, latest), mine(me.email)))
    .returning({ id: emails.id });
  return rows.length ? done('Marked replied.') : { ok: false, message: 'Nothing to mark: no sent email, or the lead isn’t yours.' };
}

/** Stage errors (bad key, model refusal, missing team.md) say what went wrong instead of "server didn't answer". */
const said = (e: unknown): Result => ({ ok: false, message: `Failed: ${e instanceof Error ? e.message : String(e)}` });

/**
 * Hunt now and wait for it: for a lead whose automatic hunt never ran (or a server restart dropped it).
 * `inBrowser`: rung 4 for a Dead End, their site rendered in a real browser (counted in escalations). Owner only.
 */
export async function findContact(leadId: string, inBrowser = false): Promise<Result> {
  const me = await guard();
  const [l] = await db.select({ owner: leads.ownerEmail }).from(leads).where(eq(leads.id, leadId));
  if (l?.owner !== me.email) return { ok: false, message: 'Only the owner can hunt this lead. Take it over first.' };
  const r = await (inBrowser ? escalate : hunt)(leadId).catch(said);
  revalidatePath('/', 'layout');
  return r;
}

/** Draft this lead (one model call for the template choice and hook). The draft stage enforces every refusal. */
export async function writeDraft(leadId: string): Promise<Result> {
  const me = await guard();
  const r = await draft(leadId, me).catch(said);
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
