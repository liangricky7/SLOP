import { NextResponse, type NextRequest } from 'next/server';
import { finishSignIn } from '@/lib/auth';

// Dev sign-in: Google sends the browser back here with a one-time code.
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const result = code ? await finishSignIn(code) : 'failed';
  if (result === 'ok') {
    const res = NextResponse.redirect(new URL('/', request.url));
    res.headers.set('cache-control', 'private, no-store'); // it carries the session cookie: never cache it
    return res;
  }
  const why =
    result === 'refused'
      ? 'That Google account isn’t a SLOP member. Ask a member to add its address to ALLOWED_EMAILS.'
      : 'Sign-in didn’t finish. Try again.';
  return new NextResponse(`<!doctype html><title>SLOP</title><p style="font:14px system-ui;margin:4rem auto;max-width:28rem">${why} <a href="/">Back</a></p>`, {
    status: result === 'refused' ? 403 : 400,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' },
  });
}
