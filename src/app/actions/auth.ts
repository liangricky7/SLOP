'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { signInUrl, signOut as end } from '@/lib/auth';

export async function signIn() {
  const h = await headers();
  redirect(await signInUrl(h.get('origin') ?? `http://${h.get('host')}`));
}

export async function signOut() {
  await end();
  revalidatePath('/', 'layout');
}
