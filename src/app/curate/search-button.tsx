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
export function SearchButton() {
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
      className="flex flex-col gap-3 rounded-lg border border-line bg-white p-4"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          How many companies
          <input type="number" min={1} max={100} required value={count} onChange={(e) => setCount(e.target.valueAsNumber)} disabled={!!run} className={`${field} w-24`} />
        </label>
        <button type="submit" disabled={!!run} aria-busy={!!run} className={gold}>
          {run ? 'Searching…' : 'Search for companies'}
        </button>
        {run && <Elapsed since={run.since} />}
      </div>
      {run ? (
        <Progress step={run.step} line={run.line} />
      ) : (
        <p role="status" className={`text-[13px] ${msg && !msg.ok ? 'text-red-800' : 'text-muted'}`}>
          {msg?.text ?? 'Searches Google Maps and the web using "Who we look for" in team.md. Companies already in SLOP are skipped. Takes a minute or two.'}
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
    <span className="pb-2 text-[13px] text-muted" aria-label={`${s} seconds elapsed`}>
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')} elapsed
    </span>
  );
}

function Progress({ step, line }: { step: SearchStep; line: string }) {
  const at = STEPS.findIndex(([k]) => k === step);
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]" aria-label="Search progress">
        {STEPS.map(([k, label], i) => (
          <li key={k} aria-current={i === at ? 'step' : undefined} className={i === at ? 'font-semibold text-tiger' : i < at ? 'text-ink' : 'text-muted'}>
            {i < at ? '✓ ' : i === at ? '● ' : ''}
            {label}
          </li>
        ))}
      </ol>
      <p role="status" className="truncate text-[13px] text-muted">
        {line || 'Starting…'}
      </p>
      <div aria-hidden className="flex flex-col divide-y divide-line overflow-hidden rounded-md border border-line">
        {[0.7, 0.5, 0.6].map((w, i) => (
          <div key={i} className="flex items-center gap-4 px-4 py-3">
            <div className="flex flex-1 flex-col gap-2">
              <div className="shimmer h-3.5 rounded" style={{ width: `${w * 100}%` }} />
              <div className="shimmer h-3 w-1/4 rounded" />
              <div className="shimmer h-3 w-11/12 rounded" />
            </div>
            <div className="shimmer h-7 w-20 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
}
