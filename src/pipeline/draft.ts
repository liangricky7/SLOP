import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { emails, leads, sponsorships } from '@/db/schema';
import { personName } from '@/db/normalize';
import { currentSeason } from '@/db/season';
import { ask, memberDir, nullable, readContext, supported, TEAM_DIR } from '@/lib/anthropic';
import { cheap } from '@/lib/render';

const uncomment = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '');

type Version = 'knows-fsae' | 'new-to-fsae';
export type Template = { id: string; pitch: string; when: string; genericHook: string; versions: Record<Version, { subject: string; body: string }> };

/** Parse one context/templates/*.md file: `key: value` header lines, then `--- knows-fsae` / `--- new-to-fsae` sections. */
export function parseTemplate(id: string, raw: string): Template {
  const text = uncomment(raw.replace(/\r\n/g, '\n'));
  const [head, ...parts] = text.split(/^--- (knows-fsae|new-to-fsae)\s*$/m);
  const field = (k: string) => head.match(new RegExp(`^${k}:[ \\t]*(.+)$`, 'm'))?.[1].trim(); // spaces or tabs only: a blank key must not take the next line
  const versions = {} as Template['versions'];
  for (let i = 0; i < parts.length; i += 2) {
    const [first, ...rest] = parts[i + 1].trim().split('\n');
    const subject = first.match(/^Subject:\s*(.+)$/)?.[1];
    if (!subject) throw new Error(`context/templates/${id}.md: the ${parts[i]} section must start with "Subject: ...".`);
    versions[parts[i] as Version] = { subject, body: rest.join('\n').trim() };
  }
  const t = { id, pitch: field('pitch'), when: field('when'), genericHook: field('generic_hook'), versions };
  if (!t.pitch || !t.when || !t.genericHook || !versions['knows-fsae'] || !versions['new-to-fsae'])
    throw new Error(`context/templates/${id}.md needs pitch, when, generic_hook and both a knows-fsae and a new-to-fsae section.`);
  // Without it a renewal would go out reading like a first contact.
  if (!Object.values(versions).every((v) => v.body.includes('{{history}}'))) throw new Error(`context/templates/${id}.md: both sections need a {{history}} slot (last season's line; empty on a first contact).`);
  return t as Template;
}

/** The template file names (`local.md`, …) in one context folder: the team's or a member's. */
export const listTemplates = async (dir: string) => (await readdir(path.join(dir, 'templates')).catch(() => [])).filter((f) => f.endsWith('.md'));

/** Every template, read fresh on each call (like team.md): the team's, plus `member`'s own, theirs winning on the same name. */
export async function loadTemplates(member?: string): Promise<Template[]> {
  const files = [...new Set([...(await listTemplates(TEAM_DIR)), ...(member ? await listTemplates(memberDir(member)) : [])])].sort();
  if (!files.length) throw new Error('context/templates/ has no templates. Drafting needs at least one.');
  return Promise.all(files.map(async (f) => parseTemplate(f.slice(0, -3), await readContext(`templates/${f}`, member))));
}

export const RENEWAL = ['sponsor', 'declined', 'in_talks', 'replied', 'contacted'] as const;
export type Renewal = (typeof RENEWAL)[number];

/** context/renewal.md: one `state: line` per renewal state, read fresh on each call. */
export function parseRenewal(raw: string): Record<Renewal, string> {
  const text = uncomment(raw);
  const lines = Object.fromEntries(RENEWAL.map((k) => [k, text.match(new RegExp(`^${k}:[ \\t]*(.+)$`, 'm'))?.[1].trim()]));
  const missing = RENEWAL.filter((k) => !lines[k]);
  if (missing.length) throw new Error(`context/renewal.md needs a line for: ${missing.join(', ')}.`);
  return lines as Record<Renewal, string>;
}

type Row = { status: string; season: string | null };
/**
 * Whether a lead may be drafted in `season`, from its sent emails and sponsorships. Pure, so the
 * rollover test can drive it with two dates. Refuses current-season contact, sponsors and declines;
 * otherwise names the state that picks the renewal line: talks this season, else the latest earlier season (null = first contact).
 */
export function standing(sent: Row[], sponsors: Row[], season: string): { refuse: string } | { renewal: Renewal | null; since: string } {
  if (sent.some((e) => e.season === season)) return { refuse: `Not drafted: already contacted in ${season}.` };
  const now = sponsors.find((s) => s.season === season)?.status;
  if (now === 'sponsor' || now === 'declined') return { refuse: `Not drafted: they’re marked ${now === 'sponsor' ? 'a sponsor' : 'declined'} for ${season}.` };
  if (now === 'in_talks') return { renewal: 'in_talks', since: season };
  const since = [...sent, ...sponsors].map((r) => r.season ?? '').filter((s) => s && s < season).sort().at(-1);
  if (!since) return { renewal: null, since: '' };
  const sp = sponsors.find((s) => s.season === since)?.status as Renewal | undefined;
  const replied = sent.some((e) => e.season === since && e.status === 'replied');
  return { renewal: sp ?? (replied ? 'replied' : 'contacted'), since };
}

/**
 * Put values into {{slots}}. The template is checked, not the result (a company name may contain braces):
 * an unknown slot, or a near miss like {{ company }}, is a typo that must not reach an email.
 */
export function fill(text: string, slots: Record<string, string>): string {
  for (const [m, k] of text.matchAll(/\{\{([^{}]*)\}\}/g)) if (!Object.hasOwn(slots, k)) throw new Error(`A template uses ${m}, which drafting doesn't fill.`);
  if (/\{\{|\}\}/.test(text.replace(/\{\{\w+\}\}/g, ''))) throw new Error('A template has a stray {{ or }}.');
  return text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => slots[k]);
}

/** The email, assembled by code. The model only chose the template and (maybe) wrote the hook. */
export function compose(
  t: Template,
  lead: { companyName: string; contactName: string | null; knowsFsae: boolean },
  hook: string | null,
  sender: string,
  history = '', // the renewal line, already filled; empty on a first contact
): { subject: string; body: string } {
  const v = t.versions[lead.knowsFsae ? 'knows-fsae' : 'new-to-fsae'];
  const first = lead.contactName ? personName(lead.contactName)?.[0] : undefined;
  const slots = { company: lead.companyName, sender, greeting: first ? `Hi ${first},` : `Hello ${lead.companyName} team,`, history: history && `${history} ` };
  return { subject: fill(v.subject, slots), body: fill(v.body, { ...slots, hook: hook ?? fill(t.genericHook, slots) }) };
}

const TASK = (ts: Template[], writing: string) => `You help LSU TigerRacing write a sponsorship email to one company. Code writes the email from a template; you only make two choices.
1. "template": which pitch fits this company best. Options:
${ts.map((t) => `- "${t.id}": ${t.pitch}. Use when: ${t.when}`).join('\n')}
2. "hook": one or two sentences to open the email, about this specific company, written to them ("you", "your"). Use ONLY facts stated in the company's website text; never add facts, and never repeat the team's notes (they are private). Do not describe TigerRacing, ask for anything or sign off. The template does that.
   "evidence": copy, word for word, the shortest passage from the website text that the hook relies on.
   If the text has no specific, usable fact about the company, set both hook and evidence to null.

How the hook should read:
${writing}`;

/**
 * Marks of machine-written prose that a hook must not carry (context/writing.md asks the model the same).
 * A match drops the hook for the template's generic line, like a hook with no fact behind it.
 */
const AI_TELLS = [
  /—|(?<!\d)–|–(?!\d)/, // an en dash between digits is a range (1987–2020), not a tell
  /!/,
  /\bnot (just|only)\b/i,
  /\bI (came across|stumbled|noticed|hope|was (so |really |truly )?impressed)\b/i,
  /\b(delve|testament|tapestry|pivotal|underscores?|showcas\w*|innovati(ve|on)|cutting-edge|world-class|state-of-the-art|seamless\w*|unparalleled|renowned|unwavering|truly|genuinely|commitment to|dedication to|passion for|at the forefront|(vital|key|crucial) role)\b/i,
];
/** The company's own name is never a tell: "Seamless Gutters" must not lose its hook. */
export const aiTells = (hook: string, companyName = '') =>
  AI_TELLS.some((re) => re.test(companyName ? hook.split(companyName).join('') : hook));

const ANSWER = (ids: string[]) => ({
  type: 'object',
  properties: {
    template: { type: 'string', enum: ids },
    hook: nullable,
    evidence: nullable,
  },
  required: ['template', 'hook', 'evidence'],
  additionalProperties: false,
});

export type DraftResult = { ok: boolean; message: string };

/**
 * Draft one lead for its owner. Refuses anything that would break a rule:
 * not the owner's, form-only with no form link, already contacted / sponsoring /
 * declined this season, or already holding an open draft. A company with an
 * earlier season gets that season's renewal line. Writes emails.subject/body once.
 */
export async function draft(leadId: string, me: { email: string; name: string }): Promise<DraftResult> {
  const season = currentSeason();
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.status !== 'accepted') return { ok: false, message: 'Not drafted: the lead isn’t accepted.' };
  if (lead.ownerEmail !== me.email) return { ok: false, message: 'Not drafted: only the owner drafts. Take it over first.' };
  // The draft goes into their form, so it needs the form's link (hunt finds it, or the owner enters it).
  if (/contact form/i.test(lead.contactMethod ?? '') && !lead.contactFormUrl)
    return { ok: false, message: 'Not drafted: the team sheet says they take a contact form, and SLOP has no link to it. Enter the form link with the contact.' };
  // Its emails and sponsorships, read again inside the final transaction: a decision can land during the model call.
  const record = (q: Pick<typeof db, 'select'>) =>
    Promise.all([
      q.select({ status: emails.status, season: emails.season }).from(emails).where(eq(emails.leadId, leadId)),
      q.select({ status: sponsorships.status, season: sponsorships.season }).from(sponsorships).where(eq(sponsorships.leadId, leadId)),
    ]);
  const isOpen = (e: { status: string }) => e.status === 'drafted' || e.status === 'approved';
  const sent = (es: { status: string; season: string | null }[]) => es.filter((e) => e.status === 'sent' || e.status === 'replied');
  const [past, sp] = await record(db);
  if (past.some(isOpen)) return { ok: false, message: 'It already has a draft. Edit that one, or kill it to start over.' };
  const st = standing(sent(past), sp, season);
  if ('refuse' in st) return { ok: false, message: st.refuse };
  const history = st.renewal ? fill(parseRenewal(await readContext('renewal.md', me.email))[st.renewal], { season: st.since, company: lead.companyName }) : '';

  const templates = await loadTemplates(me.email);
  const writing = uncomment(await readContext('writing.md', me.email)).trim();
  const page = lead.website ? await cheap.render(lead.website) : null;
  const siteText = page?.text.slice(0, 8000) ?? '';
  const input = [
    `Company: ${lead.companyName}`,
    lead.category && `Category: ${lead.category}`,
    lead.locality && `Local or national (team's note): ${lead.locality}`,
    lead.sponsorAsk && `What the team wants to ask them for: ${lead.sponsorAsk}`,
    lead.notes && `Team's private notes (context only, never quote or repeat them):\n${lead.notes}`,
    page ? `Their website text (${page.url}):\n${siteText}` : 'Their website could not be read.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const a = await ask<{ template: string; hook: string | null; evidence: string | null }>({ task: TASK(templates, writing), input, schema: ANSWER(templates.map((t) => t.id)) });
  const t = templates.find((x) => x.id === a.template) ?? templates[0];
  // Provenance: the hook must quote their own site, and every name or number in it must be there too.
  const sourced = supported(a.hook, a.evidence, siteText, lead.companyName) ? a.hook!.trim() : null;
  const hook = sourced && !aiTells(sourced, lead.companyName) ? sourced : null;
  const { subject, body } = compose(t, lead, hook, me.name, history);

  // Insert only while the lead is still this member's and accepted, with no open draft, and still draftable this season.
  const rows = await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: leads.id }).from(leads).where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), eq(leads.ownerEmail, me.email))).for('update');
    if (!still) return 0;
    const [nowPast, nowSp] = await record(tx);
    if (nowPast.some(isOpen) || 'refuse' in standing(sent(nowPast), nowSp, season)) return 0;
    await tx.insert(emails).values({ leadId, subject, body, status: 'drafted' });
    return 1;
  });
  if (!rows) return { ok: false, message: 'Not drafted: the lead changed while drafting.' };
  const how = hook ? 'a hook from their site' : sourced ? 'its generic opening (the hook read as machine-written)' : 'its generic opening (no usable fact found)';
  return { ok: true, message: `Drafted with the “${t.pitch}” template and ${how}${st.renewal ? `, as a follow-up to ${st.since}` : ''}.` };
}

