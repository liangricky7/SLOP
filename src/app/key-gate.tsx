import { unlock } from './actions/key';
import { field, Mark, primary } from './ui';

/**
 * Rendered in place of the entire app whenever this server process has no key.
 * No nav, no partial access -- nothing behind it renders until a key is set.
 */
export function KeyGate() {
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form action={unlock} className="flex w-full max-w-[420px] flex-col gap-4 rounded-lg border border-line bg-white p-8">
        <Mark />
        <h1 className="text-xl font-bold">Unlock SLOP</h1>
        <p className="text-muted">
          SLOP needs the team’s Anthropic API key to write drafts and find contacts. It stays in this server’s memory only: nothing is
          saved, and restarting the server forgets it.
        </p>
        <label htmlFor="k" className="flex flex-col gap-1.5 text-[13px] font-semibold">
          Anthropic API key
          <input
            id="k"
            name="k"
            type="password"
            required
            autoFocus
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            aria-describedby="k-help"
            className={`${field} h-10`}
          />
        </label>
        <span id="k-help" className="-mt-2 text-[13px] text-muted">
          Ask your sponsorship lead, or copy it from console.anthropic.com under API keys.
        </span>
        <button type="submit" className={`${primary} h-10`}>
          Unlock SLOP
        </button>
      </form>
    </main>
  );
}
