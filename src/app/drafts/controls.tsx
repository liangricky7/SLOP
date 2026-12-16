'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import type { Result } from '../actions/companies';
import { approveDraft, killDraft, markCopied, markSent, rejectLead, saveContact, saveDraft } from '../actions/drafts';
import { attempt, danger, field, gold, label, primary, secondary } from '../ui';

function Status({ r }: { r: Result | null }) {
  return (
    <span role="status" className={`text-[13px] ${r?.ok === false ? 'font-semibold text-red-800' : 'text-muted'}`}>
      {r?.message}
    </span>
  );
}

/** Pressed and waiting on the server: the button says so instead of just greying out. */
function Busy({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <>
      {on && <span aria-hidden className="size-2 animate-pulse rounded-full bg-current" />}
      {children}
      {on && '…'}
    </>
  );
}

/** Put the shown lead in the URL, so it stays selected when an action moves it to another group. */
export function PinLead({ id }: { id: string }) {
  useEffect(() => {
    const u = new URL(location.href);
    if (u.searchParams.get('lead') === id) return;
    u.searchParams.set('lead', id);
    history.replaceState(null, '', u); // null, not history.state: Next's marker in it would skip the router sync
  }, [id]);
  return null;
}

/**
 * A button for one server action; says what happened next to it. `go`: open that page on success, for an action
 * that removes its own button (the result is visible there). `busy`: what to say while a slow action runs.
 */
export function Act({ run, label, className = secondary, go, busy }: { run: () => Promise<Result>; label: string; className?: string; go?: string; busy?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" disabled={pending} aria-busy={pending} onClick={() =>
          start(async () => {
            const res = await attempt(run());
            if (res.ok && go) router.push(go);
            else setR(res);
          })
        } className={className}>
        <Busy on={pending}>{label}</Busy>
      </button>
      <Status r={pending && busy ? { ok: true, message: busy } : r} />
    </span>
  );
}

/** Reject, then land on the list with an Undo banner (the lead leaves this view). */
export function RejectLead({ leadId, view }: { leadId: string; view: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <Status r={r} />
      <button
        type="button"
        disabled={pending}
        aria-busy={pending}
        className={danger}
        title="Drops the company for good. You can undo for 10 minutes."
        onClick={() =>
          start(async () => {
            const res = await attempt(rejectLead(leadId));
            if (res.ok) router.push(`/drafts?${new URLSearchParams({ ...(view && { view }), undo: leadId })}`);
            else setR(res);
          })
        }
      >
        <Busy on={pending}>Reject lead</Busy>
      </button>
    </span>
  );
}

type Known = { name: string | null; role: string | null; email: string | null; confidence: string | null; phone: string | null; formUrl: string | null; formKind: string | null };
export function ContactForm({ leadId, known }: { leadId: string; known: Known }) {
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  return (
    <form action={(fd) => start(async () => setR(await attempt(saveContact(leadId, fd))))} className="grid max-w-3xl grid-cols-2 items-end gap-3">
      <label className={label}>
        Email address
        <input name="email" type="email" defaultValue={known.email ?? ''} className={field} />
      </label>
      <label className={label}>
        How sure are you of it?
        <select name="confidence" defaultValue={known.confidence ?? 'guessed'} className={field}>
          <option value="found">Found it on their own site</option>
          <option value="guessed">Guessed (e.g. first.last@): may bounce</option>
          <option value="none">No usable email</option>
        </select>
      </label>
      <label className={label}>
        <span>
          Name <span className="font-normal text-muted">(optional)</span>
        </span>
        <input name="name" defaultValue={known.name ?? ''} className={field} />
      </label>
      <label className={label}>
        <span>
          Role <span className="font-normal text-muted">(optional)</span>
        </span>
        <input name="role" defaultValue={known.role ?? ''} className={field} />
      </label>
      <label className={label}>
        <span>
          Phone <span className="font-normal text-muted">(optional)</span>
        </span>
        <input name="phone" type="tel" defaultValue={known.phone ?? ''} className={field} />
      </label>
      <span />
      <label className={label}>
        <span>
          Web form link <span className="font-normal text-muted">(optional)</span>
        </span>
        <input name="formUrl" type="url" defaultValue={known.formUrl ?? ''} className={field} />
      </label>
      <label className={label}>
        What the form is for
        <select name="formKind" defaultValue={known.formKind ?? 'contact'} className={field}>
          <option value="contact">General contact form</option>
          <option value="donation">Donation or sponsorship requests</option>
        </select>
      </label>
      <span className="col-span-full flex items-center gap-3">
        <button disabled={pending} aria-busy={pending} className={primary}>
          <Busy on={pending}>Save contact</Busy>
        </button>
        <Status r={r} />
      </span>
    </form>
  );
}

type Draft = { id: string; subject: string; body: string; status: 'drafted' | 'approved'; copied: boolean };

// What to do now, per state. Each step's button is gold only when it's the step. `to` = their web form, when it goes there instead of Gmail.
const hint = (to: { label: string } | null) => ({
  drafted: 'Read it, fix anything by hand, then approve it. Copying unlocks once it’s approved.',
  approved: to ? `Copy it, open their ${to.label}, paste it in and submit it there.` : 'Copy it, paste it into a new Gmail message to the contact, and send it from there.',
  copied: `${to ? 'Submitted it in their form' : 'Sent it from Gmail'}? Mark it sent. Until then it stays under “Did you send these?” and can’t be edited.`,
  edited: 'You changed it. Save your edits; an approved draft goes back to needing approval.',
});

/** `closed`: the company sponsors, declined or was emailed this season; the server refuses Approve and Copy, so the buttons say so too. */
export function DraftEditor({ draft, to, closed, packet, signed }: { draft: Draft; to: { url: string; label: string } | null; closed: boolean; packet: boolean; signed: boolean }) {
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [pending, start] = useTransition();
  const [doing, setDoing] = useState('');
  const [r, setR] = useState<Result | null>(null);
  const dirty = subject !== draft.subject || body !== draft.body;
  const state = dirty ? 'edited' : draft.copied ? 'copied' : draft.status;
  const run = (name: string, fn: () => Promise<Result>) => {
    setDoing(name);
    start(async () => setR(await attempt(fn())));
  };
  const step = (name: string, now: boolean) => ({ 'aria-busy': pending && doing === name, className: now ? gold : secondary });

  return (
    <section aria-label="Draft" className="flex flex-col gap-3 rounded-lg border border-line bg-white p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-semibold">Email draft</h3>
        <span className="text-[14px] text-muted">{closed ? 'Closed for this season: delete this draft.' : hint(to)[state]}</span>
      </div>
      <label className={label}>
        Subject
        <input value={subject} readOnly={draft.copied} onChange={(e) => setSubject(e.target.value)} className={`${field} read-only:bg-paper`} />
      </label>
      <label className={label}>
        Body
        <textarea value={body} readOnly={draft.copied} onChange={(e) => setBody(e.target.value)} rows={14} className={`${field} h-auto resize-y py-2 leading-relaxed read-only:bg-paper`} />
      </label>
      <p className="-mt-1 text-[13px] text-muted">
        {signed ? (
          'Copy email adds your signature and the team logo under the body.'
        ) : (
          <>
            No signature yet. <a href="/settings?tab=signature" className="font-semibold text-tiger hover:underline">Add yours in Settings</a> and Copy email puts it under every email.
          </>
        )}
      </p>
      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 rounded-b-lg border-t border-line bg-white/95 px-4 py-3 backdrop-blur-sm">
        {dirty && (
          <button disabled={pending} {...step('save', true)} onClick={() => run('save', () => saveDraft(draft.id, subject, body))}>
            <Busy on={pending && doing === 'save'}>Save edits</Busy>
          </button>
        )}
        <button disabled={pending || closed || draft.status !== 'drafted'} {...step('approve', !closed && state === 'drafted')} onClick={() => run('approve', () => approveDraft(draft.id, subject, body))}>
          <Busy on={pending && doing === 'approve'}>Approve draft</Busy>
        </button>
        <button
          disabled={pending || closed || draft.status !== 'approved' || dirty}
          {...step('copy', !closed && state === 'approved')}
          onClick={() =>
            run('copy', async () => {
              // Record the copy first: an unrecorded copy is invisible to Take over. Copy the text the
              // server says was approved, not this tab's, which may be stale.
              const res = await markCopied(draft.id);
              if (!res.ok || !res.text) return res;
              try {
                // Both kinds: Gmail pastes the formatted one (signature and logo), a web form takes the plain text.
                // A browser without rich copy still gets the text and signature, without the logo.
                const rich = 'ClipboardItem' in window && res.html;
                if (rich) await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([res.html!], { type: 'text/html' }), 'text/plain': new Blob([res.text], { type: 'text/plain' }) })]).catch(() => navigator.clipboard.writeText(res.text!));
                else await navigator.clipboard.writeText(res.text);
                return res;
              } catch {
                return { ok: false, message: 'Copy recorded, but the browser blocked the clipboard. Select the text above and copy it by hand.' };
              }
            })
          }
        >
          <Busy on={pending && doing === 'copy'}>Copy email</Busy>
        </button>
        {packet && draft.status === 'approved' && (
          <a href="/packet" download className={secondary} title="The team's sponsorship packet (PDF). Attach it to the email before sending.">
            Download packet
          </a>
        )}
        {to && draft.status === 'approved' && (
          <a href={to.url} target="_blank" rel="noreferrer" className={secondary}>
            Open their {to.label}
          </a>
        )}
        <button disabled={pending || !draft.copied || dirty} {...step('sent', state === 'copied')} onClick={() => run('sent', () => markSent(draft.id))}>
          <Busy on={pending && doing === 'sent'}>Mark sent</Busy>
        </button>
        <Status r={r} />
        <button disabled={pending || draft.copied} onClick={() => run('kill', () => killDraft(draft.id))} className={`${danger} ml-auto`} title="Deletes this draft. The lead stays yours.">
          <Busy on={pending && doing === 'kill'}>Delete draft</Busy>
        </button>
      </div>
    </section>
  );
}
