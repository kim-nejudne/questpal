import type { SeatView } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { seatsAfter } from './table';

const seats: SeatView[] = [1, 2, 3].map((n) => ({ seatNo: n, heroId: null, name: null, archetype: null, taken: false })); // prettier-ignore
const join = (seatNo: number, name: string | null = null) => ({ type: 'seat_joined', seatNo, heroId: null, name }); // prettier-ignore

describe('table seats from the stream', () => {
  it('marks a seat taken on a join and open on a removal; other rows change nothing', () => {
    const joined = seatsAfter(seats, join(3)).seats;
    expect(joined.map((s) => s.taken)).toEqual([false, false, true]);
    expect(seatsAfter(joined, { type: 'seat_removed', seatNo: 3 }).seats).toEqual(seats);
    const gold = { type: 'gold_changed', heroId: 'h', delta: 1, gold: 4 };
    expect(seatsAfter(joined, gold)).toEqual({ seats: joined, notice: null });
  });

  it('announces a join that fills an open seat, with the hero’s name when there is one', () => {
    expect(seatsAfter(seats, join(3, 'Wren')).notice).toBe('Someone joined Seat 3: Wren');
    expect(seatsAfter(seats, join(2)).notice).toBe('Someone joined Seat 2');
  });

  it('stays quiet for a replayed join of a seat already taken (a reload or reconnect)', () => {
    const joined = seatsAfter(seats, join(3)).seats;
    expect(seatsAfter(joined, join(3))).toEqual({ seats: joined, notice: null });
  });

  it('shows the hero a kid made for their seat (F64), keeping the seat taken', () => {
    const joined = seatsAfter(seats, join(2)).seats;
    const made = { type: 'hero_created', seatNo: 2, heroId: 'h2', name: 'Wren', archetype: 'sharpshooter' }; // prettier-ignore
    const after = seatsAfter(joined, made);
    expect(after.notice).toBeNull();
    expect(after.seats[1]).toEqual({ seatNo: 2, heroId: 'h2', name: 'Wren', archetype: 'sharpshooter', taken: true }); // prettier-ignore
    expect(after.seats[0]).toEqual(seats[0]);
  });

  it('a join after a removed phone’s draft went shows the seat without that hero', () => {
    const made = seatsAfter(seatsAfter(seats, join(2)).seats, { type: 'hero_created', seatNo: 2, heroId: 'h2', name: 'Wren', archetype: 'brain' }).seats; // prettier-ignore
    const freed = seatsAfter(made, { type: 'seat_removed', seatNo: 2 }).seats;
    expect(seatsAfter(freed, join(2)).seats[1]).toEqual({ seatNo: 2, heroId: null, name: null, archetype: null, taken: true }); // prettier-ignore
    const rejoined = seatsAfter(freed, { type: 'seat_joined', seatNo: 2, heroId: 'h2', name: 'Wren' }).seats; // prettier-ignore
    expect(rejoined[1]).toMatchObject({ heroId: 'h2', archetype: 'brain' }); // after the start a hero waits for its phone
  });
});
