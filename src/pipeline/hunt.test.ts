import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ask } from '../lib/anthropic';
import { parse, pickEmail, type Page } from '../lib/render';
import { climb, contactPages, guessEmail, type Contact } from './hunt';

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
  assert.deepEqual(c, { name: null, role: null, email: 'info@acme.com', confidence: 'found', source: 'preview' });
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
  assert.deepEqual(real, { name: 'Jane Doe', role: 'Marketing Director', email: 'jane.doe@acme.com', confidence: 'guessed', source: 'hunt' });

  const made_up = await climb(lead, { render: web(sites).render, ask: asked({ name: 'John Smith', role: 'CEO', email: null }), stillAccepted: yes });
  assert.deepEqual(made_up, { name: null, role: null, email: null, confidence: 'none', source: 'hunt' });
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
  assert.deepEqual(c, { name: null, role: null, email: null, confidence: 'none', source: 'hunt' });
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
