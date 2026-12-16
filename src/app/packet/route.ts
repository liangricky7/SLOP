import { readFile } from 'node:fs/promises';
import { guard } from '../guard';
import { PACKET, PACKET_NAME } from './file';

/** Download the sponsorship packet, to attach to an email by hand. Members only, like every other read. */
export async function GET() {
  await guard();
  const pdf = await readFile(PACKET).catch(() => null);
  if (!pdf) return new Response('No sponsorship packet has been added yet. Add one in Settings → Sponsorship packet.', { status: 404 });
  return new Response(pdf, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${PACKET_NAME}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
