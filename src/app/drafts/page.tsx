import Link from 'next/link';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/db';
import { emails, leads } from '@/db/schema';
import { currentSeason } from '@/db/season';
import { undoDecision } from '../actions/curate';
import { findContact, markReplied, takeOver, undoReject, writeDraft } from '../actions/drafts';
import { guard, UNDO_WINDOW } from '../guard';
import { packetInfo } from '../packet/file';
import { readProfile } from '../profile';
import { at, loadHistory, seasonsIn, type History } from '../history';
import { standing } from '@/pipeline/draft';
import { CONTACT_CLASS, CONTACT_LABEL, gold, ReachList, secondary, Site, SPONSOR_CLASS, SPONSOR_LABEL, UNDO_MS, who } from '../ui';
import { LinkPending } from '../nav-link';
import { Act, ContactForm, DraftEditor, PinLead, RejectLead } from './controls';

type Params = Record<string, string | string[] | undefined>;
type Lead = typeof leads.$inferSelect;
type Email = typeof emails.$inferSelect;

// Ordered by what needs you first. Titles say what to do, not what the state is called.
const GROUPS = [
  ['unresolved', 'Did you send these?'],
  ['approval', 'Drafts to approve'],
  ['approved', 'Approved, ready to copy'],
  ['ready', 'Ready for a draft'],
  ['formlink', 'Needs their form link'],
  ['unhunted', 'Waiting on contact search'],
  ['dead', 'No way to reach them found'],
  ['unowned', 'Unclaimed: claim one to work it'],
  ['done', 'Closed for this season'],
] as const;
type Stage = (typeof GROUPS)[number][0];
// What the list row says under the name: the next step.
const NEXT: Record<Stage, string> = {
  unresolved: 'Copied. Mark it sent once it’s gone',
  approval: 'Read the draft and approve it',
  approved: 'Copy it and send it',
  ready: 'Write the email',
  formlink: 'Enter the link to their contact form',
  unhunted: 'Find a contact',
  dead: 'Enter a contact by hand',
  unowned: 'Claim it to start',
  done: '',
};
// Contact confidence in words plus a border style, never colour alone.
const BADGE = {
  found: ['Found on their site', 'border-solid border-green-700 bg-green-50 text-green-900'],
  guessed: ['Guessed: may bounce', 'border-dashed border-amber-700 bg-amber-50 text-amber-900'],
  none: ['No usable email', 'border-dotted border-zinc-500 bg-zinc-50 text-zinc-700'],
  unknown: ['No contact yet', 'border-dotted border-zinc-400 bg-white text-muted'],
} as const;
/** Contact status in the latest season that has one: Mark replied acts on the latest sent email, whatever its season. */
const latestContact = (h: History, id: string) =>
  [...(h.get(id)?.entries() ?? [])].filter(([, c]) => c.contact !== 'none').sort(([a], [b]) => b.localeCompare(a))[0]?.[1].contact ?? 'none';
/** Any channel at all: an email, a phone or a web form. Without one a hunted lead is a Dead End. */
const reachable = (l: Lead) => !!(l.contactEmail || l.contactPhone || l.contactFormUrl);
/** The sheet says they take a contact form and SLOP has no link to it: draft.ts refuses until the owner enters one. */
const needsFormLink = (l: Lead) => /contact form/i.test(l.contactMethod ?? '') && !l.contactFormUrl;
const FORM_WORD = { contact: 'contact form', donation: 'donation request page' } as const; // the same words as ReachList
const BROWSER_WAIT = 'Opening their site in a real browser. This can take up to a minute; keep this page open.';
const SOURCE = { manual: 'Entered by hand', preview: 'Listed on their homepage', hunt: 'Found by contact search' } as const;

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

  // Why a lead can't be cold-emailed this season, if it can't: [short, full].
  const blocked = (id: string): [string, string] | null => {
    const now = at(h, id, season);
    if (now.sponsor === 'sponsor') return ['Sponsors us this season', `Sponsors us in ${season}. Never cold-email a current sponsor.`];
    if (now.sponsor === 'declined') return ['Declined this season', `Said no in ${season}. Back in play next season.`];
    if (now.contact !== 'none') return [`${now.contact === 'replied' ? 'Replied' : 'Emailed'} this season`, `Already ${now.contact === 'replied' ? 'emailed, and they replied,' : 'emailed'} in ${season}. One email per company per season.`];
    return null; // an earlier season isn't a block: the draft opens with last season's renewal line
  };
  const stage = (l: Lead): Stage => {
    const d = draftOf.get(l.id);
    if (d?.copiedAt) return 'unresolved'; // copied may mean sent: it still needs Mark sent
    if (blocked(l.id)) return 'done'; // even with a draft: it can't be approved or copied
    if (d) return d.status === 'drafted' ? 'approval' : 'approved';
    if (!l.ownerEmail) return 'unowned';
    if (needsFormLink(l)) return 'formlink';
    if (reachable(l)) return 'ready';
    return l.huntedAt ? 'dead' : 'unhunted';
  };
  const staged = visible.map((l) => ({ ...l, stage: stage(l) }));
  // Default to the top of the list as shown: the group that needs you first.
  const first = GROUPS.map(([k]) => staged.find((l) => l.stage === k)).find(Boolean);
  const sel = staged.find((l) => l.id === get('lead')) ?? first;
  const link = (q: Record<string, string>) => `/drafts?${new URLSearchParams({ ...(view && { view }), ...q })}`;
  const undoId = get('undo');
  const [[undone], [sent]] = await Promise.all([
    undoId ? db.select({ name: leads.companyName, status: leads.status, by: leads.rejectedBy, fresh: sql<boolean>`${leads.rejectedAt} > ${UNDO_WINDOW}` }).from(leads).where(eq(leads.id, undoId)) : [],
    sel ? db.select().from(emails).where(and(eq(emails.leadId, sel.id), inArray(emails.status, ['sent', 'replied']), isNotNull(emails.body))).orderBy(desc(emails.sentAt)).limit(1) : [],
  ]);

  return (
    // While a lead link loads, the old lead fades and takes no clicks: a click meant for the new one can’t land on the old one.
    <div className="flex min-h-screen [&:has([data-pending])_main]:pointer-events-none [&:has([data-pending])_main]:opacity-40">
      <section aria-label="Your leads" className="sticky top-0 flex h-screen w-80 shrink-0 flex-col gap-5 overflow-y-auto border-r border-line bg-white px-3 py-6">
        <div className="flex flex-col gap-3 px-2">
          <h1 className="text-2xl font-bold">Accepted leads</h1>
          <p className="-mt-2 text-[14px] text-muted">Companies the team accepted, grouped by what each needs next. Top of the list first.</p>
          <div role="group" aria-label="Whose leads" className="grid grid-cols-2 rounded-md border border-line bg-paper p-0.5 text-[13px] font-semibold">
            {[['', 'Mine + unclaimed'], ['all', 'Everyone’s']].map(([v, t]) => (
              <Link key={v} href={v ? '/drafts?view=all' : '/drafts'} aria-current={view === v ? 'true' : undefined} className={`rounded px-2 py-1 text-center ${view === v ? 'bg-white text-tiger shadow-sm' : 'text-muted hover:text-ink'}`}>
                {t}
              </Link>
            ))}
          </div>
        </div>
        {!view && <p className="-mt-2 px-2 text-[13px] text-muted">Leads other members own are under Everyone’s.</p>}
        {staged.length === 0 && (
          <p className="px-2 text-muted">
            No leads yet. Accept some in{' '}
            <Link href="/curate" className="font-semibold text-tiger hover:underline">
              Search
            </Link>
            .
          </p>
        )}
        {GROUPS.map(([key, title]) => {
          const items = staged.filter((l) => l.stage === key);
          if (!items.length) return null;
          return (
            <div key={key} className="flex flex-col gap-0.5">
              <h2 className={`mx-2 mb-1 flex justify-between text-[13px] font-semibold ${key === 'done' ? 'text-muted' : 'text-ink'}`}>
                {title}
                <span className="text-muted">{items.length}</span>
              </h2>
              {items.map((l) => (
                <Link
                  key={l.id}
                  href={link({ lead: l.id })}
                  aria-current={l.id === sel?.id ? 'true' : undefined}
                  className={`rounded-md px-2.5 py-2 ${l.id === sel?.id ? 'bg-tiger-tint shadow-[inset_3px_0_0_var(--color-tiger)]' : 'hover:bg-paper'}`}
                >
                  <span className="flex items-center justify-between gap-2 font-semibold">
                    {l.companyName}
                    <LinkPending />
                  </span>
                  <span className="mt-0.5 flex justify-between gap-2 text-[13px] text-muted">
                    <span>{l.stage === 'done' ? `${blocked(l.id)?.[0]}${draftOf.has(l.id) ? ': delete its draft' : ''}` : NEXT[l.stage]}</span>
                    {view && l.ownerEmail && <span className="shrink-0">Owner: {who(l.ownerEmail, me.email)}</span>}
                  </span>
                </Link>
              ))}
            </div>
          );
        })}
      </section>

      <main className="flex min-w-0 max-w-5xl flex-1 flex-col gap-5 px-8 py-7">
        {undone?.status === 'rejected' && undone.by === me.email && undone.fresh && (
          <div role="status" className="flex items-center gap-4 self-start rounded-lg bg-ink px-4 py-2.5 text-[14px] text-white">
            Rejected {undone.name}. It won’t come back after 10 minutes.
            <Act run={undoReject.bind(null, undoId)} label="Undo" className={`${gold} h-7`} />
          </div>
        )}
        {sel && (
          <>
            <PinLead id={sel.id} />
            <Detail lead={sel} season={season} me={me.email} h={h} draft={draftOf.get(sel.id)} sent={sent} blockedWhy={blocked(sel.id)?.[1] ?? null} view={view} />
          </>
        )}
      </main>
    </div>
  );
}

async function Detail({ lead: l, season, me, h, draft, sent, blockedWhy, view }: { lead: Lead; season: string; me: string; h: History; draft?: Email; sent?: Email; blockedWhy: string | null; view: string }) {
  const mine = l.ownerEmail === me;
  const badge = BADGE[l.contactConfidence ?? 'unknown'];
  const formOnly = /contact form/i.test(l.contactMethod ?? '');
  // Where the email goes: their form when they asked for one (sheet note or a donation/sponsorship page) or when there's no address.
  const to = l.contactFormUrl && (formOnly || l.contactFormKind === 'donation' || !l.contactEmail) ? { url: l.contactFormUrl, label: FORM_WORD[l.contactFormKind ?? 'contact'] } : null;
  // The same rule the draft stage uses, so the promise here matches the email.
  const past = [...(h.get(l.id)?.entries() ?? [])];
  const st = standing(
    past.filter(([, c]) => c.contact !== 'none').map(([season, c]) => ({ status: c.contact === 'replied' ? 'replied' : 'sent', season })),
    past.filter(([, c]) => c.sponsor !== 'prospect').map(([season, c]) => ({ status: c.sponsor, season })),
    season,
  );
  const renewalFrom = 'renewal' in st && st.renewal ? (st.since === season ? 'this season’s talks' : st.since) : null;
  const emailed = latestContact(h, l.id) === 'contacted'; // sent, no reply yet: Mark replied applies
  const claim = (className?: string) => <Act run={takeOver.bind(null, l.id, l.ownerEmail)} label={l.ownerEmail ? `Take over from ${who(l.ownerEmail, me)}` : 'Claim lead'} className={className} />;
  // Your own accept, still in the 10-minute window, nothing drafted: it can go back to Review.
  const undoAccept = mine && !draft && !l.sheetRow && !l.rejectedAt && l.acceptedBy === me && !!l.acceptedAt && Date.now() - l.acceptedAt.getTime() < UNDO_MS;
  const editable = draft?.subject != null && draft.body != null && (draft.status === 'drafted' || draft.status === 'approved');

  // The outreach track. Only the first unfinished step is "now"; a closed lead shows its reason instead.
  const steps: [string, boolean][] = [
    ['Claim', mine],
    ['Contact', reachable(l)],
    ['Draft', !!draft],
    ['Approve', draft?.status === 'approved'],
    [to ? 'Copy to their form' : 'Copy to Gmail', !!draft?.copiedAt],
    ['Mark sent', at(h, l.id, season).contact !== 'none'],
  ];
  const now = steps.findIndex(([, ok]) => !ok);

  return (
    <>
      <header className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-2xl font-bold">{l.companyName}</h2>
          <p className="flex flex-wrap items-baseline gap-x-3 text-[14px] text-muted">
            <Site website={l.website} domain={l.domain} />
            <span>Owner: <strong className="font-semibold text-ink">{who(l.ownerEmail, me)}</strong></span>
            <span>{l.knowsFsae ? 'Knows FSAE: the email skips the explainer' : 'New to FSAE: the email explains it'}</span>
          </p>
        </div>
        {undoAccept && (
          <span className="ml-auto">
            <Act run={undoDecision.bind(null, l.id, 'accept')} label="Undo accept" />
          </span>
        )}
      </header>

      {blockedWhy ? (
        <div role={editable ? 'alert' : undefined} className={`flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3.5 ${editable ? 'border-red-300 bg-red-50 text-red-900' : 'border-line bg-white'}`}>
          <span className="font-semibold">Closed for {season}.</span>
          <span className={editable ? '' : 'text-muted'}>{blockedWhy}{editable ? ' Its draft can’t be approved or copied; delete it.' : ''}</span>
          {mine && emailed && <Act run={markReplied.bind(null, l.id)} label="Mark replied" />}
          {!mine && emailed && (
            <>
              <span className="text-[13px] text-muted">Claim it to mark a reply.</span>
              {claim()}
            </>
          )}
        </div>
      ) : (
        <ol aria-label="Outreach steps" className="grid grid-cols-6 overflow-hidden rounded-lg border border-line bg-white">
          {steps.map(([name, ok], i) => (
            <li
              key={name}
              aria-current={i === now ? 'step' : undefined}
              className={`flex items-center gap-2 border-r border-line px-3 py-2.5 text-[13px] font-semibold last:border-r-0 ${i === now ? 'bg-gold-tint text-ink shadow-[inset_0_-3px_0_var(--color-gold)]' : ok ? 'text-tiger' : 'text-muted'}`}
            >
              <span aria-hidden className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] ${ok ? 'bg-tiger text-white' : i === now ? 'bg-gold text-ink' : 'border border-line'}`}>
                {ok ? '✓' : i + 1}
              </span>
              {name}
              <span className="sr-only">{ok ? ', done' : i === now ? ', next' : ''}</span>
            </li>
          ))}
        </ol>
      )}

      {/* The step's action, for the steps the editor below doesn't own. */}
      {!mine && (!blockedWhy || editable) && (
        <Next text={l.ownerEmail ? `${who(l.ownerEmail, me)} owns this lead. Only the owner writes and sends its email, so two people never email the same company.` : 'Nobody owns this yet. Claim it to find a contact and write the email; it becomes yours alone.'}>
          {claim(gold)}
        </Next>
      )}
      {!blockedWhy && mine && !draft && (
        <Next text={needsFormLink(l) ? 'The team sheet says they take a contact form, and SLOP has no link to it. Open their site, find the form, and enter its link under the contact below; then you can draft the message for it.' : `${to ? `This one goes into their ${to.label}, not Gmail: you paste it there. ` : l.contactEmail ? '' : l.contactPhone ? 'No email address, only a phone number: call them, or draft now and add an email later. ' : 'No contact yet: you can still draft and add one later. '}SLOP fills the team’s ${l.knowsFsae ? '“knows FSAE”' : '“explains FSAE”'} template${renewalFrom ? `, opens with a line about ${renewalFrom},` : ''} and adds a line about them from their website. You edit it before anything goes out.`}>
          {!needsFormLink(l) && <Act run={writeDraft.bind(null, l.id)} label="Write draft" className={gold} />}
        </Next>
      )}

      <section aria-label="Contact" className="flex flex-col gap-3 rounded-lg border border-line bg-white p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="font-semibold">Contact</h3>
          <span className={`rounded border-[1.5px] px-2 py-0.5 text-[13px] font-semibold ${badge[1]}`}>{badge[0]}</span>
          {l.contactSource && <span className="text-[13px] text-muted">{SOURCE[l.contactSource]}</span>}
          {l.contactMethod && <span className="text-[13px] text-muted">Team sheet says: {l.contactMethod}</span>}
        </div>
        {l.contactEmail && (
          <p>
            <strong>{l.contactName}</strong> {l.contactRole && <span className="text-muted">{l.contactRole}</span>}
            <br />
            <span className="font-mono text-[14px]">{l.contactEmail}</span>
          </p>
        )}
        {(l.contactPhone || l.contactFormUrl) && <ReachList r={{ email: null, phone: l.contactPhone, formUrl: l.contactFormUrl, formKind: l.contactFormKind }} />}
        {!l.contactEmail && !l.huntedAt && (
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-muted">SLOP searches the company’s own web pages for an email, phone number or web form when a lead is claimed. It hasn’t finished, or couldn’t open their site.</p>
            {mine && <Act run={findContact.bind(null, l.id)} label="Search their site now" className={blockedWhy ? secondary : gold} busy="Searching their site…" />}
            {mine && l.domain && <Act run={findContact.bind(null, l.id, true)} label="Search their site in a real browser" busy={BROWSER_WAIT} />}
          </div>
        )}
        {!reachable(l) && l.huntedAt && (
          <div className="flex flex-wrap items-center gap-2.5">
            <p className="text-muted">The contact search found no address on their own pages. If you find one elsewhere (LinkedIn, a call, a career fair), enter it below.</p>
            {mine && l.domain && l.contactSource !== 'manual' && <Act run={findContact.bind(null, l.id, true)} label="Search their site in a real browser" busy={BROWSER_WAIT} />}
            {l.escalations > 0 && <span className="text-[13px] text-muted">Tried in a browser {l.escalations === 1 ? 'once' : `${l.escalations} times`}.</span>}
          </div>
        )}
        {mine ? (
          <details className="border-t border-line pt-3" open={!l.contactEmail}>
            <summary className="cursor-pointer text-[14px] font-semibold text-tiger">{l.contactEmail ? 'Change the contact' : 'Enter a contact by hand'}</summary>
            <div className="pt-3">
              <ContactForm key={`${l.contactEmail}-${l.contactPhone}-${l.contactFormUrl}-${l.huntedAt}`} leadId={l.id} known={{ name: l.contactName, role: l.contactRole, email: l.contactEmail, confidence: l.contactConfidence, phone: l.contactPhone, formUrl: l.contactFormUrl, formKind: l.contactFormKind }} />
            </div>
          </details>
        ) : (
          <p className="text-[13px] text-muted">Only the owner changes the contact.</p>
        )}
      </section>

      {editable &&
        (mine ? (
          <DraftEditor key={draft.id} to={to} packet={!!(await packetInfo())} signed={!!(await readProfile(me))} closed={!!blockedWhy} draft={{ id: draft.id, subject: draft.subject!, body: draft.body!, status: draft.status as 'drafted' | 'approved', copied: !!draft.copiedAt }} />
        ) : (
          <p className="text-muted">{who(l.ownerEmail, me)}’s draft. Only the owner edits, approves and sends it.</p>
        ))}

      {sent && (
        <details className="rounded-lg border border-line bg-white p-4">
          <summary className="cursor-pointer font-semibold">
            The email that was sent <span className="font-normal text-muted">({sent.season})</span>
          </summary>
          <p className="mt-3 font-semibold">{sent.subject}</p>
          <p className="mt-2 max-w-[72ch] whitespace-pre-wrap text-ink/85">{sent.body}</p>
        </details>
      )}

      <table className="w-auto self-start border-separate border-spacing-0 overflow-hidden rounded-lg border border-line bg-white text-[14px]">
        <caption className="mb-1.5 text-left text-[13px] font-semibold text-muted">History by season</caption>
        <thead>
          <tr className="text-left text-[13px] text-muted">
            <th scope="col" className="border-b border-line px-3 py-1.5 font-semibold">Season</th>
            <th scope="col" className="border-b border-line px-3 py-1.5 font-semibold">Email</th>
            <th scope="col" className="border-b border-line px-3 py-1.5 font-semibold">Sponsor status</th>
          </tr>
        </thead>
        <tbody>
          {seasonsIn(h)
            .filter((s) => s === season || h.get(l.id)?.has(s))
            .map((s) => {
              const c = at(h, l.id, s);
              return (
                <tr key={s}>
                  <th scope="row" className="px-3 py-1.5 text-left font-semibold">{s}</th>
                  <td className="px-3 py-1.5"><span className={`rounded px-1.5 text-[13px] font-semibold ${CONTACT_CLASS[c.contact]}`}>{CONTACT_LABEL[c.contact]}</span></td>
                  <td className="px-3 py-1.5"><span className={`text-[13px] ${SPONSOR_CLASS[c.sponsor]}`}>{SPONSOR_LABEL[c.sponsor]}</span></td>
                </tr>
              );
            })}
        </tbody>
      </table>

      {(mine || !l.ownerEmail) && (
        <footer className="flex flex-wrap items-center gap-3 border-t border-line pt-4 text-[14px] text-muted">
          Not a fit after all?
          <RejectLead leadId={l.id} view={view} />
        </footer>
      )}
    </>
  );
}

function Next({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#ecd36a] bg-gold-tint px-4 py-3.5">
      <span className="min-w-64 flex-1 max-w-[72ch]">{text}</span>
      {children}
    </div>
  );
}
