import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { connection } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from '@/db';
import { leads } from '@/db/schema';
import { currentMember, signInReady } from '@/lib/auth';
import { signIn, signOut } from './actions/auth';
import { hasKey } from '@/lib/keys';
import { lock } from './actions/key';
import { KeyGate } from './key-gate';
import { NavLink } from './nav-link';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'Sponsorship Lead Outreach Pipeline',
};

// The layout swaps the whole UI for the key gate, but per the Next docs a layout
// does NOT stop pages or actions from running. Anything that reads or writes data
// must check access itself: src/app/guard.ts.
// connection() opts every route out of static prerendering, so the gate is
// never baked into build output with whatever key state the build had.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en" className={inter.variable}>
      <body className="bg-zinc-50 font-sans text-sm text-zinc-900 antialiased">
        {hasKey() ? <Shell>{children}</Shell> : <KeyGate />}
      </body>
    </html>
  );
}

async function Shell({ children }: { children: React.ReactNode }) {
  const me = await currentMember();
  if (!me) {
    return (
      <main className="mx-auto mt-24 max-w-md rounded-lg border border-zinc-200 bg-white p-6">
        <h1 className="text-base font-semibold">Who are you?</h1>
        {signInReady ? (
          <form action={signIn} className="mt-3 flex flex-col gap-3">
            <p className="text-zinc-700">Sign in so decisions and ownership have your name on them. Only team members listed in ALLOWED_EMAILS get in.</p>
            <button className="self-start rounded-md bg-tiger px-3 py-1.5 font-semibold text-white hover:bg-tiger/90">Sign in with Google</button>
          </form>
        ) : (
          <p className="mt-2 text-zinc-700">
            Google sign-in needs <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> in{' '}
            <code>.env.local</code>. Until then, put your email in <code>ALLOWED_EMAILS</code>; the first address is treated as you.
          </p>
        )}
      </main>
    );
  }
  const [n] = await db
    .select({
      curate: sql<number>`count(*) filter (where ${leads.status} = 'discovered' and ${leads.relevance} is not null)`.mapWith(Number),
      mine: sql<number>`count(*) filter (where ${leads.status} = 'accepted' and ${leads.ownerEmail} = ${me.email})`.mapWith(Number),
    })
    .from(leads);
  return (
    <div className="flex min-h-screen">
      <nav aria-label="Main" className="sticky top-0 flex h-screen w-56 shrink-0 flex-col gap-1 border-r border-zinc-200 bg-white px-3 py-5">
        <div className="flex items-center gap-2 px-2.5 pb-4 text-[15px] font-bold tracking-wide">
          <span className="size-2.5 rounded-sm bg-tiger" aria-hidden />
          SLOP
        </div>
        <NavLink href="/curate" label="Curate" count={n.curate} />
        <NavLink href="/drafts" label="Drafts" count={n.mine} />
        <NavLink href="/companies" label="Companies" />
        <div className="mt-auto flex flex-col gap-2 border-t border-zinc-200 px-2.5 pt-3 text-xs leading-relaxed text-zinc-600">
          <p>
            You are <strong className="text-zinc-800">{me.email}</strong>
            {signInReady ? '.' : ' (dev stand-in, not real sign-in).'}
          </p>
          {signInReady && (
            <form action={signOut}>
              <button className="font-semibold text-tiger hover:underline">Sign out</button>
            </form>
          )}
          <p>SLOP never sends email. You paste into Gmail and mark it sent here.</p>
          <form action={lock}>
            <button className="font-semibold text-tiger hover:underline">Lock (forget the API key)</button>
          </form>
        </div>
      </nav>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
