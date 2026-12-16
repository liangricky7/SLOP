import { stat } from 'node:fs/promises';
import path from 'node:path';

/** The team's sponsorship packet, kept beside the other team info on the machine that runs SLOP (not in git: it's a 6 MB PDF). */
export const PACKET = path.join(process.cwd(), 'context', 'packet.pdf');

/** The name a downloaded copy gets, so the attachment reads well in the sponsor's inbox. */
export const PACKET_NAME = 'LSU TigerRacing Sponsorship Packet.pdf';

/** Size and upload time of the current packet, or null when none has been added. */
export async function packetInfo(): Promise<{ bytes: number; updated: Date } | null> {
  const s = await stat(PACKET).catch(() => null);
  return s && { bytes: s.size, updated: s.mtime };
}
