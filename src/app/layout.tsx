import type { Metadata } from 'next';
import { Barlow } from 'next/font/google';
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
import { Mark, primary } from './ui';
import './globals.css';

const barlow = Barlow({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-barlow' });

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
    <html lang="en" className={barlow.variable}>
      <body className="bg-paper font-sans text-[15px] leading-snug text-ink antialiased">
        {hasKey() ? <Shell>{children}</Shell> : <KeyGate />}
      </body>
    </html>
  );
}

async function Shell({ children }: { children: React.ReactNode }) {
  const me = await currentMember();
  if (!me) {
    return (
      <main className="mx-auto mt-24 flex max-w-md flex-col gap-3 rounded-lg border border-line bg-white p-7">
        <Mark />
        <h1 className="text-xl font-bold">Sign in to continue</h1>
        {signInReady ? (
          <form action={signIn} className="flex flex-col gap-4">
            <p className="text-muted">Your name goes on every lead you claim and every email you approve. Only team members on the allowed list get in.</p>
            <button className={`${primary} self-start`}>Sign in with Google</button>
          </form>
        ) : (
          <p className="text-muted">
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
      <nav aria-label="Main" className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line bg-white px-3 py-5">
        <div className="px-2.5 pb-6">
          <Mark />
        </div>
        <p className="px-2.5 pb-1.5 text-[13px] font-semibold text-muted">Outreach</p>
        <div className="flex flex-col gap-0.5">
          <NavLink href="/curate" step={1} label="Search" hint="Find companies, accept or reject them" count={n.curate} />
          <NavLink href="/drafts" step={2} label="Accepted leads" hint="Find a contact, draft, approve, send" count={n.mine} />
        </div>
        <p className="px-2.5 pb-1.5 pt-6 text-[13px] font-semibold text-muted">Records</p>
        <NavLink href="/companies" label="Companies" hint="Who was emailed and who sponsors, by season" />
        <NavLink href="/settings" label="Settings" hint="Your signature and templates, team info, packet" />
        <div className="mt-auto flex flex-col gap-2 border-t border-line px-2.5 pt-3 text-[13px] text-muted">
          <p>
            Signed in as <strong className="font-semibold text-ink">{me.email}</strong>
            {signInReady ? '' : ' (test sign-in)'}
          </p>
          <div className="flex gap-4">
            {signInReady && (
              <form action={signOut}>
                <button className="font-semibold text-tiger hover:underline">Sign out</button>
              </form>
            )}
            <form action={lock}>
              <button className="font-semibold text-tiger hover:underline" title="Forget the API key. Someone has to enter it again before SLOP works.">
                Lock SLOP
              </button>
            </form>
          </div>
        </div>
      </nav>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

