// Shared look for every screen. Plain classes and one hookless component, usable from server and client.

// Season status words and their styles (words first; the style only reinforces them).
export type Contact = 'none' | 'contacted' | 'replied';
export type Sponsor = 'prospect' | 'in_talks' | 'sponsor' | 'declined';
export type Cell = { contact: Contact; sponsor: Sponsor };

export const CONTACT_LABEL: Record<Contact, string> = { none: 'Not emailed', contacted: 'Emailed', replied: 'Replied' };
export const SPONSOR_LABEL: Record<Sponsor, string> = { prospect: 'Prospect', in_talks: 'In talks', sponsor: 'Sponsor', declined: 'Declined' };
export const CONTACT_CLASS: Record<Contact, string> = {
  replied: 'border border-tiger bg-tiger-tint text-[#2e1254]',
  contacted: 'border border-zinc-400 bg-white text-ink',
  none: 'border border-dotted border-zinc-400 text-muted',
};
export const SPONSOR_CLASS: Record<Sponsor, string> = {
  sponsor: 'rounded bg-gold px-1.5 font-bold text-ink',
  declined: 'font-semibold text-red-800',
  in_talks: 'font-semibold text-tiger',
  prospect: 'text-muted',
};

/** Who someone is, in a list: "You", or the name part of their address. */
export const who = (email: string | null, me: string) => (!email ? 'Nobody' : email === me ? 'You' : email.split('@')[0]);

export const label = 'flex flex-col gap-1 text-[13px] font-semibold text-ink';
export const field = 'h-9 w-full rounded-md border border-line bg-white px-2.5 text-sm text-ink hover:border-zinc-400';
const btn =
  'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-sm font-semibold transition-[filter,background-color] duration-150 hover:brightness-95 active:brightness-90 disabled:cursor-not-allowed disabled:border-line disabled:bg-paper disabled:text-muted disabled:hover:brightness-100 aria-busy:cursor-progress';
export const primary = `${btn} border border-tiger bg-tiger text-white`;
export const secondary = `${btn} border border-line bg-white text-ink`;
export const danger = `${btn} border border-line bg-white text-red-800`;
/** The one button that is the next step. */
export const gold = `${btn} border border-[#d9b200] bg-gold text-ink`;
export const kbd = 'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-b-2 border-line bg-white px-1 text-[11px] font-semibold text-ink';

/** A server action that throws (server restarted, SLOP locked, offline) becomes a failed result, never a crashed page. */
export const attempt = <T extends { ok: boolean; message: string }>(p: Promise<T>): Promise<T | { ok: false; message: string }> =>
  p.catch(() => ({ ok: false, message: 'Not saved: the server didn’t answer. Reload, and unlock again if it asks.' }));

/** A company's website, opened in a new tab, shown as its bare domain. */
export function Site({ website, domain, className = '' }: { website: string | null; domain: string | null; className?: string }) {
  if (!website) return null;
  return (
    <a href={/^https?:\/\//i.test(website) ? website : `https://${website}`} target="_blank" rel="noreferrer" className={`text-tiger underline-offset-2 hover:underline ${className}`}>
      {domain ?? website}
    </a>
  );
}

/** The wordmark: a purple square with a gold corner, like a team number plate. */
export function Mark() {
  return (
    <span className="flex items-center gap-2 text-[17px] font-bold tracking-wide">
      <span aria-hidden className="relative size-3.5 rounded-[3px] bg-tiger after:absolute after:right-0 after:bottom-0 after:size-1.5 after:rounded-tl-[2px] after:rounded-br-[3px] after:bg-gold" />
      SLOP
    </span>
  );
}
