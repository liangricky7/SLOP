import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '@/db';
import { leads } from '@/db/schema';
import { ask, nullable, supported, type Ask } from '@/lib/anthropic';
import { run } from '@/lib/key-prompt';
import { channels, cheap, pickEmail, type Renderer } from '@/lib/render';
import { dollars, spentToday } from '@/lib/spend';

/**
 * Cheap pass over every new lead, one at a time (so team.md's cache entry is reused):
 * fetch the site, regex a listed email, and have the model set category, relevance
 * and a one-line reason. No site → scored from the API record, marked `metadata`.
 *
 *   npm run preview
 */

const TASK = `Judge one company as a possible sponsor for LSU TigerRacing, using "Who we look for" in the team context.
- "category": the kind of company in one to three words (for example "Machine shop", "Battery maker", "CAD software").
- "relevance": from 0 to 1, how likely they are to sponsor or supply the team. Use the whole range: 0.9 is a near-perfect fit, 0.5 is plausible, 0.1 is unlikely.
- "why": one short line, about this company, using only facts stated in the text below.
- "evidence": copy, word for word, the shortest passage from the text below that "why" relies on.
Never add facts that are not in the text.`;

const SCHEMA = {
  type: 'object',
  properties: { category: { type: 'string' }, relevance: { type: 'number' }, why: { type: 'string' }, evidence: nullable },
  required: ['category', 'relevance', 'why', 'evidence'],
  additionalProperties: false,
};

type Lead = typeof leads.$inferSelect;
export type Preview = { relevance: number; whyRelevant: string; category: string; previewBasis: 'fetched' | 'metadata'; previewEmail: string | null; previewPhone: string | null; previewFormUrl: string | null; previewFormKind: 'contact' | 'donation' | null };

/** Score one lead. Pure over its deps: no database writes. */
export async function score(lead: Pick<Lead, 'companyName' | 'website' | 'domain' | 'provenance'>, deps: { render: Renderer; ask: Ask }): Promise<Preview> {
  // No domain = no company site (a social or directory profile): don't fetch it.
  const fetched = lead.website && lead.domain ? await deps.render.render(lead.website) : null;
  // A login wall or a JavaScript-only shell says nothing about them: score from the API record instead.
  const page = fetched && fetched.text.trim().length >= 200 ? fetched : null;
  const record = lead.provenance.record ?? '';
  const text = page ? page.text.slice(0, 6000) : '';
  const a = await deps.ask<{ category: string; relevance: number; why: string; evidence: string | null }>({
    task: TASK,
    input: [`Company: ${lead.companyName}`, `Found by searching: ${lead.provenance.query ?? 'n/a'} (${lead.provenance.bucket ?? 'n/a'})`, `Search result:\n${record}`, page ? `Their website (${page.url}):\n${text}` : 'Their website could not be read.']
      .join('\n\n'),
    schema: SCHEMA,
  });
  // Provenance: the reason must quote what was retrieved, or it's replaced with a true, generic one.
  const why = supported(a.why, a.evidence, `${record} ${text}`, lead.companyName) ? a.why.trim() : `Matched the “${lead.provenance.bucket ?? 'discovery'}” search; nothing specific to quote.`;
  return {
    relevance: Math.round(Math.min(1, Math.max(0, Number(a.relevance) || 0)) * 100) / 100,
    whyRelevant: why,
    category: a.category.trim().slice(0, 40),
    previewBasis: page ? 'fetched' : 'metadata',
    previewEmail: fetched ? pickEmail(fetched.emails, fetched.url) : null,
    // Phone, contact form or donation/sponsorship page linked from the homepage, as written there.
    ...(fetched ? (({ phone, formUrl, formKind }) => ({ previewPhone: phone, previewFormUrl: formUrl, previewFormKind: formKind }))(channels([fetched])) : { previewPhone: null, previewFormUrl: null, previewFormKind: null }),
  };
}

/** Score every discovered lead that has no preview yet. Shared by the terminal script and the Search button. */
export async function previewNew(log: (line: string, step?: 'rate') => void = (l) => console.log(l)): Promise<string> {
  const todo = await db.select().from(leads).where(and(eq(leads.status, 'discovered'), isNull(leads.relevance))).orderBy(asc(leads.discoveredAt));
  if (!todo.length) return 'Nothing to preview.';
  let done = 0;
  for (const [i, lead] of todo.entries()) {
    log(`Rating ${i + 1} of ${todo.length}: ${lead.companyName}`, 'rate');
    try {
      const p = await score(lead, { render: cheap, ask });
      // Sole writer of these fields; conditional so a re-run or a decided lead is left alone.
      await db.update(leads).set(p).where(and(eq(leads.id, lead.id), eq(leads.status, 'discovered'), isNull(leads.relevance)));
      done++;
      log(`  ${p.relevance.toFixed(2)} ${lead.companyName}${p.previewBasis === 'metadata' ? ' (site not read)' : ''}`);
    } catch (e) {
      // Partial failure stays consistent: what finished is committed; this lead waits for the next run.
      log(`  skipped ${lead.companyName}: ${e instanceof Error ? e.message : 'preview failed'}`);
    }
  }
  return `Scored ${done} of ${todo.length}.`;
}

async function main() {
  console.log(`\n${await previewNew()} They're waiting in Search.`);
  console.log(`Spent ${dollars(spentToday())} at list price (before free allowances).`);
}

if (process.argv[1]?.endsWith('preview.ts')) run(main);
