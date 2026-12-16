import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parseTemplate } from '@/pipeline/draft';
import { templateText, toWords } from './files';

// The Admin form shows [Words] and writes the file back. Draft must see the same template it saw before the round trip.
test('every template survives the admin form unchanged', async () => {
  for (const f of (await readdir('context/templates')).filter((f) => f.endsWith('.md'))) {
    const id = f.slice(0, -3);
    const t = parseTemplate(id, await readFile(`context/templates/${f}`, 'utf8'));
    const v = (x: { subject: string; body: string }) => ({ subject: toWords(x.subject), body: toWords(x.body) });
    const form = { pitch: t.pitch, when: t.when, genericHook: toWords(t.genericHook), knows: v(t.versions['knows-fsae']), fresh: v(t.versions['new-to-fsae']) };
    assert.ok(!/\{\{/.test(JSON.stringify(form)), `${f}: a slot the form can't show as a [Word]`);
    assert.deepEqual(parseTemplate(id, templateText(form)), t, f);
  }
});
