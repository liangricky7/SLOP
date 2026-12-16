import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { requireKey } from './keys';
import { modelCost, spend } from './spend';

/**
 * Build a client from the key held in this process.
 *
 * Deliberately NOT a module-level singleton -- a cached client would keep a
 * copy of the key alive after `clearKey()`, which defeats the point. Construct
 * one per call; it is a thin object, not a connection pool.
 *
 * `apiKey` is passed explicitly so the SDK never falls back to the environment
 * or to an `ant auth login` profile on disk.
 */
export function anthropic(): Anthropic {
  // baseURL pinned too: a stray ANTHROPIC_BASE_URL in the environment must not redirect the key.
  return new Anthropic({ apiKey: requireKey(), baseURL: 'https://api.anthropic.com' });
}

/**
 * Haiku 5.5 -- every stage: query planning, relevance scoring, contact extraction, the draft hook.
 * It thinks by default and thinking bills as output: call it with `thinking: { type: 'disabled' }`.
 */
export const MODEL = 'claude-haiku-5-5';

/** The team's copy of every context file. */
export const TEAM_DIR = path.join(process.cwd(), 'context');

/** One member's own copies, which win over the team's for what that member does (their drafts). Not in git. */
export const memberDir = (email: string) => path.join(TEAM_DIR, 'members', encodeURIComponent(email.toLowerCase()));

/**
 * Read a hand-written file under context/ on every call (never cached), refusing a missing or empty one.
 * With `member`, that member's own copy is read when they have one, else the team's.
 */
export async function readContext(file: string, member?: string): Promise<string> {
  const own = member ? await readFile(path.join(memberDir(member), file), 'utf8').catch(() => '') : '';
  const text = own.trim() ? own : await readFile(path.join(TEAM_DIR, file), 'utf8').catch(() => '');
  if (!text.trim()) throw new Error(`context/${file} is missing or empty. Every AI stage needs it.`);
  return text;
}

/** JSON schema for "a string, or null when the text doesn't say". */
export const nullable = { anyOf: [{ type: 'string' }, { type: 'null' }] };

// Curly quotes and the ellipsis character fold to ASCII: the model often straightens them when quoting.
// Parse spaces every element, so "<b>Acme</b>, a shop" reads "Acme , a shop": drop space before punctuation on both sides.
const squash = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/\s+/g, ' ').replace(/\s+(?=[,.;:!?)])/g, '').trim().toLowerCase();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Words that open a sentence without naming anything; everything else capitalized counts as a name.
const STARTERS = 'the this that these those its it their they there here since as with from in at for on by after when while congratulations thanks thank'.split(' ');
const NUMBER_WORD = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozens?|hundreds?|thousands?|millions?|billions?)\b/gi;

/**
 * Provenance check for a model's claim about a company (a draft hook, a preview reason).
 * The model must quote its evidence word for word from `retrieved`, and every specific
 * in the claim (numbers, capitalized names) must appear in `retrieved` too, so a real
 * quote can't be used to smuggle in an invented fact. `allowed` = words the claim may
 * use freely (the company's own name).
 */
export function supported(claim: string | null, evidence: string | null, retrieved: string, allowed = ''): boolean {
  if (!claim || !evidence) return false;
  const text = squash(retrieved);
  const quote = squash(evidence);
  if (quote.length < 12 || !text.includes(quote)) return false;
  const free = new Set([...squash(allowed).split(' '), ...STARTERS, 'you', 'your', 'yours', 'we', 'our', 'i', 'lsu', 'tigerracing', 'formula', 'sae']);
  const onPage = (w: string, tail = '') => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(w)}${tail}($|[^\\p{L}\\p{N}])`, 'u').test(text);
  // Specifics: numbers (in digits or words) and every capitalized word, the first one too ("Tesla relies on you").
  // Whole words: "5 states" isn't supported by "50 states", nor "EV" by "every".
  const named = [...claim.matchAll(/(?<![.!?]\s|^)\b([A-Z][\w&'-]*|\d[\d,.%]*)/g), ...claim.matchAll(NUMBER_WORD)].map((m) => m[1].toLowerCase().replace(/[.,]+$/, ''));
  // A sentence's first word may be a verb in another form ("Machines …" from "we machine …"): its stem must be on the page.
  const openers = [...claim.matchAll(/(?<=[.!?]\s|^)([A-Z][\w&'-]*)/g)].map((m) => m[1].toLowerCase());
  const stem = (w: string) => w.replace(/(es|s|ed|ing)$/, '');
  return named.every((w) => free.has(w) || onPage(w)) && openers.every((w) => free.has(w) || onPage(w) || (stem(w).length >= 4 && onPage(stem(w), '(e|es|s|ed|ing)?')));
}

/** One model call: what to do, what to read, and the JSON shape to return. */
export type Ask = <T>(req: { task: string; input: string; schema: Record<string, unknown>; maxTokens?: number }) => Promise<T>;

/**
 * The only way stages call the model. team.md goes first, byte-identical, with a
 * cache breakpoint after it; the per-call task and input come after. Thinking is
 * off (it bills as output) and the answer must match `schema` (structured output).
 */
// ponytail: the cache breakpoint pays off only once team.md passes the model's minimum cacheable prefix
// (a few thousand tokens); the starter file is shorter, so expect no cache hits until it's filled in.
export const ask: Ask = async ({ task, input, schema, maxTokens = 1024 }) => {
  const team = await readContext('team.md');
  const res = await anthropic().messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    thinking: { type: 'disabled' },
    system: [
      { type: 'text', text: team, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: task },
    ],
    messages: [{ role: 'user', content: input }],
    output_config: { format: { type: 'json_schema', schema } },
  });
  spend(modelCost(res.usage)); // billed whatever the answer turns out to be
  if (res.stop_reason === 'refusal') throw new Error('The model declined this request.');
  if (res.stop_reason === 'max_tokens') throw new Error('The model ran out of room before finishing its answer.');
  const text = res.content.find((b) => b.type === 'text');
  if (!text || text.type !== 'text') throw new Error('The model returned no answer.');
  return JSON.parse(text.text);
};
