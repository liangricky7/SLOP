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
