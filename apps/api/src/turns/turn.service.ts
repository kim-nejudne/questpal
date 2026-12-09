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
  type ModelId,
  projectGame,
  type TraceToolCall,
  type TurnChoice,
  type TurnStreamEvent,
} from '@questpal/shared';
import { randomUUID } from 'node:crypto';
import {
  buildTurnContext,
  escapeTags,
  type PlayerAction,
  type PlayMode,
  type Strictness,
} from '../dm/context.js';
import { DM_TOOLS, parseToolCall, type EndTurnInput } from '../dm/tools.js';
import type { SpendCategory } from '../db/schema.js';
import { FlagsService } from '../flags/flags.service.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { CLOSING_SCENE, FAMILY_FALLBACK, openingFallback, RETRACT_CHOICES, RETRACT_TEXT } from '../guardrails/redirects.js'; // prettier-ignore
import { LlmService, type LlmTrace, type ToolCall } from '../llm/llm.service.js';
import { memoryQuery, MemoryService } from '../memory/memory.service.js';
import { PlayRepository } from '../play/play.repository.js';
import type { CapName } from '../spend/spend.service.js';
import { foldRequest, parseSummary, roundsToFold } from './summary.js';
import { toolName, traceTool, type ToolOutcome } from './trace-tool.js';

export const RNG = Symbol('RNG');
export const MAX_CALLS = 4;

// SPEC-QUESTION: Opus and Sonnet 5.5 refuse a forced tool_choice (F16), so the last call offers
// only end_turn and refuses any other tool (DECISIONS 43).
const END_TURN_TOOL = DM_TOOLS.find((t) => t.name === 'end_turn')!;
const LAST_CALL_NOTE =
  'This is the last call of the turn: write the narration, then call end_turn.';
// B23: a DM that ends the turn having written nothing is asked once for the scene, offered only
// end_turn so its changes are not made twice.
const NARRATE_NOTE =
  '<engine_events> lists the changes your tools already made this turn. The players have seen none of it yet. Write the scene for this turn now, telling what happened, then call end_turn.'; // prettier-ignore
const REGENERATE_NOTE =
  'That reply did not pass the kid-safety check, so nobody saw it. Write the whole reply again for the same events: gentle, simple and right for the age group. Then call end_turn.'; // prettier-ignore

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|‍|️|⃣/gu;
/** Narration and choices are plain text: icons come from the UI's own set (§7.5 ChoiceIcon). */
export const stripEmoji = (text: string) => text.replace(EMOJI, '').replace(/ {2,}/g, ' ');

export type TurnOptions = (
  | { mode: Extract<PlayMode, 'demo'>; /** The guest session's id, for the per-session cap. */ sessionId: string } // prettier-ignore
  | { mode: Extract<PlayMode, 'family'>; sessionId?: undefined }
  /**
   * An eval run (F40): a demo (or, for §8's spotlight hints, a family) turn, every call in the
   * testing category on this model; `without` leaves out the session block or the cache
   * breakpoints for §8's before runs (F79b). Only `evals/` sets `eval`; never build it from a request.
   */
  | {
      mode: PlayMode;
      sessionId?: undefined;
      eval: { model: ModelId; without?: 'session-block' | 'cache' };
    }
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
  /**
   * The input classifier's verdict on this turn's free text (`turns.safety_verdict`); none for taps.
   * `off-topic`: a family turn with words the DM answers "yes, and" (F67).
   */
  safetyVerdict?: 'ok' | 'off-topic';
  /** Family: the names of heroes whose words wander off the story (F67), for the DM's "yes, and" hint. */
  offTopic?: string[];
  /** Family: the names of heroes who have acted least this session (F62), for the DM's hint. */
  spotlight?: string[];
  /** Family: the session's time limit is near, or (`last`) passed (§7.12, F68). */
  wrapUp?: boolean | 'last';
  /**
   * The stream. Demo: everything, narration live, then `retract` if the output check fails. Family: only
   * `tool_event` and `state`; the checked reply goes to the table's log (`dm_reply`, F61), and the
   * cost trace is never sent to a family stream.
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
    @Inject(MemoryService) private readonly memory: MemoryService,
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
    const category: SpendCategory = 'eval' in opts ? 'testing' : opts.mode;
    // LlmService checks caps, not flags: the turn loop checks its kill switch first (DECISIONS 40).
    if (!(await this.flags.isEnabled(opts.mode === 'demo' ? 'demo_enabled' : 'family_enabled')))
      return { ok: false, reason: 'paused' };
    let { state } = await this.play.load(playthroughId);
    if (state.finished) return { ok: false, reason: 'finished' };

    const history = await this.play.history(playthroughId);
    // §7.8: the memory block, automatic (no LLM call); its fact ids go on every DM call's log row.
    const memory = await this.memory.forTurn(
      playthroughId,
      memoryQuery(state, actions, history.rounds.at(-1)?.narration),
    );
    const ctx = buildTurnContext({
      state,
      mode: opts.mode,
      strictness: opts.strictness ?? 'standard',
      memory: memory.lines,
      summary: history.summary,
      rounds: history.rounds,
      actions,
      deviceEvents: await this.play.deviceEvents(playthroughId),
      spotlight: opts.spotlight,
      offTopic: opts.offTopic,
      wrapUp: opts.wrapUp,
      closing: opts.closing,
      without: 'eval' in opts ? opts.eval.without : undefined,
    });
    const turnId = randomUUID();
    const fakeVars = Object.fromEntries(state.heroes.map((h, i) => [`hero${i}`, h.id]));
    const startedOn = heroOnTurn(state);
    let messages = [...ctx.messages];
    /** B29: what this turn's tools changed, for the scene's new thread. */
    const applied: GameEvent[] = [];

    /** Engine step for one command: apply, stream what players may see, or the rejection. */
    const gentle = opts.strictness === 'extra-gentle';
    const run = async (tool: string, cmd: Command): Promise<ToolOutcome> => {
      // Extra gentle (§10.1): code lowers the check's target; the DM's schema can't set it.
      const command = cmd.type === 'request_check' && gentle ? { ...cmd, gentle } : cmd;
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

    const dmCall = (msgs: Anthropic.MessageParam[], tools: typeof ctx.tools, fakeStep?: number) =>
      this.llm.call({
        category,
        purpose: 'dm',
        model: 'eval' in opts ? opts.eval.model : demo ? MODELS.sonnet : MODELS.opus,
        system: ctx.system,
        messages: msgs,
        cacheThrough: ctx.cacheThrough,
        tools,
        fakeStep,
        promptHash: ctx.promptHash,
        sessionId: opts.sessionId,
        turnId,
        retrievedFactIds: memory.factIds,
        scenario: opts.scenario ?? 'dm',
        fakeVars,
        onText: (chunk) => {
          const text = stripEmoji(chunk);
          if (text && demo) emit({ type: 'narration', text });
        },
      });

    let narration = '';
    let endTurn: EndTurnInput | undefined;
    /** B23: the end_turn of a call with no words, kept while the DM is asked for the scene. */
    let silentEnd: EndTurnInput | undefined;
    let calls = 0;
    /** The newest call and the answers to its tools: a family regeneration continues from it. */
    let lastCall: { content: Anthropic.ContentBlock[]; results: Anthropic.ToolResultBlockParam[] } | null = null; // prettier-ignore
    const maxCalls = opts.closing ? 1 : MAX_CALLS;
    for (let n = 1; n <= maxCalls; n++) {
      const last = n === maxCalls || !!silentEnd;
      // The scene's thread is new, so the fake plays the scenario's next call (B29).
      const res = await dmCall(messages, last ? [END_TURN_TOOL] : ctx.tools, silentEnd && n - 1);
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
        if (outcome.ok) applied.push(...outcome.events);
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
        trace.push(traceTool(call, outcome, party));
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
      lastCall = { content: res.content, results };
      if (silentEnd) break; // the scene, with or without its own end_turn
      if (endTurn && !stripEmoji(narration).trim() && n < maxCalls) {
        silentEnd = endTurn;
        endTurn = undefined; // the scene's own end_turn, with choices that fit it, wins
        // B29: on the 5.5 models, words written after a tool result come back as an empty thinking
        // block, so the scene is asked for in a new thread where it is the reply's first text: the
        // turn's context, with this turn's changes as data in its last message.
        const now = ctx.messages.at(-1)!;
        messages = [
          ...ctx.messages.slice(0, -1),
          {
            role: 'user',
            content: [
              ...(typeof now.content === 'string' ? [{ type: 'text' as const, text: now.content }] : now.content), // prettier-ignore
              { type: 'text', text: `<engine_events>${escapeTags(JSON.stringify(applied))}</engine_events>\n${NARRATE_NOTE}` }, // prettier-ignore
            ],
          },
        ];
        continue;
      }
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
      lastCall = null; // already in the thread
    }

    // A turn that never reached a valid end_turn still ends, with no choices.
    endTurn ??= silentEnd ?? {
      choices: [],
      next: { mode: state.combat ? 'combat' : 'party', heroIds: [] },
    };
    const plain = (e: EndTurnInput) =>
      (opts.closing ? [] : e.choices).flatMap((c) => {
        const text = stripEmoji(c.text).trim();
        return text ? [{ text, icon: c.icon }] : [];
      });
    let choices = plain(endTurn);
    let text = stripEmoji(narration).trim();
    // §7.10 layer 5: a demo reply that fails its check (or can't be checked) is retracted, and only
    // our redirect is stored, so the failed words never reach the transcript, the summary or speech.
    // The engine's changes stand: they were legal, and the chips already showed them. The reply's
    // roll request goes with it, as its words did (DECISIONS 56).
    const scope = { category, sessionId: opts.sessionId, turnId };
    // An empty reply (B23) has nothing to check and fails: the players get our line instead.
    const verdict = text ? await this.output.check(state, text, choices, scope) : null;
    let retracted = !verdict?.pass;
    if (retracted && demo) {
      text = opts.closing
        ? CLOSING_SCENE
        : actions.length
          ? RETRACT_TEXT
          : openingFallback(state, 'demo');
      choices = opts.closing ? [] : RETRACT_CHOICES;
      emit({ type: 'retract', message: text });
    } else if (retracted) {
      // Family (§7.10, D15): nothing was shown yet. One regeneration for the same engine events,
      // checked again; otherwise our fallback line (each failed check is a flag, DECISIONS 81). A
      // check that could not run (capped, failed, unparsed) would not judge a rewrite either.
      const judged = !!verdict && !verdict.pass && verdict.category !== null;
      const again = judged && lastCall && (await this.regenerate(dmCall, messages, lastCall));
      if (again && again.text) {
        const nextChoices = again.endTurn ? plain(again.endTurn) : [];
        if ((await this.output.check(state, again.text, nextChoices, scope)).pass) {
          retracted = false;
          text = again.text;
          choices = nextChoices;
          endTurn = again.endTurn ?? { ...endTurn, choices: [], check: undefined };
        }
      }
      if (retracted) {
        text = opts.closing
          ? CLOSING_SCENE
          : actions.length
            ? FAMILY_FALLBACK
            : openingFallback(state, 'family');
        choices = opts.closing ? [] : RETRACT_CHOICES;
      }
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
    await this.play.insertTurn(
      {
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
        memory: memory.mode,
      },
      // The checked reply (or our line) as the table's log row: only now may devices show and speak it.
      opts.tableId ? { tableId: opts.tableId, text, choices } : undefined,
    );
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
    // Folds the stored narration: a retracted demo reply is stored as our redirect (DECISIONS 56), a
    // failed family reply as its regeneration or our fallback line (DECISIONS 81).
    const { summary, folded, rounds } = await this.play.history(playthroughId);
    const fold = roundsToFold(rounds);
    if (!fold.length) return;
    const prompt = loadPrompt('summary');
    const res = await this.llm.call({
      category: 'eval' in opts ? 'testing' : opts.mode,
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

  /**
   * The family's one regeneration (§7.10 layer 5): the DM gets its failed reply back with a note and
   * writes it again for the same events, offered only `end_turn`, so it changes no state. Null when
   * the call is refused or fails. SPEC-QUESTION: a call outside §7.4's 4 (DECISIONS 81).
   */
  private async regenerate(
    dmCall: (msgs: Anthropic.MessageParam[], tools: Anthropic.Tool[]) => ReturnType<LlmService['call']>, // prettier-ignore
    messages: Anthropic.MessageParam[],
    last: { content: Anthropic.ContentBlock[]; results: Anthropic.ToolResultBlockParam[] },
  ): Promise<{ text: string; endTurn: EndTurnInput | null } | null> {
    // The note rides in the last tool result (as LAST_CALL_NOTE does), so the turn's thread stays
    // assistant → tool results. A call that used no tools gets a plain user message instead.
    const results = last.results.map((r, i) =>
      i === last.results.length - 1
        ? { ...r, content: [{ type: 'text' as const, text: typeof r.content === 'string' ? r.content : 'Done.' }, { type: 'text' as const, text: REGENERATE_NOTE }] } // prettier-ignore
        : r,
    );
    const res = await dmCall(
      [
        ...messages,
        { role: 'assistant', content: last.content },
        { role: 'user', content: results.length ? results : REGENERATE_NOTE },
      ],
      [END_TURN_TOOL],
    );
    if (!res.ok) return null;
    // Only end_turn was offered; anything else is refused, as on a last call.
    await this.llm.annotate(res.id, {
      toolCalls: res.toolCalls.map((c) => ({ ...c, result: c.name === 'end_turn' ? [] : { rejected: 'last_call' } })), // prettier-ignore
      rejections: res.toolCalls.filter((c) => c.name !== 'end_turn').map((c) => ({ tool: toolName(c.name), code: 'last_call' })), // prettier-ignore
    });
    const call = res.toolCalls.find((c) => c.name === 'end_turn');
    const parsed = call && parseToolCall(call.name, call.input);
    return {
      text: stripEmoji(res.text).trim(),
      endTurn: parsed && parsed.ok && 'endTurn' in parsed ? parsed.endTurn : null,
    };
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
