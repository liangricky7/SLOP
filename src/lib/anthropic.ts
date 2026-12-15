import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { requireKey } from './keys';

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

/** Read a hand-written file under context/ on every call (never cached), refusing a missing or empty one. */
export async function readContext(file: string): Promise<string> {
  const full = path.join(process.cwd(), 'context', file);
  const text = await readFile(full, 'utf8').catch(() => '');
  if (!text.trim()) throw new Error(`context/${file} is missing or empty. Every AI stage needs it.`);
  return text;
}

/** JSON schema for "a string, or null when the text doesn't say". */
export const nullable = { anyOf: [{ type: 'string' }, { type: 'null' }] };

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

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
  const free = new Set([...squash(allowed).split(' '), 'you', 'your', 'yours', 'we', 'our', 'i', 'lsu', 'tigerracing', 'formula', 'sae']);
  // Specifics: numbers, and capitalized words that don't start a sentence.
  const specifics = [...claim.matchAll(/(?<![.!?]\s|^)\b([A-Z][\w&'-]*|\d[\d,.%]*)/g)].map((m) => m[1].toLowerCase().replace(/[.,]+$/, ''));
  return specifics.every((w) => free.has(w) || text.includes(w));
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
  if (res.stop_reason === 'refusal') throw new Error('The model declined this request.');
  if (res.stop_reason === 'max_tokens') throw new Error('The model ran out of room before finishing its answer.');
  const text = res.content.find((b) => b.type === 'text');
  if (!text || text.type !== 'text') throw new Error('The model returned no answer.');
  return JSON.parse(text.text);
};
