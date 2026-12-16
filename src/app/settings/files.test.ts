import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseTemplate } from '@/pipeline/draft';
import { templateText, toForm } from './files';

// The Settings form shows [Words] and writes the file back. Draft must see the same template it saw before the round trip.
test('every template survives the settings form unchanged', async () => {
  for (const f of (await readdir('context/templates')).filter((f) => f.endsWith('.md'))) {
    const id = f.slice(0, -3);
    const t = parseTemplate(id, await readFile(`context/templates/${f}`, 'utf8'));
    const form = toForm(t);
    assert.ok(!/\{\{/.test(JSON.stringify(form)), `${f}: a slot the form can't show as a [Word]`);
    assert.deepEqual(parseTemplate(id, templateText(form)), t, f);
  }
});
