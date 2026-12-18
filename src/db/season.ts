/**
 * The only place a date becomes a season. A season is TigerRacing's outreach
 * year, labelled like the workbook: "2026-27".
 */

/** August. Change here and nowhere else. */
const SEASON_START_MONTH = 8;

// ponytail: boundary is midnight UTC (7pm Baton Rouge time on Jul 31); use a zoned date if that hour ever matters.
export function seasonOf(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new Error('seasonOf: invalid date');
  const year = date.getUTCFullYear();
  const start = date.getUTCMonth() + 1 >= SEASON_START_MONTH ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function currentSeason(): string {
  return seasonOf(new Date());
}

/** "2026-27" is a season; "2026-28", "26-27" and "2026-2027" are not. */
export function isSeason(s: string): boolean {
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  return !!m && (Number(m[1]) + 1) % 100 === Number(m[2]);
}

/** The seasons an import may be for, newest first: next season back to `back` seasons ago. */
export function importableSeasons(): string[] {
  const start = Number(currentSeason().slice(0, 4));
  return Array.from({ length: 7 }, (_, i) => seasonOf(new Date(Date.UTC(start + 1 - i, SEASON_START_MONTH - 1, 1))));
}

/** A yearless sheet date ("28-Jul") placed in `season`; if that's still in the future, a year earlier (the July before it). */
export function dateInSeason(month: number, day: number, season: string, now = new Date()): Date {
  const start = Number(season.slice(0, 4));
  const at = (y: number) => new Date(Date.UTC(y, month - 1, day, 12));
  const d = at(month >= SEASON_START_MONTH ? start : start + 1);
  return d.getTime() > now.getTime() + 86_400_000 ? at(d.getUTCFullYear() - 1) : d; // a day's slack: noon UTC today is still "today" at 5am in Louisiana
}
