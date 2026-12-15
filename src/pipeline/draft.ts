import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { emails, leads, sponsorships } from '@/db/schema';
import { currentSeason } from '@/db/season';
import { ask, readContext, type Ask } from '@/lib/anthropic';
import { cheap, type Renderer } from '@/lib/render';

type Version = 'knows-fsae' | 'new-to-fsae';
export type Template = { id: string; pitch: string; when: string; genericHook: string; versions: Record<Version, { subject: string; body: string }> };

/** Parse one context/templates/*.md file: `key: value` header lines, then `--- knows-fsae` / `--- new-to-fsae` sections. */
export function parseTemplate(id: string, raw: string): Template {
  const text = raw.replace(/<!--[\s\S]*?-->/g, '');
  const [head, ...parts] = text.split(/^--- (knows-fsae|new-to-fsae)\s*$/m);
  const field = (k: string) => head.match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))?.[1].trim();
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
  return t as Template;
}

/** Every template, read fresh on each call (like team.md). */
export async function loadTemplates(): Promise<Template[]> {
  const files = (await readdir(path.join(process.cwd(), 'context', 'templates')).catch(() => [])).filter((f) => f.endsWith('.md')).sort();
  if (!files.length) throw new Error('context/templates/ has no templates. Drafting needs at least one.');
  return Promise.all(files.map(async (f) => parseTemplate(f.slice(0, -3), await readContext(`templates/${f}`))));
}

/** Put values into {{slots}}; a slot left over means a typo in the template, which must not reach an email. */
export function fill(text: string, slots: Record<string, string>): string {
  const out = text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => slots[k] ?? m);
  const left = out.match(/\{\{\w+\}\}/);
  if (left) throw new Error(`A template uses ${left[0]}, which drafting doesn't fill.`);
  return out;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The email, assembled by code. The model only chose the template and (maybe) wrote the hook. */
export function compose(
  t: Template,
  lead: { companyName: string; contactName: string | null; knowsFsae: boolean },
  hook: string | null,
  sender: string,
): { subject: string; body: string } {
  const v = t.versions[lead.knowsFsae ? 'knows-fsae' : 'new-to-fsae'];
  const first = lead.contactName?.trim().split(/\s+/)[0];
  const slots = { company: lead.companyName, sender, greeting: first ? `Hi ${first},` : `Hello ${lead.companyName} team,` };
  return { subject: fill(v.subject, slots), body: fill(v.body, { ...slots, hook: hook ?? fill(t.genericHook, slots) }) };
}

/** Provenance check: keep the hook only when its supporting quote is really in the retrieved text. */
export function checkedHook(answer: { hook: string | null; evidence: string | null }, retrieved: string): string | null {
  const quote = answer.evidence && squash(answer.evidence);
  return answer.hook && quote && quote.length >= 12 && squash(retrieved).includes(quote) ? answer.hook.trim() : null;
}

const TASK = (ts: Template[]) => `You help LSU TigerRacing write a sponsorship email to one company. Code writes the email from a template; you only make two choices.
1. "template": which pitch fits this company best. Options:
${ts.map((t) => `- "${t.id}": ${t.pitch}. Use when: ${t.when}`).join('\n')}
2. "hook": one or two sentences to open the email, about this specific company, written to them ("you", "your"). Use ONLY facts stated in the company's page text or the team's notes below; never add facts. Do not describe TigerRacing, ask for anything or sign off — the template does that.
   "evidence": copy, word for word, the shortest passage from the page text or notes that the hook relies on.
   If the text has no specific, usable fact about the company, set both hook and evidence to null.`;

const ANSWER = (ids: string[]) => ({
  type: 'object',
  properties: {
    template: { type: 'string', enum: ids },
    hook: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    evidence: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
  required: ['template', 'hook', 'evidence'],
  additionalProperties: false,
});

export type DraftResult = { ok: boolean; message: string };

/**
 * Draft one lead for its owner. Refuses anything that would break a rule:
 * not the owner's, contact-form only, already contacted / sponsoring / declined
 * this season, contacted in an earlier season (renewals aren't designed yet), or
 * already holding an open draft. Writes emails.subject/body once.
 */
export async function draft(
  leadId: string,
  me: { email: string; name: string },
  deps: { render: Renderer; ask: Ask } = { render: cheap, ask },
): Promise<DraftResult> {
  const season = currentSeason();
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId));
  if (!lead || lead.status !== 'accepted') return { ok: false, message: 'Not drafted: the lead isn’t accepted.' };
  if (lead.ownerEmail !== me.email) return { ok: false, message: 'Not drafted: only the owner drafts. Take it over first.' };
  if (/contact form/i.test(lead.contactMethod ?? '')) return { ok: false, message: 'Not drafted: they take messages through a contact form, not email.' };
  const [past, sp] = await Promise.all([
    db.select({ status: emails.status, season: emails.season }).from(emails).where(eq(emails.leadId, leadId)),
    db.select({ status: sponsorships.status }).from(sponsorships).where(and(eq(sponsorships.leadId, leadId), eq(sponsorships.season, season))),
  ]);
  if (past.some((e) => e.status === 'drafted' || e.status === 'approved')) return { ok: false, message: 'It already has a draft. Edit that one, or kill it to start over.' };
  if (past.some((e) => (e.status === 'sent' || e.status === 'replied') && e.season === season)) return { ok: false, message: `Not drafted: already contacted in ${season}.` };
  if (sp[0]?.status === 'sponsor' || sp[0]?.status === 'declined') return { ok: false, message: `Not drafted: they’re marked ${sp[0].status === 'sponsor' ? 'a sponsor' : 'declined'} for ${season}.` };
  if (past.some((e) => e.status === 'sent' || e.status === 'replied')) return { ok: false, message: 'Not drafted: contacted in an earlier season, and renewal emails aren’t designed yet (open question 8). Write this one by hand.' };

  const templates = await loadTemplates();
  const page = lead.website ? await deps.render.render(lead.website) : null;
  const retrieved = [page?.text.slice(0, 8000), lead.notes].filter(Boolean).join('\n\n');
  const input = [
    `Company: ${lead.companyName}`,
    lead.category && `Category: ${lead.category}`,
    lead.locality && `Local or national (team's note): ${lead.locality}`,
    lead.sponsorAsk && `What the team wants to ask them for: ${lead.sponsorAsk}`,
    lead.notes && `Team's notes about them:\n${lead.notes}`,
    page ? `Their website text (${page.url}):\n${page.text.slice(0, 8000)}` : 'Their website could not be read.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const a = await deps.ask<{ template: string; hook: string | null; evidence: string | null }>({ task: TASK(templates), input, schema: ANSWER(templates.map((t) => t.id)) });
  const t = templates.find((x) => x.id === a.template) ?? templates[0];
  const hook = checkedHook(a, retrieved);
  const { subject, body } = compose(t, lead, hook, me.name);

  // Insert only while the lead is still this member's and accepted, and nothing else opened a draft meanwhile.
  const rows = await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: leads.id }).from(leads).where(and(eq(leads.id, leadId), eq(leads.status, 'accepted'), eq(leads.ownerEmail, me.email))).for('update');
    if (!still) return 0;
    const open = await tx.select({ id: emails.id }).from(emails).where(and(eq(emails.leadId, leadId), inArray(emails.status, ['drafted', 'approved'])));
    if (open.length) return 0;
    await tx.insert(emails).values({ leadId, subject, body, status: 'drafted' });
    return 1;
  });
  if (!rows) return { ok: false, message: 'Not drafted: the lead changed while drafting.' };
  return { ok: true, message: hook ? `Drafted with the “${t.pitch}” template and a hook from their site.` : `Drafted with the “${t.pitch}” template and its generic opening (no usable fact found).` };
}

