import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

/**
 * The only place a database connection is built. One pool per process; the
 * Next server and each tsx script get their own and cooperate through the data.
 */

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env.local and fill it in.');

// Survives Next dev HMR, which would otherwise open a new pool on every save.
const g = globalThis as unknown as { slopSql?: postgres.Sql };
// prepare: false — Supabase's transaction pooler can't hold prepared statements.
g.slopSql ??= postgres(url, { prepare: false, max: 5 });

export const db = drizzle(g.slopSql, { schema });
export { schema };
