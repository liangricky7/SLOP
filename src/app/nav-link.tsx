'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';

export function NavLink({ href, label, hint, count, step }: { href: string; label: string; hint: string; count?: number; step?: number }) {
  const on = usePathname().startsWith(href);
  return (
    <Link
      href={href}
      aria-current={on ? 'page' : undefined}
      className={`grid grid-cols-[1.25rem_1fr_auto] gap-x-1.5 rounded-md px-2.5 py-2 ${on ? 'bg-tiger-tint shadow-[inset_3px_0_0_var(--color-tiger)]' : 'hover:bg-paper'}`}
    >
      <span aria-hidden className={`pt-px text-[13px] font-bold ${on ? 'text-tiger' : 'text-muted'}`}>{step ?? ''}</span>
      <span className={`font-semibold ${on ? 'text-tiger' : 'text-ink'}`}>{label}</span>
      {count === undefined ? <LinkPending /> : <Count n={count} />}
      <span className="col-start-2 col-end-4 text-[13px] leading-tight text-muted">{hint}</span>
    </Link>
  );
}

/** The count, or the loading dot while this link's page loads (clicks used to look ignored for ~2s). */
function Count({ n }: { n: number }) {
  const { pending } = useLinkStatus();
  return pending ? <LinkPending /> : <span className="font-semibold text-muted">{n}</span>;
}

/** Inside a Link: a pulsing dot while its page loads. data-pending also lets CSS fade what's being replaced. */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span data-pending role="status" aria-label="Loading" className="mt-1.5 size-2 shrink-0 animate-pulse rounded-full bg-tiger" /> : <span />;
}
