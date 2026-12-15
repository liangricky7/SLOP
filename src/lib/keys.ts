/**
 * Process-lifetime API key store.
 *
 * The key lives in memory for exactly as long as the process does. It is never
 * written to disk, never written to the database, never logged, and never sent
 * back to the browser. Kill the process and it is gone.
 *
 * Every process needs its own key: the Next.js dev server holds one (entered
 * through the gate at `/`), and each `npx tsx src/pipeline/<x>.ts` run holds
 * its own (entered on stdin). They do not share memory, so they do not share
 * the key.
 */

// The Anthropic SDK resolves credentials from the environment when you
// construct a bare client -- ANTHROPIC_API_KEY, then ANTHROPIC_AUTH_TOKEN,
// then any `ant auth login` profile on disk. Every one of those is a
// persistence backdoor that would silently satisfy the gate. Drop the env vars
// at load, and always pass `apiKey` explicitly (see `anthropic.ts`) so a
// profile on disk can never win either.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;

type KeySlot = { key: string | null };

// Next.js dev-mode HMR re-evaluates modules on every file save, which would
// reset plain module state and drop the key mid-session. `globalThis` survives
// it.
const SLOT = Symbol.for('slop.apiKey');
const store = globalThis as unknown as Record<symbol, KeySlot | undefined>;
store[SLOT] ??= { key: null };
const slot = store[SLOT]!;

export function setKey(raw: string): void {
  const key = raw.trim();
  if (!key) throw new Error('Empty key.');
  slot.key = key;
}

export function hasKey(): boolean {
  return slot.key !== null;
}

/** Throws if no key has been entered in this process. */
export function requireKey(): string {
  if (slot.key === null) {
    throw new Error(
      'No API key in this process. Enter one before doing anything that calls the API.',
    );
  }
  return slot.key;
}

export function clearKey(): void {
  slot.key = null;
}
