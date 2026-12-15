'use client';

import Form from 'next/form';
import { useState, useTransition } from 'react';
import { setSponsor } from '../actions/companies';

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
          start(async () => setMsg((await setSponsor(leadId, season, v)).message));
        }}
        className="h-7 rounded-md border border-zinc-300 bg-white px-1.5 text-xs"
      >
        <option value="prospect">Prospect</option>
        <option value="in_talks">In talks</option>
        <option value="sponsor">Sponsor</option>
        <option value="declined">Declined</option>
      </select>
      <span role="status" className="text-[11px] text-zinc-600">
        {msg}
      </span>
    </span>
  );
}
