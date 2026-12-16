import { basename } from 'node:path';
import ExcelJS from 'exceljs';

/** The team's outreach workbook. v1 only reads it: never write, rename or re-save it. */
export const WORKBOOK = `${process.env.HOME}/Library/CloudStorage/OneDrive-LouisianaStateUniversity/MIE Global-TigerRacing - 2027/Administration/Finances + Sponsorships/Sponsorship Forms/Sponsorships Excel + Packet/26-27 Sponsorships.xlsx`;
const SHEET = 'Potentail Sponsors'; // the typo is real; never "fix" it

export type SheetRow = {
  row: number;
  company: string;
  status: string | null;
  date: Date | null;
  website: string | null;
  notes: string | null;
  value: string | null;
  contactMethod: string | null;
  locality: string | null;
};

// Found by header text in row 1, so a moved column still reads right and a renamed one fails loudly.
const HEADERS = {
  company: /^company/i,
  status: /^status$/i,
  date: /^date$/i,
  website: /^website/i,
  notes: /^notes?$/i,
  value: /^value$/i,
  contactMethod: /^contact method/i,
  locality: /^local/i,
} as const;

/** `26-27 Sponsorships.xlsx` → `2026-27`. Every row Import writes belongs to this season. */
export function seasonOfWorkbook(path: string): string {
  const m = /^(\d{2})-(\d{2}) /.exec(basename(path));
  if (!m) throw new Error(`Can't tell the season from the file name "${basename(path)}" (expected "26-27 …").`);
  return `20${m[1]}-${m[2]}`;
}

/** What a sheet status means for the store. All imported leads land `accepted` and unowned. Null = unknown status. */
export function meaningOf(status: string | null): { sent: boolean; sponsorship: 'sponsor' | 'declined' | null } | null {
  switch (status?.toLowerCase().replace(/\s+/g, ' ').trim()) {
    case 'need to reach out':
      return { sent: false, sponsorship: null };
    case 'reaching out':
      return { sent: true, sponsorship: null };
    case 'accepted':
      return { sent: true, sponsorship: 'sponsor' };
    case 'rejected':
      return { sent: true, sponsorship: 'declined' };
    default:
      return null;
  }
}

/** Read the workbook from disk, or from an uploaded copy's bytes (`name` is then its file name, for messages). */
export async function readSheet(source: string | ArrayBuffer = WORKBOOK, name = typeof source === 'string' ? basename(source) : 'the workbook'): Promise<SheetRow[]> {
  const wb = new ExcelJS.Workbook();
  await (typeof source === 'string' ? wb.xlsx.readFile(source) : wb.xlsx.load(source)); // into memory only
  const ws = wb.getWorksheet(SHEET);
  if (!ws) throw new Error(`No sheet named "${SHEET}" in ${name}.`);

  const col = {} as Record<keyof typeof HEADERS, number>;
  for (const [field, re] of Object.entries(HEADERS) as [keyof typeof HEADERS, RegExp][]) {
    const hits: number[] = [];
    ws.getRow(1).eachCell((c, n) => re.test(c.text.trim()) && hits.push(n));
    if (hits.length !== 1) throw new Error(`Expected one "${field}" column header in row 1 of "${SHEET}", found ${hits.length}.`);
    col[field] = hits[0];
  }

  const rows: SheetRow[] = [];
  ws.eachRow((r, row) => {
    const text = (f: keyof typeof HEADERS) => r.getCell(col[f]).text.trim() || null;
    const company = text('company');
    if (row === 1 || !company) return;
    const date = r.getCell(col.date).value;
    const site = r.getCell(col.website).value;
    rows.push({
      row,
      company,
      status: text('status'),
      // ExcelJS gives the sheet's date as UTC midnight, which reads as the day before in Louisiana; noon UTC keeps the day.
      date: date instanceof Date ? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12)) : null,
      // A hyperlinked cell's display text may be "Website"; the link is the real address.
      website: (site && typeof site === 'object' && 'hyperlink' in site ? site.hyperlink : text('website')) || null,
      notes: text('notes'),
      value: text('value'),
      contactMethod: text('contactMethod'),
      locality: text('locality'),
    });
  });
  return rows;
}
