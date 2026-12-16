'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { decide, undoDecision, type Decision } from '../actions/curate';
import { attempt, danger, primary, ReachList, reachWords, secondary, Site, UNDO_MS, type Reach } from '../ui';
import { SearchButton } from './search-button';

type Lead = {
  id: string;
  name: string;
  website: string | null;
  domain: string | null;
  category: string | null;
  why: string | null;
  relevance: number;
  basis: 'fetched' | 'metadata' | null;
  source: string;
  reach: Reach; // read off their homepage by Preview
};
type Done = { lead: Lead; idx: number; kind: Decision; at: number; saving: boolean };

const VERB: Record<Decision, string> = { accept: 'Accepted', fsae: 'Accepted (knows FSAE)', reject: 'Rejected' };
const kbd = 'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-b-2 border-line bg-white px-1 text-[11px] font-semibold text-ink';
/** Decision buttons: a held Enter or a double-click is still one decision. */
const once = (fn: () => void) => ({
  onClick: (e: React.MouseEvent) => (e.stopPropagation(), e.detail <= 1 && fn()),
  onKeyDown: (e: React.KeyboardEvent) => e.repeat && e.preventDefault(),
});

/**
 * Gate 1. One keystroke = one decision: the lead leaves the queue at once and the
 * save runs behind it. A failed save puts it back and says why. Every decision of
 * this visit stays listed with its own Undo for 10 minutes.
 */
export function Deck({ initial, spent, bunched }: { initial: Lead[]; spent: string; bunched: boolean }) {
  const [queue, setQueue] = useState(initial);
  const [cur, setCur] = useState(0);
  const [done, setDone] = useState<Done[]>([]);
  const [toast, setToast] = useState('');
  const [undoing, setUndoing] = useState('');
  const [, tick] = useState(0); // re-render each minute so expired Undo buttons go away
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  // A search (or another member) adds leads on the server: merge in new ones, never ones decided here.
  const gone = useRef(new Set<string>());
  useEffect(() => {
    setQueue((q) => {
      const add = initial.filter((l) => !gone.current.has(l.id) && !q.some((x) => x.id === l.id));
      return add.length ? [...q, ...add].sort((a, b) => b.relevance - a.relevance) : q;
    });
  }, [initial]);

  const fails = useRef<string[]>([]); // every unsaved lead since the last save, not just the latest

  async function commit(kind: Decision, idx = cur) {
    const l = queue[idx];
    if (!l) return;
    gone.current.add(l.id);
    setQueue((q) => q.filter((x) => x.id !== l.id));
    setCur((c) => Math.max(0, Math.min(idx < c ? c - 1 : c, queue.length - 2)));
    setToast(`${VERB[kind]} ${l.name}.${kind === 'reject' ? ' It won’t come back.' : ' It’s in Accepted leads.'}`);
    // Listed as decided at once; Undo waits until the server has saved it.
    setDone((d) => [{ lead: l, idx, kind, at: Date.now(), saving: true }, ...d]);
    const r = await attempt(decide(l.id, kind));
    if (r.ok) {
      fails.current = [];
      return setDone((d) => d.map((x) => (x.lead.id === l.id ? { ...x, saving: false } : x)));
    }
    setDone((d) => d.filter((x) => x.lead.id !== l.id));
    // Someone else decided it: leave it gone and say who. Anything else: put it back, without moving
    // the cursor onto it (the next keystroke is meant for the lead on screen now).
    if (!/^Already/.test(r.message)) {
      setQueue((q) => [...q.slice(0, idx), l, ...q.slice(idx)]);
      setCur((c) => (c >= idx ? c + 1 : c));
    }
    fails.current.push(`${l.name}: ${r.message}`);
    setToast(fails.current.join(' · '));
  }

  async function undo(d: Done) {
    if (Date.now() - d.at > UNDO_MS) return setToast(`${d.lead.name}: too late to undo (10 minutes).`);
    setUndoing(d.lead.id);
    const r = await attempt(undoDecision(d.lead.id, d.kind));
    setUndoing('');
    if (!r.ok) return setToast(`${d.lead.name}: ${r.message}`);
    setDone((all) => all.filter((x) => x !== d));
    const at = Math.min(d.idx, queue.length);
    setQueue((q) => [...q.slice(0, at), d.lead, ...q.slice(at)]);
    setCur(at);
    setToast(`Undone: ${d.lead.name} is back in the list.`);
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest('input, textarea, select')) return;
    // Holding J/K (or the arrows) scrolls fast; every other key acts once per press, so a held A is one decision.
    if (e.repeat && !['j', 'k', 'arrowdown', 'arrowup'].includes(e.key.toLowerCase())) return;
    const act: Record<string, () => void> = {
      a: () => commit('accept'),
      f: () => commit('fsae'),
      r: () => commit('reject'),
      j: () => move(1),
      arrowdown: () => move(1),
      k: () => move(-1),
      arrowup: () => move(-1),
      u: () => !undoing && done[0] && !done[0].saving && undo(done[0]),
      o: () => {
        const l = queue[cur];
        if (!l) return;
        if (!l.website) return setToast(`No website found for ${l.name}.`);
        window.open(/^https?:\/\//i.test(l.website) ? l.website : `https://${l.website}`, '_blank', 'noopener');
      },
    };
    const fn = act[e.key.toLowerCase()];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const move = (d: number) => {
    // Up past the first company: scroll the column to its top, so the search box is back in view.
    if (d < 0 && cur === 0) document.querySelector('[aria-label="Companies to decide"]')?.scrollTo({ top: 0 });
    setCur((c) => Math.max(0, Math.min(queue.length - 1, c + d)));
  };
  // Keep the selected row in view; if focus was lost (its element unmounted), park it on Accept, never Reject.
  useEffect(() => {
    document.querySelector<HTMLElement>('[data-row][aria-current=true]')?.scrollIntoView({ block: 'nearest' });
    if (document.activeElement === document.body) document.querySelector<HTMLElement>('[data-default]')?.focus({ preventScroll: true });
  }, [queue, cur]);

  const undoable = done.filter((d) => Date.now() - d.at < UNDO_MS);

  const l = queue[cur];
  return (
    <div className="flex min-h-screen">
      <section aria-label="Companies to decide" className="sticky top-0 flex h-screen w-80 shrink-0 flex-col gap-5 overflow-y-auto border-r border-line bg-white px-3 py-6">
        <div className="flex flex-col gap-3 px-2">
          <h1 className="text-2xl font-bold">Search</h1>
          <p className="-mt-2 text-[14px] text-muted">New companies SLOP found, best fit first. Decide on each one.</p>
          <SearchButton spent={spent} />
        </div>
        {queue.length > 0 && (
          <div className="flex flex-col gap-0.5">
            <h2 className="mx-2 mb-1 flex justify-between text-[13px] font-semibold">
              To decide
              <span className="text-muted">{queue.length}</span>
            </h2>
            {bunched && (
              <p role="note" className="mx-2 mb-1 text-[13px] text-amber-900">
                These scores are all within 0.1 of each other, so the order says little about fit. Read each one.
              </p>
            )}
            <ul aria-label={`${queue.length} companies to decide`} className="flex flex-col gap-0.5">
              {queue.map((x, i) => (
                <li key={x.id} aria-current={i === cur ? 'true' : undefined} data-row>
                  <button
                    type="button"
                    onClick={() => setCur(i)}
                    className={`flex w-full flex-col rounded-md px-2.5 py-2 text-left ${i === cur ? 'bg-tiger-tint shadow-[inset_3px_0_0_var(--color-tiger)]' : 'hover:bg-paper'}`}
                  >
                    <span className="font-semibold">{x.name}</span>
                    <span className="mt-0.5 flex justify-between gap-2 text-[13px] text-muted">
                      <span className="truncate">{x.category ?? 'Uncategorized'}</span>
                      <span className={x.basis === 'metadata' ? '' : 'font-semibold text-ink'}>
                        {x.relevance.toFixed(2)}
                        {x.basis === 'metadata' && ' (site not read)'}
                      </span>
                    </span>
                    <span className="text-[13px] text-muted">{reachWords(x.reach) || 'No contact on homepage'}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {undoable.length > 0 && (
          <div aria-label="Decided just now" role="group" className="flex flex-col gap-0.5">
            <h2 className="mx-2 mb-1 text-[13px] font-semibold text-muted">Decided just now · undo within 10 minutes</h2>
            {undoable.map((d) => (
              <div key={d.lead.id} className="flex items-center justify-between gap-3 rounded-md px-2.5 py-1.5">
                <span className="min-w-0">
                  <span className="block font-semibold">{d.lead.name}</span>
                  <span className={`text-[13px] ${d.kind === 'reject' ? 'text-red-800' : 'text-tiger'}`}>{VERB[d.kind]}</span>
                </span>
                <button onClick={() => undo(d)} disabled={!!undoing || d.saving} aria-busy={undoing === d.lead.id || d.saving} className={`${secondary} h-7 shrink-0 px-2 text-[13px]`}>
                  {d.saving ? 'Saving…' : undoing === d.lead.id ? 'Undoing…' : 'Undo'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <main className="flex min-w-0 max-w-5xl flex-1 flex-col gap-5 px-8 py-7">
        {l ? (
          <>
            <div role="note" aria-label="Keyboard shortcuts" className="flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-muted">
              {[[['J', 'K'], 'move down / up'], [['A'], 'Accept'], [['F'], 'Accept, knows FSAE'], [['R'], 'Reject'], [['O'], 'Open website'], [['U'], 'Undo last']].map(([ks, t]) => (
                <span key={t as string} className="inline-flex items-center gap-1.5">
                  {(ks as string[]).map((k) => (
                    <kbd key={k} className={kbd}>
                      {k}
                    </kbd>
                  ))}
                  {t}
                </span>
              ))}
            </div>

            <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
              <div className="flex min-w-0 flex-col gap-1">
                <h2 className="text-2xl font-bold">{l.name}</h2>
                <p className="flex flex-wrap items-baseline gap-x-3 text-[14px] text-muted">
                  <Site website={l.website} domain={l.domain} />
                  {l.category && <span>{l.category}</span>}
                  <span>Found via {l.source}</span>
                </p>
              </div>
              <Score l={l} />
            </header>

            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#ecd36a] bg-gold-tint px-4 py-3.5">
              <span className="min-w-64 max-w-[72ch] flex-1">
                <strong className="font-semibold">Accept</strong> if they’re worth emailing: they become your lead in Accepted leads. Pick{' '}
                <strong className="font-semibold">Accept, knows FSAE</strong> when they already back Formula SAE teams. <strong className="font-semibold">Reject</strong> is permanent
                after 10 minutes.
              </span>
              <span className="flex gap-2">
                <button {...once(() => commit('reject'))} className={danger} title="Reject (R). Permanent after 10 minutes.">
                  Reject
                </button>
                <button {...once(() => commit('fsae'))} className={secondary} title="Accept (F). They already know Formula SAE; the email skips explaining it.">
                  Accept, knows FSAE
                </button>
                <button data-default {...once(() => commit('accept'))} className={primary} title="Accept (A).">
                  Accept
                </button>
              </span>
            </div>

            <section aria-label="Why it fits" className="flex flex-col gap-2 rounded-lg border border-line bg-white p-4">
              <h3 className="font-semibold">Why it might sponsor us</h3>
              <p className="max-w-[72ch]">{l.why ?? 'No reason recorded.'}</p>
              {l.basis === 'metadata' && <p className="text-[13px] text-muted">Their website couldn’t be read, so this comes from the search listing only.</p>}
            </section>

            <section aria-label="How to reach them" className="flex flex-col gap-2 rounded-lg border border-line bg-white p-4">
              <h3 className="font-semibold">How to reach them</h3>
              {reachWords(l.reach) ? (
                <ReachList r={l.reach} />
              ) : (
                <p className="text-muted">
                  {l.basis === 'metadata' ? 'Their website couldn’t be read.' : 'Nothing listed on their homepage.'} Once accepted, SLOP searches their contact pages for an email, phone or form.
                </p>
              )}
              {reachWords(l.reach) && <p className="text-[13px] text-muted">Listed on their homepage. Accepting keeps these and searches their contact pages for more.</p>}
            </section>
          </>
        ) : (
          <div className="flex max-w-[72ch] flex-col items-start gap-2.5 rounded-lg border border-line bg-white px-7 py-8">
            <h2 className="text-lg font-semibold">Nothing left to decide</h2>
            <p className="text-muted">
              Press <strong className="font-semibold text-ink">Search for companies</strong> on the left to find more. Your accepted companies are waiting in{' '}
              <Link href="/drafts" className="font-semibold text-tiger hover:underline">
                Accepted leads
              </Link>
              .
            </p>
          </div>
        )}

        {/* Always in the page, so screen readers announce the first message too. */}
        <div role="status" className={toast ? 'sticky bottom-4 mt-auto self-center rounded-lg bg-ink px-4 py-2.5 text-[14px] text-white shadow-lg' : 'sr-only'}>
          {toast}
        </div>
      </main>
    </div>
  );
}

/** Relevance as a number and a bar; a score from listing data only (site unreadable) is greyed and says so. */
function Score({ l }: { l: Lead }) {
  const meta = l.basis === 'metadata';
  return (
    <span className="flex items-center justify-end gap-2" title={meta ? 'Their website could not be read, so this score comes from the listing only.' : 'How well this company fits, from 0 to 1.'}>
      {meta && <span className="rounded border border-dashed border-orange-700 px-1.5 text-[12px] font-semibold text-orange-900">Site not read</span>}
      <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded bg-paper">
        <span className={`block h-full ${meta ? 'bg-zinc-400' : 'bg-tiger'}`} style={{ width: `${Math.round(l.relevance * 100)}%` }} />
      </span>
      <span aria-label={`Fit score ${l.relevance.toFixed(2)}${meta ? ', site not read' : ''}`} className="w-9 text-right text-[17px] font-bold">
        {l.relevance.toFixed(2)}
      </span>
    </span>
  );
}
