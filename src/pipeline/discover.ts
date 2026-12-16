import { parseArgs } from 'node:util';
import { db } from '@/db';
import { identityOf, normalizeCompany, normalizeDomain, sameCompany, type CompanyIdentity } from '@/db/normalize';
import { leads } from '@/db/schema';
import { ask, nullable } from '@/lib/anthropic';
import { run } from '@/lib/key-prompt';
import { places, web, type Hit } from '@/lib/search';
import { excluded } from './exclusions';
import { dollars, spentToday } from '@/lib/spend';

/**
 * Find new companies: the model writes a search plan from team.md, real APIs do
 * the finding, code normalizes, de-dups against every row, applies the hard
 * exclusions and inserts as `discovered`. Reports a shortfall; never pads.
 *
 *   npm run discover -- --count 20
 */

type Planned = { bucket: string; source: 'places' | 'web'; query: string };

const PLAN = (n: number) => `Plan web and map searches that find companies that might sponsor LSU TigerRacing, following "Who we look for" in the team context.
Write ${n} search queries spread across the buckets there. Each query describes a kind of company (and, for the local bucket, a place); never name a specific company.
Use source "places" for the local bucket (a Google Maps search) and "web" for every other bucket (a web search).`;

const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    queries: {
      type: 'array',
      items: {
        type: 'object',
        properties: { bucket: { type: 'string' }, source: { type: 'string', enum: ['places', 'web'] }, query: { type: 'string' } },
        required: ['bucket', 'source', 'query'],
        additionalProperties: false,
      },
    },
  },
  required: ['queries'],
  additionalProperties: false,
};

const NAME_TASK = `Each numbered item below is a web search result (title and excerpt). For each one, decide whether the page belongs to a company's own website — not a directory, list article, news story, marketplace, job board or social profile.
If it does, give the company's name exactly as it is written in that item's title or excerpt. Otherwise give null.
Return one entry per item, in order.`;

/**
 * A web result's site counts as the company's only when its domain spells the name (acmebatteries.com,
 * acme.com for "Acme Electric", smithandsons.com for "Smith"), not when it merely shares a word with it
 * (louisianadirectory.com for "Louisiana Machine Works").
 */
export function ownSite(name: string, website: string | null): string | null {
  const label = normalizeDomain(website)?.split('.')[0];
  const joined = normalizeCompany(name).replace(/ /g, '');
  if (!label || label.length < 3 || joined.length < 3) return null;
  return joined.includes(label) || label.startsWith(joined) ? website : null;
}

/** Web results are pages; name the company only when the name is written in the result itself. */
export async function nameWebHits(hits: Hit[], askModel = ask): Promise<Hit[]> {
  if (!hits.length) return hits;
  const { names } = await askModel<{ names: (string | null)[] }>({
    task: NAME_TASK,
    input: hits.map((h, i) => `${i + 1}. ${h.title}\n${h.snippet.slice(0, 400)}`).join('\n\n'),
    schema: { type: 'object', properties: { names: { type: 'array', items: nullable } }, required: ['names'], additionalProperties: false },
  });
  return hits.map((h, i) => {
    const name = names[i]?.trim();
    const written = name && `${h.title} ${h.snippet}`.toLowerCase().includes(name.toLowerCase());
    return written ? { ...h, name, website: ownSite(name, h.website) } : { ...h, name: null };
  });
}

/** Find up to `want` new companies. Shared by the terminal script and the Search button; returns the one-line summary. */
export async function discover(want: number, log: (line: string, step?: 'plan' | 'search') => void = (l) => console.log(l)): Promise<{ inserted: number; summary: string }> {
  if (!Number.isInteger(want) || want < 1) throw new Error('The count must be a positive whole number.');
  const n = Math.max(4, Math.ceil(want / 4));
  log('Planning searches from team.md', 'plan');
  const { queries } = await ask<{ queries: Planned[] }>({
    task: PLAN(n),
    input: `Plan searches for about ${want} new companies.`,
    schema: PLAN_SCHEMA,
    maxTokens: Math.max(1024, 64 * n),
  });
  // Every row, whatever its status: a rejected company must never come back as "new".
  const seen: CompanyIdentity[] = await db.select({ nameKey: leads.nameKey, domain: leads.domain }).from(leads);
  const tally = { inserted: 0, known: 0, excluded: 0, notACompany: 0, failedQueries: 0, failedInserts: 0 };

  let lastError = '';
  for (const [i, q] of queries.entries()) {
    if (tally.inserted >= want) break;
    log(`Search ${i + 1} of ${queries.length}: ${q.query} (${tally.inserted} new so far)`, 'search');
    let hits: Hit[];
    try {
      hits = q.source === 'places' ? await places(q.query) : await nameWebHits(await web(q.query));
    } catch (e) {
      tally.failedQueries++;
      lastError = e instanceof Error ? e.message : 'search failed';
      log(`  skipped "${q.query}": ${lastError}`);
      continue;
    }
    for (const h of hits) {
      if (tally.inserted >= want) break;
      if (!h.name) {
        tally.notACompany++;
        continue;
      }
      let id: CompanyIdentity;
      try {
        id = identityOf(h.name, h.website);
      } catch {
        tally.notACompany++;
        continue;
      }
      if (seen.some((s) => sameCompany(s, id))) {
        tally.known++;
        continue;
      }
      seen.push(id); // excluded ones too, so a later query doesn't re-check them
      const why = excluded({ name: h.name, domain: id.domain, website: h.website, types: h.types });
      if (why) {
        tally.excluded++;
        log(`  excluded ${h.name}: ${why}`);
        continue;
      }
      // ponytail: de-dup reads one snapshot at start; two discover runs at once could both insert a company. Run one at a time.
      try {
        await db.insert(leads).values({
          companyName: h.name,
          website: h.website,
          nameKey: id.nameKey,
          domain: id.domain,
          provenance: { source: h.source, query: q.query, bucket: q.bucket, retrievedAt: new Date().toISOString(), ref: h.ref, record: `${h.title}\n${h.snippet}` },
          status: 'discovered',
        });
      } catch (e) {
        tally.failedInserts++;
        log(`  couldn't save ${h.name}: ${e instanceof Error ? e.message : 'database error'}`);
        continue;
      }
      tally.inserted++;
      log(`  + ${h.name} (${q.bucket})`);
    }
  }

  if (queries.length && tally.failedQueries === queries.length) throw new Error(`every search failed. Last error: ${lastError}`);
  const summary =
    `Found ${tally.inserted} of ${want} wanted. Already known: ${tally.known}. Excluded: ${tally.excluded}. Not a company: ${tally.notACompany}. Failed searches: ${tally.failedQueries}. Failed saves: ${tally.failedInserts}.` +
    (tally.inserted < want ? ` Shortfall of ${want - tally.inserted}: the searches ran out. Run again, or widen "Who we look for" in context/team.md.` : '');
  return { inserted: tally.inserted, summary };
}

async function main() {
  const { summary } = await discover(Number(parseArgs({ options: { count: { type: 'string', default: '20' } } }).values.count));
  console.log(`\n${summary}\nNext: npm run preview`);
  console.log(`Spent ${dollars(spentToday())} at list price (before free allowances).`);
}

// Run only as a script, not when a test imports nameWebHits.
if (process.argv[1]?.endsWith('discover.ts')) run(main);
