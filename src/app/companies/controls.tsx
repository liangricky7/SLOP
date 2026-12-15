'use client';

import Form from 'next/form';
import { useState, useTransition } from 'react';
import { setSponsor } from '../actions/companies';
import { attempt, SPONSOR_LABEL, type Sponsor } from '../ui';

/** A GET form that applies each select as soon as it changes; the search box applies on Enter. */
export function FilterForm({ children }: { children: React.ReactNode }) {
  return (
    <Form
      action="/companies"
      className="contents"
      onChange={(e) => (e.target as Element).getAttribute('type') !== 'search' && e.currentTarget.requestSubmit()}
    >
      {children}
    </Form>
  );
}

export function SponsorSelect({ leadId, season, value, label }: { leadId: string; season: string; value: string; label: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState('');
  return (
    <span className="flex flex-col gap-0.5">
      <select
        key={value}
        aria-label={label}
        defaultValue={value}
        disabled={pending}
        onChange={(e) => {
          const v = e.target.value;
          start(async () => setMsg((await attempt(setSponsor(leadId, season, v))).message));
        }}
        className="h-7 rounded-md border border-zinc-300 bg-white px-1.5 text-xs"
      >
        {(Object.keys(SPONSOR_LABEL) as Sponsor[]).map((k) => (
          <option key={k} value={k}>
            {SPONSOR_LABEL[k]}
          </option>
        ))}
      </select>
      <span role="status" className="text-[11px] text-zinc-600">
        {msg}
      </span>
    </span>
  );
}
