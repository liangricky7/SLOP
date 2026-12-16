import { sql } from 'drizzle-orm';
import { boolean, check, integer, jsonb, pgTable, real, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

// Each column's sole writer is listed in CLAUDE.md ("One writer per field"). Check it before writing one.

const id = () => text('id').primaryKey().$defaultFn(() => crypto.randomUUID());
const ts = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (col: string, values: readonly string[]) =>
  sql.raw(`${col} in (${values.map((v) => `'${v}'`).join(', ')})`);

export const LEAD_STATUS = ['discovered', 'accepted', 'rejected'] as const;
export const PREVIEW_BASIS = ['fetched', 'metadata'] as const;
// 'verified' is deliberately absent: nothing may write it until the spec defines what earns it.
export const CONFIDENCE = ['found', 'guessed', 'none'] as const;
export const FORM_KIND = ['contact', 'donation'] as const; // donation = their own donation/sponsorship request page or portal
export const CONTACT_SOURCE = ['preview', 'hunt', 'manual'] as const;
export const EMAIL_STATUS = ['drafted', 'approved', 'sent', 'replied'] as const;
export const SPONSOR_STATUS = ['in_talks', 'sponsor', 'declined'] as const;

export type Provenance = {
  source: 'places' | 'web' | 'sheet';
  query: string | null;
  bucket: string | null;
  retrievedAt: string;
  ref: string;
  record?: string; // the API's own title + excerpt, so Preview can score and quote it when the site can't be read
};

export const leads = pgTable(
  'leads',
  {
    // Discover or Import (insert)
    id: id(),
    companyName: text('company_name').notNull(),
    website: text('website'),
    nameKey: text('name_key').notNull(), // normalizeCompany(companyName)
    domain: text('domain'), // normalizeDomain(website)
    provenance: jsonb('provenance').$type<Provenance>().notNull(),
    discoveredAt: ts('discovered_at').notNull().defaultNow(),
    // Import
    sheetRow: integer('sheet_row'),
    notes: text('notes'),
    sponsorAsk: text('sponsor_ask'),
    contactMethod: text('contact_method'),
    locality: text('locality'),
    // Preview
    relevance: real('relevance'),
    whyRelevant: text('why_relevant'),
    category: text('category'),
    previewBasis: text('preview_basis', { enum: PREVIEW_BASIS }),
    previewEmail: text('preview_email'),
    previewPhone: text('preview_phone'),
    previewFormUrl: text('preview_form_url'),
    previewFormKind: text('preview_form_kind', { enum: FORM_KIND }),
    // A member (UI); ownerEmail also via Take over
    status: text('status', { enum: LEAD_STATUS }).notNull(),
    knowsFsae: boolean('knows_fsae').notNull().default(false),
    acceptedAt: ts('accepted_at'),
    acceptedBy: text('accepted_by'),
    rejectedAt: ts('rejected_at'), // who rejected, so only they can undo it, and only briefly
    rejectedBy: text('rejected_by'),
    ownerEmail: text('owner_email'),
    // Hunt, or a member via manual entry
    contactName: text('contact_name'),
    contactRole: text('contact_role'),
    contactEmail: text('contact_email'),
    contactConfidence: text('contact_confidence', { enum: CONFIDENCE }), // the email's; phone and form are only ever stored as written on a page (or typed by a member)
    contactPhone: text('contact_phone'),
    contactFormUrl: text('contact_form_url'),
    contactFormKind: text('contact_form_kind', { enum: FORM_KIND }),
    contactSource: text('contact_source', { enum: CONTACT_SOURCE }),
    huntedAt: ts('hunted_at'),
    escalations: integer('escalations').notNull().default(0),
  },
  (t) => [
    check('leads_status_chk', oneOf('status', LEAD_STATUS)),
    check('leads_preview_basis_chk', sql`preview_basis is null or ${oneOf('preview_basis', PREVIEW_BASIS)}`),
    check('leads_confidence_chk', sql`contact_confidence is null or ${oneOf('contact_confidence', CONFIDENCE)}`),
    check('leads_contact_source_chk', sql`contact_source is null or ${oneOf('contact_source', CONTACT_SOURCE)}`),
    check('leads_form_kind_chk', sql`(contact_form_url is null and contact_form_kind is null) or (contact_form_url is not null and ${oneOf('contact_form_kind', FORM_KIND)})`),
    check('leads_preview_form_kind_chk', sql`(preview_form_url is null and preview_form_kind is null) or (preview_form_url is not null and ${oneOf('preview_form_kind', FORM_KIND)})`),
    check('leads_relevance_chk', sql`relevance is null or (relevance >= 0 and relevance <= 1)`),
  ],
).enableRLS();

export const emails = pgTable(
  'emails',
  {
    id: id(),
    leadId: text('lead_id').notNull().references(() => leads.id),
    // Draft, first write only. Null on history rows imported from the workbook.
    subject: text('subject'),
    body: text('body'),
    // The owner (UI), or Import for history rows
    status: text('status', { enum: EMAIL_STATUS }).notNull(),
    approvedAt: ts('approved_at'),
    approvedBy: text('approved_by'),
    copiedAt: ts('copied_at'),
    sentAt: ts('sent_at'),
    sentBy: text('sent_by'),
    season: text('season'), // set when marked sent: seasonOf(sentAt), or the workbook's season
  },
  (t) => [
    check('emails_status_chk', oneOf('status', EMAIL_STATUS)),
    check('emails_sent_has_season_chk', sql`status not in ('sent', 'replied') or season is not null`),
    check('emails_season_format_chk', sql`season is null or season ~ '^[0-9]{4}-[0-9]{2}$'`),
  ],
).enableRLS();

export const sponsorships = pgTable(
  'sponsorships',
  {
    id: id(),
    leadId: text('lead_id').notNull().references(() => leads.id),
    season: text('season').notNull(),
    status: text('status', { enum: SPONSOR_STATUS }).notNull(),
    note: text('note'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    updatedBy: text('updated_by'), // null when written by Import
  },
  (t) => [
    uniqueIndex('sponsorships_lead_season_uq').on(t.leadId, t.season),
    check('sponsorships_status_chk', oneOf('status', SPONSOR_STATUS)),
    check('sponsorships_season_format_chk', sql`season ~ '^[0-9]{4}-[0-9]{2}$'`),
  ],
).enableRLS();
