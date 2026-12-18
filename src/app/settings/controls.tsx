'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { importWorkbook, reviewWorkbook, savePacket, saveContext, saveSignature, saveTemplate, dropMyCopy } from '../actions/settings';
import type { WorkbookReview } from '../actions/settings';
import { attempt, field, gold, label as labelClass, primary, secondary } from '../ui';
import { EMAIL, SLOT_WORDS, SLOTS, tidy, type Scope, type SlotWord, type TemplateFields } from './files';
import { LOGO, PROFILE_FIELDS, signatureHtml, type Profile } from '../signature';

type Msg = { ok: boolean; message: string } | null;

/** Drag-and-drop target. Shows a tinted dashed outline while a file is over it. */
function Drop({ onFile, children, className = '' }: { onFile: (f: File) => void; children: React.ReactNode; className?: string }) {
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f) onFile(f);
      }}
      className={`${className} ${over ? 'border-tiger bg-tiger-tint' : ''}`}
    >
      {children}
    </div>
  );
}

/** A file picker that looks like the app's buttons, not the browser's "Choose File / No file chosen". */
function FilePick({ accept, onFile, label, disabled }: { accept: string; onFile: (f: File) => void; label: string; disabled?: boolean }) {
  return (
    <label className={`${secondary} cursor-pointer focus-within:outline-2 focus-within:outline-tiger ${disabled ? 'pointer-events-none opacity-60' : ''}`}>
      {label}
      <input
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = ''; // picking the same file again still fires
          if (f) onFile(f);
        }}
        className="sr-only"
      />
    </label>
  );
}

/** Save, discard and the result, under an editor. Sticks to the bottom so it's reachable from anywhere in a long form. */
function SaveBar({ label, dirty, busy, onDiscard, msg, scope = 'mine' }: { label: string; dirty: boolean; busy: boolean; onDiscard?: () => void; msg: Msg; scope?: Scope }) {
  // A team-default save changes every member's emails: it takes a deliberate tick, every time.
  const [sure, setSure] = useState(false);
  useEffect(() => setSure(false), [msg]); // every save answers with a new msg: the next one needs a fresh tick
  const team = scope === 'team';
  return (
    <div className={`sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 border-t px-1 py-3 ${team ? 'border-[#d9b200] bg-white' : 'border-line bg-paper'}`}>
      {team && (
        <label className="flex items-center gap-2 text-[13px] font-semibold">
          <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="size-4 accent-tiger" />
          I mean to change this for everyone
        </label>
      )}
      <button type="submit" disabled={!dirty || busy || (team && !sure)} aria-busy={busy} className={`${team ? gold : primary} shrink-0`}>
        {busy ? 'Saving…' : team ? 'Save for everyone' : label}
      </button>
      {onDiscard && (
        <button type="button" onClick={onDiscard} className={`${secondary} shrink-0`}>
          Discard changes
        </button>
      )}
      <p role="status" className={`min-w-0 text-[13px] ${msg && !msg.ok ? 'font-semibold text-red-800' : 'text-muted'}`}>
        {msg?.message ?? (dirty ? 'You have unsaved changes.' : '')}
      </p>
    </div>
  );
}

/** Edit one of the prose files (About the team, Writing style, Returning-company lines). Dropping a text file loads it; nothing is saved until Save. */
export function ContextEditor({ file, name, hint, initial, isNew, scope }: { file: string; name: string; hint: string; initial: string; isNew: boolean; scope: Scope }) {
  const router = useRouter();
  const [text, setText] = useState(initial);
  const [stored, setStored] = useState(initial);
  if (initial !== stored) {
    // The stored text changed under us (a save, or dropping your copy): show it, keep the message.
    setStored(initial);
    setText(initial);
  }
  const [msg, setMsg] = useState<Msg>(isNew ? { ok: true, message: 'This is empty. Write it here, then Save.' } : null);
  const [busy, setBusy] = useState(false);
  const dirty = isNew || text !== initial;
  const load = async (f: File) => {
    setText(await f.text());
    setMsg({ ok: true, message: `Loaded ${f.name}. Check it, then Save.` });
  };

  async function save() {
    setBusy(true);
    const r = await attempt(saveContext(file, text, scope));
    setBusy(false);
    setMsg(r);
    if (r.ok) router.refresh();
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold">{name}</h2>
          <p className="text-[13px] text-muted">{hint}</p>
        </div>
        <FilePick accept=".md,.txt,text/markdown,text/plain" onFile={load} label="Load from a file" />
      </div>
      <Drop onFile={load} className="rounded-md border border-transparent">
        <label htmlFor="ctx-text" className="sr-only">{name}</label>
        <textarea id="ctx-text" value={text} onChange={(e) => setText(e.target.value)} spellCheck className="block h-[62vh] w-full resize-y rounded-md border border-line bg-white px-4 py-3 text-[14px] leading-relaxed hover:border-zinc-400" />
      </Drop>
      <p className="-mt-1 text-[12px] text-muted">Tip: drop a text file onto the box to load it.</p>
      <SaveBar label="Save my copy" scope={scope} dirty={dirty} busy={busy} msg={msg} onDiscard={text !== initial ? () => { setText(initial); setMsg(null); } : undefined} />
    </form>
  );
}

/** Send one dropped or picked file to a server action, then show its result. */
function useUpload(action: (form: FormData) => Promise<{ ok: boolean; message: string }>) {
  const router = useRouter();
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  async function go(f: File) {
    if (busy) return; // a second drop while one is running would run it twice
    setBusy(true);
    setMsg(null);
    const form = new FormData();
    form.set('file', f);
    setMsg(await attempt(action(form)));
    setBusy(false);
    router.refresh();
  }
  return { msg, busy, go };
}

/** An upload's result: a heading and the server's message. */
function UploadResult({ msg, ok, failed }: { msg: Msg; ok: string; failed: string }) {
  if (!msg) return null;
  return (
    <div role="status" className={`rounded-md border p-4 text-[13px] ${msg.ok ? 'border-line bg-white' : 'border-red-200 bg-red-50 text-red-800'}`}>
      <p className="pb-1 font-semibold">{msg.ok ? ok : failed}</p>
      <pre className="whitespace-pre-wrap font-sans">{msg.message.replace(/^Not (imported|saved): /, '')}</pre>
    </div>
  );
}

/** `same`: another sheet name this one is the same person as ('' = none); their companies take that name's email. */
type Pick = { email: string; drop: boolean; same: string };

/**
 * Import the team spreadsheet in two steps: drop it and SLOP counts what it would do (nothing written), then the member
 * picks the season, matches each owner name in the sheet to an email (or leaves it unowned), and presses Import.
 * Re-runnable: companies already stored aren't added twice.
 */
export function WorkbookDrop() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [review, setReview] = useState<WorkbookReview | null>(null);
  const [season, setSeason] = useState('');
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  async function read(f: File, ownerColumn?: string) {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const form = new FormData();
    form.set('file', f);
    if (ownerColumn !== undefined) form.set('ownerColumn', ownerColumn);
    const r = await attempt(reviewWorkbook(form));
    setBusy(false);
    if (!('review' in r)) return setMsg(r);
    setFile(f);
    setReview(r.review);
    if (ownerColumn === undefined) setSeason(r.review.seasonGuess ?? '');
    // A new file starts over; a new owner column keeps the picks for names it still has, and drops a merge into a name it lost.
    const kept = ownerColumn === undefined ? {} : picks;
    setPicks(Object.fromEntries(Object.keys(r.review.ownerNames).map((n) => {
      const p = kept[n] ?? { email: r.review.suggest[n], drop: false, same: '' };
      return [n, p.same in r.review.ownerNames ? p : { ...p, same: '' }];
    })));
  }

  async function confirm() {
    if (!file || !review || busy) return;
    setBusy(true);
    const form = new FormData();
    form.set('file', file);
    form.set('season', season);
    form.set('ownerColumn', review.ownerColumn ?? '');
    form.set('owners', JSON.stringify(Object.fromEntries(Object.keys(picks).map((n) => { const p = own(n); return [n, p.drop ? null : p.email.trim()]; }))));
    const r = await attempt(importWorkbook(form));
    setBusy(false);
    setMsg(r);
    if (r.ok) {
      setReview(null);
      setFile(null);
      router.refresh();
    }
  }

  /** The pick that decides a name's email: its own, or the one of the name it's the same person as. */
  const own = (n: string) => (picks[n].same && picks[picks[n].same] ? picks[picks[n].same] : picks[n]);
  const badEmail = (p: Pick) => !p.same && !p.drop && !EMAIL.test(p.email.trim());
  const blocked = !season || Object.values(picks).some(badEmail);
  const mergedInto = (n: string) => Object.keys(picks).filter((m) => picks[m].same === n);

  return (
    <div className="flex max-w-5xl flex-col gap-4">
      {!review ? (
        <Drop onFile={read} className="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
          <p className="text-lg font-semibold">{busy ? 'Reading…' : 'Drop the sponsorship spreadsheet here'}</p>
          <p className="text-[13px] text-muted">The Excel file named like “26-27 Sponsorships.xlsx”, or its “Potentail Sponsors” tab saved as a CSV. Nothing is imported until you check it and press Import.</p>
          <FilePick accept=".xlsx,.csv,text/csv" onFile={read} label="Or choose the file" disabled={busy} />
        </Drop>
      ) : (
        <form
          className="flex flex-col gap-5 rounded-lg border border-line bg-white p-5"
          onSubmit={(e) => {
            e.preventDefault();
            confirm();
          }}
        >
          <div>
            <p className="text-[13px] font-semibold text-muted">Check before importing</p>
            <h2 className="text-lg font-bold">{file?.name}</h2>
            <p className="text-[13px] text-muted">{review.rowsRead} rows read. Nothing has been imported yet.</p>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <label className={labelClass}>
              Which season is this spreadsheet for?
              <select value={season} onChange={(e) => setSeason(e.target.value)} required className={field}>
                <option value="">Pick a season</option>
                {review.seasons.map((s) => (
                  <option key={s} value={s}>
                    {s}
                    {s === review.seasonGuess ? ' (from the file name)' : ''}
                  </option>
                ))}
              </select>
              <span className="font-normal text-muted">Every email sent, sponsor and decline in the sheet is recorded under this season.</span>
            </label>
            <label className={labelClass}>
              Which column names the member working each company?
              <select value={review.ownerColumn ?? ''} disabled={busy} onChange={(e) => file && read(file, e.target.value)} className={field}>
                <option value="">None: import every company unowned</option>
                {review.headers.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </select>
              <span className="font-normal text-muted">{busy ? 'Reading…' : 'Unowned companies show Claim lead in Leads.'}</span>
            </label>
          </div>

          {Object.keys(picks).length > 0 && (
            <table className="w-full text-[13px]">
              <caption className="pb-2 text-left">
                <span className="font-semibold">Owners</span>
                <span className="text-muted"> · Match each name in the sheet to the Gmail address they sign in to SLOP with. Someone who hasn’t joined SLOP yet keeps their companies and owns them once they sign in.</span>
              </caption>
              <thead className="text-left text-muted">
                <tr className="border-b border-line">
                  <th className="py-1.5 pr-3 font-semibold">Name in the sheet</th>
                  <th className="py-1.5 pr-3 text-right font-semibold">Companies</th>
                  <th className="py-1.5 pr-3 font-semibold">Email</th>
                  <th className="py-1.5 pr-3 font-semibold">Same person as</th>
                  <th className="py-1.5 font-semibold">Leave unowned</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(picks).map(([n, p]) => {
                  const set = (x: Partial<Pick>) => setPicks({ ...picks, [n]: { ...p, ...x } });
                  const e = p.email.trim().toLowerCase();
                  const merged = mergedInto(n);
                  // Only an unmerged name is offered as a target, and a name others point at can't point elsewhere: no chains.
                  const targets = Object.keys(picks).filter((m) => m !== n && !picks[m].same);
                  const note = p.same
                    ? `Same person: these companies go with ${p.same}’s (${own(n).drop ? 'left unowned' : own(n).email.trim() || 'no email yet'}).`
                    : merged.length
                      ? `Also gets the companies under ${merged.join(', ')}. ${p.drop ? 'Unowned: anyone can claim them.' : badEmail(p) ? 'Enter an email, or leave them unowned.' : ''}`
                      : p.drop ? 'Unowned: anyone can claim them.' : badEmail(p) ? 'Enter an email, or leave them unowned.' : review.members.includes(e) ? 'SLOP member.' : 'Hasn’t joined SLOP yet: kept for when they do.';
                  return (
                    <tr key={n} className="border-b border-line align-top">
                      <td className="py-2 pr-3 font-semibold">{n}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{review.ownerNames[n]}</td>
                      <td className="py-2 pr-3">
                        <input type="email" aria-label={`Email for ${n}`} value={p.same ? own(n).email : p.email} disabled={p.drop || !!p.same} onChange={(ev) => set({ email: ev.target.value })} placeholder="name@gmail.com" aria-invalid={badEmail(p)} className={`${field} h-8 disabled:opacity-50`} />
                        <p className={`pt-1 text-[12px] ${badEmail(p) ? 'font-semibold text-red-800' : 'text-muted'}`}>{note}</p>
                      </td>
                      <td className="py-2 pr-3">
                        <select aria-label={`${n} is the same person as`} value={p.same} disabled={merged.length > 0} onChange={(ev) => set({ same: ev.target.value })} className={`${field} h-8 disabled:opacity-50`}>
                          <option value="">Nobody else</option>
                          {targets.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2">
                        <label className={`flex items-center gap-1.5 pt-1.5 ${p.same ? 'opacity-50' : ''}`}>
                          <input type="checkbox" checked={p.drop} disabled={!!p.same} onChange={(ev) => set({ drop: ev.target.checked })} />
                          Typo, or not joining
                        </label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <ul className="flex flex-col gap-0.5 text-[13px] tabular-nums">
            <li><strong>{review.leads}</strong> new companies{review.alreadyStored ? <>, <strong>{review.alreadyStored}</strong> already in SLOP (their sheet history is added)</> : null}
              {review.repeats ? <>, <strong>{review.repeats}</strong> rows repeat a company named higher up (merged into it)</> : null}</li>
            <li><strong>{review.sent}</strong> sent emails recorded{review.sentNoDate ? ` (${review.sentNoDate} without a date)` : ''} · <strong>{review.sponsor}</strong> sponsors · <strong>{review.declined}</strong> declined</li>
            {review.conflicts.length > 0 && (
              <li>
                <details open>
                  <summary className="cursor-pointer font-semibold text-red-800">{review.conflicts.length} companies are listed twice with different statuses. The first row is kept; check them.</summary>
                  <ul className="pl-4 pt-1 text-muted">{review.conflicts.map((c) => <li key={c}>{c}</li>)}</ul>
                </details>
              </li>
            )}
            {review.skipped.length > 0 && (
              <li>
                <details>
                  <summary className="cursor-pointer"><strong>{review.skipped.length}</strong> rows skipped</summary>
                  <ul className="pl-4 pt-1 text-muted">{review.skipped.map((s) => <li key={s}>{s}</li>)}</ul>
                </details>
              </li>
            )}
          </ul>

          <div className="flex items-center gap-3 border-t border-line pt-4">
            <button type="submit" disabled={blocked || busy} aria-busy={busy} className={primary}>
              {busy ? 'Importing…' : `Import ${review.leads + review.alreadyStored} companies into ${season || '…'}`}
            </button>
            <button type="button" disabled={busy} onClick={() => { setReview(null); setFile(null); setMsg(null); }} className={secondary}>Cancel</button>
            {blocked && <p className="text-[13px] text-muted">{!season ? 'Pick a season first.' : 'Give every owner an email, or leave them unowned.'}</p>}
          </div>
        </form>
      )}
      <UploadResult msg={msg} ok="Imported" failed="Not imported" />
      <ul className="flex list-disc flex-col gap-1 pl-5 text-[13px] text-muted">
        <li>SLOP copies in every company from the spreadsheet’s “Potentail Sponsors” tab, with who was emailed and who sponsors. A date with no year (“28-Jul”) is placed in the season you pick.</li>
        <li>Your spreadsheet is never changed.</li>
        <li>You pick the season. SLOP suggests one from the file name: “26-27” means 2026-27.</li>
        <li>Importing again is safe: companies SLOP already has aren’t added twice, and a company someone already owns keeps its owner.</li>
      </ul>
    </div>
  );
}

/** The sponsorship packet: what's there now, a download, and a drop zone to replace it. */
export function PacketDrop({ name, current }: { name: string; current: { size: string; updated: string } | null }) {
  const { msg, busy, go } = useUpload(savePacket);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-white p-4">
        {current ? (
          <>
            <div>
              <p className="font-semibold">{name}</p>
              <p className="text-[13px] text-muted">{current.size} · added {current.updated}</p>
            </div>
            <a href="/packet" download className={secondary}>Download</a>
          </>
        ) : (
          <p className="text-muted">No packet yet. Add one below so members can attach it to their emails.</p>
        )}
      </div>
      <Drop onFile={go} className="flex flex-col items-center gap-3 rounded-lg border-2 border-dashed border-zinc-300 bg-white px-6 py-10 text-center">
        <p className="text-lg font-semibold">{busy ? 'Uploading…' : current ? 'Drop a new version of the packet here' : 'Drop the sponsorship packet here'}</p>
        <p className="text-[13px] text-muted">A PDF. It replaces the one above for everyone.</p>
        <FilePick accept="application/pdf,.pdf" onFile={go} label="Or choose the file" disabled={busy} />
      </Drop>
      <UploadResult msg={msg} ok="Saved" failed="Not saved" />
      <p className="text-[13px] text-muted">
        Once an email draft is approved, its owner gets a <strong className="font-semibold text-ink">Download packet</strong> button beside Copy email. Attach the file in Gmail before sending.
      </p>
    </div>
  );
}


/** A text box with buttons that drop a [Fill-in] where the cursor is. */
function FillIn({ id, label, hint, value, onChange, fills, rows }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void; fills: readonly SlotWord[]; rows?: number }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  function insert(w: SlotWord) {
    const el = ref.current!;
    const [a, b] = [el.selectionStart ?? value.length, el.selectionEnd ?? value.length];
    const word = `[${w}]`;
    flushSync(() => onChange(value.slice(0, a) + word + value.slice(b))); // the box holds the new text before the cursor moves
    el.focus();
    el.setSelectionRange(a + word.length, a + word.length);
  }
  const box = 'w-full rounded-md border border-line bg-white px-2.5 text-sm text-ink hover:border-zinc-400';
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] font-semibold">{label}</label>
      <p id={`${id}-hint`} className="text-[12px] text-muted">{hint}</p>
      {rows ? (
        <textarea id={id} ref={ref} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} className={`${box} resize-y py-2 leading-relaxed`} />
      ) : (
        <input id={id} ref={ref} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} className={`${field}`} />
      )}
      {fills.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-muted">Insert:</span>
          {fills.map((w) => (
            <button key={w} type="button" onClick={() => insert(w)} title={SLOTS.find(([, x]) => x === w)![2]} aria-label={`Add [${w}]`} className="rounded-full border border-line bg-white px-2 py-0.5 font-semibold text-tiger hover:border-tiger hover:bg-tiger-tint">
              [{w}]
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** An email template as a form. The file format never shows; the server writes it. */
export function TemplateForm({ file, initial, isNew, scope }: { file: string; initial: TemplateFields; isNew: boolean; scope: Scope }) {
  const router = useRouter();
  const [f, setF] = useState(initial);
  const [stored, setStored] = useState(JSON.stringify(initial));
  if (JSON.stringify(initial) !== stored) {
    setStored(JSON.stringify(initial));
    setF(initial);
  }
  const [msg, setMsg] = useState<Msg>(isNew ? { ok: true, message: 'A new template. Fill in every box, then Save.' } : null);
  const [busy, setBusy] = useState(false);
  const dirty = isNew || JSON.stringify(f) !== JSON.stringify(initial);
  const version = (v: 'knows' | 'fresh') => (k: 'subject' | 'body') => (x: string) => setF({ ...f, [v]: { ...f[v], [k]: x } });

  async function save() {
    setBusy(true);
    const r = await attempt(saveTemplate(file, f, scope));
    setBusy(false);
    setMsg(r);
    if (r.ok) setF(tidy(f)); // what the server stored, so the form isn't left "unsaved"
    if (r.ok) router.replace(`/settings?file=${encodeURIComponent(file)}${scope === 'team' ? '&scope=team' : ''}`);
  }

  const section = (v: 'knows' | 'fresh', title: string, hint: string) => (
    <fieldset className="flex flex-col gap-4 rounded-lg border border-line bg-white p-5">
      <legend className="sr-only">{title}</legend>
      <div>
        <h3 className="font-bold">{title}</h3>
        <p className="text-[13px] text-muted">{hint}</p>
      </div>
      <FillIn id={`${v}-subject`} label="Subject" hint="The email’s subject line." value={f[v].subject} onChange={version(v)('subject')} fills={['Company name']} />
      <FillIn id={`${v}-body`} label="Email" hint="Hover a button to see what it fills in. SLOP never changes the rest of your wording." value={f[v].body} onChange={version(v)('body')} fills={SLOT_WORDS} rows={14} />
    </fieldset>
  );

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div>
        <p className="text-[13px] font-semibold text-muted">Email template</p>
        <h2 className="text-lg font-bold">{f.pitch.trim() || 'New template'}</h2>
      </div>
      <FillIn id="pitch" label="Name" hint="What this template pitches, in a few words." value={f.pitch} onChange={(x) => setF({ ...f, pitch: x })} fills={[]} />
      <FillIn id="when" label="When to use it" hint="SLOP’s AI reads this to pick the right template for each company. Describe the kind of company it suits." value={f.when} onChange={(x) => setF({ ...f, when: x })} fills={[]} rows={2} />
      <FillIn id="hook" label="Fallback opening line" hint="Opens the email when SLOP finds nothing specific about the company on its website." value={f.genericHook} onChange={(x) => setF({ ...f, genericHook: x })} fills={['Company name']} rows={2} />
      {section('knows', 'For companies that know Formula SAE', 'Used when the lead was accepted as already knowing Formula SAE (F in Search).')}
      {section('fresh', 'For companies new to Formula SAE', 'Used for everyone else, so explain what Formula SAE is before asking.')}
      <SaveBar label="Save my copy" scope={scope} dirty={dirty} busy={busy} msg={msg} onDiscard={!isNew && dirty ? () => { setF(initial); setMsg(null); } : undefined} />
    </form>
  );
}

/** Throw away the member's own copy and go back to the team default. Their copy is lost, so it asks once. */
export function UseTeamDefault({ file }: { file: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={async () => {
        if (!confirm('Delete your copy and use the team default again? Your edits to it are lost.')) return;
        setBusy(true);
        await attempt(dropMyCopy(file));
        setBusy(false);
        router.refresh();
      }}
      className={`${secondary} h-8 px-2.5 text-[13px]`}
    >
      Use the team default again
    </button>
  );
}

/** The member's signature details, with the signature exactly as Copy email will paste it. */
export function SignatureForm({ initial, isNew }: { initial: Profile; isNew: boolean }) {
  const router = useRouter();
  const [p, setP] = useState(initial);
  const [msg, setMsg] = useState<Msg>(isNew ? { ok: true, message: 'Fill in your details once. Copy email adds this signature to every email you copy.' } : null);
  const [busy, setBusy] = useState(false);
  const dirty = isNew || JSON.stringify(p) !== JSON.stringify(initial);

  return (
    <form
      className="grid max-w-5xl grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-8"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await attempt(saveSignature(p));
        setBusy(false);
        setMsg(r);
        if (r.ok) router.refresh();
      }}
    >
      <div className="flex flex-col gap-4">
        {PROFILE_FIELDS.map(([k, name, hint]) => (
          <label key={k} className={labelClass}>
            {name}
            <span className="text-[12px] font-normal text-muted">{hint}</span>
            <input value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} list={k === 'classification' ? 'classifications' : undefined} type={k === 'lsuEmail' ? 'email' : 'text'} className={field} />
          </label>
        ))}
        <datalist id="classifications">
          {['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate Student'].map((c) => <option key={c} value={c} />)}
        </datalist>
        <SaveBar label="Save my signature" dirty={dirty} busy={busy} msg={msg} />
      </div>
      <div className="sticky top-6 flex flex-col gap-2">
        <p className="text-[13px] font-semibold text-muted">Preview: what Copy email adds under your email</p>
        {/* signatureHtml escapes every value; it's the same HTML Copy email pastes. */}
        <div className="rounded-lg border border-line bg-white p-5" dangerouslySetInnerHTML={{ __html: signatureHtml(Object.fromEntries(PROFILE_FIELDS.map(([k, n]) => [k, p[k].trim() || `[${n}]`])) as Profile, LOGO) }} />
      </div>
    </form>
  );
}
