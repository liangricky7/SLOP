/**
 * Seed the store from the team's workbook, before any discovery.
 *   npx tsx --env-file=.env.local src/pipeline/import-sheet.ts [path/to/26-27 Sponsorships.xlsx]
 * Re-runnable: a company already in the store (by sameCompany) is not inserted again. If Discover found it first,
 * it still gets this season's sheet history (sent email, sponsorship) and the sheet's notes, each at most once.
 */
import { basename } from 'node:path';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { identityOf, sameCompany, type CompanyIdentity } from '@/db/normalize';
import { emails, leads, sponsorships } from '@/db/schema';
import { run } from '@/lib/key-prompt';
import { meaningOf, readSheet, seasonOfWorkbook, WORKBOOK } from '@/lib/sheet';

/** Import one workbook: a path on this machine, or an uploaded copy's bytes plus its file name. Returns the report. */
export async function importSheet(source: string | ArrayBuffer, name = typeof source === 'string' ? basename(source) : ''): Promise<string> {
  const season = seasonOfWorkbook(name);
  const rows = await readSheet(source, name);
  const known: (CompanyIdentity & { id: string })[] = await db.select({ id: leads.id, nameKey: leads.nameKey, domain: leads.domain }).from(leads);
  const storedBefore = known.length;
  const retrievedAt = new Date().toISOString();
  const r = { leads: 0, sent: 0, sponsor: 0, declined: 0, alreadyStored: 0, sentNoDate: 0, skipped: [] as string[] };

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
    if (match >= 0) {
      if (match >= storedBefore) {
        r.skipped.push(`row ${row.row}: "${row.company}" repeats an earlier row`);
        continue;
      }
      // Found by Discover first (or imported on an earlier run): keep the sheet's record of it, or a current
      // sponsor would look uncontacted and draftable. Each write is guarded, so a re-run adds nothing.
      const leadId = known[match].id;
      await db.transaction(async (tx) => {
        await tx
          .update(leads)
          .set({ sheetRow: row.row, notes: row.notes, sponsorAsk: row.value, contactMethod: row.contactMethod, locality: row.locality })
          .where(and(eq(leads.id, leadId), isNull(leads.sheetRow)));
        if (meaning.sent) {
          const [had] = await tx
            .select({ id: emails.id })
            .from(emails)
            .where(and(eq(emails.leadId, leadId), eq(emails.season, season), inArray(emails.status, ['sent', 'replied'])));
          if (!had) await tx.insert(emails).values({ leadId, status: 'sent', sentAt: row.date, season });
        }
        if (meaning.sponsorship) await tx.insert(sponsorships).values({ leadId, season, status: meaning.sponsorship }).onConflictDoNothing();
      });
      r.alreadyStored++;
      continue;
    }

    // One company per transaction: a crash keeps every finished company, and a re-run picks up the rest.
    const leadId = await db.transaction(async (tx) => {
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
          status: 'accepted', // pre-vetted by the team; unowned until Take over
        })
        .returning({ id: leads.id });
      if (meaning.sent) await tx.insert(emails).values({ leadId: lead.id, status: 'sent', sentAt: row.date, season });
      if (meaning.sponsorship) await tx.insert(sponsorships).values({ leadId: lead.id, season, status: meaning.sponsorship });
      return lead.id;
    });
    known.push({ ...id, id: leadId });
    r.leads++;
    if (meaning.sent) r.sent++;
    if (meaning.sent && !row.date) r.sentNoDate++;
    if (meaning.sponsorship) r[meaning.sponsorship]++;
  }

  return [
    `${name} → season ${season}, ${rows.length} rows read`,
    `  new leads ${r.leads} · sent history ${r.sent} (${r.sentNoDate} without a date) · sponsors ${r.sponsor} · declined ${r.declined}`,
    `  already in the store ${r.alreadyStored} (sheet history added where missing)`,
    ...(r.skipped.length ? [`  skipped ${r.skipped.length}:\n    ${r.skipped.join('\n    ')}`] : []),
  ].join('\n');
}

if (process.argv[1]?.endsWith('import-sheet.ts')) run(async () => console.log(await importSheet(process.argv[2] ?? WORKBOOK)));
