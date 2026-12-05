import { Injectable } from '@nestjs/common';

/**
 * One turn per playthrough at a time (F20 note): the turn endpoint enters before `run()` and leaves
 * after it resolves (the fold included); session restores read `busy`.
 * shortcut: in memory, so one API instance only; move to a DB lease if the API ever scales out.
 */
@Injectable()
export class TurnGate {
  private readonly inFlight = new Set<string>();

  busy(playthroughId: string): boolean {
    return this.inFlight.has(playthroughId);
  }

  /** False if a turn is already running for this playthrough. */
  enter(playthroughId: string): boolean {
    if (this.inFlight.has(playthroughId)) return false;
    this.inFlight.add(playthroughId);
    return true;
  }

  leave(playthroughId: string): void {
    this.inFlight.delete(playthroughId);
  }
}
