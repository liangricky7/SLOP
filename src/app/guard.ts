import { sql } from 'drizzle-orm';
import { currentMember, type Member } from '@/lib/auth';
import { hasKey } from '@/lib/keys';

/**
 * The data-layer guard. Every page that reads data and every server action
 * calls this first: the layout only hides the UI, it doesn't stop a page or
 * an action from running.
 */
export async function guard(): Promise<Member> {
  if (!hasKey()) throw new Error('SLOP is locked. Unlock it with the API key first.');
  const me = await currentMember();
  if (!me) throw new Error('Not signed in as a member. Sign in again (or, before Google sign-in is set up, put your email in ALLOWED_EMAILS).');
  return me;
}

/** A rejection can be undone only by whoever made it, and only this long after (SQL, compared with rejected_at). */
export const UNDO_WINDOW = sql`now() - interval '10 minutes'`;
