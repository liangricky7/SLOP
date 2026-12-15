'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function NavLink({ href, label, count }: { href: string; label: string; count?: number }) {
  const on = usePathname().startsWith(href);
  return (
    <Link
      href={href}
      aria-current={on ? 'page' : undefined}
      className={`flex justify-between rounded-md px-2.5 py-2 ${on ? 'bg-tiger-tint font-semibold text-tiger' : 'font-medium text-zinc-700 hover:bg-zinc-100'}`}
    >
      {label}
      {count !== undefined && <span className="tabular-nums text-zinc-600">{count}</span>}
    </Link>
  );
}
