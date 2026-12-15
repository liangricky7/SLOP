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

/** Haiku 4.5 -- bulk grunt work: query planning, relevance scoring, contact extraction. */
export const BULK_MODEL = 'claude-haiku-4-5';

/** Sonnet 5 -- email drafting. */
export const DRAFT_MODEL = 'claude-sonnet-5';
