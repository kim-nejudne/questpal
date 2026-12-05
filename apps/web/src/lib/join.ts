// The join screen's pure parts (spec §4.5, F58): what a refused preview or join tells the kid (our
// own fixed sentences, never the server's text) and the QR's token from the URL's hash.
import { JoinToken } from '@questpal/shared';
import type { ApiReply } from './demo-api';

export type JoinProblem = 'wrong' | 'too-many' | 'taken' | 'offline';

export const JOIN_PROBLEM: Record<JoinProblem, string> = {
  wrong:
    'We couldn’t find that table. The code may be old, or the game may have started. Check the letters on the table screen, or scan its QR code.',
  'too-many': 'That’s a lot of tries! Wait a little, or scan the QR code on the table screen.',
  taken: 'Someone just took that seat. Pick another one.',
  offline: 'We couldn’t reach the table. Try again.',
};

export function joinProblem(r: ApiReply | null): JoinProblem {
  if (r?.status === 404 || r?.status === 400) return 'wrong';
  if (r?.status === 429) return 'too-many';
  if (r?.status === 409) return 'taken';
  return 'offline';
}

/** `#<token>` from the QR's link (`joinPath`), or undefined for a typed code. */
export const tokenFromHash = (hash: string): string | undefined => {
  const t = JoinToken.safeParse(hash.replace(/^#/, ''));
  return t.success ? t.data : undefined;
};

/** A seat's live stream, straight to the API host with the seat cookie (§7.13). */
export const seatStreamUrl = (apiOrigin: string): string => `${apiOrigin}/api/seat/stream`;
