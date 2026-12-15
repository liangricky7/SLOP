import Link from 'next/link';
import { db } from '@/db';
import { leads } from '@/db/schema';
import { fold } from '@/db/normalize';
import { currentSeason } from '@/db/season';
import { guard } from '../guard';
import { at, loadHistory, seasonsIn } from '../history';
import { CONTACT_CLASS, CONTACT_LABEL, field, label, Site, SPONSOR_CLASS, SPONSOR_LABEL, who, type Contact, type Sponsor } from '../ui';
import { FilterForm, SponsorSelect } from './controls';

type Params = Record<string, string | string[] | undefined>;
const PIPELINE = { accepted: 'Accepted', discovered: 'Discovered', rejected: 'Rejected' } as const;
const SPONSOR_ORDER: Sponsor[] = ['sponsor', 'in_talks', 'declined', 'prospect'];
const CONTACT_ORDER: Contact[] = ['replied', 'contacted', 'none'];

export default async function Companies({ searchParams }: { searchParams: Promise<Params> }) {
  const me = await guard();
  const p = await searchParams;
  const get = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');

  const [all, h] = await Promise.all([
    db.select({ id: leads.id, name: leads.companyName, website: leads.website, domain: leads.domain, status: leads.status, owner: leads.ownerEmail }).from(leads),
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

  // Counts cover companies the team has dealt with: a discovered lead with no history isn't "not contacted" yet.
  const unreviewed = (c: (typeof all)[number]) => c.status === 'discovered' && !h.has(c.id);
  const counted = all.filter((c) => !unreviewed(c));
  const chips = [
    { label: 'All', key: '', value: '', n: all.length },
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
    fPipe && ['pipeline', `Pipeline: ${PIPELINE[fPipe as keyof typeof PIPELINE]}`],
    fOwner && ['owner', `Owner: ${fOwner === 'me' ? 'You' : 'Unclaimed'}`],
  ].filter(Boolean) as [string, string][];

  const rows = all
    .filter((c) => {
      const { contact, sponsor } = now(c.id);
      if (q && !fold(c.name).includes(fold(q))) return false;
      if (fContact === 'contacted' ? contact === 'none' : fContact && contact !== fContact) return false;
      if (fContact === 'none' && unreviewed(c)) return false; // same rule as the count
      if (fSponsor && sponsor !== fSponsor) return false;
      if (fPipe && c.status !== fPipe) return false;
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

  const select = `${field} h-8 w-auto font-normal`;

  return (
    <main className="flex flex-col gap-4 px-8 py-7">
      {/* keyed by the query, so the selects show the URL's filters after a count is clicked (FilterForm puts focus back) */}
      <FilterForm key={new URLSearchParams(p as Record<string, string>).toString()}>
        <header className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold">Companies</h1>
            <span className="text-muted">Every company SLOP knows, who emailed it, and who sponsors us, season by season.</span>
          </div>
          <label className="ml-auto inline-flex items-center gap-2 text-[14px] font-semibold">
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
        </header>

        <div role="group" aria-label={`Show companies by their ${season} status`} className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold">Show</span>
          {chips.map((c) => {
            const on = shown(c.key, c.value);
            return (
              <Link
                key={c.label}
                href={show(c.key, c.value)}
                aria-current={on ? 'true' : undefined}
                className={`inline-flex items-baseline gap-1.5 rounded-full border px-3 py-1 text-[14px] ${on ? 'border-tiger bg-tiger font-semibold text-white' : 'border-line bg-white hover:border-zinc-400'}`}
              >
                {c.label}
                <span className={on ? 'text-white/80' : 'text-muted'}>{c.n}</span>
              </Link>
            );
          })}
          <span className="text-[13px] text-muted">in {season}</span>
        </div>

        <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-white px-3.5 py-3">
          <label className={`${label} min-w-48 flex-1`}>
            Search
            <input name="q" type="search" defaultValue={q} placeholder="Company name, then Enter" className={select} />
          </label>
          <label className={label}>
            Email ({season})
            <select name="contact" defaultValue={fContact} className={select}>
              <option value="">Any</option>
              <option value="none">Not emailed</option>
              <option value="contacted">Emailed</option>
              <option value="replied">Replied</option>
            </select>
          </label>
          <label className={label}>
            Sponsor ({season})
            <select name="sponsor" defaultValue={fSponsor} className={select}>
              <option value="">Any</option>
              {SPONSOR_ORDER.map((k) => (
                <option key={k} value={k}>
                  {SPONSOR_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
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
          <label className={label}>
            Owner
            <select name="owner" defaultValue={fOwner} className={select}>
              <option value="">Anyone</option>
              <option value="me">Me</option>
              <option value="none">Unclaimed</option>
            </select>
          </label>
          <label className={label}>
            Group by
            <select name="group" defaultValue={group} className={select}>
              <option value="">None</option>
              <option value="sponsor">Sponsor status</option>
              <option value="contact">Contact status</option>
            </select>
          </label>
          <label className={label}>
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
        <p className="-mt-1 flex flex-wrap items-center gap-2 text-[14px]">
          <span className="text-muted">
            {rows.length} of {all.length} companies, filtered by
          </span>
          {active.map(([k, t]) => (
            <Link key={k} href={without(k)} aria-label={`Remove filter: ${t}`} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-0.5 hover:border-zinc-400">
              {t} <span aria-hidden className="text-muted">×</span>
            </Link>
          ))}
          <Link href={`/companies?${new URLSearchParams({ season, ...(sort && { sort }), ...(group && { group }) })}`} className="font-semibold text-tiger hover:underline">
            Clear all filters
          </Link>
        </p>
      )}

      {all.length === 0 ? (
        <Empty>
          No companies yet. Find some in a terminal with <code className="rounded bg-line px-1.5 py-0.5">npm run discover</code> (the workbook import isn&apos;t merged yet).
        </Empty>
      ) : rows.length === 0 ? (
        <Empty>
          No companies match these filters.{' '}
          <Link href={`/companies?season=${season}`} className="font-semibold text-tiger">
            Clear filters
          </Link>
        </Empty>
      ) : (
        groups
          .filter((g) => g.rows.length)
          .map((g) => (
            <section key={g.title} className="flex flex-col gap-2">
              {g.title && (
                <h2 className="mt-2 text-[13px] font-bold text-muted">
                  {g.title} · {g.rows.length}
                </h2>
              )}
              <div className="max-h-[75vh] overflow-auto rounded-lg border border-line bg-white">
                <table className="w-full min-w-[900px] border-separate border-spacing-0 text-[13px]">
                  <thead>
                    <tr>
                      {['Company', 'Pipeline', 'Owner'].map((t) => (
                        <th key={t} scope="col" className="sticky top-0 z-10 border-b border-line bg-paper px-3 py-2 text-left text-xs font-semibold text-muted">
                          {t}
                        </th>
                      ))}
                      {seasons.map((s) => (
                        <th key={s} scope="col" className="sticky top-0 z-10 border-b border-line bg-paper px-3 py-2 text-left text-xs font-semibold text-muted">
                          <span className={`block ${s === season ? 'text-tiger' : ''}`}>{s}{s === season ? ' (shown)' : ''}</span>
                          <span className="block font-normal text-muted">Email / sponsor status</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((c) => (
                      <tr key={c.id} className="hover:bg-paper">
                        <th scope="row" className="border-b border-line px-3 py-2.5 text-left align-top font-normal">
                          {c.status === 'accepted' ? (
                            <Link href={`/drafts?view=all&lead=${c.id}`} className="block font-semibold hover:text-tiger hover:underline" title="Open in Outreach">
                              {c.name}
                            </Link>
                          ) : (
                            <span className="block font-semibold">{c.name}</span>
                          )}
                          <Site website={c.website} domain={c.domain} className="text-xs" />
                        </th>
                        <td className="border-b border-line px-3 py-2.5 align-top text-xs">
                          <span className={c.status === 'rejected' ? 'text-red-800 line-through' : c.status === 'discovered' ? 'text-muted' : ''}>{PIPELINE[c.status]}</span>
                        </td>
                        <td className="border-b border-line px-3 py-2.5 align-top">
                          {c.owner ? who(c.owner, me.email) : c.status === 'accepted' && now(c.id).contact === 'none' && now(c.id).sponsor !== 'sponsor' && now(c.id).sponsor !== 'declined' ? (
                            <Link href={`/drafts?lead=${c.id}`} className="font-semibold text-tiger hover:underline">
                              Unclaimed: claim it
                            </Link>
                          ) : (
                            <span className="text-muted">{c.status === 'accepted' ? 'Unclaimed' : '—'}</span>
                          )}
                        </td>
                        {seasons.map((s) => {
                          const cell = at(h, c.id, s);
                          return (
                            <td key={s} className={`border-b border-line px-3 py-2.5 align-top ${s === season ? 'bg-[#fbfafd]' : ''}`}>
                              <div className="flex flex-col items-start gap-1">
                                <span className={`rounded px-1.5 text-xs font-semibold ${CONTACT_CLASS[cell.contact]}`}>{CONTACT_LABEL[cell.contact]}</span>
                                {s === season ? (
                                  <>
                                    <span className="text-[12px] text-muted">Sponsor status</span>
                                    <SponsorSelect leadId={c.id} season={s} value={cell.sponsor} label={`Sponsor status for ${c.name}, ${s}`} />
                                  </>
                                ) : (
                                  <span className={`text-xs ${SPONSOR_CLASS[cell.sponsor]}`}>{SPONSOR_LABEL[cell.sponsor]}</span>
                                )}
                              </div>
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
