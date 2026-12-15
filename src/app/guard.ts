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
  if (!me) throw new Error('No member: put your email in ALLOWED_EMAILS in .env.local.');
  return me;
}
