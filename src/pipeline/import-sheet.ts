/**
 * Seed the store from the team's workbook, before any discovery.
 *   npx tsx --env-file=.env.local src/pipeline/import-sheet.ts [path/to/26-27 Sponsorships.xlsx]
 * The terminal run takes the season from the file name and assigns no owners; Settings → Import asks for both.
 * Re-runnable: a company already in the store (by sameCompany) is not inserted again. If Discover found it first,
 * it still gets this season's sheet history (sent email, sponsorship) and the sheet's notes, each at most once.
 */
import { basename } from 'node:path';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { identityOf, sameCompany, type CompanyIdentity } from '@/db/normalize';
import { emails, leads, sponsorships } from '@/db/schema';
import { dateInSeason, isSeason } from '@/db/season';
import { run } from '@/lib/key-prompt';
import { meaningOf, readSheet, seasonOfWorkbook, WORKBOOK } from '@/lib/sheet';

export type ImportOptions = {
  season: string;
  /** Sheet owner name → member email. A name missing here, or mapped to null, leaves its companies unowned. */
  owners?: Record<string, string | null>;
  /** The owner column's header; undefined = guess it, null = none. */
  ownerColumn?: string | null;
  /** Count what would happen and write nothing: the review screen before Import. */
  dryRun?: boolean;
};

export type ImportReport = {
  season: string;
  rowsRead: number;
  leads: number;
  sent: number;
  sentNoDate: number;
  sponsor: number;
  declined: number;
  alreadyStored: number;
  /** Rows naming a company an earlier row already named: their history and notes are merged into it. */
  repeats: number;
  /** Rows given an owner (new leads, and stored leads that had none). */
  owned: number;
  skipped: string[];
  /** Repeated rows whose sponsor status disagrees with the first row's: the first one is kept, so a member should check. */
  conflicts: string[];
  headers: string[];
  ownerColumn: string | null;
  /** Each owner name in the sheet and how many importable rows name it. */
  ownerNames: Record<string, number>;
};

/** Import one workbook: a path on this machine, or an uploaded copy's bytes plus its file name. */
export async function importSheet(source: string | ArrayBuffer, name: string, opts: ImportOptions): Promise<ImportReport> {
  const { season, owners = {}, dryRun = false } = opts;
  if (!isSeason(season)) throw new Error(`"${season}" isn't a season. Use the form 2026-27.`);
  const { rows, headers, ownerColumn } = await readSheet(source, name, opts.ownerColumn);
  const known: (CompanyIdentity & { id: string })[] = await db.select({ id: leads.id, nameKey: leads.nameKey, domain: leads.domain }).from(leads);
  const storedBefore = known.length;
  const retrievedAt = new Date().toISOString();
  const r: ImportReport = { season, rowsRead: rows.length, leads: 0, sent: 0, sentNoDate: 0, sponsor: 0, declined: 0, alreadyStored: 0, repeats: 0, owned: 0, skipped: [], conflicts: [], headers, ownerColumn, ownerNames: Object.create(null) };
  const firstRow = new Map<string, { row: number; status: string | null; sponsorship: string | null }>(); // lead id → the row that set its sponsorship
  const storedSeen = new Set<string>();

  for (const row of rows) {
    const meaning = meaningOf(row.status);
    if (!meaning) {
      r.skipped.push(`row ${row.row}: unknown status "${row.status ?? ''}"`);
      continue;
    }
    let id: CompanyIdentity;
    try {
      id = identityOf(row.company, row.website);
    } catch (e) {
      r.skipped.push(`row ${row.row}: ${(e as Error).message}`);
      continue;
    }
    const match = known.findIndex((k) => sameCompany(k, id));
    if (row.owner) r.ownerNames[row.owner] = (r.ownerNames[row.owner] ?? 0) + 1;
    const date = row.date && !(row.date instanceof Date) ? dateInSeason(row.date.month, row.date.day, season) : row.date;
    // An email nobody has signed in with yet is kept: that member owns these once they join.
    const owner = (row.owner && Object.hasOwn(owners, row.owner) && owners[row.owner]) || null;

    if (match >= 0) {
      // Already stored (Discover, an earlier run, or a row above): only fill in what's missing, or a current sponsor
      // would look uncontacted and draftable. Every write is guarded, so a re-run adds nothing.
      const leadId = known[match].id;
      if (match >= storedBefore) r.repeats++;
      else if (!storedSeen.has(leadId)) r.alreadyStored++; // once per company, however many rows name it
      storedSeen.add(leadId);
      const first = firstRow.get(leadId);
      if (first && meaning.sponsorship && first.sponsorship !== meaning.sponsorship)
        r.conflicts.push(`row ${row.row}: "${row.company}" is "${row.status}" here but "${first.status}" in row ${first.row}; row ${first.row} was kept`);
      if (!first) firstRow.set(leadId, { row: row.row, status: row.status, sponsorship: meaning.sponsorship });
      if (dryRun) continue;
      await db.transaction(async (tx) => {
        await tx
          .update(leads)
          .set({ sheetRow: row.row, notes: row.notes, sponsorAsk: row.value, contactMethod: row.contactMethod, locality: row.locality })
          .where(and(eq(leads.id, leadId), isNull(leads.sheetRow)));
        // Only a lead nobody owns yet: the sheet never takes a company from the member working it in SLOP.
        if (owner) {
          const got = await tx.update(leads).set({ ownerEmail: owner }).where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), isNull(leads.ownerEmail))).returning({ id: leads.id });
          r.owned += got.length;
        }
        if (meaning.sent) {
          const [had] = await tx
            .select({ id: emails.id })
            .from(emails)
            .where(and(eq(emails.leadId, leadId), eq(emails.season, season), inArray(emails.status, ['sent', 'replied'])));
          if (!had) await tx.insert(emails).values({ leadId, status: 'sent', sentAt: date, season });
        }
        if (meaning.sponsorship) await tx.insert(sponsorships).values({ leadId, season, status: meaning.sponsorship }).onConflictDoNothing();
      });
      continue;
    }

    // One company per transaction: a crash keeps every finished company, and a re-run picks up the rest.
    const leadId = dryRun
      ? `dry-${row.row}`
      : await db.transaction(async (tx) => {
          const [lead] = await tx
            .insert(leads)
            .values({
              companyName: row.company,
              website: row.website,
              ...id,
              provenance: { source: 'sheet', query: null, bucket: null, retrievedAt, ref: `${name} row ${row.row}` },
              sheetRow: row.row,
              notes: row.notes,
              sponsorAsk: row.value,
              contactMethod: row.contactMethod,
              locality: row.locality,
              status: 'accepted', // pre-vetted by the team
              ownerEmail: owner, // the member the sheet names, as the importer matched it; null = unowned until Take over
            })
            .returning({ id: leads.id });
          if (meaning.sent) await tx.insert(emails).values({ leadId: lead.id, status: 'sent', sentAt: date, season });
          if (meaning.sponsorship) await tx.insert(sponsorships).values({ leadId: lead.id, season, status: meaning.sponsorship });
          return lead.id;
        });
    known.push({ ...id, id: leadId });
    firstRow.set(leadId, { row: row.row, status: row.status, sponsorship: meaning.sponsorship });
    r.leads++;
    if (owner) r.owned++;
    if (meaning.sent) r.sent++;
    if (meaning.sent && !row.date) r.sentNoDate++;
    if (meaning.sponsorship) r[meaning.sponsorship]++;
  }
  return r;
}

/** The report as lines, for the terminal and the Import result. */
export function reportText(name: string, r: ImportReport): string {
  return [
    `${name} → season ${r.season}, ${r.rowsRead} rows read`,
    `  new leads ${r.leads} · sent history ${r.sent} (${r.sentNoDate} without a date) · sponsors ${r.sponsor} · declined ${r.declined}`,
    `  already in the store ${r.alreadyStored} (sheet history added where missing) · repeated rows merged ${r.repeats}`,
    `  given an owner ${r.owned}`,
    ...(r.conflicts.length ? [`  status conflicts ${r.conflicts.length} (check these):\n    ${r.conflicts.join('\n    ')}`] : []),
    ...(r.skipped.length ? [`  skipped ${r.skipped.length}:\n    ${r.skipped.join('\n    ')}`] : []),
  ].join('\n');
}

if (process.argv[1]?.endsWith('import-sheet.ts'))
  run(async () => {
    const path = process.argv[2] ?? WORKBOOK;
    console.log(reportText(basename(path), await importSheet(path, basename(path), { season: seasonOfWorkbook(path), ownerColumn: null })));
  });
