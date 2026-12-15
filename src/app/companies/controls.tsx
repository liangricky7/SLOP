'use client';

import Form from 'next/form';
import { useEffect, useState, useTransition } from 'react';
import { setSponsor } from '../actions/companies';
import { attempt, SPONSOR_LABEL, type Sponsor } from '../ui';

// The select wears its value, so a sponsor reads as a sponsor, not a form field.
const TONE: Record<Sponsor, string> = { sponsor: 'border-[#d9b200] bg-gold font-bold', in_talks: 'border-tiger font-semibold text-tiger', declined: 'border-red-800 font-semibold text-red-800', prospect: 'border-line text-muted' };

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
    <span className="inline-flex items-center gap-1.5">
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
        className={`h-7 rounded-md border bg-white px-1 text-[12px] hover:brightness-95 ${TONE[shown as Sponsor]}`}
      >
        {(Object.keys(SPONSOR_LABEL) as Sponsor[]).map((k) => (
          <option key={k} value={k}>
            {SPONSOR_LABEL[k]}
          </option>
        ))}
      </select>
      {/* Compact: a tick on success (the select already shows the value); the full message only when it failed. */}
      <span role="status" title={r?.message} className={`text-[12px] font-semibold ${r?.ok === false ? 'text-red-800' : 'text-green-800'}`}>
        {r && (r.ok ? '✓' : r.message)}
      </span>
    </span>
  );
}
