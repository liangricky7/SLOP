import Link from 'next/link';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { emails, leads } from '@/db/schema';
import { currentSeason } from '@/db/season';
import { findContact, markReplied, takeOver, undoReject, writeDraft } from '../actions/drafts';
import { guard, UNDO_WINDOW } from '../guard';
import { at, loadHistory, seasonsIn, type History } from '../history';
import { CONTACT_CLASS, CONTACT_LABEL, gold, primary, secondary, Site, SPONSOR_CLASS, SPONSOR_LABEL } from '../ui';
import { Act, ContactForm, DraftEditor, RejectLead } from './controls';

type Params = Record<string, string | string[] | undefined>;
const GROUPS = [
  ['unresolved', 'Unresolved · copied, not marked sent'],
  ['approval', 'Needs approval'],
  ['approved', 'Approved, not copied'],
  ['ready', 'Ready to draft'],
  ['unhunted', 'No contact yet'],
  ['dead', 'Dead ends'],
  ['unowned', 'Unowned · take over to work them'],
  ['done', 'Done for this season'],
] as const;
type Stage = (typeof GROUPS)[number][0];
// Contact confidence in words plus a border style, never colour alone.
const BADGE = {
  found: ['Found on their site', 'border-solid border-green-700 bg-green-50 text-green-900'],
  guessed: ['Guessed — may bounce', 'border-dashed border-amber-700 bg-amber-50 text-amber-900'],
  none: ['No usable contact', 'border-dotted border-zinc-500 bg-zinc-50 text-zinc-700'],
  unknown: ['No contact yet', 'border-dotted border-zinc-400 bg-white text-zinc-600'],
} as const;
/** Contact status in the latest season that has one: Mark replied acts on the latest sent email, whatever its season. */
const latestContact = (h: History, id: string) =>
  [...(h.get(id)?.entries() ?? [])].filter(([, c]) => c.contact !== 'none').sort(([a], [b]) => b.localeCompare(a))[0]?.[1].contact ?? 'none';
const SOURCE = { manual: 'Entered by a member', preview: 'Listed on their homepage', hunt: 'Contact hunt' } as const;

export default async function Drafts({ searchParams }: { searchParams: Promise<Params> }) {
  const me = await guard();
  const p = await searchParams;
  const get = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');
  const view = get('view') === 'all' ? 'all' : '';
  const season = currentSeason();

  const accepted = await db.select().from(leads).where(eq(leads.status, 'accepted')).orderBy(leads.companyName);
  const visible = view ? accepted : accepted.filter((l) => !l.ownerEmail || l.ownerEmail === me.email);
  const ids = visible.map((l) => l.id);
  const [h, open] = await Promise.all([
    loadHistory(ids),
    db.select().from(emails).where(and(inArray(emails.leadId, ids), inArray(emails.status, ['drafted', 'approved']))),
  ]);
  const draftOf = new Map(open.map((e) => [e.leadId, e]));

  // Why a lead can't be cold-emailed this season, if it can't.
  const blocked = (id: string) => {
    const now = at(h, id, season);
    if (now.sponsor === 'sponsor') return `Sponsors us in ${season}. Never cold-email a current sponsor.`;
    if (now.sponsor === 'declined') return `Declined in ${season}. Back in play next season.`;
    if (now.contact !== 'none') return `Already ${now.contact === 'replied' ? 'replied to' : 'contacted'} in ${season}.`;
    // Same refusal as the draft stage: renewals aren't designed yet (open question 8).
    if (latestContact(h, id) !== 'none') return 'Contacted in an earlier season. Renewal emails aren’t designed yet: write this one by hand.';
    return null;
  };
  const stage = (l: (typeof visible)[number]): Stage => {
    const d = draftOf.get(l.id);
    if (d) return d.status === 'drafted' ? 'approval' : d.copiedAt ? 'unresolved' : 'approved';
    if (blocked(l.id)) return 'done';
    if (!l.ownerEmail) return 'unowned';
    if (l.contactEmail) return 'ready';
    return l.huntedAt ? 'dead' : 'unhunted';
  };
  const staged = visible.map((l) => ({ ...l, stage: stage(l) }));
  const sel = staged.find((l) => l.id === get('lead')) ?? staged.find((l) => l.stage !== 'done') ?? staged[0];
  const link = (q: Record<string, string>) => `/drafts?${new URLSearchParams({ ...(view && { view }), ...q })}`;
  const undoId = get('undo');
  const [undone] = undoId ? await db.select({ name: leads.companyName, status: leads.status, by: leads.rejectedBy, fresh: sql<boolean>`${leads.rejectedAt} > ${UNDO_WINDOW}` }).from(leads).where(eq(leads.id, undoId)) : [];

  return (
    <div className="flex min-h-screen">
      <section aria-label="Accepted leads" className="flex w-80 shrink-0 flex-col gap-4 border-r border-zinc-200 px-3 py-5">
        <div className="flex items-center justify-between px-2">
          <h1 className="text-xl font-bold">Drafts</h1>
          <div role="group" aria-label="Whose leads" className="flex rounded-md border border-zinc-300 bg-white text-xs font-semibold">
            <Link href="/drafts" aria-current={!view ? 'true' : undefined} className={`rounded-l-md px-2.5 py-1 ${!view ? 'bg-tiger-tint text-tiger' : 'text-zinc-700'}`}>
              My leads
            </Link>
            <Link href="/drafts?view=all" aria-current={view ? 'true' : undefined} className={`rounded-r-md px-2.5 py-1 ${view ? 'bg-tiger-tint text-tiger' : 'text-zinc-700'}`}>
              Everyone
            </Link>
          </div>
        </div>
        {staged.length === 0 && (
          <p className="px-2 text-zinc-600">
            No accepted leads yet. Accept some in <Link href="/curate" className="font-semibold text-tiger">Curate</Link>. (The workbook import isn’t merged yet.)
          </p>
        )}
        {GROUPS.map(([key, title]) => {
          const items = staged.filter((l) => l.stage === key);
          if (!items.length) return null;
          return (
            <div key={key} className="flex flex-col gap-0.5">
              <h2 className="mx-2 mb-1 text-[11px] font-bold uppercase tracking-wider text-zinc-600">
                {title} · {items.length}
              </h2>
              {items.map((l) => (
                <Link
                  key={l.id}
                  href={link({ lead: l.id })}
                  aria-current={l.id === sel?.id ? 'true' : undefined}
                  className={`rounded-md px-2.5 py-2 ${l.id === sel?.id ? 'bg-tiger-tint shadow-[inset_3px_0_0_var(--color-tiger)]' : 'hover:bg-zinc-100'}`}
                >
                  <span className="block font-semibold">{l.companyName}</span>
                  <span className="mt-0.5 block text-xs text-zinc-600">
                    {BADGE[l.contactConfidence ?? 'unknown'][0]}
                    {l.contactName && ` · ${l.contactName}`}
                    {view && ` · ${l.ownerEmail === me.email ? 'You' : (l.ownerEmail ?? 'Unowned')}`}
                  </span>
                </Link>
              ))}
            </div>
          );
        })}
      </section>

      <main className="flex min-w-0 flex-1 flex-col gap-5 px-8 py-6">
        {undone?.status === 'rejected' && undone.by === me.email && undone.fresh && (
          <div role="status" className="flex items-center gap-4 self-start rounded-lg bg-zinc-900 px-4 py-2.5 text-[13px] text-white">
            Rejected {undone.name}. It won’t come back after this.
            <Act run={undoReject.bind(null, undoId)} label="Undo" className={gold} />
          </div>
        )}
        {sel && <Detail lead={sel} me={me.email} h={h} draft={draftOf.get(sel.id)} blockedWhy={blocked(sel.id)} view={view} />}
      </main>
    </div>
  );
}

function Detail({
  lead: l,
  me,
  h,
  draft,
  blockedWhy,
  view,
}: {
  lead: typeof leads.$inferSelect;
  me: string;
  h: History;
  draft?: typeof emails.$inferSelect;
  blockedWhy: string | null;
  view: string;
}) {
  const mine = l.ownerEmail === me;
  const badge = BADGE[l.contactConfidence ?? 'unknown'];
  const formOnly = /contact form/i.test(l.contactMethod ?? '');
  const season = currentSeason();
  return (
    <>
      <header className="flex flex-wrap items-baseline gap-x-3.5 gap-y-2">
        <h2 className="text-xl font-bold">{l.companyName}</h2>
        <Site website={l.website} domain={l.domain} className="text-[13px]" />
        <span className="text-xs text-zinc-600">{l.knowsFsae ? 'Knows FSAE' : 'New to FSAE — the draft explains it'}</span>
        {(mine || !l.ownerEmail) && <RejectLead leadId={l.id} view={view} />}
      </header>

      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        <span>
          Owner: <strong>{mine ? 'You' : (l.ownerEmail ?? 'nobody yet')}</strong>
        </span>
        {!mine && <Act run={takeOver.bind(null, l.id, l.ownerEmail)} label="Take over" className={primary} />}
      </div>

      <table className="w-auto border-separate border-spacing-0 rounded-lg border border-zinc-200 bg-white text-[13px]">
        <caption className="mb-1.5 text-left text-xs font-semibold text-zinc-700">Season history</caption>
        <tbody>
          {seasonsIn(h)
            .filter((s) => s === season || h.get(l.id)?.has(s))
            .map((s) => {
              const c = at(h, l.id, s);
              return (
                <tr key={s}>
                  <th scope="row" className="px-3 py-1.5 text-left font-semibold tabular-nums">{s}</th>
                  <td className="px-3 py-1.5"><span className={`rounded px-1.5 text-xs font-semibold ${CONTACT_CLASS[c.contact]}`}>{CONTACT_LABEL[c.contact]}</span></td>
                  <td className="px-3 py-1.5"><span className={`text-xs ${SPONSOR_CLASS[c.sponsor]}`}>{SPONSOR_LABEL[c.sponsor]}</span></td>
                </tr>
              );
            })}
        </tbody>
      </table>

      <div className="flex flex-col gap-2.5 rounded-lg border border-zinc-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-semibold text-zinc-700">Contact</span>
          <span className={`rounded border-[1.5px] px-2 py-0.5 text-xs font-semibold ${badge[1]}`}>{badge[0]}</span>
          {l.contactSource && <span className="text-xs text-zinc-600">{SOURCE[l.contactSource]}</span>}
          {l.contactMethod && <span className="text-xs text-zinc-600">· Sheet says: {l.contactMethod}</span>}
        </div>
        {l.contactEmail && (
          <p className="leading-normal">
            <strong>{l.contactName}</strong> {l.contactRole}
            <br />
            <span className="font-mono text-[13px]">{l.contactEmail}</span>
          </p>
        )}
        {!l.contactEmail && !l.huntedAt && (
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-zinc-700">Not hunted yet. Hunting starts when the lead is accepted or taken over; refresh in a moment to see what it found.</p>
            {mine && <Act run={findContact.bind(null, l.id)} label="Find contact now" />}
          </div>
        )}
        {!l.contactEmail && l.huntedAt && (
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-zinc-700">Dead end: no address on the company&apos;s own pages. Enter one by hand, or render the site in a browser.</p>
            <button disabled className={secondary}>
              Render site in browser
            </button>
            <span className="text-xs text-zinc-600">Not built yet. Used {l.escalations} times.</span>
          </div>
        )}
        {mine ? (
          <details className="border-t border-zinc-100 pt-2.5" open={!l.contactEmail}>
            <summary className="cursor-pointer text-[13px] font-semibold text-tiger">{l.contactEmail ? 'Change contact by hand' : 'Enter contact by hand'}</summary>
            <div className="pt-3">
              <ContactForm key={`${l.contactEmail}-${l.huntedAt}`} leadId={l.id} known={{ name: l.contactName, role: l.contactRole, email: l.contactEmail, confidence: l.contactConfidence }} />
            </div>
          </details>
        ) : (
          <p className="text-xs text-zinc-600">Take it over to change the contact.</p>
        )}
      </div>

      {draft?.subject != null && draft.body != null && (draft.status === 'drafted' || draft.status === 'approved') ? (
        mine ? (
          <DraftEditor key={`${draft.id}-${draft.status}-${!!draft.copiedAt}`} draft={{ id: draft.id, subject: draft.subject, body: draft.body, status: draft.status, copied: !!draft.copiedAt }} />
        ) : (
          <p className="text-zinc-700">{l.ownerEmail}&apos;s draft. Only the owner edits, approves and sends it.</p>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-zinc-300 bg-white p-5">
          <span className="min-w-64 flex-1 text-zinc-700">
            {blockedWhy ??
              (!mine
                ? 'Take it over to draft. Only the owner drafts, approves and sends.'
                : formOnly
                  ? 'Their contact method is a contact form, so this one can’t be cold-emailed. Use the form on their site.'
                  : `No draft yet. It will use the ${l.knowsFsae ? '“knows FSAE”' : '“explains FSAE”'} template and facts from their site.`)}
          </span>
          {blockedWhy && mine && latestContact(h, l.id) === 'contacted' && <Act run={markReplied.bind(null, l.id)} label="Mark replied" />}
          {!blockedWhy && mine && !formOnly && (
            <Act run={writeDraft.bind(null, l.id)} label="Write draft" className={primary} />
          )}
        </div>
      )}
    </>
  );
}
