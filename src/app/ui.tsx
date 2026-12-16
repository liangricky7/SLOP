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

/** How long the decider can undo a Curate decision or a reject (matches UNDO_WINDOW on the server). */
export const UNDO_MS = 10 * 60_000;

/** Who someone is, in a list: "You", or the name part of their address. */
export const who = (email: string | null, me: string) => (!email ? 'Nobody' : email === me ? 'You' : email.split('@')[0]);

/** An underlined page tab, as on Companies and Settings. */
export const tabClass = (on: boolean) => `-mb-px border-b-2 px-1 pb-2 font-semibold ${on ? 'border-tiger text-tiger' : 'border-transparent text-muted hover:text-ink'}`;

export const label = 'flex flex-col gap-1 text-[13px] font-semibold text-ink';
export const field = 'h-9 w-full rounded-md border border-line bg-white px-2.5 text-sm text-ink hover:border-zinc-400';
const btn =
  'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-sm font-semibold transition-[filter,background-color] duration-150 hover:brightness-95 active:brightness-90 disabled:cursor-not-allowed disabled:border-line disabled:bg-paper disabled:text-muted disabled:hover:brightness-100 aria-busy:cursor-progress';
export const primary = `${btn} border border-tiger bg-tiger text-white`;
export const secondary = `${btn} border border-line bg-white text-ink`;
export const danger = `${btn} border border-line bg-white text-red-800`;
/** The one button that is the next step. */
export const gold = `${btn} border border-[#d9b200] bg-gold text-ink`;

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

export type Reach = { email: string | null; phone: string | null; formUrl: string | null; formKind: 'contact' | 'donation' | null };

/** The ways to reach a company, in words, best route first. */
export const reachWords = (r: Reach) =>
  [r.formKind === 'donation' && 'Donation requests', r.email && 'Email', r.phone && 'Phone', r.formKind === 'contact' && 'Contact form'].filter(Boolean).join(', ');

/** Each channel on its own line with the action it allows. A donation/sponsorship request page is their preferred route, so it leads. */
export function ReachList({ r }: { r: Reach }) {
  const row = 'grid grid-cols-[9rem_1fr] items-baseline gap-3';
  const link = 'font-semibold text-tiger underline-offset-2 hover:underline';
  return (
    <dl className="flex flex-col gap-2 text-[14px]">
      {r.formUrl && r.formKind === 'donation' && (
        <div className={row}>
          <dt className="font-semibold">Donation requests</dt>
          <dd className="flex flex-col gap-0.5">
            <a href={r.formUrl} target="_blank" rel="noreferrer" className={link}>
              Open their donation request page
            </a>
            <span className="text-[13px] text-muted">They take sponsorship asks here: use it before emailing.</span>
          </dd>
        </div>
      )}
      {r.email && (
        <div className={row}>
          <dt className="font-semibold">Email</dt>
          <dd className="font-mono">{r.email}</dd>
        </div>
      )}
      {r.phone && (
        <div className={row}>
          <dt className="font-semibold">Phone</dt>
          <dd>
            <a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`} className={`${link} font-mono`}>
              {r.phone}
            </a>
          </dd>
        </div>
      )}
      {r.formUrl && r.formKind === 'contact' && (
        <div className={row}>
          <dt className="font-semibold">Contact form</dt>
          <dd>
            <a href={r.formUrl} target="_blank" rel="noreferrer" className={link}>
              Open their contact form
            </a>
          </dd>
        </div>
      )}
    </dl>
  );
}
