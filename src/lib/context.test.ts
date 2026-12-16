import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { loadTemplates } from '@/pipeline/draft';
import { memberDir, readContext } from './anthropic';

// A member's own copy wins for that member only; everyone else keeps the team's.
test('a personal copy overrides the team default for its owner only', async () => {
  const me = 'copy-test@example.test';
  const dir = memberDir(me);
  const team = (await readContext('templates/local.md')).replace(/^pitch: .*$/m, 'pitch: My local pitch');
  try {
    await mkdir(path.join(dir, 'templates'), { recursive: true });
    await writeFile(path.join(dir, 'writing.md'), 'Write like me.');
    await writeFile(path.join(dir, 'templates', 'local.md'), team);
    await writeFile(path.join(dir, 'templates', 'mine-only.md'), team.replace('My local pitch', 'Only mine'));

    assert.equal(await readContext('writing.md', me), 'Write like me.');
    assert.notEqual(await readContext('writing.md', 'someone-else@example.test'), 'Write like me.');
    assert.notEqual(await readContext('writing.md'), 'Write like me.');

    const mine = (await loadTemplates(me)).map((t) => t.pitch);
    const theirs = (await loadTemplates('someone-else@example.test')).map((t) => t.pitch);
    assert.ok(mine.includes('My local pitch') && mine.includes('Only mine') && !mine.includes('Local community'));
    assert.ok(theirs.includes('Local community') && !theirs.includes('Only mine'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
