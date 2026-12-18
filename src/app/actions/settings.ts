'use server';

import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { revalidatePath } from 'next/cache';
import { guard } from '../guard';
import { parseRenewal, parseTemplate } from '@/pipeline/draft';
import { importSheet, reportText, type ImportReport } from '@/pipeline/import-sheet';
import { currentSeason, importableSeasons, isSeason } from '@/db/season';
import { members } from '@/lib/auth';
import { seasonOfWorkbook } from '@/lib/sheet';
import type { Result } from './companies';
import { PACKET } from '../packet/file';
import { memberDir, TEAM_DIR } from '@/lib/anthropic';
import { EDITABLE, EMAIL, FIXED, SLOT_WORDS, TEAM_ONLY, templateText, type Scope, type TemplateFields } from '../settings/files';
import { PROFILE_FIELDS, type Profile } from '../signature';

/**
 * Save About the team, Writing style or Returning-company lines: the member's own copy ('mine'), or the team default
 * every member without a copy uses ('team'). Templates save through saveTemplate. renewal.md is parsed first.
 */
export async function saveContext(file: string, text: string, scope: Scope): Promise<Result> {
  const me = await guard();
  if (!Object.hasOwn(FIXED, file)) return { ok: false, message: 'Not saved: SLOP doesn’t know that file.' };
  const name = FIXED[file].name;
  if (!text.trim()) return { ok: false, message: `Not saved: ${name} can’t be empty. SLOP needs it to search and write.` };
  try {
    if (file === 'renewal.md') parseRenewal(text);
  } catch (e) {
    // The parsers name the file for developers; members know it by name.
    return { ok: false, message: `Not saved: ${(e as Error).message.replace(/^context\/\S+?\.md:?\s*/, '')}` };
  }
  return write(file, text, name, scope, me.email);
}

async function write(file: string, text: string, name: string, scope: Scope, email: string): Promise<Result> {
  if (scope === 'mine' && file === TEAM_ONLY) return { ok: false, message: `Not saved: ${name} is the same for the whole team, so it can only be changed as the team default.` };
  const full = path.join(scope === 'team' ? TEAM_DIR : memberDir(email), file);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, text.replace(/\r\n/g, '\n'));
  revalidatePath('/settings');
  return { ok: true, message: scope === 'team' ? `Saved the team default of ${name}. Everyone without their own copy gets it from now on.` : `Saved your copy of ${name}. Your next drafts use it.` };
}

/**
 * Save an email template from the form. Code writes the file's format, so a member only ever sees fields
 * and [Fill-ins]; every rule Draft would trip on is checked here first, in words.
 */
export async function saveTemplate(file: string, f: TemplateFields, scope: Scope): Promise<Result> {
  const me = await guard();
  if (!EDITABLE.test(file) || !file.startsWith('templates/')) return { ok: false, message: 'Not saved: give the template a name with letters or numbers in it.' };
  const no = (m: string): Result => ({ ok: false, message: `Not saved: ${m}` });
  const fields: [string, string][] = [
    ['Name', f.pitch],
    ['When to use it', f.when],
    ['Fallback opening line', f.genericHook],
    ['Subject (knows Formula SAE)', f.knows.subject],
    ['Email (knows Formula SAE)', f.knows.body],
    ['Subject (new to Formula SAE)', f.fresh.subject],
    ['Email (new to Formula SAE)', f.fresh.body],
  ];
  const empty = fields.filter(([, v]) => !v.trim()).map(([k]) => k);
  if (empty.length) return no(`fill in ${empty.join(', ')}.`);
  for (const [k, v] of fields) {
    const unknown = [...v.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]).filter((w) => !(SLOT_WORDS as readonly string[]).includes(w));
    if (unknown.length) return no(`${k} has [${unknown[0]}], which SLOP can’t fill in. Use the buttons to add a fill-in.`);
    if (/\{\{|\}\}/.test(v)) return no(`${k} has {{ or }} in it. Use the buttons to add a fill-in.`);
    // The file's own markers: a line like this would split the template, and <!-- … --> would vanish.
    if (/^--- (knows|new-to)-fsae/m.test(v) || v.includes('<!--')) return no(`${k} has a line starting “--- ” or a “<!--”, which SLOP can’t store. Reword that line.`);
  }
  for (const [k, v] of [fields[2], fields[3], fields[5]]) if (v.includes('[Personal opening line]')) return no(`[Personal opening line] can only go in the email itself, not in ${k}.`);
  for (const [k, v] of [fields[4], fields[6]]) if (!v.includes('[Returning-company line]')) return no(`${k} needs [Returning-company line], so a company we’ve emailed before is reminded of it.`);

  const text = templateText(f);
  try {
    parseTemplate(path.basename(file, '.md'), text); // backstop: the same check Draft runs
  } catch (e) {
    return no((e as Error).message.replace(/^context\/\S+?\.md:?\s*/, ''));
  }
  return write(file, text, `the “${f.pitch.trim()}” template`, scope, me.email);
}

/** What the importing member sees before Import: counts, the owner column, and each sheet name with a suggested email. */
export type WorkbookReview = ImportReport & {
  seasonGuess: string | null;
  seasons: string[];
  members: string[];
  /** Sheet owner name → suggested email ('' = none found). */
  suggest: Record<string, string>;
};

function workbookFile(form: FormData): File | string {
  const f = form.get('file');
  return f instanceof File && /\.(xlsx|csv)$/i.test(f.name) ? f : 'That isn’t the sponsorship spreadsheet. Drop the Excel file named like “26-27 Sponsorships.xlsx”, or its “Potentail Sponsors” tab saved as a CSV.';
}

const opened = (e: unknown) => {
  const m = (e as Error).message;
  return /zip|central directory/i.test(m) ? 'that file couldn’t be opened as an Excel spreadsheet.' : m;
};

/** The owner column the member picked: '' = none, absent = guess. */
const ownerColumnOf = (form: FormData) => {
  const c = form.get('ownerColumn');
  return typeof c === 'string' ? c || null : undefined;
};

/** Step 1: read the workbook and count what Import would do. Writes nothing. */
export async function reviewWorkbook(form: FormData): Promise<{ ok: true; message: string; review: WorkbookReview } | { ok: false; message: string }> {
  await guard();
  const f = workbookFile(form);
  if (typeof f === 'string') return { ok: false, message: f };
  let seasonGuess: string | null = null;
  try {
    seasonGuess = seasonOfWorkbook(f.name);
  } catch {}
  try {
    const r = await importSheet(await f.arrayBuffer(), f.name, { season: seasonGuess ?? currentSeason(), ownerColumn: ownerColumnOf(form), dryRun: true });
    const team = members();
    const suggest = Object.fromEntries(Object.keys(r.ownerNames).map((n) => [n, suggestEmail(n, team)]));
    return { ok: true, message: '', review: { ...r, seasonGuess, seasons: importableSeasons(), members: team, suggest } };
  } catch (e) {
    return { ok: false, message: `Not imported: ${opened(e)}` };
  }
}

/** An address is itself; "Sam Lee" is the one member address containing "sam", if exactly one does. */
function suggestEmail(name: string, team: string[]): string {
  if (EMAIL.test(name)) return name.toLowerCase();
  const first = name.toLowerCase().split(/[\s,/&]+/)[0]?.replace(/[^a-z]/g, '');
  const hits = first && first.length > 2 ? team.filter((e) => e.split('@')[0].replace(/[^a-z]/g, '').includes(first)) : [];
  return hits.length === 1 ? hits[0] : '';
}

/** Step 2: import the workbook for the season and owners the member confirmed. Read in memory, never written anywhere. */
export async function importWorkbook(form: FormData): Promise<Result> {
  const me = await guard();
  const f = workbookFile(form);
  if (typeof f === 'string') return { ok: false, message: f };
  const season = String(form.get('season') ?? '');
  if (!isSeason(season)) return { ok: false, message: 'Not imported: pick which season this spreadsheet is for.' };
  let owners: Record<string, string | null> = {};
  try {
    owners = JSON.parse(String(form.get('owners') ?? '{}'));
  } catch {}
  if (!owners || typeof owners !== 'object' || Array.isArray(owners)) return { ok: false, message: 'Not imported: the owner list didn’t come through. Try again.' };
  for (const [name, email] of Object.entries(owners)) {
    if (email === null) continue; // dropped: those companies stay unowned
    const e = String(email).trim().toLowerCase();
    if (!EMAIL.test(e)) return { ok: false, message: `Not imported: “${email}” for ${name} isn’t an email address. Fix it, or choose Leave unowned.` };
    owners[name] = e;
  }
  // One import at a time per server, and not during a Search: each reads the store once before inserting,
  // so two at once would insert the same company twice. Same globalThis pattern as Search's lock.
  const g = globalThis as { slopImporting?: string; slopSearching?: string };
  const busy = g.slopImporting ?? g.slopSearching;
  if (busy) return { ok: false, message: `Not imported: ${busy} is importing or searching right now. Try again when it finishes.` };
  g.slopImporting = me.email;
  try {
    const r = await importSheet(await f.arrayBuffer(), f.name, { season, owners, ownerColumn: ownerColumnOf(form) });
    revalidatePath('/', 'layout');
    return { ok: true, message: reportText(f.name, r) };
  } catch (e) {
    return { ok: false, message: `Not imported: ${opened(e)}` };
  } finally {
    g.slopImporting = undefined;
  }
}

/** Replace the sponsorship packet with a dropped PDF. Checked by its first bytes, not just its name. */
export async function savePacket(form: FormData): Promise<Result> {
  await guard();
  const f = form.get('file');
  if (!(f instanceof File)) return { ok: false, message: 'Not saved: no file arrived. Try again.' };
  const bytes = Buffer.from(await f.arrayBuffer());
  if (bytes.subarray(0, 5).toString() !== '%PDF-') return { ok: false, message: 'Not saved: that isn’t a PDF. Export the packet as a PDF and drop that.' };
  // Write beside it, then swap: a download during the upload gets the old packet whole, never half of the new one.
  await writeFile(`${PACKET}.uploading`, bytes);
  await rename(`${PACKET}.uploading`, PACKET);
  revalidatePath('/', 'layout');
  return { ok: true, message: `Saved ${f.name}. Members can now download it beside Copy email.` };
}

/** Drop the member's own copy, so they use the team default again. Touches only their copy. */
export async function dropMyCopy(file: string): Promise<Result> {
  const me = await guard();
  if (!EDITABLE.test(file)) return { ok: false, message: 'Nothing to reset.' };
  await rm(path.join(memberDir(me.email), file), { force: true });
  revalidatePath('/settings');
  return { ok: true, message: 'Your copy is gone. You use the team default again.' };
}

/** Save the member's signature details. Only their own; nobody edits another member's. */
export async function saveSignature(p: Profile): Promise<Result> {
  const me = await guard();
  const clean = Object.fromEntries(PROFILE_FIELDS.map(([k]) => [k, String(p[k] ?? '').replace(/\s+/g, ' ').trim()])) as Profile;
  const missing = PROFILE_FIELDS.filter(([k]) => !clean[k]).map(([, label]) => label);
  if (missing.length) return { ok: false, message: `Not saved: fill in ${missing.join(', ')}.` };
  await mkdir(memberDir(me.email), { recursive: true });
  await writeFile(path.join(memberDir(me.email), 'signature.json'), JSON.stringify(clean, null, 2));
  revalidatePath('/', 'layout');
  return { ok: true, message: 'Saved. Copy email now adds this signature to your emails.' };
}
