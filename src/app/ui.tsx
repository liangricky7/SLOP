// Shared look for every screen. Plain classes and one hookless component, usable from server and client.

// Season status words and their styles (words first; the style only reinforces them).
export type Contact = 'none' | 'contacted' | 'replied';
export type Sponsor = 'prospect' | 'in_talks' | 'sponsor' | 'declined';
export type Cell = { contact: Contact; sponsor: Sponsor };

export const CONTACT_LABEL: Record<Contact, string> = { none: 'Not contacted', contacted: 'Contacted', replied: 'Replied' };
export const SPONSOR_LABEL: Record<Sponsor, string> = { prospect: 'Prospect', in_talks: 'In talks', sponsor: 'Sponsor', declined: 'Declined' };
export const CONTACT_CLASS: Record<Contact, string> = {
  replied: 'border border-tiger bg-tiger-tint text-[#2e1254]',
  contacted: 'border border-zinc-400 bg-white text-zinc-800',
  none: 'border border-dotted border-zinc-400 text-zinc-600',
};
export const SPONSOR_CLASS: Record<Sponsor, string> = {
  sponsor: 'rounded bg-gold px-1.5 font-bold text-zinc-900',
  declined: 'font-semibold text-red-800',
  in_talks: 'font-semibold text-tiger',
  prospect: 'text-zinc-600',
};


export const label = 'flex flex-col gap-1 text-xs font-semibold text-zinc-700';
const btn =
  'inline-flex h-[34px] items-center gap-2 rounded-md px-3 text-[13px] font-semibold hover:brightness-95 disabled:cursor-not-allowed disabled:border-zinc-200 disabled:bg-zinc-100 disabled:text-zinc-500 disabled:hover:brightness-100';
export const primary = `${btn} border border-tiger bg-tiger text-white`;
export const secondary = `${btn} border border-zinc-300 bg-white text-zinc-900`;
export const danger = `${btn} border border-zinc-300 bg-white text-red-800`;
export const gold = `${btn} border border-[#e0b800] bg-gold text-zinc-900`;

/** A server action that throws (server restarted, SLOP locked, offline) becomes a failed result, never a crashed page. */
export const attempt = <T extends { ok: boolean; message: string }>(p: Promise<T>): Promise<T | { ok: false; message: string }> =>
  p.catch(() => ({ ok: false, message: 'Not saved: the server didn’t answer. Reload, and unlock again if it asks.' }));

/** A company's website, opened in a new tab, shown as its bare domain. */
export function Site({ website, domain, className = '' }: { website: string | null; domain: string | null; className?: string }) {
  if (!website) return null;
  return (
    <a href={/^https?:\/\//i.test(website) ? website : `https://${website}`} target="_blank" rel="noreferrer" className={`text-tiger hover:underline ${className}`}>
      {domain ?? website}
    </a>
  );
}
