'use server';

import { revalidatePath } from 'next/cache';
import { setKey, clearKey } from '@/lib/keys';

/**
 * Accept the key typed into the gate.
 *
 * The value crosses the wire once, into `setKey`, and stops there. It is never
 * echoed back, never stored in a cookie or session, never persisted.
 */
export async function unlock(formData: FormData): Promise<void> {
  setKey(String(formData.get('k') ?? ''));
  revalidatePath('/', 'layout');
}

/** Drop the key. Next request re-renders the gate. */
export async function lock(): Promise<void> {
  clearKey();
  revalidatePath('/', 'layout');
}
