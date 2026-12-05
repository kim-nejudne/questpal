import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../clock.js';
import { FlagsService } from '../flags/flags.service.js';

/** Spec §9.5 (N9): this long of failed demo calls, with no success between, pauses the demo. */
export const OUTAGE_MS = 10 * 60_000;
export const OUTAGE_REASON = 'every demo LLM call failed for 10 minutes';

/**
 * The outage switch (spec §9.5): LlmService reports each demo call's outcome (after its 2 retries).
 * Once failures span OUTAGE_MS with no success, `demo_enabled` goes off, so every demo screen moves to
 * `/demo/paused`, and FlagsService sends one kill-switch alert. Kim turns it back on in /admin.
 * shortcut: in memory on one instance; a restart starts the 10 minutes again. Fine for one droplet.
 */
@Injectable()
export class OutageService {
  private readonly logger = new Logger(OutageService.name);
  private failingSince: number | null = null;
  private lastFailure = -Infinity;

  constructor(
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(FlagsService) private readonly flags: FlagsService,
  ) {}

  async record(ok: boolean): Promise<void> {
    if (ok) {
      this.failingSince = null;
      return;
    }
    const at = this.now().getTime();
    // A failure long after the last one (a quiet night) starts a new run, not a 10-minute outage.
    if (this.failingSince === null || at - this.lastFailure >= OUTAGE_MS) this.failingSince = at;
    this.lastFailure = at;
    if (at - this.failingSince < OUTAGE_MS) return;
    this.failingSince = null;
    if (await this.flags.set('demo_enabled', false, OUTAGE_REASON))
      this.logger.warn('Demo paused: 10 minutes of failed demo LLM calls');
  }
}
