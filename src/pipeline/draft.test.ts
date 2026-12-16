import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { supported } from '../lib/anthropic';
import { seasonOf } from '../db/season';
import { aiTells, compose, fill, parseRenewal, parseTemplate, RENEWAL, standing } from './draft';

const T_RAW = `pitch: Parts
when: makes parts
generic_hook: Generic line for {{company}}.
<!-- a note the email must never contain -->
--- knows-fsae
Subject: Hi {{company}}

{{greeting}}

{{history}}{{hook}}

{{sender}}
--- new-to-fsae
Subject: FSAE explained for {{company}}

{{greeting}}

{{history}}{{hook}} Formula SAE is a student competition.

{{sender}}`;
const T = parseTemplate('t', T_RAW);

test('compose picks the version by knowsFsae and fills every slot', () => {
  const known = compose(T, { companyName: 'Acme', contactName: 'Jane Doe', knowsFsae: true }, 'You machine titanium.', 'Pat');
  assert.deepEqual(known, { subject: 'Hi Acme', body: 'Hi Jane,\n\nYou machine titanium.\n\nPat' });
  const fresh = compose(T, { companyName: 'Acme', contactName: null, knowsFsae: false }, null, 'Pat');
  assert.equal(fresh.subject, 'FSAE explained for Acme');
  assert.equal(fresh.body, 'Hello Acme team,\n\nGeneric line for Acme. Formula SAE is a student competition.\n\nPat');
  assert.ok(!fresh.body.includes('note'));
});

test('a hook that reads machine-written is caught; a plain one passes', () => {
  for (const h of [
    'Your unwavering commitment to quality is a testament to Louisiana.',
    'You build trailers — and you build them well.',
    'Not just a machine shop, you also do CNC design.',
    'I came across your site and was truly impressed by your work.',
    'Your innovative approach to welding stands out!',
  ])
    assert.ok(aiTells(h), h);
  for (const h of ['You machine aluminum parts for offshore rigs out of Houma.', 'Your crew has been building custom trailers in Baton Rouge since 1987.']) assert.ok(!aiTells(h), h);
  assert.ok(!aiTells('Seamless Gutters has fitted Baton Rouge homes from 1987–2020.', 'Seamless Gutters'), 'company name and year range are not tells');
  assert.ok(aiTells('Seamless Gutters does seamless work.', 'Seamless Gutters'), 'the word outside the name still is');
});

test('a hook survives only when its quote and every name and number in it are on the page', () => {
  const page = 'Acme  has machined   titanium parts for NASA since 1987. Contact us today for a quote.';
  assert.ok(supported('Since 1987 you have machined titanium for NASA.', 'machined titanium parts for NASA', page, 'Acme'));
  assert.ok(!supported('You won an award.', 'won the 2025 award', page), 'quote not on the page');
  assert.ok(!supported('You exist.', 'Acme', page), 'quote too short to prove anything');
  assert.ok(!supported('Since 1985 you have supplied NASA and Tesla.', 'Contact us today for a quote', page), 'a real quote cannot carry invented specifics');
  assert.ok(!supported(null, null, page));
});

test('honorifics are skipped in the greeting', () => {
  assert.match(compose(T, { companyName: 'Acme', contactName: 'Dr. Jane Smith', knowsFsae: true }, null, 'Pat').body, /^Hi Jane,/);
});

test('a leftover slot is refused, never emailed', () => {
  assert.throws(() => fill('Dear {{firstName}}', { company: 'Acme' }), /\{\{firstName\}\}/);
  for (const typo of ['{{ company }}', '{{company-name}}', '{{constructor}}', '{{toString}}', 'a }} b']) assert.throws(() => fill(typo, { company: 'Acme' }), Error, typo);
  assert.equal(fill('Hi {{company}}', { company: 'Acme {{x}} $&' }), 'Hi Acme {{x}} $&', 'values are inserted literally');
  assert.throws(() => parseRenewal('sponsor:\ndeclined: b\nin_talks: c\nreplied: d\ncontacted: e'), /sponsor/, 'a blank key does not take the next line');
  assert.equal(parseTemplate('w', T_RAW.replace(/\n/g, '\r\n')).versions['knows-fsae'].subject, 'Hi {{company}}', 'Windows line endings');
});

test('every real template in context/templates parses and fills', async () => {
  const dir = new URL('../../context/templates/', import.meta.url);
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.md'))) {
    const t = parseTemplate(f, await readFile(new URL(f, dir), 'utf8'));
    for (const knowsFsae of [true, false]) compose(t, { companyName: 'Acme', contactName: null, knowsFsae }, null, 'Pat');
  }
});

test('review swarm: supported() checks openers, whole words and number words', () => {
  const page = 'We machine aluminum race parts for 50 states. Precision CNC work for every industry since 1987.';
  const q = 'machine aluminum race parts';
  assert.ok(supported('Machines aluminum race parts.', q, page));
  assert.ok(!supported('Tesla relies on your engineering services.', q, page));
  assert.ok(!supported('You ship to 5 states.', q, page));
  assert.ok(!supported('You sponsor three race teams.', q, page));
  assert.ok(supported('You serve all 50 states.', q, page));
});

test('review swarm: greetings only from one person in First Last order', () => {
  const t = { versions: { 'knows-fsae': { subject: 's', body: '{{greeting}}' }, 'new-to-fsae': { subject: 's', body: '{{greeting}}' } }, genericHook: '' } as unknown as Parameters<typeof compose>[0];
  const hi = (contactName: string) => compose(t, { companyName: 'Acme', contactName, knowsFsae: true }, null, 'me').body;
  assert.equal(hi('Dr. Jane Smith'), 'Hi Jane,');
  assert.equal(hi('John Smith Jr.'), 'Hi John,');
  assert.equal(hi('Smith, John'), 'Hello Acme team,');
  assert.equal(hi('Mr. and Mrs. Smith'), 'Hello Acme team,');
});

test('renewals: the latest earlier season picks the line, sponsor status over email', () => {
  const sent = (season: string, status = 'sent') => ({ status, season });
  const sp = (season: string, status: string) => ({ status, season });
  const pick = (e: { status: string; season: string }[], s: { status: string; season: string }[]) => {
    const r = standing(e, s, '2027-28');
    return 'refuse' in r ? r.refuse : `${r.renewal}@${r.since}`;
  };
  assert.equal(pick([], []), 'null@');
  assert.equal(pick([sent('2026-27')], [sp('2026-27', 'sponsor')]), 'sponsor@2026-27');
  assert.equal(pick([sent('2026-27')], [sp('2026-27', 'declined')]), 'declined@2026-27');
  assert.equal(pick([sent('2026-27')], [sp('2026-27', 'in_talks')]), 'in_talks@2026-27');
  assert.equal(pick([sent('2026-27', 'replied')], []), 'replied@2026-27');
  assert.equal(pick([sent('2025-26', 'replied'), sent('2026-27')], [sp('2025-26', 'sponsor')]), 'contacted@2026-27', 'the latest season wins');
  assert.match(pick([sent('2027-28')], []), /already contacted in 2027-28/);
  assert.match(pick([], [sp('2027-28', 'declined')]), /declined for 2027-28/);
  assert.equal(pick([sent('2026-27')], [sp('2026-27', 'sponsor'), sp('2027-28', 'in_talks')]), 'in_talks@2027-28', 'talks this season beat last season');
});

test('rollover: the same lead is refused on Jul 31 and drafted as a renewal on Aug 1', () => {
  const sent = [{ status: 'sent', season: '2026-27' }];
  const sponsors = [{ status: 'sponsor', season: '2026-27' }];
  const before = standing(sent, sponsors, seasonOf(new Date('2027-07-31T12:00:00Z')));
  const after = standing(sent, sponsors, seasonOf(new Date('2027-08-01T12:00:00Z')));
  assert.ok('refuse' in before);
  assert.deepEqual(after, { renewal: 'sponsor', since: '2026-27' });
});

test('renewal line lands in front of the hook; a first contact gets none', () => {
  const lines = parseRenewal(RENEWAL.map((k) => `${k}: ${k} line in {{season}}.`).join('\n'));
  const line = fill(lines.sponsor, { season: '2026-27', company: 'Acme' });
  assert.match(compose(T, { companyName: 'Acme', contactName: null, knowsFsae: true }, 'You machine titanium.', 'Pat', line).body, /\n\nsponsor line in 2026-27\. You machine titanium\.\n/);
  assert.match(compose(T, { companyName: 'Acme', contactName: null, knowsFsae: true }, 'You machine titanium.', 'Pat').body, /\n\nYou machine titanium\.\n/);
  assert.throws(() => parseRenewal('sponsor: x'), /declined/);
  assert.throws(() => parseTemplate('x', 'pitch: p\nwhen: w\ngeneric_hook: g\n--- knows-fsae\nSubject: s\n{{hook}}\n--- new-to-fsae\nSubject: s\n{{history}}{{hook}}'), /\{\{history\}\}/);
});

test('the real renewal file parses and every line fills', async () => {
  const lines = parseRenewal(await readFile(new URL('../../context/renewal.md', import.meta.url), 'utf8'));
  for (const k of RENEWAL) fill(lines[k], { season: '2026-27', company: 'Acme' });
});
