import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import Link from 'next/link';
import { guard } from '../guard';
import { parseTemplate } from '@/pipeline/draft';
import { memberDir, TEAM_DIR } from '@/lib/anthropic';
import { EDITABLE, FIXED, TEAM_ONLY, templateFile, templateName, toWords, type Scope, type TemplateFields } from './files';
import { field, secondary } from '../ui';
import { ContextEditor, PacketDrop, SignatureForm, TemplateForm, UseTeamDefault, WorkbookDrop } from './controls';
import { packetInfo } from '../packet/file';
import { readProfile } from '../profile';

type Params = Record<string, string | string[] | undefined>;
const TABS = {
  prompts: ['Emails & prompts', 'What SLOP knows about the team and how it writes your emails. Your own copies change only your drafts.'],
  signature: ['My signature', 'The signature Copy email puts under every email you send.'],
  packet: ['Sponsorship packet', 'The PDF everyone attaches to their sponsorship emails. Shared by the whole team.'],
  import: ['Import spreadsheet', 'Bring the team’s sponsorship spreadsheet into SLOP. Shared by the whole team.'],
} as const;
type Tab = keyof typeof TABS;

export default async function Settings({ searchParams }: { searchParams: Promise<Params> }) {
  const me = await guard();
  const p = await searchParams;
  const get = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');
  const tab: Tab = get('tab') in TABS ? (get('tab') as Tab) : 'prompts';
  const tabClass = (on: boolean) => `-mb-px border-b-2 px-1 pb-2 font-semibold ${on ? 'border-tiger text-tiger' : 'border-transparent text-muted hover:text-ink'}`;

  return (
    <main className="flex flex-col gap-5 px-8 py-6">
      <header className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-line">
        <div className="flex flex-col gap-0.5 pb-2">
          <h1 className="text-2xl font-bold">Settings</h1>
          <span className="text-[14px] text-muted">{TABS[tab][1]}</span>
        </div>
        <nav aria-label="Settings sections" className="ml-auto flex gap-5 text-[14px]">
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <Link key={t} href={t === 'prompts' ? '/settings' : `/settings?tab=${t}`} aria-current={tab === t ? 'page' : undefined} className={tabClass(tab === t)}>
              {TABS[t][0]}
            </Link>
          ))}
        </nav>
      </header>
      {tab === 'import' ? <WorkbookDrop /> : tab === 'packet' ? <Packet /> : tab === 'signature' ? <Signature me={me} /> : <Prompts me={me.email} get={get} />}
    </main>
  );
}

async function Packet() {
  const packet = await packetInfo();
  return <PacketDrop current={packet && { size: `${(packet.bytes / 1e6).toFixed(1)} MB`, updated: packet.updated.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' }) }} />;
}

async function Signature({ me }: { me: { email: string; name: string } }) {
  const saved = await readProfile(me.email);
  // First visit: start from what sign-in knows, so most members only add classification, major and title.
  const initial = saved ?? { name: me.name, classification: '', major: '', title: '', lsuEmail: me.email.endsWith('@lsu.edu') ? me.email : '' };
  return <SignatureForm initial={initial} isNew={!saved} />;
}

async function Prompts({ me, get }: { me: string; get: (k: string) => string }) {
  const read = (dir: string, f: string) => readFile(path.join(dir, f), 'utf8').catch(() => '');
  const list = async (dir: string) => (await readdir(path.join(dir, 'templates')).catch(() => [])).filter((f) => f.endsWith('.md')).map((f) => `templates/${f}`);
  const [teamT, mineT] = await Promise.all([list(TEAM_DIR), list(memberDir(me))]);
  const templates = await Promise.all(
    [...new Set([...teamT, ...mineT])].sort().map(async (f) => {
      const mine = mineT.includes(f);
      return { file: f, name: templateName(f, await read(mine ? memberDir(me) : TEAM_DIR, f)), badge: mine ? (teamT.includes(f) ? 'Your copy' : 'Only you') : '' };
    }),
  );
  const mineFixed = new Set((await Promise.all(Object.keys(FIXED).map(async (f) => ((await read(memberDir(me), f)) ? f : '')))).filter(Boolean));

  // ?new=Local businesses starts a template; ?file= opens one. Personal is the default; team needs ?scope=team (or a team-only file).
  const newName = get('new').trim();
  const asked = newName ? templateFile(newName) : get('file') || 'team.md';
  const file = EDITABLE.test(asked) ? asked : 'team.md';
  const scope: Scope = TEAM_ONLY.has(file) || get('scope') === 'team' ? 'team' : 'mine';
  const [teamText, mineText] = await Promise.all([read(TEAM_DIR, file), read(memberDir(me), file)]);
  const text = scope === 'team' ? teamText : mineText || teamText;
  const fixed = FIXED[file];
  const name = fixed?.name ?? (text ? templateName(file, text) : newName);
  const href = (f: string, s: Scope = 'mine') => `/settings?file=${encodeURIComponent(f)}${s === 'team' ? '&scope=team' : ''}`;

  const item = (f: string, label: string, badge = '') => (
    <Link
      key={f}
      href={href(f)}
      aria-current={f === file ? 'page' : undefined}
      className={`flex items-baseline justify-between gap-2 rounded-md px-2.5 py-1.5 text-[14px] ${f === file ? 'bg-tiger-tint font-semibold text-tiger shadow-[inset_3px_0_0_var(--color-tiger)]' : 'hover:bg-white'}`}
    >
      <span>{label}</span>
      {badge && <span className="shrink-0 text-[11px] font-semibold text-muted">{badge}</span>}
    </Link>
  );

  const editor = fixed ? (
    <ContextEditor key={`${file}-${scope}-${mineText ? "mine" : "team"}`} file={file} name={fixed.name} hint={fixed.hint} initial={text} isNew={!text} scope={scope} />
  ) : (
    <TemplateForm key={`${file}-${scope}-${mineText ? "mine" : "team"}`} file={file} initial={fields(file, text, name)} isNew={!text} scope={scope} />
  );

  return (
    <div className="grid grid-cols-[15rem_minmax(0,52rem)] items-start gap-8">
      <nav aria-label="Emails and prompts" className="sticky top-6 flex flex-col gap-0.5">
        <p className="px-2.5 pb-1 text-[13px] font-semibold text-muted">About the team and writing</p>
        {Object.entries(FIXED).map(([f, { name }]) => item(f, name, TEAM_ONLY.has(f) ? 'Team-wide' : mineFixed.has(f) ? 'Your copy' : ''))}
        <p className="px-2.5 pb-1 pt-5 text-[13px] font-semibold text-muted">Email templates</p>
        {templates.map((t) => item(t.file, t.name, t.badge))}
        <form action="/settings" className="mt-2 flex gap-1.5 px-1">
          {scope === 'team' && <input type="hidden" name="scope" value="team" />}
          <label className="sr-only" htmlFor="new-template">New email template name</label>
          <input id="new-template" name="new" placeholder={scope === 'team' ? 'New team template…' : 'New template, just for you…'} pattern=".*[A-Za-z0-9].*" required className={`${field} h-8 text-[13px]`} />
          <button className={`${secondary} h-8 px-2.5 text-[13px]`}>Add</button>
        </form>
      </nav>

      <div className="flex flex-col gap-4">
        {scope === 'team' ? (
          <>
            <div role="alert" className="flex flex-col gap-2 rounded-lg border-2 border-[#d9b200] bg-gold/25 p-4">
              <p className="text-lg font-bold">⚠ You’re editing the team default</p>
              <p className="text-[14px]">
                {TEAM_ONLY.has(file)
                  ? `${name} is shared by everyone: it steers Search and contact finding for the whole team, so there are no personal copies of it.`
                  : `Every member who hasn’t made their own copy of ${name} uses this one.`}{' '}
                <strong>Saving changes it for everyone.</strong> Only continue if that’s what you mean to do.
              </p>
              {!TEAM_ONLY.has(file) && (
                <Link href={href(file)} className={`${secondary} self-start`}>
                  ← Back to my own copy
                </Link>
              )}
            </div>
            <div className="rounded-lg border-2 border-[#d9b200] bg-white p-5">{editor}</div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-white px-4 py-3 text-[14px]">
              <p className="mr-auto">
                {mineText && teamText ? (
                  <><strong>Your copy.</strong> Only your drafts use it; nobody else is affected.</>
                ) : mineText || !teamText ? (
                  <><strong>Only you</strong> have this template. Nobody else sees it.</>
                ) : (
                  <><strong>You’re using the team default.</strong> Saving here makes your own copy; nobody else is affected.</>
                )}
              </p>
              {mineText && teamText && <UseTeamDefault file={file} />}
              {teamText && (
                <Link href={href(file, 'team')} className="text-[13px] font-semibold text-muted underline-offset-2 hover:text-ink hover:underline">
                  Edit the team default instead
                </Link>
              )}
            </div>
            {editor}
          </>
        )}
      </div>
    </div>
  );
}

/** A template file as form fields. One that won't parse (hand-edited badly) opens blank under its name; Save rewrites it whole. */
function fields(file: string, text: string, name: string): TemplateFields {
  const blank = { pitch: name, when: '', genericHook: '', knows: { subject: '', body: '' }, fresh: { subject: '', body: '' } };
  if (!text) return blank;
  try {
    const t = parseTemplate(file.replace(/^templates\/|\.md$/g, ''), text);
    const v = (x: { subject: string; body: string }) => ({ subject: toWords(x.subject), body: toWords(x.body) });
    return { pitch: t.pitch, when: t.when, genericHook: toWords(t.genericHook), knows: v(t.versions['knows-fsae']), fresh: v(t.versions['new-to-fsae']) };
  } catch {
    return blank;
  }
}
