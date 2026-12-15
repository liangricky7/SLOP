'use client';

import { useState, useTransition } from 'react';
import { search } from '../actions/curate';
import { attempt, field, gold } from '../ui';

/** Runs discover + preview on the server. The click waits for the whole search; new companies join the list when it's done. */
export function SearchButton() {
  const [count, setCount] = useState(20);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-line bg-white p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setMsg(null);
        start(async () => {
          const r = await attempt(search(count));
          setMsg({ ok: r.ok, text: r.message });
        });
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[13px] font-semibold">
          How many companies
          <input type="number" min={1} max={100} required value={count} onChange={(e) => setCount(e.target.valueAsNumber)} disabled={pending} className={`${field} w-24`} />
        </label>
        <button type="submit" disabled={pending} aria-busy={pending} className={gold}>
          {pending ? 'Searching…' : 'Search for companies'}
        </button>
      </div>
      <p role="status" className={`text-[13px] ${msg && !msg.ok ? 'text-red-800' : 'text-muted'}`}>
        {pending
          ? 'Searching Google Maps and the web, then scoring each company. This takes a minute or two; keep this page open.'
          : (msg?.text ?? 'Searches Google Maps and the web using "Who we look for" in team.md. Companies already in SLOP are skipped.')}
      </p>
    </form>
  );
}
