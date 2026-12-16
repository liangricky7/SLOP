import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { setKey } from './keys';
import { spentToday } from './spend';

/**
 * Read an API key from the terminal with echo suppressed.
 *
 * Refuses a non-TTY stdin on purpose: `echo $KEY | npx tsx ...` would put the
 * key in shell history, which is exactly the kind of persistence this whole
 * arrangement exists to prevent. Delete the isTTY check if you decide you want
 * to pipe it in anyway.
 */
export async function promptForKey(): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      'stdin is not a terminal. Run this from an interactive shell -- piping the key ' +
        'in would leave it in your shell history.',
    );
  }

  let muted = false;
  const out = new Writable({
    write(chunk, _encoding, callback) {
      if (!muted) process.stdout.write(chunk);
      callback();
    },
  });

  const rl = createInterface({ input: process.stdin, output: out, terminal: true });

  const key = await new Promise<string>((resolve) => {
    rl.question('Anthropic API key (not stored anywhere): ', resolve);
    // question() writes the prompt first; mute immediately after so the typed
    // characters never reach the terminal.
    muted = true;
  });

  rl.close();
  process.stdout.write('\n');
  return key;
}

/** Ask for the key before anything touches the API. Batch scripts get it via run(). */
export async function boot(): Promise<void> {
  setKey(await promptForKey());
}

/** Run a batch stage as a script: key first, then the stage, then what it spent; exit 1 with just the message on failure. */
export function run(main: () => Promise<unknown>): void {
  boot()
    .then(main)
    .then(() => console.log(`Spent ${spentToday()} at list price (before free allowances).`))
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
