/**
 * What this process spent today on paid APIs, at list price (before any free monthly allowance).
 * Shown on the Search screen and printed at the end of a terminal run, so spend is visible before
 * anyone argues for a cap (open question 5: count first, cap later).
 */
// ponytail: in memory per process, so a restart resets it and each tsx run counts its own; a table if a cap ever needs the team-wide total.

// Haiku 5.5 per token (prompts under 100K): cache writes cost 1.25x input, cache reads 0.1x.
const TOKEN = { input: 0.1e-6, cacheWrite: 0.125e-6, cacheRead: 0.01e-6, output: 0.5e-6 };
export const PLACES_CALL = 35 / 1000; // Text Search at the Enterprise SKU (the field mask asks for websiteUri)
export const TAVILY_CREDIT = 0.008; // basic search = 1 credit, pay-as-you-go price

type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
export const modelCost = (u: Usage) =>
  u.input_tokens * TOKEN.input + (u.cache_creation_input_tokens ?? 0) * TOKEN.cacheWrite + (u.cache_read_input_tokens ?? 0) * TOKEN.cacheRead + u.output_tokens * TOKEN.output;

// globalThis, like the key: survives dev hot reloads.
const g = globalThis as { slopSpend?: { day: string; usd: number } };
const today = () => new Date().toLocaleDateString('en-CA'); // the server's own day (YYYY-MM-DD), not UTC's

export function spend(usd: number) {
  if (g.slopSpend?.day !== today()) g.slopSpend = { day: today(), usd: 0 };
  g.slopSpend.usd += usd;
}

/** Today's total so far, as dollars. */
export function spentToday(): string {
  const usd = g.slopSpend?.day === today() ? g.slopSpend.usd : 0;
  return `$${usd < 1 ? usd.toFixed(3) : usd.toFixed(2)}`;
}
