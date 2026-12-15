'use server';

import { revalidatePath } from 'next/cache';
import { clearKey, hasKey, setKey } from '@/lib/keys';
import { guard } from '../guard';

/**
 * Accept the key typed into the gate.
 *
 * The value crosses the wire once, into `setKey`, and stops there. It is never
 * echoed back, never stored in a cookie or session, never persisted.
 */
export async function unlock(formData: FormData): Promise<void> {
  if (hasKey()) await guard(); // only the first unlock is open to anyone; replacing a working key takes a member
  setKey(String(formData.get('k') ?? ''));
  revalidatePath('/', 'layout');
}

/** Drop the key. Next request re-renders the gate. */
export async function lock(): Promise<void> {
  await guard();
  clearKey();
  revalidatePath('/', 'layout');
}
