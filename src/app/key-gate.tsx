import { unlock } from './actions/key';

/**
 * Rendered in place of the entire app whenever this server process has no key.
 * No nav, no partial access -- nothing behind it renders until a key is set.
 */
export function KeyGate() {
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <form
        action={unlock}
        className="flex w-full max-w-[420px] flex-col gap-4 rounded-[10px] border border-zinc-200 bg-white p-8"
      >
        <div className="flex items-center gap-2 text-[15px] font-bold tracking-[0.04em]">
          <span aria-hidden="true" className="size-2.5 rounded-sm bg-tiger" />
          SLOP
        </div>
        <h1 className="text-xl font-bold">Enter your Anthropic API key</h1>
        <p className="text-sm leading-relaxed text-zinc-700">
          Kept in this server&apos;s memory only. Nothing is saved to disk, the database or the
          browser. Restarting the server clears it.
        </p>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="k" className="text-[13px] font-semibold">
            API key
          </label>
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
            placeholder="sk-ant-…"
            aria-describedby="k-help"
            className="h-10 w-full rounded-md border border-zinc-300 px-3 text-sm"
          />
          <span id="k-help" className="text-[13px] text-zinc-600">
            Paste it from console.anthropic.com → API keys.
          </span>
        </div>

        <button
          type="submit"
          className="h-10 rounded-md bg-tiger text-sm font-semibold text-white hover:brightness-95"
        >
          Unlock SLOP
        </button>
      </form>
    </main>
  );
}
