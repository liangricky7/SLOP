'use client';

import { useEffect, useRef, useState } from 'react';
import { decide, undoDecision, type Decision } from '../actions/curate';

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
};

const SWIPE = 120; // px of drag that commits a decision
const VERB: Record<Decision, string> = { accept: 'Accepted', fsae: 'Accepted (knows FSAE)', reject: 'Rejected' };
const kbd = 'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-b-2 border-zinc-300 bg-white px-1 text-[11px] font-semibold text-zinc-800';
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const siteHref = (w: string) => (/^https?:\/\//i.test(w) ? w : `https://${w}`);

/**
 * Gate 1. One keystroke = one decision: the lead leaves the queue at once and the
 * save runs behind it. A failed save puts it back and says why; U undoes the last one.
 */
export function Deck({ initial }: { initial: Lead[] }) {
  const [queue, setQueue] = useState(initial);
  const [cur, setCur] = useState(0);
  const [list, setList] = useState(false);
  const [last, setLast] = useState<{ lead: Lead; idx: number; kind: Decision } | null>(null);
  const [toast, setToast] = useState('');
  const [drag, setDrag] = useState({ dx: 0, dy: 0, active: false, flying: false });
  const start = useRef<{ x: number; y: number } | null>(null);

  const lead = queue[cur];

  async function commit(kind: Decision, idx = cur) {
    const l = queue[idx];
    if (!l) return;
    setQueue((q) => q.filter((x) => x.id !== l.id));
    setCur((c) => Math.max(0, Math.min(c, queue.length - 2)));
    setLast(null);
    setToast(`${VERB[kind]} ${l.name}${kind === 'reject' ? ' — it won’t come back after this.' : ' — it’s yours.'}`);
    const r = await decide(l.id, kind);
    if (r.ok) return setLast({ lead: l, idx, kind });
    // Someone else decided it: leave it gone and say who. Anything else: put it back.
    if (!/^Already/.test(r.message)) setQueue((q) => [...q.slice(0, idx), l, ...q.slice(idx)]);
    setToast(`${l.name}: ${r.message}`);
  }

  function fling(kind: Decision) {
    if (!lead || drag.flying) return;
    if (reducedMotion()) return void commit(kind);
    setDrag({ dx: kind === 'accept' ? 760 : kind === 'reject' ? -760 : 0, dy: kind === 'fsae' ? -620 : drag.dy, active: false, flying: true });
    setTimeout(() => {
      setDrag({ dx: 0, dy: 0, active: true, flying: false }); // active = no transition, so the next card doesn't animate back
      commit(kind);
      requestAnimationFrame(() => setDrag((d) => ({ ...d, active: false })));
    }, 190);
  }

  async function undo() {
    if (!last) return;
    const { lead: l, idx, kind } = last;
    setLast(null);
    const r = await undoDecision(l.id, kind);
    if (!r.ok) return setToast(`${l.name}: ${r.message}`);
    setQueue((q) => [...q.slice(0, idx), l, ...q.slice(idx)]);
    setCur(idx);
    setToast(`Undone: ${l.name} is back in the queue.`);
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    const act: Record<string, () => void> = list
      ? { a: () => commit('accept'), f: () => commit('fsae'), r: () => commit('reject'), j: () => move(1), arrowdown: () => move(1), k: () => move(-1), arrowup: () => move(-1) }
      : { a: () => fling('accept'), arrowright: () => fling('accept'), f: () => fling('fsae'), r: () => fling('reject'), arrowleft: () => fling('reject') };
    act.u = undo;
    act.l = () => setList((v) => !v);
    if (act[k]) {
      e.preventDefault();
      act[k]();
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const move = (d: number) => setCur((c) => Math.max(0, Math.min(queue.length - 1, c + d)));

  const { dx, dy } = drag;
  const pA = clamp(dx / SWIPE), pR = clamp(-dx / SWIPE), pF = Math.abs(dx) < 60 ? clamp(-dy / SWIPE) : 0;
  const stamp = 'rounded-md border-2 bg-white px-2 py-0.5 text-[13px] font-extrabold uppercase tracking-widest';

  return (
    <main className="flex flex-col gap-4 px-8 py-6">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-xl font-bold">Curate</h1>
        <span className="tabular-nums text-zinc-600">{queue.length} to review · highest relevance first</span>
        {queue.length > 0 && (
          <button onClick={() => setList((v) => !v)} aria-pressed={list} className="ml-auto inline-flex h-8 items-center gap-2 rounded-md border border-zinc-300 bg-white px-3 text-[13px] font-semibold">
            {list ? 'Show one at a time' : 'Show expanded list'} <kbd className={kbd}>L</kbd>
          </button>
        )}
      </header>

      {queue.length > 0 && (
        <div role="note" aria-label="Keyboard shortcuts" className={`flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-zinc-700 ${list ? 'rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5' : 'justify-center'}`}>
          {(list
            ? [[['A'], 'Accept'], [['F'], 'Accept · knows FSAE'], [['R'], 'Reject (permanent)'], [['J', 'K'], 'or ↓ ↑ move'], [['U'], 'Undo'], [['L'], 'Back to cards']]
            : [[['←', 'R'], 'Reject'], [['→', 'A'], 'Accept'], [['F'], 'or swipe up · Accept, knows FSAE'], [['U'], 'Undo']]
          ).map(([ks, label]) => (
            <span key={label as string} className="inline-flex items-center gap-1.5">
              {(ks as string[]).map((k) => (
                <kbd key={k} className={kbd}>
                  {k}
                </kbd>
              ))}
              {label}
            </span>
          ))}
        </div>
      )}

      {queue.length === 0 ? (
        <div className="flex flex-col items-start gap-2.5 rounded-lg border border-zinc-200 bg-white px-8 py-10">
          <h2 className="text-base font-semibold">Queue clear</h2>
          <p className="text-zinc-700">Nothing waiting for a decision. To find more companies, run discover and then preview in a terminal:</p>
          <code className="rounded-md bg-zinc-100 px-2.5 py-2 font-mono text-[13px]">npx tsx --env-file=.env.local src/pipeline/discover.ts</code>
          <p className="text-xs text-zinc-600">Discover and preview arrive in v0.3.</p>
        </div>
      ) : list ? (
        <div role="listbox" aria-label="Leads to review" aria-activedescendant={lead && `lead-${lead.id}`} className="overflow-hidden rounded-lg border border-zinc-200 bg-white">
          {queue.map((l, i) => (
            <div
              key={l.id}
              id={`lead-${l.id}`}
              role="option"
              aria-selected={i === cur}
              onClick={() => setCur(i)}
              className={`cursor-pointer border-b border-zinc-100 px-4 py-3.5 ${i === cur ? 'bg-tiger-tint shadow-[inset_3px_0_0_var(--color-tiger)]' : 'bg-white'}`}
            >
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-[15px] font-semibold">{l.name}</span>
                {l.category && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700">{l.category}</span>}
                {l.website && (
                  <a href={siteHref(l.website)} target="_blank" rel="noreferrer" className="text-[13px] text-tiger hover:underline">
                    {l.domain ?? l.website}
                  </a>
                )}
                <span className="ml-auto inline-flex items-center gap-2">
                  {l.basis === 'metadata' && <MetaOnly />}
                  <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded bg-zinc-100">
                    <span className={`block h-full ${l.basis === 'metadata' ? 'bg-zinc-400' : 'bg-tiger'}`} style={{ width: `${Math.round(l.relevance * 100)}%` }} />
                  </span>
                  <span aria-label="Relevance" className="w-9 text-right text-[15px] font-bold tabular-nums">
                    {l.relevance.toFixed(2)}
                  </span>
                </span>
              </div>
              <p className="mt-1.5 leading-snug text-zinc-700">{l.why}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs text-zinc-600">Source: {l.source}</span>
                {i === cur && (
                  <span className="ml-auto inline-flex flex-wrap gap-2">
                    <button onClick={(e) => (e.stopPropagation(), commit('accept', i))} className="inline-flex h-8 items-center gap-2 rounded-md border border-tiger bg-tiger px-3 text-[13px] font-semibold text-white">
                      Accept <kbd className={kbd}>A</kbd>
                    </button>
                    <button onClick={(e) => (e.stopPropagation(), commit('fsae', i))} className="inline-flex h-8 items-center gap-2 rounded-md border border-tiger bg-white px-3 text-[13px] font-semibold text-tiger">
                      Accept · knows FSAE <kbd className={kbd}>F</kbd>
                    </button>
                    <button onClick={(e) => (e.stopPropagation(), commit('reject', i))} className="inline-flex h-8 items-center gap-2 rounded-md border border-zinc-300 bg-white px-3 text-[13px] font-semibold text-red-800">
                      Reject <kbd className={kbd}>R</kbd>
                    </button>
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        lead && (
          <div className="flex flex-col items-center gap-5 pt-2">
            <div className="relative h-[360px] w-full max-w-[580px]">
              {queue.length > 1 && <div aria-hidden className="absolute inset-x-3.5 top-3.5 -bottom-2.5 rounded-[14px] border border-zinc-200 bg-white" />}
              <article
                tabIndex={0}
                aria-label={`${lead.name}, relevance ${lead.relevance.toFixed(2)}. Right arrow accepts, left arrow rejects, F accepts as knows FSAE.`}
                onPointerDown={(e) => {
                  if (e.button !== 0 || drag.flying || (e.target as Element).closest('a')) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  start.current = { x: e.clientX, y: e.clientY };
                  setDrag({ dx: 0, dy: 0, active: true, flying: false });
                }}
                onPointerMove={(e) => start.current && setDrag((d) => ({ ...d, dx: e.clientX - start.current!.x, dy: e.clientY - start.current!.y }))}
                onPointerUp={() => {
                  if (!start.current) return;
                  start.current = null;
                  if (dx > SWIPE) fling('accept');
                  else if (dx < -SWIPE) fling('reject');
                  else if (dy < -SWIPE && Math.abs(dx) < 60) fling('fsae');
                  else setDrag({ dx: 0, dy: 0, active: false, flying: false }); // let go early = cancel
                }}
                onPointerCancel={() => ((start.current = null), setDrag({ dx: 0, dy: 0, active: false, flying: false }))}
                className={`absolute inset-0 flex cursor-grab touch-none select-none flex-col rounded-[14px] border-2 bg-white px-6 py-5 shadow-[0_10px_30px_rgba(24,24,27,0.10)] active:cursor-grabbing ${pA > 0.2 || pF > 0.2 ? 'border-tiger' : pR > 0.2 ? 'border-red-700' : 'border-zinc-200'} ${drag.flying ? 'pointer-events-none' : ''}`}
                style={{
                  transform: `translate(${dx}px, ${dy}px) rotate(${(dx / 22).toFixed(1)}deg)`,
                  transition: drag.active ? 'none' : 'transform 190ms ease-out, border-color 120ms',
                }}
              >
                <div className="relative flex h-7 items-center justify-between">
                  <span className="text-xs tabular-nums text-zinc-600">
                    {cur + 1} of {queue.length}
                  </span>
                  <span className={`${stamp} absolute left-1/2 -translate-x-1/2 border-tiger text-tiger`} style={{ opacity: pF }}>Knows FSAE</span>
                  <span className={`${stamp} absolute left-0 -rotate-6 border-red-700 text-red-700`} style={{ opacity: pR }}>Reject</span>
                  <span className={`${stamp} rotate-6 border-tiger text-tiger`} style={{ opacity: pA }}>Accept</span>
                </div>
                <div className="flex flex-1 flex-col justify-center gap-2.5">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5">
                    <h2 className="text-[26px] font-bold">{lead.name}</h2>
                    {lead.category && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-700">{lead.category}</span>}
                  </div>
                  {lead.website && (
                    <a href={siteHref(lead.website)} target="_blank" rel="noreferrer" className="self-start text-sm text-tiger hover:underline">
                      {lead.domain ?? lead.website}
                    </a>
                  )}
                  <p className="mt-1.5 text-base leading-normal text-zinc-800">{lead.why}</p>
                </div>
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-zinc-100 pt-3.5">
                  <span className="text-xs text-zinc-600">Source: {lead.source}</span>
                  <span className="ml-auto inline-flex items-center gap-2.5">
                    {lead.basis === 'metadata' && <MetaOnly />}
                    <span className="text-xs text-zinc-600">Relevance</span>
                    <span className="text-[22px] font-bold tabular-nums">{lead.relevance.toFixed(2)}</span>
                  </span>
                </div>
              </article>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <button onClick={() => fling('reject')} className="h-12 rounded-full border-[1.5px] border-zinc-300 bg-white px-5 font-semibold text-red-800">
                ✕ Reject
              </button>
              <button onClick={() => fling('fsae')} className="h-12 rounded-full border-[1.5px] border-tiger bg-white px-5 font-semibold text-tiger">
                Accept · knows FSAE
              </button>
              <button onClick={() => fling('accept')} className="h-12 rounded-full border-[1.5px] border-tiger bg-tiger px-5 font-semibold text-white">
                ✓ Accept
              </button>
            </div>
            <p className="text-xs text-zinc-600">Drag the card: right to accept, left to reject, up to accept as knows-FSAE. Let go early to cancel.</p>
          </div>
        )
      )}

      {toast && (
        <div role="status" className="sticky bottom-4 flex items-center gap-4 self-center rounded-lg bg-zinc-900 py-2.5 pl-4 pr-3 text-[13px] text-white shadow-lg">
          {toast}
          {last && (
            <button onClick={undo} className="inline-flex h-7 items-center gap-2 rounded-md bg-gold px-3 font-semibold text-zinc-900">
              Undo <kbd className={kbd}>U</kbd>
            </button>
          )}
        </div>
      )}
    </main>
  );
}

function MetaOnly() {
  return <span className="rounded border border-dashed border-orange-700 px-1.5 text-[11px] font-semibold text-orange-900">Metadata only — site not read</span>;
}
