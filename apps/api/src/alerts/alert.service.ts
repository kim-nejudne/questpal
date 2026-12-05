import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { eq } from 'drizzle-orm';
import { alertsSent, type FlagKey, type SpendCategory } from '../db/schema.js';

export const ALERT_CONFIG = Symbol('ALERT_CONFIG');
export interface AlertConfig {
  /** ntfy.sh topic; unset records alerts in memory (dev, tests). */
  ntfyTopic?: string;
}

export interface Alert {
  title: string;
  body: string;
}

export type SpendPeriod = 'lifetime' | 'monthly' | 'daily';
export const SPEND_THRESHOLDS = [50, 80, 100] as const;
// SPEC-QUESTION: DECISIONS 40, 98. An error spike is this many API errors (failed LLM calls and
// HTTP 5xx answers) inside the window.
export const ERROR_SPIKE = { count: 5, windowMs: 5 * 60_000, cooldownMs: 60 * 60_000 };

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * Phone alerts over ntfy (spec §7.11). Every public method takes typed ids, categories, codes and
 * amounts only, so no player text, name, IP, token or key can reach an alert.
 */
@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);
  /** Without a topic: every alert sent, newest last. */
  readonly sent: Alert[] = [];
  private errors: { at: number; label: string }[] = [];
  private lastSpikeAt = -Infinity;

  constructor(
    @Inject(ALERT_CONFIG) private readonly config: AlertConfig,
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {
    this.logger.log(`Alerts ${config.ntfyTopic ? 'go to ntfy' : 'are recorded in memory'}`);
  }

  /** Once per category, period (day, month or lifetime) and threshold, across restarts. */
  async spendThreshold(a: {
    category: SpendCategory;
    period: SpendPeriod;
    /** `2027-03-10`, `2027-03` or `all`. */
    periodKey: string;
    percent: (typeof SPEND_THRESHOLDS)[number];
    spentUsd: number;
    capUsd: number;
    /** A call was refused at this cap (the next worst case didn't fit), whatever the spend. */
    capReached?: boolean;
  }): Promise<void> {
    const key = `spend:${a.category}:${a.period}:${a.periodKey}:${a.percent}`;
    const [won] = await this.db
      .insert(alertsSent)
      .values({ key, sentAt: this.now() })
      .onConflictDoNothing()
      .returning({ key: alertsSent.key });
    if (!won) return;
    const when = a.period === 'lifetime' ? 'lifetime' : `${a.period} ${a.periodKey}`;
    const refused = a.capReached ? ', cap reached: calls refused' : '';
    this.send(
      {
        title: `QuestPal spend: ${a.category} ${a.period} ${a.percent}%`,
        body: `${a.category} ${when}: ${usd(a.spentUsd)} of ${usd(a.capUsd)} cap (${a.percent}% threshold${refused})`,
      },
      // Claimed before sending; a failed send frees the claim so the next check tries again.
      () => this.db.delete(alertsSent).where(eq(alertsSent.key, key)),
    );
  }

  /** `why`: set when the API flipped it itself (the outage switch), not Kim in /admin. */
  killSwitch(flag: FlagKey, enabled: boolean, why?: string): void {
    this.send({
      title: `QuestPal kill switch: ${flag} ${enabled ? 'on' : 'off'}`,
      body: `${flag} turned ${enabled ? 'on' : 'off'}${why ? `: ${why}` : ''}`,
    });
  }

  /**
   * A kid's words at a family table sounded like a real-world worry (§10.1): the table is paused.
   * Only the seat number: never the kid's words, name or hero (§7.11).
   */
  // SPEC-QUESTION: §10.1 says "parent ntfy alert" but parents have no topic of their own; it goes to
  // the one configured topic, the family's grown-up (DECISIONS 87).
  kidWorry(seatNo: number): void {
    this.send({
      title: 'QuestPal: a kid may need you',
      body: `Something said at Seat ${seatNo} of your family table sounded like a real-world worry. The table is paused until a grown-up resumes it.`,
    });
  }

  /**
   * A family's campaign generation finished in the background (§4.4). No title, theme or idea: the
   * title is model text and the idea is the family's words. Same one topic as `kidWorry` (DECISIONS 92).
   */
  generationDone(ready: boolean): void {
    this.send(
      ready
        ? {
            title: 'QuestPal: your new campaign is ready',
            body: 'It is waiting in your family library as a draft for a grown-up to look over.',
          }
        : {
            title: 'QuestPal: your new campaign didn’t finish',
            body: 'Nothing was added to your library. You can try again from Make a campaign.',
          },
    );
  }

  /** Counts a failed LLM call toward an error spike. */
  llmError(category: SpendCategory, code: string): void {
    this.apiErrorAt(`${category} ${code}`);
  }

  /** Counts an HTTP 5xx answer toward an error spike: the status only, never the path. */
  httpError(status: number): void {
    this.apiErrorAt(`http ${status}`);
  }

  /** At ERROR_SPIKE.count errors inside the window, alerts (then not for an hour). */
  private apiErrorAt(label: string): void {
    const at = this.now().getTime();
    this.errors = this.errors.filter((e) => e.at > at - ERROR_SPIKE.windowMs);
    this.errors.push({ at, label });
    if (this.errors.length < ERROR_SPIKE.count || at - this.lastSpikeAt < ERROR_SPIKE.cooldownMs)
      return;
    this.lastSpikeAt = at;
    const counts = new Map<string, number>();
    for (const e of this.errors) counts.set(e.label, (counts.get(e.label) ?? 0) + 1);
    this.send({
      title: 'QuestPal error spike',
      body: `${this.errors.length} API errors in ${ERROR_SPIKE.windowMs / 60_000} minutes: ${[
        ...counts,
      ]
        .map(([label, n]) => `${label} x${n}`)
        .join(', ')}`,
    });
  }

  /** Fire and forget: a slow or failing ntfy never delays or breaks the request that raised it. */
  private send(alert: Alert, onFailure?: () => Promise<unknown>): void {
    const topic = this.config.ntfyTopic;
    if (!topic) {
      if (this.sent.length >= 1000) this.sent.shift(); // bounded: dev servers run for days
      this.sent.push(alert);
      return;
    }
    fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: { Title: alert.title },
      body: alert.body,
      signal: AbortSignal.timeout(10_000),
    }).then(
      (res) => (res.ok ? undefined : this.failed(`status ${res.status}`, alert, onFailure)),
      // The error's name only; never the topic, which is the alert channel's secret.
      (err: unknown) => this.failed(err instanceof Error ? err.name : 'unknown', alert, onFailure),
    );
  }

  private async failed(
    why: string,
    alert: Alert,
    onFailure?: () => Promise<unknown>,
  ): Promise<void> {
    this.logger.warn(`ntfy failed (${why}) for "${alert.title}"`);
    await onFailure?.().catch(() => {});
  }
}
