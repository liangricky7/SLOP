// The team's email signature, filled with one member's details. Pure, so the server, the Settings preview and
// Copy email all build the same block. Copy email puts the HTML (with the logo) and the plain text on the clipboard.

export type Profile = { name: string; classification: string; major: string; title: string; lsuEmail: string };

export const PROFILE_FIELDS: [keyof Profile, string, string][] = [
  ['name', 'Name', 'As you sign your emails'],
  ['classification', 'Classification', 'Freshman, Sophomore, Junior, Senior or Graduate Student'],
  ['major', 'Major', 'For example Mechanical Engineering'],
  ['title', 'Title', 'Your role on the team, for example Sponsorship Lead'],
  ['lsuEmail', 'LSU email', 'Your @lsu.edu address'],
];

export const TEAM_EMAIL = 'formulalsu@gmail.com';
/** Served from public/. Copy email inlines it, so the pasted email doesn't point back at this server. */
export const LOGO = '/signature-logo.png';

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const signatureText = (p: Profile) =>
  [p.name, `${p.classification} - ${p.major}`, `${p.title} - TigerRacing Formula SAE`, 'Louisiana State University', `${p.lsuEmail} | ${TEAM_EMAIL}`].join('\n');

/** Inline styles only: email clients drop stylesheets. */
export const signatureHtml = (p: Profile, logoSrc: string) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#222">` +
  `<b>${esc(p.name)}</b><br>${esc(p.classification)} - ${esc(p.major)}<br>${esc(p.title)} - TigerRacing Formula SAE<br>Louisiana State University<br>` +
  `<span style="color:#461D7C">${esc(p.lsuEmail)}</span> | <a href="mailto:${TEAM_EMAIL}" style="color:#1155cc;text-decoration:underline">${TEAM_EMAIL}</a><br>` +
  (logoSrc ? `<img src="${esc(logoSrc)}" alt="TigerRacing Formula SAE Electric" width="200" height="51" style="margin-top:8px;display:block">` : '') +
  `</div>`;

/** The email body as HTML: paragraphs kept, text escaped, the signature after it. */
export const emailHtml = (body: string, p: Profile | null, logoSrc: string) =>
  `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#222">${esc(body).replace(/\n/g, '<br>')}</div>` +
  (p ? `<br>${signatureHtml(p, logoSrc)}` : '');
