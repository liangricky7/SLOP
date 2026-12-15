import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { connection } from 'next/server';
import { hasKey } from '@/lib/keys';
import { KeyGate } from './key-gate';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'Sponsorship Lead Outreach Pipeline',
};

// The layout swaps the whole UI for the key gate, but per the Next docs a layout
// does NOT stop pages or actions from running. Anything that reads or writes data
// must check access itself, at the data layer (see CLAUDE.md, API key gate).
// connection() opts every route out of static prerendering, so the gate is
// never baked into build output with whatever key state the build had.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en" className={inter.variable}>
      <body className="bg-zinc-50 font-sans text-zinc-900 antialiased">
        {hasKey() ? children : <KeyGate />}
      </body>
    </html>
  );
}
