import { createServerClient, type CookieMethodsServer } from '@supabase/ssr';
import type { User } from '@supabase/supabase-js';
import { cookies, headers } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';

/**
 * The only module that knows how a member signs in. Everything else gets
 * { email, name } from here and stores the email, so swapping in the
 * TigerRacing system's identity later changes this file (and the callback
 * route) alone.
 *
 * Dev-only: Supabase Auth with Google, server-side. Members = ALLOWED_EMAILS.
 */
export type Member = { email: string; name: string };

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/** False until the Supabase Auth env is filled in; until then the stand-in below runs. */
export const signInReady = Boolean(SUPABASE_URL && SUPABASE_KEY);

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Who may sign in, by email. */
export const members = () =>
  (process.env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

/** A member = a confirmed Google account whose address is on ALLOWED_EMAILS (not a self-made email/password user). */
function memberEmail(user: User | null): string | null {
  const email = user?.email?.toLowerCase();
  return email && user?.app_metadata?.provider === 'google' && user.email_confirmed_at && members().includes(email) ? email : null;
}

function supabase(cookieMethods: CookieMethodsServer) {
  return createServerClient(SUPABASE_URL!, SUPABASE_KEY!, { cookies: cookieMethods });
}

/** A client over this request's cookies (server components, actions, route handlers). */
async function fromCookies() {
  const store = await cookies();
  return supabase({
    getAll: () => store.getAll(),
    setAll: (list) => {
      try {
        for (const { name, value, options } of list) store.set(name, value, options);
      } catch {
        // A server component can't set cookies; the proxy refresh below already did.
      }
    },
  });
}

export async function currentMember(): Promise<Member | null> {
  if (!signInReady) {
    // ponytail: stand-in until the Supabase Auth env is set: the first ALLOWED_EMAILS entry is "you",
    // one person per server. refreshSession refuses non-local hosts, so a DNS-rebinding page can't be "you".
    const email = members()[0];
    // Again here, not only in the proxy: its matcher skips paths with a dot.
    return email && LOCAL_HOST.test((await headers()).get('host') ?? '') ? { email, name: email.split('@')[0] } : null;
  }
  // getUser() checks the token with Supabase; never trust the cookie alone.
  const { data } = await (await fromCookies()).auth.getUser();
  const email = memberEmail(data.user);
  if (!email) return null;
  return { email, name: String(data.user?.user_metadata?.full_name || email.split('@')[0]) };
}

/** Where to send the browser to sign in with Google. */
export async function signInUrl(origin: string): Promise<string> {
  const { data, error } = await (await fromCookies()).auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${origin}/auth/callback` },
  });
  if (error || !data.url) throw new Error('Google sign-in isn’t available. Check the Google provider in Supabase.');
  return data.url;
}

/** Finish the Google round trip; anyone not in ALLOWED_EMAILS is signed straight back out. */
export async function finishSignIn(code: string): Promise<'ok' | 'refused' | 'failed'> {
  const client = await fromCookies();
  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error || !data.user) return 'failed';
  if (memberEmail(data.user)) return 'ok';
  await client.auth.signOut();
  return 'refused';
}

export async function signOut(): Promise<void> {
  if (signInReady) await (await fromCookies()).auth.signOut();
}

/** Runs in src/proxy.ts on every page request: refreshes an expiring session into the response's cookies. */
export async function refreshSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });
  if (!signInReady) {
    // The stand-in trusts whoever asks, so only this machine may ask (blocks DNS rebinding: evil.test → 127.0.0.1).
    return LOCAL_HOST.test(request.headers.get('host') ?? '') ? response : new NextResponse('SLOP answers only on localhost until Google sign-in is set up.', { status: 403 });
  }
  await supabase({
    getAll: () => request.cookies.getAll(),
    setAll: (list, headers) => {
      for (const { name, value } of list) request.cookies.set(name, value);
      response = NextResponse.next({ request });
      for (const { name, value, options } of list) response.cookies.set(name, value, options);
      for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, v);
    },
  }).auth.getUser();
  return response;
}
