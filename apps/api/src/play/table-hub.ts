// Wakes a table's open device streams after rows are appended to its log (F57). The rows themselves
// are always read back from `events`, so a wake carries nothing and a missed one costs only latency.
// shortcut: in memory, so it reaches only this process's streams; one API container (spec §13). With
// more, switch to Postgres LISTEN/NOTIFY here.
import { Injectable } from '@nestjs/common';

@Injectable()
export class TableHub {
  private readonly listeners = new Map<string, Set<() => void>>();

  /** Calls `wake` after each append to the table's log until the returned function is called. */
  subscribe(tableId: string, wake: () => void): () => void {
    const set = this.listeners.get(tableId) ?? new Set();
    set.add(wake);
    this.listeners.set(tableId, set);
    return () => {
      set.delete(wake);
      if (!set.size) this.listeners.delete(tableId);
    };
  }

  notify(tableId: string): void {
    for (const wake of this.listeners.get(tableId) ?? []) wake();
  }
}
