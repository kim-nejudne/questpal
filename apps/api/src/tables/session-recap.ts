// Session end (spec §4.7 step 1, §7.8; F69): one Haiku call writes the kid's "Last time on…" recap,
// the parent's session log (the Binder template) and memory facts. The kid recap reaches the table
// only after the output check; the log and facts are DM-side and never go to players.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { loadPrompt, RecapOutput } from '@questpal/prompts';
import type { GameState, MemoryKind } from '@questpal/rules';
import { MODELS } from '@questpal/shared';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { events, memoryFacts, playthroughs, sessionRecaps, tables, turns } from '../db/schema.js';
import { actionsText, campaignBlock, escapeTags, FOLD_ROUNDS, RAW_ROUNDS, stateSnapshot, type PlayerAction } from '../dm/context.js'; // prettier-ignore
import { FlagsService } from '../flags/flags.service.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { LlmService } from '../llm/llm.service.js';
import { EmbeddingService } from '../memory/embedding.service.js';
import { PlayRepository } from '../play/play.repository.js';

export type Recap = z.infer<typeof RecapOutput>;

/** The kid recap, the Binder log and a handful of facts fit well under this (Haiku, cents). */
export const RECAP_MAX_TOKENS = 1500;
/** Facts that stay in every memory block (§7.8 "pinned"). */
export const PINNED: readonly MemoryKind[] = ['promise', 'unfinished'];

/**
 * The recap call's user message: the campaign (names and ids for the log and facts), the story so
 * far, this session's last rounds and the final state. Player text and anything derived from it is
 * escaped, as in a DM turn.
 */
export function recapRequest(input: {
  state: GameState;
  sessionNo: number;
  date: Date;
  summary: string | null;
  rounds: { actions: PlayerAction[]; narration: string }[];
}): string {
  return [
    `Session ${input.sessionNo}, ${input.date.toISOString().slice(0, 10)}. Age group: ${input.state.ageGroup}.`,
    campaignBlock(input.state),
    `<summary>${input.summary ? escapeTags(input.summary) : 'No summary yet.'}</summary>`,
    ...input.rounds
      .slice(-(RAW_ROUNDS + FOLD_ROUNDS))
      .map((r) => `<round>\n${actionsText(r.actions)}\n<narration>${escapeTags(r.narration)}</narration>\n</round>`), // prettier-ignore
    `<state>${stateSnapshot(input.state)}</state>`,
  ].join('\n');
}

/** The recap from the model's JSON reply (fenced or not); null if it is not a valid one. */
export function parseRecap(text: string): Recap | null {
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    const parsed = RecapOutput.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

@Injectable()
export class SessionRecaps {
  private readonly logger = new Logger(SessionRecaps.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(OutputGuard) private readonly output: OutputGuard,
    @Inject(PlayRepository) private readonly play: PlayRepository,
    @Inject(FlagsService) private readonly flags: FlagsService,
    @Inject(EmbeddingService) private readonly embeddings: EmbeddingService,
  ) {}

  /** §7.8: embedded at write time, in one call; null vectors when Voyage is unreachable. */
  private async embed(texts: string[]): Promise<(number[] | null)[]> {
    return (await this.embeddings.embed(texts, 'document')) ?? texts.map(() => null);
  }

  /**
   * Writes an ended session's recap, once. The caller is whoever ended the table (`endIn` ends it
   * once). A session with no turns writes nothing and calls nothing. Never throws: a failed recap
   * only means no "Last time on…" next time.
   */
  async write(tableId: string): Promise<void> {
    try {
      await this.recap(tableId);
    } catch (e) {
      this.logger.warn(`Recap of table ${tableId} failed: ${(e as Error).name}`);
    }
  }

  /** The kid recap of the playthrough's last session before `sessionNo` (§4.7 step 2): no LLM call. */
  async lastTime(playthroughId: string, sessionNo: number): Promise<string | null> {
    const [r] = await this.db
      .select({ kidRecap: sessionRecaps.kidRecap })
      .from(sessionRecaps)
      .where(
        and(eq(sessionRecaps.playthroughId, playthroughId), lt(sessionRecaps.sessionNo, sessionNo)),
      ) // prettier-ignore
      .orderBy(desc(sessionRecaps.sessionNo))
      .limit(1);
    return r?.kidRecap ?? null;
  }

  private async recap(tableId: string): Promise<void> {
    const [t] = await this.db
      .select({
        playthroughId: tables.playthroughId,
        sessionNo: tables.sessionNo,
        summary: playthroughs.rollingSummary,
      }) // prettier-ignore
      .from(tables)
      .innerJoin(playthroughs, eq(playthroughs.id, tables.playthroughId))
      .where(eq(tables.id, tableId));
    if (!t) return;
    const session = { playthroughId: t.playthroughId, sessionNo: t.sessionNo };
    const [done] = await this.db
      .select({ id: sessionRecaps.id })
      .from(sessionRecaps)
      .where(
        and(
          eq(sessionRecaps.playthroughId, t.playthroughId),
          eq(sessionRecaps.sessionNo, t.sessionNo),
        ),
      ) // prettier-ignore
      .limit(1);
    if (done) return;

    // The DM's own `remember` notes of this session (§7.8 "plus remember during play"), stored
    // with the recap or, when there is none, alone. Only the call that ended the table runs this.
    const remembered = await this.db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.tableId, tableId), eq(events.type, 'remembered')))
      .orderBy(asc(events.seq));
    const notes = remembered.map((r) => fact(session, r.payload as Fact));
    const keepNotes = async () => {
      if (!notes.length) return;
      const vectors = await this.embed(notes.map((n) => n.text));
      await this.db.insert(memoryFacts).values(notes.map((n, i) => ({ ...n, embedding: vectors[i] }))); // prettier-ignore
    };

    const rounds = await this.db
      .select({ actions: turns.actions, narration: turns.narration })
      .from(turns)
      .where(eq(turns.tableId, tableId))
      .orderBy(asc(turns.roundNo), asc(turns.createdAt));
    if (!rounds.length) return keepNotes(); // nothing happened: nothing to recap
    // The family kill switch stops every family call, not only turns (LlmService checks caps, DECISIONS 40).
    if (!(await this.flags.isEnabled('family_enabled'))) return keepNotes();

    const { state } = await this.play.load(t.playthroughId);
    const prompt = loadPrompt('recap');
    const res = await this.llm.call({
      category: 'family',
      purpose: 'recap',
      model: MODELS.haiku,
      system: [{ text: prompt.text }],
      messages: [
        {
          role: 'user',
          content: recapRequest({
            state,
            sessionNo: t.sessionNo,
            date: this.now(),
            summary: t.summary,
            rounds: rounds.map((r) => ({ actions: r.actions as PlayerAction[], narration: r.narration ?? '' })), // prettier-ignore
          }),
        },
      ],
      promptHash: prompt.hash,
      maxTokens: RECAP_MAX_TOKENS,
    });
    const recap = res.ok ? parseRecap(res.text) : null;
    if (!recap) {
      this.logger.warn(`Recap of table ${tableId}: ${res.ok ? 'unparsed' : res.reason}`);
      return keepNotes();
    }

    // Only checked text reaches kids: a failed or unrun check keeps the log and facts, not the recap.
    const check = await this.output.check(state, recap.kidRecap.trim(), [], {
      category: 'family',
      playthroughId: t.playthroughId,
    });
    // The model's ids are kept only where they name something in this game (as `remember` checks).
    const c = state.campaign;
    const known = new Set([state.heroes, c.locations, c.npcs, c.items, c.clues, c.monsters].flatMap((l) => l.map((x) => x.id))); // prettier-ignore
    const facts = recap.facts.map((f) => fact(session, { ...f, entityIds: f.entityIds.filter((id) => known.has(id)) })); // prettier-ignore
    const parentLog = recap.parentLog.trim();
    const all = [...notes, ...facts];
    const [logVector, ...vectors] = await this.embed([parentLog, ...all.map((f) => f.text)]);
    // The recap row and every fact together: none without the others, and never twice.
    await this.db.transaction(async (tx) => {
      const [stored] = await tx
        .insert(sessionRecaps)
        .values({
          ...session,
          kidRecap: check.pass ? recap.kidRecap.trim() : null,
          parentLog,
          embedding: logVector,
        }) // prettier-ignore
        .onConflictDoNothing()
        .returning({ id: sessionRecaps.id });
      if (stored && all.length)
        await tx.insert(memoryFacts).values(all.map((f, i) => ({ ...f, embedding: vectors[i] })));
    });
  }
}

type Fact = { kind: MemoryKind; text: string; entityIds: string[] };
const fact = (s: { playthroughId: string; sessionNo: number }, f: Fact) => ({
  ...s,
  kind: f.kind,
  text: f.text,
  entityIds: f.entityIds,
  pinned: PINNED.includes(f.kind),
});
