import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guessOwnerColumn, meaningOf, readDate, seasonOfWorkbook } from './sheet';

test('sheet statuses map per the spec table, case and spacing ignored', () => {
  assert.deepEqual(meaningOf('Need to reach out'), { sent: false, sponsorship: null });
  assert.deepEqual(meaningOf('  reaching   OUT '), { sent: true, sponsorship: null });
  assert.deepEqual(meaningOf('ACCEPTED'), { sent: true, sponsorship: 'sponsor' });
  assert.deepEqual(meaningOf('rejected'), { sent: true, sponsorship: 'declined' });
  for (const s of [null, '', 'maybe', 'accept']) assert.equal(meaningOf(s), null);
});

test('season comes from the workbook file name', () => {
  assert.equal(seasonOfWorkbook('/x/26-27 Sponsorships.xlsx'), '2026-27');
  assert.equal(seasonOfWorkbook('27-28 Sponsorships.xlsx'), '2027-28');
  assert.throws(() => seasonOfWorkbook('/x/Sponsorships.xlsx'));
});

test('owner column is guessed from its header, never a column read for something else', () => {
  assert.equal(guessOwnerColumn(['Company', 'Status', 'Owner', 'Notes']), 'Owner');
  assert.equal(guessOwnerColumn(['Company', 'Point of Contact']), 'Point of Contact');
  assert.equal(guessOwnerColumn(['Company Names', 'Team Contact', 'Company Contact']), 'Team Contact');
  assert.equal(guessOwnerColumn(['Company', 'Contact Method', 'Primary Contact Information']), null);
  assert.equal(guessOwnerColumn(['Company', 'Local/National']), null);
});

test('dates: Excel cells, US text, and day-month with no year', () => {
  assert.equal((readDate(new Date('2026-08-15T00:00:00Z')) as Date).toISOString(), '2026-08-15T12:00:00.000Z');
  assert.equal((readDate('8/15/2026') as Date).toISOString(), '2026-08-15T12:00:00.000Z');
  assert.equal((readDate('12/1/26') as Date).toISOString(), '2026-12-01T12:00:00.000Z');
  assert.deepEqual(readDate('28-Jul'), { month: 7, day: 28 });
  for (const v of [null, '', 'soon', '32-Foo']) assert.equal(readDate(v), null);
});
