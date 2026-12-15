import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');

// drizzle-kit uses prepared statements, which Supabase's transaction pooling (6543)
// mixes up between connections. Session mode / direct (5432, same host) doesn't.
// ponytail: assumes a Supabase host; add a DIRECT_URL if the database moves.
let url = process.env.DATABASE_URL ?? '';
if (url) {
  const u = new URL(url);
  if (/\.supabase\.(com|co)$/i.test(u.hostname) && u.port === '6543') u.port = '5432';
  url = u.href;
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  dbCredentials: { url },
});
