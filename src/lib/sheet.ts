import { basename } from 'node:path';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';

/** The team's outreach workbook. v1 only reads it: never write, rename or re-save it. */
export const WORKBOOK = `${process.env.HOME}/Library/CloudStorage/OneDrive-LouisianaStateUniversity/MIE Global-TigerRacing - 2027/Administration/Finances + Sponsorships/Sponsorship Forms/Sponsorships Excel + Packet/26-27 Sponsorships.xlsx`;
const SHEET = 'Potentail Sponsors'; // the typo is real; never "fix" it

export type SheetRow = {
  row: number;
  company: string;
  status: string | null;
  /** A full date, or a day and month with no year ("28-Jul", as Excel exports d-mmm to CSV): the season decides its year. */
  date: Date | { month: number; day: number } | null;
  website: string | null;
  notes: string | null;
  value: string | null;
  contactMethod: string | null;
  locality: string | null;
  /** The member the sheet names for this company (a name or an address), from the owner column if one was picked. */
  owner: string | null;
};

// Found by header text in row 1, so a moved column still reads right and a renamed one fails loudly.
const HEADERS = {
  company: /^company( names?)?$/i, // not "Company Contact"
  status: /^status$/i,
  date: /^date$/i,
  website: /^website/i,
  notes: /^notes?$/i,
  value: /^value$/i,
  contactMethod: /^contact method/i,
  locality: /^(local|location)/i,
} as const;

/** `26-27 Sponsorships.xlsx` → `2026-27`. Every row Import writes belongs to this season. */
export function seasonOfWorkbook(path: string): string {
  const m = /^(\d{2})-(\d{2}) /.exec(basename(path));
  if (!m) throw new Error(`Can't tell the season from the file name "${basename(path)}" (expected "26-27 …").`);
  return `20${m[1]}-${m[2]}`;
}

/** What a sheet status means for the store. All imported leads land `accepted`, owned by the member the importer matched to the row, else unowned. Null = unknown status. */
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

// ponytail: a guess at the owner column's header; the importing member confirms or changes it on the review screen.
const OWNER_GUESS = /^(team contact|team member|owner|assigned|member|poc\b|point (of contact|person)|reached out by|who\b|person\b|lead\b)/i;

/** The header of the column that names each company's member, or null. A header the importer reads for something else never counts. */
export function guessOwnerColumn(headers: string[]): string | null {
  return headers.find((h) => OWNER_GUESS.test(h) && !Object.values(HEADERS).some((re) => re.test(h))) ?? null;
}

/**
 * Read the workbook from disk, or from an uploaded copy's bytes (`name` is then its file name, for messages).
 * `ownerColumn`: the header whose cells name each company's member; undefined = guess it, null = none.
 */
export async function readSheet(source: string | ArrayBuffer, name: string, ownerColumn?: string | null): Promise<{ rows: SheetRow[]; headers: string[]; ownerColumn: string | null }> {
  const wb = new ExcelJS.Workbook();
  // Every CSV cell stays text: "0042" is a name, not 42. readDate parses the dates.
  const TEXT = { map: (v: unknown) => v };
  // A CSV is the "Potentail Sponsors" tab saved on its own: its one sheet is that tab. Dates stay text; readDate parses them.
  const csv = /\.csv$/i.test(name);
  if (csv) await (typeof source === 'string' ? wb.csv.readFile(source, TEXT) : wb.csv.read(Readable.from(Buffer.from(source)), TEXT));
  else await (typeof source === 'string' ? wb.xlsx.readFile(source) : wb.xlsx.load(source)); // into memory only
  const ws = csv ? wb.worksheets[0] : wb.getWorksheet(SHEET);
  if (!ws) throw new Error(`No sheet named "${SHEET}" in ${name}.`);

  const col = {} as Record<keyof typeof HEADERS, number>;
  for (const [field, re] of Object.entries(HEADERS) as [keyof typeof HEADERS, RegExp][]) {
    const hits: number[] = [];
    ws.getRow(1).eachCell((c, n) => re.test(c.text.trim()) && hits.push(n));
    if (hits.length !== 1) throw new Error(`Expected one "${field}" column header in row 1 of "${SHEET}", found ${hits.length}.`);
    col[field] = hits[0];
  }
  const headers: string[] = [];
  ws.getRow(1).eachCell((c) => c.text.trim() && headers.push(c.text.trim()));
  const owner = ownerColumn === undefined ? guessOwnerColumn(headers) : ownerColumn;
  let ownerCol = 0;
  if (owner) ws.getRow(1).eachCell((c, n) => c.text.trim() === owner && (ownerCol ||= n));
  if (owner && !ownerCol) throw new Error(`No column named "${owner}" in row 1 of "${SHEET}".`);

  const rows: SheetRow[] = [];
  const spelled = new Map<string, string>(); // "tristan" and "Tristan" are one person: the first spelling seen names both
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
      date: readDate(date),
      // A hyperlinked cell's display text may be "Website"; the link is the real address. Words with spaces ("Requested $5,000") aren't one.
      website: (site && typeof site === 'object' && 'hyperlink' in site ? site.hyperlink : text('website')?.match(/^\S+$/)?.[0]) || null,
      notes: text('notes'),
      value: text('value'),
      contactMethod: text('contactMethod'),
      locality: text('locality'),
      owner: ownerOf(ownerCol ? r.getCell(ownerCol).text : ''),
    });
  });
  return { rows, headers, ownerColumn: ownerCol ? owner! : null };

  function ownerOf(cell: string): string | null {
    const o = cell.replace(/\s+/g, ' ').trim();
    if (!/[a-z]/i.test(o)) return null; // blank, or a stray "0"
    if (!spelled.has(o.toLowerCase())) spelled.set(o.toLowerCase(), o);
    return spelled.get(o.toLowerCase())!;
  }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A Date cell, "8/15/2026", or "28-Jul". A date is kept at noon UTC so it reads as the same day in Louisiana. */
export function readDate(v: unknown): SheetRow['date'] {
  const noon = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d, 12));
  // ExcelJS gives the sheet's date as UTC midnight, which reads as the day before in Louisiana; noon UTC keeps the day.
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : noon(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate());
  const t = String(v ?? '').trim();
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t);
  if (us) return noon(Number(us[3]) + (us[3].length === 2 ? 2000 : 0), Number(us[1]) - 1, Number(us[2]));
  const dm = /^(\d{1,2})-([a-z]{3})$/i.exec(t);
  const month = dm ? MONTHS.indexOf(dm[2].toLowerCase()) + 1 : 0;
  return month ? { month, day: Number(dm![1]) } : null;
}
