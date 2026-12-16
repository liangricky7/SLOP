import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { memberDir } from '@/lib/anthropic';
import { LOGO, PROFILE_FIELDS, type Profile } from './signature';

/** A member's saved signature details, or null when they haven't filled them in (or the file is incomplete). */
export async function readProfile(email: string): Promise<Profile | null> {
  const raw = await readFile(path.join(memberDir(email), 'signature.json'), 'utf8').catch(() => '');
  try {
    const p = JSON.parse(raw) as Profile;
    return PROFILE_FIELDS.every(([k]) => typeof p[k] === 'string' && p[k].trim()) ? p : null;
  } catch {
    return null;
  }
}

/** The logo as a data URL, so a pasted email carries the image itself. */
export async function logoDataUrl(): Promise<string> {
  const png = await readFile(path.join(process.cwd(), 'public', LOGO)).catch(() => null);
  return png ? `data:image/png;base64,${png.toString('base64')}` : ''; // no logo file: the signature goes without it
}
