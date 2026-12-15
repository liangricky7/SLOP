import { refreshSession } from '@/lib/auth';

// Dev sign-in only: keeps the Supabase session fresh (server components can't write cookies).
export const proxy = refreshSession;

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)'] };
