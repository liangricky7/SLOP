import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meaningOf, seasonOfWorkbook } from './sheet';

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
