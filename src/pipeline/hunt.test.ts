import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ask } from '../lib/anthropic';
import { channels, parse, pickEmail, type Page } from '../lib/render';
import { climb, contactPages, guessEmail, type Contact } from './hunt';

const NO_CHANNEL = { phone: null, formUrl: null, formKind: null };

// A fake web: url -> html. Records every fetch so tests can assert what was (not) read.
function web(sites: Record<string, string>) {
  const fetched: string[] = [];
  return {
    fetched,
    render: { render: async (u: string): Promise<Page | null> => (fetched.push(u), sites[u] ? parse(u, sites[u]) : null) },
  };
}
const noModel: Ask = async () => assert.fail('the model must not be called');
const yes = async () => true;

test('rung 0: a preview email ends the hunt without fetching anything', async () => {
  const w = web({});
  const c = await climb({ website: 'https://acme.com/', previewEmail: 'Info@Acme.com' }, { render: w.render, ask: noModel, stillAccepted: yes });
  assert.deepEqual(c, { name: null, role: null, email: 'info@acme.com', confidence: 'found', source: 'preview', ...NO_CHANNEL });
  assert.deepEqual(w.fetched, []);
});

test('rung 1: a mailto on the homepage is found; the model is never asked', async () => {
  const w = web({ 'https://acme.com/': '<a href="mailto:jobs@acme.com">Jobs</a> <a href="mailto:marketing@acme.com">Marketing</a>' });
  const c = await climb({ website: 'https://acme.com/', previewEmail: null }, { render: w.render, ask: noModel, stillAccepted: yes });
  assert.equal((c as Contact).email, 'marketing@acme.com');
  assert.equal((c as Contact).confidence, 'found');
});

test('rung 2: an address on the contact page is found', async () => {
  const w = web({
    'https://acme.com/': '<a href="/contact-us">Contact</a> <a href="https://other.com/contact">elsewhere</a>',
    'https://acme.com/contact-us': '<p>Write to hello [at] acme [dot] com</p>',
  });
  const c = await climb({ website: 'https://acme.com/', previewEmail: null }, { render: w.render, ask: noModel, stillAccepted: yes });
  assert.equal((c as Contact).email, 'hello@acme.com');
  assert.ok(!w.fetched.includes('https://other.com/contact'), 'never leaves the company site');
});

test('rung 3: a name on the page becomes a guessed address; invented names and emails are dropped', async () => {
  const sites = { 'https://acme.com/': '<p>Meet Jane Doe, Marketing Director.</p>' };
  const asked = (r: object): Ask => (async () => r) as Ask;
  const lead = { website: 'https://acme.com/', previewEmail: null };

  const real = await climb(lead, { render: web(sites).render, ask: asked({ name: 'Jane Doe', role: 'Marketing Director', email: 'jane@acme.com' }), stillAccepted: yes });
  assert.deepEqual(real, { name: 'Jane Doe', role: 'Marketing Director', email: 'jane.doe@acme.com', confidence: 'guessed', source: 'hunt', ...NO_CHANNEL });

  const made_up = await climb(lead, { render: web(sites).render, ask: asked({ name: 'John Smith', role: 'CEO', email: null }), stillAccepted: yes });
  assert.deepEqual(made_up, { name: null, role: null, email: null, confidence: 'none', source: 'hunt', ...NO_CHANNEL });
});

test('withdrawn acceptance stops the hunt before any fetch', async () => {
  const w = web({ 'https://acme.com/': '<a href="mailto:info@acme.com">x</a>' });
  const c = await climb({ website: 'https://acme.com/', previewEmail: null }, { render: w.render, ask: noModel, stillAccepted: async () => false });
  assert.equal(c, 'stopped');
  assert.deepEqual(w.fetched, []);
});

test('an unreadable homepage writes nothing (no permanent Dead End from one bad day)', async () => {
  const c = await climb({ website: 'https://down.com/', previewEmail: null }, { render: web({}).render, ask: noModel, stillAccepted: yes });
  assert.equal(c, 'unreachable');
});

test('names match whole words only', async () => {
  const sites = { 'https://acme.com/': '<p>Ask Joann Leeds in sales.</p>' };
  const c = await climb({ website: 'https://acme.com/', previewEmail: null }, { render: web(sites).render, ask: (async () => ({ name: 'Ann Lee', role: null, email: null })) as Ask, stillAccepted: yes });
  assert.deepEqual(c, { name: null, role: null, email: null, confidence: 'none', source: 'hunt', ...NO_CHANNEL });
});

test('parse keeps addresses apart from the next word, and survives a broken mailto', () => {
  assert.deepEqual(parse('https://a.com/', '<p>info@acme.com<br>Baton Rouge</p>').emails, ['info@acme.com']);
  assert.deepEqual(parse('https://a.com/', '<div>Email</div><div>sales@acme.com</div><div>Phone</div>').emails, ['sales@acme.com']);
  assert.ok(parse('https://a.com/', '<a href="mailto:100%club@x.com">x</a> <p>hi</p>').text.includes('hi'), 'a malformed mailto must not throw');
});

test('helpers: ranking, same-site pages, guesses', () => {
  assert.equal(pickEmail(['privacy@a.com', 'info@a.com', 'sponsorships@a.com']), 'sponsorships@a.com');
  assert.equal(pickEmail(['privacy@a.com', 'careers@a.com']), null);
  const home = parse('https://www.a.com/', '<a href="/about">About</a><a href="/contact">Contact</a><a href="/shop">Shop</a><a href="https://b.com/contact">B</a>');
  assert.deepEqual(contactPages(home), ['https://www.a.com/contact', 'https://www.a.com/about']);
  assert.equal(guessEmail('José  Álvarez-Ruiz', 'a.com'), 'jose.alvarez-ruiz@a.com');
  assert.equal(guessEmail('Cher', 'a.com'), null);
});

test('review swarm: inline tags, other businesses’ inboxes, social profiles, name suffixes', async () => {
  assert.deepEqual(parse('https://acme.com/', '<p><strong>Email:</strong>info@acme.com<strong>Phone:</strong></p>').emails, ['info@acme.com']);
  assert.equal(pickEmail(['hello@pixelco.design', 'info@acme.com'], 'https://acme.com/'), 'info@acme.com');
  assert.equal(pickEmail(['hello@pixelco.design'], 'https://acme.com/'), null);
  assert.equal(pickEmail(['acmeshop@gmail.com'], 'https://acme.com/'), 'acmeshop@gmail.com');
  assert.equal(guessEmail('Dr. John Smith', 'acme.com'), 'john.smith@acme.com');
  assert.equal(guessEmail('Jane Doe, MBA', 'acme.com'), 'jane.doe@acme.com');
  const never = { render: { render: async () => assert.fail('fetched a profile') }, ask: (async () => assert.fail()) as Ask, stillAccepted: async () => true };
  assert.equal((await climb({ website: 'https://www.facebook.com/acmeshop', previewEmail: null }, never)) as Contact, (await climb({ website: null, previewEmail: null }, never)) as Contact);
});

const nobody: Ask = (async () => ({ name: null, role: null, email: null })) as Ask;
const lead = { website: 'https://acme.com/', previewEmail: null };

test('phone only: a tel link or a written number makes the lead reachable, not a Dead End; fax lines are skipped', async () => {
  const w = web({ 'https://acme.com/': '<p>Fax: (225) 555-0199</p><p>Call us at <a href="tel:+12255550100">(225) 555-0100</a></p>' });
  const c = (await climb(lead, { render: w.render, ask: nobody, stillAccepted: yes })) as Contact;
  assert.deepEqual(c, { name: null, role: null, email: null, confidence: 'none', source: 'hunt', phone: '+12255550100', formUrl: null, formKind: null });
  assert.deepEqual(parse('https://a.com/', '<p>Order 12345678901, zip 70803-1234. Phone 225.555.0101</p>').phones, ['225.555.0101']);
  assert.deepEqual(parse('https://a.com/', '<p>225-555-0199 (fax)</p><a href="tel:%2B1%20225-555-0102,12">Call</a>').phones, ['+1 225-555-0102']);
  assert.equal(parse('https://a.com/', '<form role="search"><textarea></textarea></form>').hasForm, false);
});

test('contact form: a same-site page with a message box is recorded as a contact form', async () => {
  const w = web({
    'https://acme.com/': '<a href="/contact">Contact</a><form><input name="q"></form>',
    'https://acme.com/contact': '<form><input name="email"><textarea name="message"></textarea></form>',
  });
  const c = (await climb(lead, { render: w.render, ask: nobody, stillAccepted: yes })) as Contact;
  assert.equal(c.formUrl, 'https://acme.com/contact');
  assert.equal(c.formKind, 'contact');
  assert.equal(c.email, null);
  assert.ok(parse('https://a.com/', '<iframe src="https://docs.google.com/forms/d/x/viewform"></iframe>').hasForm, 'an embedded form counts');
});

test('donation portal: a request page or giving portal beats a contact form, and is kept alongside an email', async () => {
  const w = web({
    'https://acme.com/': '<a href="mailto:info@acme.com">Email</a> <a href="https://acme.benevity.org/apply">Apply</a>',
  });
  const c = (await climb(lead, { render: w.render, ask: noModel, stillAccepted: yes })) as Contact;
  assert.equal(c.email, 'info@acme.com');
  assert.deepEqual([c.formUrl, c.formKind], ['https://acme.benevity.org/apply', 'donation']);

  const pages = [
    parse('https://acme.com/', '<a href="/about">About</a> <a href="/community/donation-requests#form">Give back</a>'),
    parse('https://acme.com/contact', '<form><textarea></textarea></form>'),
  ];
  assert.deepEqual(channels(pages), { phone: null, formUrl: 'https://acme.com/community/donation-requests', formKind: 'donation' });
  assert.equal(channels([parse('https://acme.com/', '<a href="/sponsors">Our sponsorships of local teams</a>')]).formKind, null, 'a brag page is not a request route');
  assert.equal(channels([parse('https://acme.com/', '<a href="https://www.unitedway.org/donation-request">United Way</a>')]).formKind, null, 'another organisation’s request page is not theirs');
});

test('a model failure at rung 3 keeps the phone the pages gave; with nothing found it still throws', async () => {
  const down: Ask = async () => { throw new Error('401'); };
  const withPhone = await climb({ website: 'https://a.com/', previewEmail: null }, { render: web({ 'https://a.com/': '<a href="tel:2255550100">Call</a>' }).render, ask: down, stillAccepted: yes });
  assert.equal((withPhone as Contact).phone, '2255550100');
  await assert.rejects(climb({ website: 'https://a.com/', previewEmail: null }, { render: web({ 'https://a.com/': '<p>Hi</p>' }).render, ask: down, stillAccepted: yes }), /401/);
});
