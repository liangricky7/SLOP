'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { Result } from '../actions/companies';
import { approveDraft, killDraft, markCopied, markSent, rejectLead, saveContact, saveDraft } from '../actions/drafts';

export const btn = 'inline-flex h-[34px] items-center rounded-md px-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500';
export const primary = `${btn} border border-tiger bg-tiger text-white hover:brightness-95`;
export const secondary = `${btn} border border-zinc-300 bg-white text-zinc-900 hover:bg-zinc-50`;
export const danger = `${btn} border border-zinc-300 bg-white text-red-800 hover:bg-red-50`;

function Status({ r }: { r: Result | null }) {
  return (
    <span role="status" className={`text-xs ${r?.ok === false ? 'font-semibold text-red-800' : 'text-zinc-600'}`}>
      {r?.message}
    </span>
  );
}

/** One button, one server action; says what happened next to it. */
export function Act({ run, label, className = secondary }: { run: () => Promise<Result>; label: string; className?: string }) {
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" disabled={pending} onClick={() => start(async () => setR(await run()))} className={className}>
        {label}
      </button>
      <Status r={r} />
    </span>
  );
}

/** Reject, then land on the list with an Undo banner (the lead leaves this view). */
export function RejectLead({ leadId, view }: { leadId: string; view: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  return (
    <span className="ml-auto inline-flex items-center gap-2">
      <Status r={r} />
      <button
        type="button"
        disabled={pending}
        className={danger}
        onClick={() =>
          start(async () => {
            const res = await rejectLead(leadId);
            if (res.ok) router.push(`/drafts?${new URLSearchParams({ ...(view && { view }), undo: leadId })}`);
            else setR(res);
          })
        }
      >
        Reject lead
      </button>
    </span>
  );
}

export function ContactForm({ leadId }: { leadId: string }) {
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  const field = 'h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-sm';
  return (
    <form action={(fd) => start(async () => setR(await saveContact(leadId, fd)))} className="grid grid-cols-2 items-end gap-2.5 lg:grid-cols-4">
      <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
        Name
        <input name="name" placeholder="Optional" className={field} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
        Role
        <input name="role" placeholder="Optional" className={field} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
        Email
        <input name="email" type="email" className={field} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
        How sure?
        <select name="confidence" defaultValue="found" className={field}>
          <option value="found">Found on their site</option>
          <option value="guessed">Guessed</option>
          <option value="none">No usable contact</option>
        </select>
      </label>
      <span className="col-span-full flex items-center gap-3">
        <button disabled={pending} className={primary}>
          Save contact
        </button>
        <Status r={r} />
      </span>
    </form>
  );
}

type Draft = { id: string; subject: string; body: string; status: 'drafted' | 'approved'; copied: boolean };

const PILL = {
  drafted: ['Drafted · needs approval', 'bg-zinc-100 text-zinc-700', 'Approve it to unlock Copy email.'],
  approved: ['Approved', 'bg-tiger-tint text-[#2e1254]', 'Copy it, paste into Gmail, send from there.'],
  copied: ['Copied · not marked sent', 'bg-amber-100 text-zinc-900', 'Sent it? Mark sent. Otherwise it stays in Unresolved.'],
  edited: ['Edited · save to keep', 'bg-zinc-100 text-zinc-700', 'Saving an edit sends it back for approval.'],
} as const;

export function DraftEditor({ draft }: { draft: Draft }) {
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [pending, start] = useTransition();
  const [r, setR] = useState<Result | null>(null);
  const dirty = subject !== draft.subject || body !== draft.body;
  const run = (fn: () => Promise<Result>) => start(async () => setR(await fn()));
  const pill = PILL[dirty ? 'edited' : draft.copied ? 'copied' : draft.status];
  const field = 'w-full rounded-md border border-zinc-300 bg-white px-2.5 py-2 text-sm';

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-xs font-semibold text-zinc-700">Draft</span>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${pill[1]}`}>{pill[0]}</span>
        <span className="text-xs text-zinc-600">{pill[2]}</span>
      </div>
      <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
        Subject
        <input value={subject} onChange={(e) => setSubject(e.target.value)} className={field} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
        Body
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={12} className={`${field} resize-y leading-relaxed`} />
      </label>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {dirty && (
          <button disabled={pending} onClick={() => run(() => saveDraft(draft.id, subject, body))} className={secondary}>
            Save edits
          </button>
        )}
        <button disabled={pending || draft.status !== 'drafted'} onClick={() => run(() => approveDraft(draft.id, subject, body))} className={primary}>
          Approve draft
        </button>
        <button
          disabled={pending || draft.status !== 'approved' || dirty}
          onClick={() =>
            run(async () => {
              await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
              return markCopied(draft.id);
            })
          }
          className={`${btn} border border-[#e0b800] bg-gold text-zinc-900 hover:brightness-95`}
        >
          Copy email
        </button>
        <button disabled={pending || !draft.copied || dirty} onClick={() => run(() => markSent(draft.id))} className={secondary}>
          Mark sent
        </button>
        <Status r={r} />
        <button disabled={pending} onClick={() => run(() => killDraft(draft.id))} className={`${danger} ml-auto`}>
          Kill draft
        </button>
      </div>
    </div>
  );
}
