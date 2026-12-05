// The table device's seat list, kept current from its stream (spec §4.5, §7.13, F57). Each stream
// row is the table's projection; rows replay after a reload or reconnect, so applying one is
// idempotent and only a join that fills an open seat is announced.
import type { PlayerEvent, SeatView } from '@questpal/shared';

/**
 * The seats after one stream row, and what the table says about it (§4.5: the family sees every
 * join; the 📱 icon goes in front): only a join that takes a seat that was open here.
 */
export function seatsAfter(
  seats: SeatView[],
  e: PlayerEvent,
): { seats: SeatView[]; notice: string | null } {
  if (e.type !== 'seat_joined' && e.type !== 'seat_removed') return { seats, notice: null };
  const joined = e.type === 'seat_joined';
  const was = seats.find((s) => s.seatNo === e.seatNo);
  const next = seats.map((s) => (s.seatNo === e.seatNo ? { ...s, taken: joined } : s));
  const name = typeof e.name === 'string' ? `: ${e.name}` : '';
  const notice = joined && was && !was.taken ? `Someone joined Seat ${String(e.seatNo)}${name}` : null; // prettier-ignore
  return { seats: next, notice };
}

/** The table's live stream, straight to the API host with the parent's cookie (§7.13). */
export const tableStreamUrl = (apiOrigin: string, tableId: string): string =>
  `${apiOrigin}/api/family/tables/${tableId}/stream`;
