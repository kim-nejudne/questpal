// One DM turn (spec §7.4): pre-checks → up to 4 calls in a tool loop, every state tool call run
// through the rules engine → `end_turn` → the transcript row and the stream. The model's text never
// sets state; players receive only projected events and state (DECISIONS 43).
import type Anthropic from '@anthropic-ai/sdk';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { loadPrompt } from '@questpal/prompts';
import {
  REJECTIONS,
  type Command,
  type GameEvent,
  type GameState,
  type Rng,
} from '@questpal/rules';
import {
  MODELS,
  projectEvent,
  projectGame,
  type TraceToolCall,
  type TurnChoice,
  type TurnStreamEvent,
} from '@questpal/shared';
import { randomUUID } from 'node:crypto';
import {
  buildTurnContext,
  type PlayerAction,
  type PlayMode,
  type Strictness,
} from '../dm/context.js';
import { DM_TOOL_INPUTS, DM_TOOLS, parseToolCall, type EndTurnInput } from '../dm/tools.js';
import { FlagsService } from '../flags/flags.service.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { CLOSING_SCENE, RETRACT_CHOICES, RETRACT_TEXT } from '../guardrails/redirects.js';
import { LlmService, type LlmTrace, type ToolCall } from '../llm/llm.service.js';
import { PlayRepository } from '../play/play.repository.js';
import type { CapName } from '../spend/spend.service.js';
import { foldRequest, parseSummary, roundsToFold } from './summary.js';

export const RNG = Symbol('RNG');
export const MAX_CALLS = 4;

// SPEC-QUESTION: Opus and Sonnet 5.5 refuse a forced tool_choice (F16), so the last call offers
// only end_turn and refuses any other tool (DECISIONS 43).
const END_TURN_TOOL = DM_TOOLS.find((t) => t.name === 'end_turn')!;
const LAST_CALL_NOTE =
  'This is the last call of the turn: write the narration, then call end_turn.';

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|‍|️|⃣/gu;
/** Narration and choices are plain text: icons come from the UI's own set (§7.5 ChoiceIcon). */
export const stripEmoji = (text: string) => text.replace(EMOJI, '').replace(/ {2,}/g, ' ');

// Tool arguments the 🔧 panel may show, by value: only from a call that passed Zod (so enums are
// enums and numbers are numbers), hero ids only of this party, and ids of places and things only
// once the engine accepted the call, so a rejected guess never names an undiscovered place. Free
// text (`reason`, `source`, memory notes), `end_turn`'s choices and its check never go.
const VALUE_ARGS = new Set(['stat', 'difficulty', 'advantage', 'delta', 'amount', 'outcome', 'lever', 'type', 'kind']); // prettier-ignore
const HERO_ARGS = new Set(['heroId', 'heroIds', 'targetHeroId']);
const ACCEPTED_ARGS = new Set(['targetId', 'targetIds', 'monsterId', 'itemId', 'moveId', 'encounterId', 'locationId', 'chapterId', 'id']); // prettier-ignore
function publicArgs(
  input: unknown,
  outcome: ToolOutcome,
  party: Set<string>,
): Record<string, unknown> {
  const valid = outcome.ok || outcome.code in REJECTIONS;
  if (!valid || typeof input !== 'object' || input === null) return {};
  return Object.fromEntries(
    Object.entries(input).filter(
      ([k, v]) =>
        VALUE_ARGS.has(k) ||
        (HERO_ARGS.has(k) && [v].flat().every((id) => party.has(id as string))) ||
        (outcome.ok && ACCEPTED_ARGS.has(k)),
    ),
  );
}

/** A tool name the model made up is model text: players see `unknown_tool` instead. */
const toolName = (name: string) => (Object.hasOwn(DM_TOOL_INPUTS, name) ? name : 'unknown_tool');

export type TurnOptions = (
  | { mode: Extract<PlayMode, 'demo'>; /** The guest session's id, for the per-session cap. */ sessionId: string } // prettier-ignore
  | { mode: Extract<PlayMode, 'family'>; sessionId?: undefined }
) & {
  strictness?: Strictness;
  tableId?: string;
  /**
   * The demo's last turn (20 turns or the $0.30 cap, §4.2 step 5): one call, only `end_turn`, a
   * closing scene and no choices.
   */
  closing?: boolean;
  /** Fake mode: the scenario to replay; defaults to `dm`. */
  scenario?: string;
  /** The input classifier's verdict on this turn's free text (`turns.safety_verdict`); none for taps. */
  safetyVerdict?: 'ok';
  /**
   * The stream. Demo: everything, narration live, then `retract` if the output check fails. Family: only
   * `tool_event` and `state`; narration, choices and `done` wait for the output check (F61), and
   * the cost trace is never sent to a family stream.
   */
  emit?: (event: TurnStreamEvent) => void;
};

export type TurnResult =
  | {
      ok: true;
      turnId: string;
      narration: string;
      choices: TurnChoice[];
      next: EndTurnInput['next'];
      calls: number;
      /** The adventure is over: the last chapter, or a closing turn. */
      ended: boolean;
    }
  | { ok: false; reason: 'paused' | 'finished' | 'not_configured' | 'error' }
  | { ok: false; reason: 'capped'; cap: CapName };

type ToolOutcome = { ok: true; events: GameEvent[] } | { ok: false; code: string; message: string };

/** The hero whose fight turn it is, if any. */
const heroOnTurn = (s: GameState): string | null => {
  const id = s.combat?.order[s.combat.turn];
  return id && s.heroes.some((h) => h.id === id) ? id : null;
};

@Injectable()
export class TurnService {
  private readonly logger = new Logger(TurnService.name);

  constructor(
    @Inject(FlagsService) private readonly flags: FlagsService,
    @Inject(LlmService) private readonly llm: LlmService,
    @Inject(PlayRepository) private readonly play: PlayRepository,
    @Inject(RNG) private readonly rng: Rng,
    @Inject(OutputGuard) private readonly output: OutputGuard,
  ) {}

  /**
   * Plays one DM turn for this round's actions (none for the opening scene). Callers resolve the
   * playthrough from the session or seat, and run one turn per playthrough at a time.
   */
  async run(
    playthroughId: string,
    actions: PlayerAction[],
    opts: TurnOptions,
  ): Promise<TurnResult> {
    const emit = opts.emit ?? (() => {});
    const demo = opts.mode === 'demo';
    // LlmService checks caps, not flags: the turn loop checks its kill switch first (DECISIONS 40).
    if (!(await this.flags.isEnabled(opts.mode === 'demo' ? 'demo_enabled' : 'family_enabled')))
      return { ok: false, reason: 'paused' };
    let { state } = await this.play.load(playthroughId);
    if (state.finished) return { ok: false, reason: 'finished' };

    const history = await this.play.history(playthroughId);
    const ctx = buildTurnContext({
      state,
      mode: opts.mode,
      strictness: opts.strictness ?? 'standard',
      summary: history.summary,
      rounds: history.rounds,
      actions,
      deviceEvents: await this.play.deviceEvents(playthroughId),
      closing: opts.closing,
    });
    const turnId = randomUUID();
    const fakeVars = Object.fromEntries(state.heroes.map((h, i) => [`hero${i}`, h.id]));
    const startedOn = heroOnTurn(state);
    const messages = [...ctx.messages];

    /** Engine step for one command: apply, stream what players may see, or the rejection. */
    const run = async (tool: string, command: Command): Promise<ToolOutcome> => {
      const r = await this.play.apply(playthroughId, command, this.rng, { tableId: opts.tableId });
      if ('rejected' in r) {
        emit({ type: 'tool_event', tool, rejected: r.rejected, reason: r.reason });
        return { ok: false, code: r.rejected, message: r.reason };
      }
      state = r.state;
      for (const e of r.events) {
        const event = projectEvent(e, 'public');
        if (event) emit({ type: 'tool_event', tool, event });
      }
      return { ok: true, events: r.events };
    };

    let narration = '';
    let endTurn: EndTurnInput | undefined;
    let calls = 0;
    const maxCalls = opts.closing ? 1 : MAX_CALLS;
    for (let n = 1; n <= maxCalls; n++) {
      const last = n === maxCalls;
      const res = await this.llm.call({
        category: opts.mode,
        purpose: 'dm',
        model: opts.mode === 'demo' ? MODELS.sonnet : MODELS.opus,
        system: ctx.system,
        messages,
        cacheThrough: ctx.cacheThrough,
        tools: last ? [END_TURN_TOOL] : ctx.tools,
        promptHash: ctx.promptHash,
        sessionId: opts.sessionId,
        turnId,
        scenario: opts.scenario ?? 'dm',
        fakeVars,
        onText: (chunk) => {
          const text = stripEmoji(chunk);
          if (text && demo) emit({ type: 'narration', text });
        },
      });
      if (!res.ok) {
        // Refused or failed before anything was applied: the turn never happened.
        if (n === 1) return res.reason === 'capped' ? { ok: false, reason: 'capped', cap: res.cap } : { ok: false, reason: res.reason }; // prettier-ignore
        break; // later: end with what the players already saw
      }
      calls = n;
      if (n === 1) await run('begin_round', { type: 'begin_round' });
      if (narration && res.text && !/\s$/.test(narration) && !/^\s/.test(res.text)) {
        narration += ' '; // one call's text ends, the next one's starts
        if (demo) emit({ type: 'narration', text: ' ' });
      }
      narration += res.text;
      const party = new Set(state.heroes.map((h) => h.id));

      const results: Anthropic.ToolResultBlockParam[] = [];
      const trace: TraceToolCall[] = [];
      const llmTrace: Required<Pick<LlmTrace, 'toolCalls' | 'rejections'>> = {
        toolCalls: [],
        rejections: [],
      };
      for (const call of res.toolCalls) {
        const outcome = await this.tool(call, last, run, (e) => (endTurn ??= e));
        const tool = toolName(call.name);
        if (!outcome.ok && !(outcome.code in REJECTIONS))
          emit({
            type: 'tool_event',
            tool,
            rejected: outcome.code,
            reason: 'The rules engine said no.',
          });
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          ...(outcome.ok
            ? { content: call.name === 'end_turn' ? 'Turn ended.' : JSON.stringify(outcome.events) }
            : { content: `${outcome.code}: ${outcome.message}`, is_error: true }),
        });
        llmTrace.toolCalls.push({
          ...call,
          result: outcome.ok ? outcome.events : { rejected: outcome.code },
        });
        if (!outcome.ok) llmTrace.rejections.push({ tool, code: outcome.code });
        trace.push({
          name: tool,
          args: publicArgs(call.input, outcome, party),
          ok: outcome.ok,
          ...(!outcome.ok && { code: outcome.code }),
        });
      }
      await this.llm.annotate(res.id, llmTrace);
      // The sheet follows each call's tools; the call's cost trace comes after (§7.13's order).
      emit({ type: 'state', state: projectGame(state) });
      if (demo)
        emit({
          type: 'trace',
          llmCallId: res.id,
          model: res.model,
          inputTokens: res.usage.input_tokens,
          cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
          outputTokens: res.usage.output_tokens,
          costUsd: res.costUsd,
          promptHash: ctx.promptHash,
          tools: trace,
        });
      if (endTurn || !results.length) break; // ended, or narration with no tools to answer
      if (n === maxCalls - 1) {
        const final = results.at(-1)!;
        final.content = [
          { type: 'text', text: final.content as string },
          { type: 'text', text: LAST_CALL_NOTE },
        ];
      }
      messages.push(
        { role: 'assistant', content: res.content },
        { role: 'user', content: results },
      );
    }

    // A turn that never reached a valid end_turn still ends, with no choices.
    endTurn ??= { choices: [], next: { mode: state.combat ? 'combat' : 'party', heroIds: [] } };
    let choices = (opts.closing ? [] : endTurn.choices).flatMap((c) => {
      const text = stripEmoji(c.text).trim();
      return text ? [{ text, icon: c.icon }] : [];
    });
    let text = stripEmoji(narration).trim();
    // §7.10 layer 5: a demo reply that fails its check (or can't be checked) is retracted, and only
    // our redirect is stored, so the failed words never reach the transcript, the summary or speech.
    // The engine's changes stand: they were legal, and the chips already showed them. The reply's
    // roll request goes with it, as its words did (DECISIONS 56). Family checks come in F61.
    const scope = { category: 'demo' as const, sessionId: opts.sessionId, turnId };
    const retracted = demo && !(await this.output.check(state, text, choices, scope)).pass;
    if (retracted) {
      text = opts.closing ? CLOSING_SCENE : RETRACT_TEXT;
      choices = opts.closing ? [] : RETRACT_CHOICES;
      emit({ type: 'retract', message: text });
    }
    // A closing scene asks for no roll: nobody could make it once the adventure has ended.
    if (endTurn.check && !opts.closing && !retracted)
      await run('end_turn', { type: 'request_check', ...endTurn.check });
    // A hero's fight turn spent on anything but an attack ends here, unless the DM hands it back
    // to them (to roll, say). Attacks end the turn in the engine (DECISIONS 33).
    if (startedOn && heroOnTurn(state) === startedOn && !endTurn.next.heroIds.includes(startedOn))
      await run('next_turn', { type: 'next_turn' });

    // shortcut: the engine's events are already committed, so a failed insert loses this round's
    // transcript (the next context skips it); move it into one transaction if that is ever seen.
    await this.play.insertTurn({
      id: turnId,
      tableId: opts.tableId ?? null,
      playthroughId,
      roundNo: state.round,
      mode: endTurn.next.mode,
      actions,
      narration: text,
      choices,
      safetyVerdict: opts.safetyVerdict ?? null,
      promptHash: ctx.promptHash,
    });
    emit({ type: 'state', state: projectGame(state) });
    const ended = opts.closing || state.finished;
    if (demo) emit({ type: 'done', turnId, choices, next: endTurn.next, ...(ended && { ended: true as const }) }); // prettier-ignore
    // The turn is stored and sent: a failed fold only leaves the rounds raw until the next turn.
    await this.fold(playthroughId, opts, turnId).catch((e: unknown) =>
      this.logger.warn(`Rolling summary after turn ${turnId} failed: ${(e as Error).name}`),
    );
    return { ok: true, turnId, narration: text, choices, next: endTurn.next, calls, ended };
  }

  /**
   * §7.4 step 6: once more than 8 raw rounds would remain, folds the oldest 4 into the rolling
   * summary with one Haiku call. A capped, failed or unparseable fold changes nothing.
   */
  private async fold(playthroughId: string, opts: TurnOptions, turnId: string): Promise<void> {
    // Folds the stored narration: a retracted demo reply is stored as our redirect (DECISIONS 56);
    // F61 must keep failed family replies out of `turns.narration` too (DECISIONS 44).
    const { summary, folded, rounds } = await this.play.history(playthroughId);
    const fold = roundsToFold(rounds);
    if (!fold.length) return;
    const prompt = loadPrompt('summary');
    const res = await this.llm.call({
      category: opts.mode,
      purpose: 'summary',
      model: MODELS.haiku,
      system: [{ text: prompt.text }],
      messages: [{ role: 'user', content: foldRequest(summary, fold) }],
      promptHash: prompt.hash,
      sessionId: opts.sessionId,
      turnId,
    });
    const next = res.ok ? parseSummary(res.text) : null;
    if (next) await this.play.saveSummary(playthroughId, next, folded, fold.length);
  }

  /** Zod → legality → apply (§7.4). end_turn is validated, kept, and never applied. */
  private async tool(
    call: ToolCall,
    last: boolean,
    run: (tool: string, command: Command) => Promise<ToolOutcome>,
    end: (e: EndTurnInput) => void,
  ): Promise<ToolOutcome> {
    if (last && call.name !== 'end_turn')
      return { ok: false, code: 'last_call', message: LAST_CALL_NOTE };
    const parsed = parseToolCall(call.name, call.input);
    if (!parsed.ok) return parsed;
    if ('endTurn' in parsed) {
      end(parsed.endTurn);
      return { ok: true, events: [] };
    }
    return run(call.name, parsed.command);
  }
}
