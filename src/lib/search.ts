/**
 * The search port: real APIs that find companies. The model never names a
 * company; it only writes the queries that go in here (CLAUDE.md invariant 1).
 * Keys come from .env.local (they're not the Anthropic key, which never does).
 */
import { NOT_A_COMPANY_SITE } from '@/db/normalize';
import { spend } from './spend';

/** One result exactly as the API returned it; `ref` is the Places id or the result URL. */
export type Hit = {
  source: 'places' | 'web';
  name: string | null; // Places: displayName. Web: null (a page title isn't a company name).
  website: string | null;
  types: string[];
  title: string; // Places: displayName. Web: the page title.
  snippet: string; // Places: address + types. Web: Tavily's content excerpt.
  ref: string;
};

function key(name: string): string {
  const k = process.env[name]?.trim();
  if (!k) throw new Error(`${name} is not set in .env.local. Discovery needs it.`);
  return k;
}

/** False when the Places key is missing; Discover then plans every bucket for the web instead. */
export const placesReady = () => !!process.env.GOOGLE_PLACES_API_KEY?.trim();

// Baton Rouge; Places biases results toward here for the local bucket.
const BATON_ROUGE = { latitude: 30.4515, longitude: -91.1871 };

/**
 * Google Places Text Search (New). The field mask includes websiteUri, which
 * bills the whole call at the Enterprise SKU ($35 per 1,000, 1,000 free a month).
 * Preview needs the website, so it stays; nothing else beyond Pro fields is asked for.
 */
export async function places(query: string): Promise<Hit[]> {
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': key('GOOGLE_PLACES_API_KEY'),
      'x-goog-fieldmask': 'places.id,places.displayName,places.formattedAddress,places.websiteUri,places.types,places.businessStatus',
    },
    body: JSON.stringify({ textQuery: query, pageSize: 20, locationBias: { circle: { center: BATON_ROUGE, radius: 50000 } } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Google Places said ${res.status} for "${query}".`);
  spend(0.035); // Places Text Search at the Enterprise SKU (the field mask asks for websiteUri)
  const body = (await res.json()) as {
    places?: { id: string; displayName?: { text: string }; formattedAddress?: string; websiteUri?: string; types?: string[]; businessStatus?: string }[];
  };
  return (body.places ?? [])
    .filter((p) => p.businessStatus !== 'CLOSED_PERMANENTLY' && p.displayName?.text)
    .map((p) => ({
      source: 'places',
      name: p.displayName!.text,
      website: p.websiteUri ?? null,
      types: p.types ?? [],
      title: p.displayName!.text,
      snippet: [p.formattedAddress, (p.types ?? []).join(', ')].filter(Boolean).join(' · '),
      ref: p.id,
    }));
}

/** Tavily web search, basic depth (1 credit), US results. Profile and wiki domains excluded. */
export async function web(query: string): Promise<Hit[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key('TAVILY_API_KEY')}` },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: 20, topic: 'general', country: 'united states', exclude_domains: [...NOT_A_COMPANY_SITE, 'wikipedia.org'] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Tavily said ${res.status} for "${query}".`);
  spend(0.008); // Tavily basic search = 1 credit, pay-as-you-go price
  const body = (await res.json()) as { results?: { title: string; url: string; content: string }[] };
  return (body.results ?? []).map((r) => ({
    source: 'web',
    name: null,
    website: URL.canParse(r.url) ? new URL(r.url).origin : null,
    types: [],
    title: r.title,
    snippet: r.content,
    ref: r.url,
  }));
}
