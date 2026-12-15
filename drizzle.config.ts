import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');

// drizzle-kit uses prepared statements, which Supabase's transaction pooler (6543)
// mixes up between connections. Its session pooler on the same host (5432) doesn't.
// ponytail: port swap assumes Supabase's pooler URL; add a DIRECT_URL if the host changes.
const url = (process.env.DATABASE_URL ?? '').replace(/\.pooler\.supabase\.com:6543\//, '.pooler.supabase.com:5432/');

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  dbCredentials: { url },
});
