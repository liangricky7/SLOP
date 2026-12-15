'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signInUrl, signOut as end } from '@/lib/auth';

export async function signIn() {
  const h = await headers();
  redirect(await signInUrl(h.get('origin')!)); // Next requires Origin on every server action
}

export async function signOut() {
  await end(); // deleting the cookie re-renders the page
}
