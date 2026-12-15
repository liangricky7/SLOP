'use client';

import Form from 'next/form';
import { useEffect, useState, useTransition } from 'react';
import { setSponsor } from '../actions/companies';
import { attempt, SPONSOR_LABEL, type Sponsor } from '../ui';

let refocus = ''; // the field that changed: the form remounts with the new URL, and focus goes back to it

/** A GET form that applies each select as soon as it changes; the search box applies on Enter. */
export function FilterForm({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (refocus) document.querySelector<HTMLElement>(`form [name="${refocus}"]`)?.focus();
    refocus = '';
  }, []);
  return (
    <Form
      action="/companies"
      className="contents"
      onChange={(e) => {
        const t = e.target as unknown as HTMLInputElement;
        if (t.type === 'search') return;
        refocus = t.name;
        e.currentTarget.requestSubmit();
      }}
    >
      {children}
    </Form>
  );
}

/** Controlled and never disabled, so focus stays put; a failed save shows the saved value again. */
export function SponsorSelect({ leadId, season, value, label }: { leadId: string; season: string; value: string; label: string }) {
  const [, start] = useTransition();
  const [shown, setShown] = useState(value);
  const [r, setR] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => setShown(value), [value]);
  return (
    <span className="flex flex-col gap-0.5">
      <select
        aria-label={label}
        value={shown}
        onChange={(e) => {
          const v = e.target.value;
          const seen = shown;
          setShown(v);
          start(async () => {
            const res = await attempt(setSponsor(leadId, season, v, seen));
            if (!res.ok) setShown(seen);
            setR(res);
          });
        }}
        className="h-7 rounded-md border border-zinc-300 bg-white px-1.5 text-xs"
      >
        {(Object.keys(SPONSOR_LABEL) as Sponsor[]).map((k) => (
          <option key={k} value={k}>
            {SPONSOR_LABEL[k]}
          </option>
        ))}
      </select>
      <span role="status" className={`text-[11px] ${r?.ok === false ? 'font-semibold text-red-800' : 'text-zinc-600'}`}>
        {r?.message}
      </span>
    </span>
  );
}
