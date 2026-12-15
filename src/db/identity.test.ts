import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityOf, normalizeCompany, normalizeDomain, sameCompany } from './normalize';
import { seasonOf } from './season';

test('company names that differ only by case, punctuation or legal suffix collapse', () => {
  for (const n of ['Acme Inc.', 'ACME, LLC', 'acme', 'Acme Co', 'Acme Corp. Ltd']) assert.equal(normalizeCompany(n), 'acme');
  assert.equal(normalizeCompany('Gulf Coast Wire & Cable'), normalizeCompany('Gulf Coast Wire and Cable'));
  assert.equal(normalizeCompany('Costco'), 'costco'); // "co" only strips as a separate word
});

test('domains normalize from any website form', () => {
  for (const w of ['https://www.acme.com/about', 'acme.com', 'HTTP://ACME.COM:8080', ' www.acme.com ']) assert.equal(normalizeDomain(w), 'acme.com');
  for (const w of ['', '   ', null, undefined, 'n/a', 'contact form']) assert.equal(normalizeDomain(w), null);
});

test('same name matches unless the domains disagree', () => {
  assert.ok(sameCompany(identityOf('Acme Inc.', 'acme.com'), identityOf('ACME', 'https://www.acme.com')));
  assert.ok(sameCompany(identityOf('Acme Inc.'), identityOf('Acme', 'acme.com')), 'sheet row without website still matches');
  assert.ok(!sameCompany(identityOf('Acme', 'acme.com'), identityOf('Acme', 'acme.io')), 'different domains stay apart');
  assert.ok(!sameCompany(identityOf('Acme'), identityOf('Apex')));
});

test('season flips on August 1 (UTC)', () => {
  assert.equal(seasonOf(new Date('2026-07-31T23:59:59Z')), '2025-26');
  assert.equal(seasonOf(new Date('2026-08-01T00:00:00Z')), '2026-27');
  assert.equal(seasonOf(new Date('2027-01-15T12:00:00Z')), '2026-27');
  assert.equal(seasonOf(new Date('2099-09-01T00:00:00Z')), '2099-00');
});

test('review fixes: accents, apostrophes, initials, empty names, invalid dates', () => {
  assert.equal(normalizeCompany("Lowe's"), normalizeCompany('Lowes'));
  assert.equal(normalizeCompany('A.B.C. Supply'), normalizeCompany('ABC Supply'));
  assert.equal(normalizeCompany('Nestlé'), normalizeCompany('Nestle'));
  assert.throws(() => identityOf('!!!'));
  assert.equal(normalizeDomain('acme.com.'), 'acme.com');
  assert.equal(normalizeDomain('https://www.facebook.com/acmeinc'), null);
  for (const w of ['m.facebook.com/acme', 'business.facebook.com/acme', 'sites.google.com/view/acme']) assert.equal(normalizeDomain(w), null);
  assert.equal(normalizeCompany('Acme & Co.'), 'acme');
  assert.throws(() => seasonOf(new Date('not a date')));
});
