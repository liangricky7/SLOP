import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ask } from '../lib/anthropic';
import { parse } from '../lib/render';
import type { Hit } from '../lib/search';
import { nameWebHits } from './discover';
import { excluded } from './exclusions';
import { score } from './preview';

const hit = (title: string, snippet: string): Hit => ({ source: 'web', name: null, website: 'https://x.com', address: null, types: [], title, snippet, ref: 'https://x.com/a' });
const answer = (r: object): Ask => (async () => r) as Ask;

test('exclusions: schools, student teams, government and nonprofits are dropped; companies pass', () => {
  assert.match(excluded({ name: 'Acme', domain: 'lsu.edu', types: [] })!, /school/);
  assert.match(excluded({ name: 'Tulane Formula SAE', domain: null, types: [] })!, /school/);
  assert.match(excluded({ name: 'Baton Rouge Magnet High', domain: null, types: ['secondary_school'] })!, /school/);
  assert.match(excluded({ name: 'Acme', domain: 'la.gov', types: [] })!, /government/);
  assert.match(excluded({ name: 'Engineers Foundation of Louisiana', domain: 'efl.net', types: [] })!, /nonprofit/);
  assert.match(excluded({ name: 'Acme', domain: 'acme.org', types: [] })!, /nonprofit/);
  assert.equal(excluded({ name: 'Gulf Coast Machine Works', domain: 'gcmw.com', types: ['establishment'] }), null);
});

test('web results keep a company name only when it is written in the result', async () => {
  const hits = [hit('Acme Batteries | Lithium cells', 'Acme Batteries makes cells.'), hit('Top 10 battery makers', 'A list.'), hit('Volt Co', 'EV parts.')];
  const named = await nameWebHits(hits, answer({ names: ['Acme Batteries', null, 'Imaginary Corp'] }));
  assert.deepEqual(named.map((h) => h.name), ['Acme Batteries', null, null]);
});

test('preview: a reason survives only when its quote is retrieved; no site means metadata', async () => {
  const lead = {
    companyName: 'Acme',
    website: 'https://acme.com/',
    provenance: { source: 'places' as const, query: 'machine shops Baton Rouge', bucket: 'local', retrievedAt: '', ref: 'p1', record: 'Acme Machine · 1 Main St · machine_shop' },
  };
  const site = { render: async () => parse('https://acme.com/', '<p>We machine aluminum race parts. <a href="mailto:info@acme.com">mail</a></p>') };
  const good = await score(lead, { render: site, ask: answer({ category: 'Machine shop', relevance: 1.7, why: 'Machines aluminum race parts.', evidence: 'machine aluminum race parts' }) });
  assert.deepEqual(good, { relevance: 1, whyRelevant: 'Machines aluminum race parts.', category: 'Machine shop', previewBasis: 'fetched', previewEmail: 'info@acme.com' });

  const invented = await score(lead, { render: { render: async () => null }, ask: answer({ category: 'Machine shop', relevance: 0.6, why: 'Sponsors three race teams.', evidence: 'sponsors three race teams' }) });
  assert.equal(invented.previewBasis, 'metadata');
  assert.equal(invented.whyRelevant, 'Matched the “local” search; nothing specific to quote.');
  assert.equal(invented.previewEmail, null);
});
