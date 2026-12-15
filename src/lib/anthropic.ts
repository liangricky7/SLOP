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

/** One model call: what to do, what to read, and the JSON shape to return. */
export type Ask = <T>(req: { task: string; input: string; schema: Record<string, unknown>; maxTokens?: number }) => Promise<T>;

/**
 * The only way stages call the model. team.md goes first, byte-identical, with a
 * cache breakpoint after it; the per-call task and input come after. Thinking is
 * off (it bills as output) and the answer must match `schema` (structured output).
 */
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
