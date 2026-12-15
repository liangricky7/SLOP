import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { supported } from '../lib/anthropic';
import { compose, fill, parseTemplate } from './draft';

const T = parseTemplate(
  't',
  `pitch: Parts
when: makes parts
generic_hook: Generic line for {{company}}.
<!-- a note the email must never contain -->
--- knows-fsae
Subject: Hi {{company}}

{{greeting}}

{{hook}}

{{sender}}
--- new-to-fsae
Subject: FSAE explained for {{company}}

{{greeting}}

{{hook}} Formula SAE is a student competition.

{{sender}}`,
);

test('compose picks the version by knowsFsae and fills every slot', () => {
  const known = compose(T, { companyName: 'Acme', contactName: 'Jane Doe', knowsFsae: true }, 'You machine titanium.', 'Pat');
  assert.deepEqual(known, { subject: 'Hi Acme', body: 'Hi Jane,\n\nYou machine titanium.\n\nPat' });
  const fresh = compose(T, { companyName: 'Acme', contactName: null, knowsFsae: false }, null, 'Pat');
  assert.equal(fresh.subject, 'FSAE explained for Acme');
  assert.equal(fresh.body, 'Hello Acme team,\n\nGeneric line for Acme. Formula SAE is a student competition.\n\nPat');
  assert.ok(!fresh.body.includes('note'));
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
});

test('every real template in context/templates parses and fills', async () => {
  const dir = new URL('../../context/templates/', import.meta.url);
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.md'))) {
    const t = parseTemplate(f, await readFile(new URL(f, dir), 'utf8'));
    for (const knowsFsae of [true, false]) compose(t, { companyName: 'Acme', contactName: null, knowsFsae }, null, 'Pat');
  }
});
