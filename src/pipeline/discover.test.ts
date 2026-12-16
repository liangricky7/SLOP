import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ask } from '../lib/anthropic';
import { parse } from '../lib/render';
import type { Hit } from '../lib/search';
import { nameWebHits, ownSite, planRequest } from './discover';
import { normalizeDomain } from '../db/normalize';
import { excluded } from './exclusions';
import { score } from './preview';

const hit = (title: string, snippet: string, website = 'https://acmebatteries.com'): Hit => ({ source: 'web', name: null, website, types: [], title, snippet, ref: `${website}/a` });
const answer = (r: object): Ask => (async () => r) as Ask;

test('exclusions: schools, student teams, government and nonprofits are dropped; companies pass', () => {
  assert.match(excluded({ name: 'Acme', domain: 'lsu.edu', types: [] })!, /school/);
  assert.match(excluded({ name: 'Tulane Formula SAE', domain: null, types: [] })!, /school/);
  assert.match(excluded({ name: 'Baton Rouge Magnet High', domain: null, types: ['secondary_school'] })!, /school/);
  assert.match(excluded({ name: 'Acme', domain: 'la.gov', types: [] })!, /government/);
  assert.match(excluded({ name: 'Engineers Foundation of Louisiana', domain: 'efl.net', types: [] })!, /nonprofit/);
  assert.match(excluded({ name: 'Acme', domain: 'acme.org', types: [] })!, /nonprofit/);
  assert.match(excluded({ name: 'Society of Women Engineers', domain: null, types: [] })!, /nonprofit/);
  assert.equal(excluded({ name: 'Gulf Coast Machine Works', domain: 'gcmw.com', types: ['establishment'] }), null);
  assert.equal(excluded({ name: 'Baton Rouge Foundation Repair', domain: 'brfr.com', types: [] }), null);
  assert.equal(excluded({ name: 'Schooley Machine', domain: null, types: [] }), null);
});

test('web results keep a company name only when it is written in the result', async () => {
  const hits = [hit('Acme Batteries | Lithium cells', 'Acme Batteries makes cells.'), hit('Top 10 battery makers', 'A list.'), hit('Volt Co', 'EV parts.')];
  const named = await nameWebHits(hits, answer({ names: ['Acme Batteries', null, 'Imaginary Corp'] }));
  assert.deepEqual(named.map((h) => h.name), ['Acme Batteries', null, null]);
});

test("a web result's site is the company's only when its domain carries the name", () => {
  assert.equal(ownSite('Acme Batteries', 'https://acmebatteries.com'), 'https://acmebatteries.com');
  assert.equal(ownSite('Acme Machine', 'https://www.wafb.com'), null, 'a news site that mentions them');
  assert.equal(ownSite('Acme Machine', 'https://facebook.com/acme'), null);
});

test('subdomains are the same company', () => {
  assert.equal(normalizeDomain('https://locations.acme.com/la/baton-rouge'), 'acme.com');
  assert.equal(normalizeDomain('shop.acme.co.uk'), 'acme.co.uk');
  assert.equal(normalizeDomain('https://m.facebook.com/acme'), null);
});

test('preview: a reason survives only when its quote is retrieved; no site means metadata', async () => {
  const lead = {
    companyName: 'Acme',
    website: 'https://acme.com/',
    domain: 'acme.com',
    provenance: { source: 'places' as const, query: 'machine shops Baton Rouge', bucket: 'local', retrievedAt: '', ref: 'p1', record: 'Acme Machine · 1 Main St · machine_shop' },
  };
  const site = { render: async () => parse('https://acme.com/', `<p>We machine aluminum race parts. <a href="mailto:info@acme.com">mail</a></p><p>${'Precision CNC work for industry. '.repeat(8)}</p>`) };
  const good = await score(lead, { render: site, ask: answer({ category: 'Machine shop', relevance: 1.7, why: 'Machines aluminum race parts.', evidence: 'machine aluminum race parts' }) });
  assert.deepEqual(good, { relevance: 1, whyRelevant: 'Machines aluminum race parts.', category: 'Machine shop', previewBasis: 'fetched', previewEmail: 'info@acme.com', previewPhone: null, previewFormUrl: null, previewFormKind: null });

  const invented = await score(lead, { render: { render: async () => null }, ask: answer({ category: 'Machine shop', relevance: 0.6, why: 'Sponsors three race teams.', evidence: 'sponsors three race teams' }) });
  assert.equal(invented.previewBasis, 'metadata');
  assert.equal(invented.whyRelevant, 'Matched the “local” search; nothing specific to quote.');
  assert.equal(invented.previewEmail, null);

  const reachable = await score(lead, {
    render: { render: async () => parse('https://acme.com/', `<p>${'Precision CNC work for industry. '.repeat(8)}</p><a href="tel:+12255550100">Call</a> <a href="/community/donation-requests">Donation requests</a>`) },
    ask: answer({ category: 'x', relevance: 0.5, why: 'x', evidence: null }),
  });
  assert.deepEqual([reachable.previewPhone, reachable.previewFormUrl, reachable.previewFormKind], ['+12255550100', 'https://acme.com/community/donation-requests', 'donation'], 'phone and donation page from the homepage');

  const wall = await score(lead, { render: { render: async () => parse('https://acme.com/', '<p>Log in to continue</p>') }, ask: answer({ category: 'x', relevance: 0.5, why: 'x', evidence: null }) });
  assert.equal(wall.previewBasis, 'metadata', 'a login wall is not a read site');
});

test('review swarm: exclusions, own sites and builder domains on real-world names', () => {
  const ex = (name: string, website: string | null = null, types: string[] = []) => excluded({ name, domain: normalizeDomain(website), website, types });
  for (const n of ['LSU Tiger Racing', 'Tulane Robotics Club', 'Rice Electric Vehicle Team', 'Acme Foundation, Inc.', 'City of Baton Rouge']) assert.ok(ex(n), n);
  assert.ok(ex('Central High', 'https://stpsb.k12.la.us'), 'k12 on the raw host');
  for (const n of ['State of the Art Machining', 'Academy Sports + Outdoors', 'Church & Dwight', "Sam's Club", 'Acme Motorsports']) assert.equal(ex(n), null, n);
  assert.equal(ownSite('Louisiana Machine Works', 'https://louisianadirectory.com'), null);
  assert.equal(ownSite('Smith and Sons', 'https://andersonnews.com'), null);
  assert.equal(ownSite('Acme Electric', 'https://acme.com'), 'https://acme.com');
  assert.equal(normalizeDomain('https://joes-garage.wixsite.com/home'), 'joes-garage.wixsite.com');
  assert.equal(normalizeDomain('https://linktr.ee/acme'), null);
  assert.equal(normalizeDomain('http://192.168.1.10'), null);
});

test('without a Places key the plan can only search the web', () => {
  const sources = (ok: boolean) => (planRequest(20, ok).schema.properties.queries.items.properties.source.enum);
  assert.deepEqual(sources(true), ['places', 'web']);
  assert.deepEqual(sources(false), ['web']);
});
