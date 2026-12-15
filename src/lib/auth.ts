/**
 * The only module that knows how a member signs in. Everything else gets
 * { email, name } from here and stores the email, so swapping in the
 * TigerRacing system's identity later changes this file alone.
 */
export type Member = { email: string; name: string };

// ponytail: stand-in until dev Google sign-in lands (v0.1): the first ALLOWED_EMAILS entry is "you",
// so it's one person per server. Safe only because the server listens on localhost.
export async function currentMember(): Promise<Member | null> {
  const email = process.env.ALLOWED_EMAILS?.split(',')[0]?.trim().toLowerCase();
  return email ? { email, name: email.split('@')[0] } : null;
}
