'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { search, type SearchStep } from '../actions/curate';
import { field, gold } from '../ui';

const STEPS: [SearchStep, string][] = [
  ['plan', 'Planning searches'],
  ['search', 'Searching for companies'],
  ['rate', 'Rating company fit'],
];

/** Runs discover + preview on the server and shows its progress as it streams back. New companies join the list when it's done. */
export function SearchButton({ spent }: { spent: string }) {
  const router = useRouter();
  const [count, setCount] = useState(20);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [run, setRun] = useState<{ since: number; step: SearchStep; line: string } | null>(null);

  async function go() {
    setMsg(null);
    setRun({ since: Date.now(), step: 'plan', line: '' });
    try {
      const reader = (await search(count)).getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        const e = r.value;
        if ('done' in e) setMsg({ ok: e.done.ok, text: e.done.message });
        else setRun((x) => x && { ...x, step: e.step ?? x.step, line: e.line });
      }
    } catch {
      setMsg({ ok: false, text: 'Lost touch with the server. Reload: anything it found is kept.' });
    }
    setRun(null);
    router.refresh();
  }

  return (
    <form
      className="flex flex-col gap-2.5 rounded-lg border border-line bg-paper p-3"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div className="flex items-end gap-2">
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          How many
          <input type="number" min={1} max={100} required value={count} onChange={(e) => setCount(e.target.valueAsNumber)} disabled={!!run} className={`${field} w-16`} />
        </label>
        <button type="submit" disabled={!!run} aria-busy={!!run} className={`${gold} flex-1`}>
          {run ? 'Searching…' : 'Search for companies'}
        </button>
      </div>
      {run ? (
        <Progress step={run.step} line={run.line} since={run.since} />
      ) : (
        <p role="status" className={`text-[13px] ${msg && !msg.ok ? 'text-red-800' : 'text-muted'}`}>
          {msg?.text ?? 'Searches Google Maps and the web for companies like the ones in team.md, skipping any SLOP already has. Takes a minute or two.'}
          <span className="mt-1 block">Spent today on this server: {spent} at list price, before free monthly allowances.</span>
        </p>
      )}
    </form>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.floor((now - since) / 1000);
  return (
    <span className="text-[13px] text-muted" aria-label={`${s} seconds elapsed`}>
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')} elapsed
    </span>
  );
}

function Progress({ step, line, since }: { step: SearchStep; line: string; since: number }) {
  const at = STEPS.findIndex(([k]) => k === step);
  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden className="indeterminate" />
      <ol className="flex flex-col gap-0.5 text-[13px]" aria-label="Search progress">
        {STEPS.map(([k, label], i) => (
          <li key={k} aria-current={i === at ? 'step' : undefined} className={`flex items-center gap-2 ${i === at ? 'font-semibold text-tiger' : i < at ? 'text-ink' : 'text-muted'}`}>
            <span aria-hidden className={`size-1.5 rounded-full ${i === at ? 'animate-pulse bg-tiger' : i < at ? 'bg-tiger' : 'bg-line'}`} />
            {label}
            {i < at && <span className="sr-only">, done</span>}
          </li>
        ))}
      </ol>
      <p role="status" className="line-clamp-2 text-[13px] text-muted">
        {line || 'Starting…'}
      </p>
      <Elapsed since={since} />
    </div>
  );
}
