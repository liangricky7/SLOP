import Link from 'next/link';
import { db } from '@/db';
import { leads } from '@/db/schema';
import { fold } from '@/db/normalize';
import { currentSeason } from '@/db/season';
import { guard } from '../guard';
import { at, loadHistory, seasonsIn } from '../history';
import { CONTACT_CLASS, CONTACT_LABEL, field, secondary, Site, SPONSOR_CLASS, SPONSOR_LABEL, who, type Contact, type Sponsor } from '../ui';
import { FilterForm, SponsorSelect } from './controls';
import { Act } from '../drafts/controls';
import { unReject } from '../actions/companies';

type Params = Record<string, string | string[] | undefined>;
const PIPELINE = { accepted: 'Accepted', discovered: 'Discovered', rejected: 'Rejected' } as const;
const SPONSOR_ORDER: Sponsor[] = ['sponsor', 'in_talks', 'declined', 'prospect'];
const CONTACT_ORDER: Contact[] = ['replied', 'contacted', 'none'];

export default async function Companies({ searchParams }: { searchParams: Promise<Params> }) {
  const me = await guard();
  const p = await searchParams;
  const get = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');

  const [all, h] = await Promise.all([
    db.select({ id: leads.id, name: leads.companyName, website: leads.website, domain: leads.domain, status: leads.status, owner: leads.ownerEmail, accepted: leads.acceptedAt, sheetRow: leads.sheetRow }).from(leads),
    loadHistory(),
  ]);
  const seasons = seasonsIn(h);
  const season = seasons.includes(get('season')) ? get('season') : currentSeason();
  // Unknown values (hand-edited or stale URLs) mean "any", so the selects and the rows agree.
  const pick = (k: string, ok: readonly string[]) => (ok.includes(get(k)) ? get(k) : '');
  const q = get('q').trim();
  const fContact = pick('contact', ['none', 'contacted', 'replied']);
  const fSponsor = pick('sponsor', SPONSOR_ORDER);
  const fPipe = pick('pipeline', Object.keys(PIPELINE));
  const fOwner = pick('owner', ['me', 'none']);
  const sort = pick('sort', ['last', 'sponsor']);
  const group = pick('group', ['sponsor', 'contact']);
  const now = (id: string) => at(h, id, season);
  // Following: the companies the team is working (accepted). All: every company SLOP has processed, the archive.
  const tab = pick('tab', ['all']);
  const view = pick('view', ['board']);
  const base = tab ? all : all.filter((c) => c.status === 'accepted');

  // Counts cover companies the team has dealt with: a discovered lead with no history isn't "not contacted" yet.
  const unreviewed = (c: (typeof all)[number]) => c.status === 'discovered' && !h.has(c.id);
  const counted = base.filter((c) => !unreviewed(c));
  const chips = [
    { label: 'All', key: '', value: '', n: base.length },
    { label: 'Emailed', key: 'contact', value: 'contacted', n: counted.filter((c) => now(c.id).contact !== 'none').length },
    { label: 'Replied', key: 'contact', value: 'replied', n: counted.filter((c) => now(c.id).contact === 'replied').length },
    { label: 'Sponsors', key: 'sponsor', value: 'sponsor', n: counted.filter((c) => now(c.id).sponsor === 'sponsor').length },
    { label: 'Declined', key: 'sponsor', value: 'declined', n: counted.filter((c) => now(c.id).sponsor === 'declined').length },
    { label: 'Not emailed', key: 'contact', value: 'none', n: counted.filter((c) => now(c.id).contact === 'none').length },
  ];
  const params = () => new URLSearchParams(Object.entries(p).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1]));
  /** A Show option replaces both status filters: one click, one meaning, never a stacked dead end. */
  const show = (key: string, value: string) => {
    const u = params();
    u.delete('contact');
    u.delete('sponsor');
    if (key) u.set(key, value);
    return `/companies?${u}`;
  };
  const shown = (key: string, value: string) => (key ? get(key) === value && !get(key === 'contact' ? 'sponsor' : 'contact') : !fContact && !fSponsor);
  // Every filter in effect besides the season, in words, each removable.
  const without = (key: string) => {
    const u = params();
    u.delete(key);
    return `/companies?${u}`;
  };
  const active = [
    q && ['q', `Name has “${q}”`],
    fContact && ['contact', `Email: ${CONTACT_LABEL[fContact as Contact]}`],
    fSponsor && ['sponsor', `Sponsor status: ${SPONSOR_LABEL[fSponsor as Sponsor]}`],
    tab && fPipe && ['pipeline', `Pipeline: ${PIPELINE[fPipe as keyof typeof PIPELINE]}`],
    fOwner && ['owner', `Owner: ${fOwner === 'me' ? 'You' : 'Unclaimed'}`],
  ].filter(Boolean) as [string, string][];

  const rows = base
    .filter((c) => {
      const { contact, sponsor } = now(c.id);
      if (q && !fold(c.name).includes(fold(q))) return false;
      if (fContact === 'contacted' ? contact === 'none' : fContact && contact !== fContact) return false;
      if (fContact === 'none' && unreviewed(c)) return false; // same rule as the count
      if (fSponsor && sponsor !== fSponsor) return false;
      if (tab && fPipe && c.status !== fPipe) return false;
      if (fOwner === 'me' ? c.owner !== me.email : fOwner === 'none' && c.owner) return false;
      return true;
    })
    .sort((a, b) => {
      const lastContact = (id: string) => {
        const i = seasons.findIndex((s) => at(h, id, s).contact !== 'none');
        return i < 0 ? Infinity : i;
      };
      const by =
        sort === 'last' ? lastContact(a.id) - lastContact(b.id)
        : sort === 'sponsor' ? SPONSOR_ORDER.indexOf(now(a.id).sponsor) - SPONSOR_ORDER.indexOf(now(b.id).sponsor)
        : 0;
      return by || a.name.localeCompare(b.name);
    });

  const groups =
    group === 'sponsor' ? SPONSOR_ORDER.map((k) => ({ title: `${SPONSOR_LABEL[k]} in ${season}`, rows: rows.filter((c) => now(c.id).sponsor === k) }))
    : group === 'contact'
      ? [
          // Same rule as the Not contacted count: a discovered lead with no history hasn't been dealt with yet.
          ...CONTACT_ORDER.map((k) => ({ title: `${k === 'contacted' ? 'Emailed, no reply' : CONTACT_LABEL[k]} in ${season}`, rows: rows.filter((c) => now(c.id).contact === k && (k !== 'none' || !unreviewed(c))) })),
          { title: 'Discovered, not reviewed yet', rows: rows.filter(unreviewed) },
        ]
    : [{ title: '', rows }];

  const select = `${field} h-7 w-auto px-1.5 text-[13px] font-normal`;
  /** The same page with one parameter changed (or removed), everything else kept. */
  const withParam = (k: string, v: string) => {
    const u = params();
    if (v) u.set(k, v);
    else u.delete(k);
    return `/companies?${u}`;
  };
  // Archive shows every season; Following keeps the table to the shown season and the latest before it.
  const cols = tab ? seasons : seasons.filter((s) => s <= season).slice(0, 2);
  const nameCell = (c: (typeof all)[number]) =>
    c.status === 'accepted' ? (
      <Link href={`/drafts?view=all&lead=${c.id}`} className="font-semibold hover:text-tiger hover:underline" title="Open in Accepted leads">
        {c.name}
      </Link>
    ) : (
      <span className="font-semibold">{c.name}</span>
    );
  const ownerCell = (c: (typeof all)[number]) =>
    c.owner ? (
      who(c.owner, me.email)
    ) : c.status === 'accepted' && now(c.id).contact === 'none' && now(c.id).sponsor !== 'sponsor' && now(c.id).sponsor !== 'declined' ? (
      <Link href={`/drafts?lead=${c.id}`} className="font-semibold text-tiger hover:underline">
        Claim it
      </Link>
    ) : (
      <span className="text-muted">{c.status === 'accepted' ? 'Unclaimed' : '—'}</span>
    );
  const tabClass = (on: boolean) => `-mb-px border-b-2 px-1 pb-2 font-semibold ${on ? 'border-tiger text-tiger' : 'border-transparent text-muted hover:text-ink'}`;
  const seg = (on: boolean) => `rounded px-2.5 py-1 ${on ? 'bg-white text-tiger shadow-sm' : 'text-muted hover:text-ink'}`;

  return (
    <main className="flex flex-col gap-3 px-8 py-6">
      <header className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-line">
        <div className="flex flex-col gap-0.5 pb-2">
          <h1 className="text-2xl font-bold">Companies</h1>
          <span className="text-[14px] text-muted">{tab ? 'Every company SLOP has processed, with its full season-by-season record.' : 'Companies the team accepted and is following this season.'}</span>
        </div>
        <nav aria-label="Which companies" className="ml-auto flex gap-5 text-[14px]">
          <Link href={withParam('tab', '')} aria-current={!tab ? 'page' : undefined} className={tabClass(!tab)}>
            Following <span className="font-normal text-muted">{all.filter((c) => c.status === 'accepted').length}</span>
          </Link>
          <Link href={withParam('tab', 'all')} aria-current={tab ? 'page' : undefined} className={tabClass(!!tab)}>
            All companies <span className="font-normal text-muted">{all.length}</span>
          </Link>
        </nav>
      </header>

      {/* keyed by the query, so the selects show the URL's filters after a count is clicked (FilterForm puts focus back) */}
      <FilterForm key={new URLSearchParams(p as Record<string, string>).toString()}>
        {tab && <input type="hidden" name="tab" value={tab} />}
        {view && <input type="hidden" name="view" value={view} />}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div role="group" aria-label={`Show companies by their ${season} status`} className="flex flex-wrap items-center gap-1.5">
            {chips.map((c) => {
              const on = shown(c.key, c.value);
              return (
                <Link
                  key={c.label}
                  href={show(c.key, c.value)}
                  aria-current={on ? 'true' : undefined}
                  className={`inline-flex items-baseline gap-1 rounded-full border px-2.5 py-0.5 text-[13px] ${on ? 'border-tiger bg-tiger font-semibold text-white' : 'border-line bg-white hover:border-zinc-400'}`}
                >
                  {c.label}
                  <span className={on ? 'text-white/80' : 'text-muted'}>{c.n}</span>
                </Link>
              );
            })}
          </div>
          <label className="ml-auto inline-flex items-center gap-1.5 text-[13px] font-semibold">
            Season
            <select name="season" defaultValue={season} className={select}>
              {seasons.map((s) => (
                <option key={s} value={s}>
                  {s}
                  {s === currentSeason() ? ' (current)' : ''}
                </option>
              ))}
            </select>
          </label>
          <div role="group" aria-label="View" className="flex rounded-md border border-line bg-paper p-0.5 text-[13px] font-semibold">
            <Link href={withParam('view', '')} aria-current={!view ? 'true' : undefined} className={seg(!view)}>
              Table
            </Link>
            <Link href={withParam('view', 'board')} aria-current={view ? 'true' : undefined} className={seg(!!view)}>
              Board
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
          <span className="w-60">
            <input name="q" type="search" aria-label="Search by company name" defaultValue={q} placeholder="Search names, then Enter" className={select} />
          </span>
          <label className="inline-flex items-center gap-1.5">
            Email
            <select name="contact" defaultValue={fContact} className={select}>
              <option value="">Any</option>
              <option value="none">Not emailed</option>
              <option value="contacted">Emailed</option>
              <option value="replied">Replied</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1.5">
            Sponsor
            <select name="sponsor" defaultValue={fSponsor} className={select}>
              <option value="">Any</option>
              {SPONSOR_ORDER.map((k) => (
                <option key={k} value={k}>
                  {SPONSOR_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {tab && (
            <label className="inline-flex items-center gap-1.5">
              Pipeline
              <select name="pipeline" defaultValue={fPipe} className={select}>
                <option value="">Any</option>
                {Object.entries(PIPELINE).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="inline-flex items-center gap-1.5">
            Owner
            <select name="owner" defaultValue={fOwner} className={select}>
              <option value="">Anyone</option>
              <option value="me">Me</option>
              <option value="none">Unclaimed</option>
            </select>
          </label>
          {!view && (
            <label className="inline-flex items-center gap-1.5">
              Group
              <select name="group" defaultValue={group} className={select}>
                <option value="">None</option>
                <option value="sponsor">Sponsor status</option>
                <option value="contact">Contact status</option>
              </select>
            </label>
          )}
          <label className="inline-flex items-center gap-1.5">
            Sort
            <select name="sort" defaultValue={sort} className={select}>
              <option value="">Name</option>
              <option value="last">Last contacted</option>
              <option value="sponsor">Sponsor status</option>
            </select>
          </label>
        </div>
      </FilterForm>

      {active.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-[13px]">
          <span className="text-muted">
            {rows.length} of {base.length}, filtered by
          </span>
          {active.map(([k, t]) => (
            <Link key={k} href={without(k)} aria-label={`Remove filter: ${t}`} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-0.5 hover:border-zinc-400">
              {t} <span aria-hidden className="text-muted">×</span>
            </Link>
          ))}
          <Link href={`/companies?${new URLSearchParams({ season, ...(tab && { tab }), ...(view && { view }), ...(sort && { sort }), ...(group && { group }) })}`} className="font-semibold text-tiger hover:underline">
            Clear all filters
          </Link>
        </p>
      )}

      {base.length === 0 ? (
        <Empty>
          {tab ? (
            'No companies yet. Find some on the Search page (the workbook import isn’t merged yet).'
          ) : (
            <>
              Nobody is following any companies yet. Accept some on{' '}
              <Link href="/curate" className="font-semibold text-tiger">
                Search
              </Link>
              , or look through{' '}
              <Link href={withParam('tab', 'all')} className="font-semibold text-tiger">
                All companies
              </Link>
              .
            </>
          )}
        </Empty>
      ) : rows.length === 0 ? (
        <Empty>
          No companies match these filters.{' '}
          <Link href={`/companies?${new URLSearchParams({ season, ...(tab && { tab }), ...(view && { view }) })}`} className="font-semibold text-tiger">
            Clear filters
          </Link>
        </Empty>
      ) : view ? (
        // Board: one column per sponsor status in the shown season; a card is a company at a glance.
        <div className="grid grid-cols-4 gap-3">
          {SPONSOR_ORDER.map((k) => {
            const col = rows.filter((c) => now(c.id).sponsor === k);
            return (
              <section key={k} aria-label={`${SPONSOR_LABEL[k]} in ${season}`} className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-line bg-paper p-2">
                <h2 className="flex justify-between px-1 text-[13px] font-semibold">
                  <span className={SPONSOR_CLASS[k]}>{SPONSOR_LABEL[k]}</span>
                  <span className="text-muted">{col.length}</span>
                </h2>
                <ul className="flex max-h-[70vh] flex-col gap-1.5 overflow-y-auto">
                  {col.map((c) => (
                    <li key={c.id} className="flex flex-col gap-1 rounded-md border border-line bg-white px-2.5 py-2 text-[13px]">
                      <span className="truncate">{nameCell(c)}</span>
                      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px] text-muted">
                        <span className={`rounded px-1.5 font-semibold ${CONTACT_CLASS[now(c.id).contact]}`}>{CONTACT_LABEL[now(c.id).contact]}</span>
                        <span>{ownerCell(c)}</span>
                      </span>
                      <SponsorSelect leadId={c.id} season={season} value={k} label={`Sponsor status for ${c.name}, ${season}`} />
                    </li>
                  ))}
                  {col.length === 0 && <li className="px-1 text-[12px] text-muted">None</li>}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        groups
          .filter((g) => g.rows.length)
          .map((g) => (
            <section key={g.title} className="flex flex-col gap-1.5">
              {g.title && (
                <h2 className="mt-1 text-[13px] font-bold text-muted">
                  {g.title} · {g.rows.length}
                </h2>
              )}
              <div className="max-h-[75vh] overflow-auto rounded-lg border border-line bg-white">
                <table className="w-full border-separate border-spacing-0 text-[13px]">
                  <thead>
                    <tr>
                      {['Company', ...(tab ? ['Pipeline'] : []), 'Owner'].map((t) => (
                        <th key={t} scope="col" className="sticky top-0 z-10 border-b border-line bg-paper px-3 py-1.5 text-left text-xs font-semibold text-muted">
                          {t}
                        </th>
                      ))}
                      {cols.map((s) => (
                        <th key={s} scope="col" className={`sticky top-0 z-10 whitespace-nowrap border-b border-line bg-paper px-3 py-1.5 text-left text-xs font-semibold ${s === season ? 'text-tiger' : 'text-muted'}`}>
                          {s} <span className="font-normal text-muted">email · sponsor</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((c) => (
                      <tr key={c.id} className="hover:bg-paper">
                        <th scope="row" className="border-b border-line px-3 py-1 text-left font-normal">
                          <span className="flex items-baseline gap-2">
                            {nameCell(c)}
                            <Site website={c.website} domain={c.domain} className="truncate text-xs" />
                          </span>
                        </th>
                        {tab && (
                          <td className="border-b border-line px-3 py-1 text-xs">
                            <span className="inline-flex items-center gap-2">
                              <span className={c.status === 'rejected' ? 'text-red-800 line-through' : c.status === 'discovered' ? 'text-muted' : ''}>{PIPELINE[c.status]}</span>
                              {c.status === 'rejected' && <Act run={unReject.bind(null, c.id)} go={c.accepted || c.sheetRow != null ? `/drafts?lead=${c.id}` : '/curate'} label="Un-reject" className={`${secondary} h-6 px-2 text-xs`} />}
                            </span>
                          </td>
                        )}
                        <td className="whitespace-nowrap border-b border-line px-3 py-1">{ownerCell(c)}</td>
                        {cols.map((s) => {
                          const cell = at(h, c.id, s);
                          return (
                            <td key={s} className={`whitespace-nowrap border-b border-line px-3 py-1 ${s === season ? 'bg-[#fbfafd]' : ''}`}>
                              <span className="inline-flex items-center gap-2">
                                <span className={`rounded px-1.5 text-xs font-semibold ${CONTACT_CLASS[cell.contact]}`}>{CONTACT_LABEL[cell.contact]}</span>
                                {s === season ? (
                                  <SponsorSelect leadId={c.id} season={s} value={cell.sponsor} label={`Sponsor status for ${c.name}, ${s}`} />
                                ) : (
                                  <span className={`text-xs ${SPONSOR_CLASS[cell.sponsor]}`}>{SPONSOR_LABEL[cell.sponsor]}</span>
                                )}
                              </span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))
      )}
    </main>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-line bg-white p-6 text-muted">{children}</div>;
}
