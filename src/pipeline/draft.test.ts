import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

process.env.DATABASE_URL ??= 'postgres://unused@127.0.0.1:1/unused'; // draft.ts imports db; these checks never query
const { checkedHook, compose, fill, parseTemplate } = await import('./draft');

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

test('a hook survives only when its quote is really in the retrieved text', () => {
  const page = 'Acme  has machined   titanium parts for NASA since 1987. Call us.';
  assert.equal(checkedHook({ hook: 'You have machined titanium for NASA.', evidence: 'machined titanium parts for NASA' }, page), 'You have machined titanium for NASA.');
  assert.equal(checkedHook({ hook: 'You won an award.', evidence: 'won the 2025 award' }, page), null);
  assert.equal(checkedHook({ hook: 'You exist.', evidence: 'Acme' }, page), null, 'too short to prove anything');
  assert.equal(checkedHook({ hook: null, evidence: null }, page), null);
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
