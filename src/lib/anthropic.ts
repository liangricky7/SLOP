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
