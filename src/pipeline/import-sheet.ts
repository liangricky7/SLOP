/**
 * Seed the store from the team's workbook, before any discovery.
 *   npx tsx --env-file=.env.local src/pipeline/import-sheet.ts [path/to/26-27 Sponsorships.xlsx]
 * Re-runnable: a company already in the store (by sameCompany) is skipped, never updated.
 */
import { basename } from 'node:path';
import { db } from '@/db';
import { identityOf, sameCompany, type CompanyIdentity } from '@/db/normalize';
import { emails, leads, sponsorships } from '@/db/schema';
import { boot } from '@/lib/key-prompt';
import { meaningOf, readSheet, seasonOfWorkbook, WORKBOOK } from '@/lib/sheet';

async function main() {
  await boot();
  const path = process.argv[2] ?? WORKBOOK;
  const season = seasonOfWorkbook(path);
  const rows = await readSheet(path);
  const known: CompanyIdentity[] = await db.select({ nameKey: leads.nameKey, domain: leads.domain }).from(leads);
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
      if (match < storedBefore) r.alreadyStored++;
      else r.skipped.push(`row ${row.row}: "${row.company}" repeats an earlier row`);
      continue;
    }

    // One company per transaction: a crash keeps every finished company, and a re-run picks up the rest.
    await db.transaction(async (tx) => {
      const [lead] = await tx
        .insert(leads)
        .values({
          companyName: row.company,
          website: row.website,
          ...id,
          provenance: { source: 'sheet', query: null, bucket: null, retrievedAt, ref: `${basename(path)} row ${row.row}` },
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
    });
    known.push(id);
    r.leads++;
    if (meaning.sent) r.sent++;
    if (meaning.sent && !row.date) r.sentNoDate++;
    if (meaning.sponsorship) r[meaning.sponsorship]++;
  }

  console.log(`${basename(path)} → season ${season}, ${rows.length} rows read`);
  console.log(`  new leads ${r.leads} · sent history ${r.sent} (${r.sentNoDate} without a date) · sponsors ${r.sponsor} · declined ${r.declined}`);
  console.log(`  already in the store ${r.alreadyStored}`);
  if (r.skipped.length) console.log(`  skipped ${r.skipped.length}:\n    ${r.skipped.join('\n    ')}`);
}

main().then(
  () => process.exit(0), // the pool would otherwise keep the process alive
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
