import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { db } from '@/db';
import { leads } from '@/db/schema';
import { spentToday } from '@/lib/spend';
import { guard } from '../guard';
import { Deck } from './deck';

export default async function Curate() {
  await guard();
  // Only previewed leads reach Curate; best first.
  const queue = await db
    .select({
      id: leads.id,
      name: leads.companyName,
      website: leads.website,
      domain: leads.domain,
      category: leads.category,
      why: leads.whyRelevant,
      relevance: leads.relevance,
      basis: leads.previewBasis,
      provenance: leads.provenance,
      email: leads.previewEmail,
      phone: leads.previewPhone,
      formUrl: leads.previewFormUrl,
      formKind: leads.previewFormKind,
    })
    .from(leads)
    .where(and(eq(leads.status, 'discovered'), isNotNull(leads.relevance)))
    .orderBy(desc(leads.relevance), leads.companyName);
  // Open question 6: scores bunched in a narrow band make "best first" meaningless; say so instead of pretending.
  const scores = queue.map((l) => l.relevance!);
  const bunched = scores.length >= 5 && Math.max(...scores) - Math.min(...scores) <= 0.1 + 1e-9; // float-safe: 0.8 - 0.7 is 0.10000000000000009
  return (
    <Deck
      spent={spentToday()}
      bunched={bunched}
      initial={queue.map(({ provenance, relevance, email, phone, formUrl, formKind, ...l }) => ({
        ...l,
        reach: { email, phone, formUrl, formKind },
        relevance: relevance!,
        source: provenance.source === 'places' ? 'Google Places' : provenance.source === 'web' ? 'Web search' : 'Team workbook',
      }))}
    />
  );
}
