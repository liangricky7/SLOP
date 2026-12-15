import { after } from 'next/server';
import { hunt } from '@/pipeline/hunt';

/**
 * Start a hunt once the response has gone out, so the click never waits.
 * Best effort: a server restart drops it, and the lead just shows "Not hunted yet"
 * with a Find contact button. Logs the outcome, never request details.
 */
export function huntLater(leadId: string) {
  after(async () => {
    try {
      console.log(`hunt ${leadId}: ${(await hunt(leadId)).message}`);
    } catch (e) {
      console.error(`hunt ${leadId} failed: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
  });
}
