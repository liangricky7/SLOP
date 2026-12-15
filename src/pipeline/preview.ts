import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { leads } from '@/db/schema';
import { ask, quoted, type Ask } from '@/lib/anthropic';
import { boot } from '@/lib/key-prompt';
import { cheap, pickEmail, type Renderer } from '@/lib/render';

/**
 * Cheap pass over every new lead, one at a time (so team.md's cache entry is reused):
 * fetch the site, regex a listed email, and have the model set category, relevance
 * and a one-line reason. No site → scored from the API record, marked `metadata`.
 *
 *   npx tsx --env-file=.env.local src/pipeline/preview.ts
 */

const TASK = `Judge one company as a possible sponsor for LSU TigerRacing, using "Who we look for" in the team context.
- "category": the kind of company in one to three words (for example "Machine shop", "Battery maker", "CAD software").
- "relevance": from 0 to 1, how likely they are to sponsor or supply the team. Use the whole range: 0.9 is a near-perfect fit, 0.5 is plausible, 0.1 is unlikely.
- "why": one short line, about this company, using only facts stated in the text below.
- "evidence": copy, word for word, the shortest passage from the text below that "why" relies on.
Never add facts that are not in the text.`;

const SCHEMA = {
  type: 'object',
  properties: { category: { type: 'string' }, relevance: { type: 'number' }, why: { type: 'string' }, evidence: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
  required: ['category', 'relevance', 'why', 'evidence'],
  additionalProperties: false,
};

type Lead = typeof leads.$inferSelect;
export type Preview = { relevance: number; whyRelevant: string; category: string; previewBasis: 'fetched' | 'metadata'; previewEmail: string | null };

/** Score one lead. Pure over its deps: no database writes. */
export async function score(lead: Pick<Lead, 'companyName' | 'website' | 'provenance'>, deps: { render: Renderer; ask: Ask }): Promise<Preview> {
  const page = lead.website ? await deps.render.render(lead.website) : null;
  const record = lead.provenance.record ?? '';
  const text = page ? page.text.slice(0, 6000) : '';
  const a = await deps.ask<{ category: string; relevance: number; why: string; evidence: string | null }>({
    task: TASK,
    input: [`Company: ${lead.companyName}`, `Found by searching: ${lead.provenance.query ?? 'n/a'} (${lead.provenance.bucket ?? 'n/a'})`, `Search result:\n${record}`, page ? `Their website (${page.url}):\n${text}` : 'Their website could not be read.']
      .join('\n\n'),
    schema: SCHEMA,
  });
  // Provenance: the reason must quote what was retrieved, or it's replaced with a true, generic one.
  const why = quoted(a.evidence, `${record} ${text}`) ? a.why.trim() : `Matched the “${lead.provenance.bucket ?? 'discovery'}” search; nothing specific to quote.`;
  return {
    relevance: Math.round(Math.min(1, Math.max(0, Number(a.relevance) || 0)) * 100) / 100,
    whyRelevant: why,
    category: a.category.trim().slice(0, 40),
    previewBasis: page ? 'fetched' : 'metadata',
    previewEmail: page ? pickEmail(page.emails) : null,
  };
}

async function main() {
  await boot();
  const todo = await db.select().from(leads).where(and(eq(leads.status, 'discovered'), isNull(leads.relevance))).orderBy(asc(leads.discoveredAt));
  if (!todo.length) return console.log('Nothing to preview. Run discover first.');
  let done = 0;
  for (const lead of todo) {
    try {
      const p = await score(lead, { render: cheap, ask });
      // Sole writer of these fields; conditional so a re-run or a decided lead is left alone.
      await db.update(leads).set(p).where(and(eq(leads.id, lead.id), eq(leads.status, 'discovered'), isNull(leads.relevance)));
      done++;
      console.log(`  ${p.relevance.toFixed(2)} ${lead.companyName}${p.previewBasis === 'metadata' ? ' (site not read)' : ''}`);
    } catch (e) {
      // Partial failure stays consistent: what finished is committed; this lead waits for the next run.
      console.warn(`  skipped ${lead.companyName}: ${e instanceof Error ? e.message : 'preview failed'}`);
    }
  }
  console.log(`\nPreviewed ${done} of ${todo.length}. They're waiting in /curate.`);
}

if (process.argv[1]?.endsWith('preview.ts')) {
  main()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
