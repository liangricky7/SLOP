/** The context files a member may edit: the three fixed ones, or one template. Anything else (`../`, other folders) is refused. */
export const EDITABLE = /^(team\.md|writing\.md|renewal\.md|templates\/[a-z0-9][a-z0-9-]*\.md)$/;

/** Whose copy an edit changes: the member's own, or the team default (everyone without their own copy). */
export type Scope = 'mine' | 'team';

/** The file with no personal copies: About the team feeds Search and contact finding, which fill the shared lead list. */
export const TEAM_ONLY = 'team.md';

/** What members see instead of file names. Templates are named by their own `pitch:` line. */
export const FIXED: Record<string, { name: string; hint: string }> = {
  'team.md': { name: 'About the team', hint: 'Who we are and the kinds of companies we look for. Every AI step reads this.' },
  'writing.md': { name: 'Writing style', hint: 'How the personal opening line of each email should sound.' },
  'renewal.md': { name: 'Returning-company lines', hint: 'The sentence that opens an email to a company we’ve contacted before.' },
};

/** A template's display name: its `pitch:` line, else its file name in words. */
export const templateName = (file: string, text: string) =>
  text.match(/^pitch:[ \t]*(.+)$/m)?.[1].trim() || file.replace(/^templates\//, '').replace(/\.md$/, '').replace(/-/g, ' ');

/** "Local businesses" → templates/local-businesses.md */
export const templateFile = (name: string) => `templates/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.md`;

/** A template as the form shows it: plain fields, fill-ins as [Words] instead of {{slots}}. */
export type TemplateFields = {
  pitch: string;
  when: string;
  genericHook: string;
  knows: { subject: string; body: string };
  fresh: { subject: string; body: string };
};

/** Draft's slots (src/pipeline/draft.ts `compose`) and the words members see for them. */
export const SLOTS = [
  ['greeting', 'Greeting', '“Hi Sam,” or “Hello Acme team,”'],
  ['company', 'Company name', 'The company’s name'],
  ['history', 'Returning-company line', 'Mentions last season if we’ve contacted them before; blank on a first email'],
  ['hook', 'Personal opening line', 'A sentence about this company from its website, or the fallback line below'],
  ['sender', 'Your name', 'The name of the member sending it'],
] as const;

export const SLOT_WORDS = SLOTS.map(([, w]) => w);
export type SlotWord = (typeof SLOT_WORDS)[number];

type Version = { subject: string; body: string };
/** A parsed template (src/pipeline/draft.ts parseTemplate) as the form's fields. */
export const toForm = (t: { pitch: string; when: string; genericHook: string; versions: Record<'knows-fsae' | 'new-to-fsae', Version> }): TemplateFields => {
  const v = (x: Version) => ({ subject: toWords(x.subject), body: toWords(x.body) });
  return { pitch: t.pitch, when: t.when, genericHook: toWords(t.genericHook), knows: v(t.versions['knows-fsae']), fresh: v(t.versions['new-to-fsae']) };
};

export const toWords = (s: string) => SLOTS.reduce((t, [k, w]) => t.replaceAll(`{{${k}}}`, `[${w}]`), s);
export const toSlots = (s: string) => SLOTS.reduce((t, [k, w]) => t.replaceAll(`[${w}]`, `{{${k}}}`), s);

const one = (s: string) => s.replace(/\s+/g, ' ').trim(); // header fields and subjects are single lines in the file

/** The fields as they come back after a save: single lines collapsed, bodies trimmed. */
export const tidy = (f: TemplateFields): TemplateFields => {
  const v = (x: Version) => ({ subject: one(x.subject), body: x.body.trim() });
  return { pitch: one(f.pitch), when: one(f.when), genericHook: one(f.genericHook), knows: v(f.knows), fresh: v(f.fresh) };
};

/** The form's fields as a template file, in the format parseTemplate (src/pipeline/draft.ts) reads. */
export const templateText = (f: TemplateFields) =>
  [
    `pitch: ${one(f.pitch)}`,
    `when: ${one(f.when)}`,
    `generic_hook: ${toSlots(one(f.genericHook))}`,
    '',
    '--- knows-fsae',
    `Subject: ${toSlots(one(f.knows.subject))}`,
    '',
    toSlots(f.knows.body.trim()),
    '',
    '--- new-to-fsae',
    `Subject: ${toSlots(one(f.fresh.subject))}`,
    '',
    toSlots(f.fresh.body.trim()),
    '',
  ].join('\n');

/** Good enough to catch a typo or a name in the email box. */
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
