'use client';
// `/demo/play`'s session (spec §4.2): restore it from `GET /api/demo/session`, open the scene, play
// turns over `POST /api/turns` (SSE), and keep the sheet in step with each `state` event.
import type {
  DemoRollResult,
  DemoSessionView,
  DemoTurn,
  TurnChoice,
  TurnStreamEvent,
} from '@questpal/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { demoApi, isPaused, PAUSED_PATH } from '../../../lib/demo-api';
import { readAloud } from '../../../lib/speech';
import { sseFrames } from '../../../lib/sse';
import { chipFor, rollChip, sheetKeyOf, type SheetKey, type ToolEvent } from './chips';
import { ROLL_MIN_MS, type RollUi } from './roll-card';
import { replyText, type Part, type StoryChip, type StoryTurn } from './story';

export const END_PATH = '/demo/end';
/** How often a second tab (or a reload mid-turn) checks whether the turn has finished. */
const POLL_MS = 1500;

/**
 * loading: first fetch · opening/streaming: a turn of ours is streaming · waiting: a turn runs
 * elsewhere (reload, second tab) · ready: the visitor's move · error: snack break with Retry ·
 * ended: the closing scene is in, `/demo/end` is next.
 */
export type Phase = 'loading' | 'streaming' | 'waiting' | 'ready' | 'error' | 'ended';

const sayer = (v: DemoSessionView) => (heroId: string, text: string) =>
  `${v.state.heroes.find((h) => h.id === heroId)?.name ?? 'You'}: ${text}`;

function restored(v: DemoSessionView): StoryTurn[] {
  const said = sayer(v);
  return v.transcript.map((t) => ({
    said: t.actions.map((a) => said(a.heroId, a.text)).join(' ') || undefined,
    parts: [{ text: t.narration }],
  }));
}

/** Appends streamed text, or chips, to a turn's parts (a new part only when the kind changes). */
function append(parts: Part[], add: Part): Part[] {
  const last = parts.at(-1);
  if (last && 'text' in last && 'text' in add) return [...parts.slice(0, -1), { text: last.text + add.text }]; // prettier-ignore
  if (last && 'chips' in last && 'chips' in add) return [...parts.slice(0, -1), { chips: [...last.chips, ...add.chips] }]; // prettier-ignore
  return [...parts, add];
}

export function useDemoPlay() {
  const router = useRouter();
  const [view, setView] = useState<DemoSessionView | null>(null);
  const [turns, setTurns] = useState<StoryTurn[]>([]);
  const [live, setLive] = useState<StoryTurn | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [choices, setChoices] = useState<TurnChoice[]>([]);
  const [glow, setGlow] = useState<Record<SheetKey, number>>({ hp: 0, gold: 0, token: 0 });
  const [rollUi, setRollUi] = useState<RollUi | null>(null);
  // The error was a turn over the rate limit (§9.3): "slow down" instead of the snack break.
  const [slow, setSlow] = useState(false);
  const viewRef = useRef<DemoSessionView | null>(null);
  const lastBody = useRef<{ body: DemoTurn; said?: string } | null>(null);
  const opened = useRef(false);
  const poll = useRef<ReturnType<typeof setTimeout>>(undefined);
  // `load` opens the scene with `send`, which itself reloads on some answers.
  const sendRef = useRef<(body: DemoTurn) => Promise<void>>(async () => {});

  const leave = useCallback((path: string) => router.replace(path), [router]);

  const load = useCallback(async (): Promise<void> => {
    clearTimeout(poll.current);
    let r;
    try {
      r = await demoApi('session');
    } catch {
      return setPhase('error');
    }
    if (r.status === 404) return leave('/demo');
    if (isPaused(r)) return leave(PAUSED_PATH);
    if (r.status !== 200) return setPhase('error');
    const v = r.body as DemoSessionView;
    viewRef.current = v;
    setView(v);
    const story = restored(v);
    setTurns(story);
    setLive(null);
    // Stored replies are checked ones: Hear again may repeat the newest, but a restore never talks.
    const newest = story.at(-1);
    if (newest) readAloud().pass(replyText(newest), false);
    setChoices(v.transcript.at(-1)?.choices ?? []);
    if (v.ended) return leave(END_PATH);
    if (v.turnInFlight) {
      setPhase('waiting');
      poll.current = setTimeout(() => void load(), POLL_MS);
      return;
    }
    if (v.transcript.length === 0 && !opened.current) {
      opened.current = true;
      return void sendRef.current({});
    }
    setPhase('ready');
  }, [leave]);

  const send = useCallback(
    async (body: DemoTurn, said?: string): Promise<void> => {
      const v = viewRef.current;
      if (!v) return;
      lastBody.current = { body, said };
      setSlow(false);
      readAloud().begin(); // stops the last reply; this one speaks only once it is done
      setPhase('streaming');
      let turn: StoryTurn = { said, parts: [] };
      setLive(turn);
      let game = v.state;
      let pending: ToolEvent[] = [];
      const update = (t: StoryTurn) => {
        turn = t;
        setLive(t);
      };
      const flush = () => {
        const chips = pending.flatMap((e): StoryChip[] => {
          const c = chipFor(e, game, v.heroId);
          return c ? [{ ...c, tool: e.tool }] : [];
        });
        pending = [];
        if (!chips.length) return;
        update({ ...turn, parts: append(turn.parts, { chips }) });
        const keys = chips.map(sheetKeyOf).filter((k): k is SheetKey => k !== null);
        if (keys.length)
          setGlow((g) => {
            const next = { ...g };
            for (const k of new Set(keys)) next[k]++;
            return next;
          });
      };

      let res: Response;
      try {
        res = await fetch('/api/turns', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch {
        setLive(null);
        return setPhase('error');
      }
      if (res.status !== 200 || !res.body) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        setLive(null);
        if (res.status === 404) return leave('/demo');
        if (isPaused({ status: res.status, body: err })) return leave(PAUSED_PATH);
        if (err?.error === 'adventure_over') return leave(END_PATH);
        // Another tab's turn is running: wait for it like a reload would.
        if (err?.error === 'turn_in_flight') return load();
        setSlow(err?.error === 'slow_down');
        return setPhase('error');
      }

      let finished = false;
      const handle = (e: TurnStreamEvent) => {
        switch (e.type) {
          case 'narration':
            update({ ...turn, parts: append(turn.parts, { text: e.text }) });
            break;
          case 'tool_event':
            pending.push(e);
            break;
          case 'state': {
            game = e.state;
            const next = { ...viewRef.current!, state: e.state };
            viewRef.current = next;
            setView(next);
            flush(); // named from this state, so a place just found has its name
            break;
          }
          case 'retract':
            // The reply failed its output check (§7.10): its words leave at once, the engine's
            // chips stay, and only our redirect is shown and spoken.
            update({
              ...turn,
              parts: [{ text: e.message }, ...turn.parts.filter((p) => 'chips' in p)],
              rewrote: true,
            });
            readAloud().retract(e.message);
            break;
          case 'done': {
            flush();
            finished = true;
            const done = { ...turn, turnId: e.turnId };
            setTurns((ts) => [...ts, done]);
            setLive(null);
            setChoices(e.choices);
            setPhase(e.ended ? 'ended' : 'ready');
            // The server sends `done` only after the output check: a reply that reaches it passed
            // (a retracted one was spoken as its redirect, and this pass is ignored).
            readAloud().pass(replyText(done));
            break;
          }
          case 'redirect': {
            // Blocked before the DM (§7.10): our checked redirect stands in for the reply, and the
            // typed words leave the story, as the server never stored them.
            finished = true;
            const done: StoryTurn = { parts: [{ text: e.message }] };
            setTurns((ts) => [...ts, done]);
            setLive(null);
            setChoices(e.choices);
            setPhase(e.ended ? 'ended' : 'ready');
            readAloud().pass(e.message);
            break;
          }
          case 'error':
            finished = true;
            setLive(null); // the stored story never had this turn; Retry plays it again
            if (e.error === 'paused') return leave(PAUSED_PATH);
            setPhase('error');
            break;
          case 'trace':
            break; // the 🔧 panel reads stored turns from `GET /api/demo/trace` once `done` is in
        }
      };

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const frames = sseFrames(buffer + value);
          buffer = frames.rest;
          for (const data of frames.data) handle(JSON.parse(data) as TurnStreamEvent);
        }
      } catch {
        // The connection dropped; the turn finishes on the server (DECISIONS 46).
      }
      if (!finished) await load();
    },
    [leave, load],
  );

  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  // First visit, refresh, back or a second tab: restore from the server.
  useEffect(() => {
    void load();
    return () => clearTimeout(poll.current);
  }, [load]);

  const retry = useCallback(() => {
    if (lastBody.current) void send(lastBody.current.body, lastBody.current.said);
    else void load();
  }, [send, load]);

  /**
   * The roll card's 🎲 (or, with `reroll`, its Hero Token): the die tumbles at least
   * `ROLL_MIN_MS` (none with reduced motion) and lands on the server's result. Then the sheet is
   * re-read for the tokens and whether a failed check can still be rerolled.
   */
  const roll = useCallback(
    async (reducedMotion: boolean, reroll = false) => {
      const v = viewRef.current;
      if (!v) return;
      const hero = v.state.heroes.find((h) => h.id === v.heroId)!;
      const check = v.state.checks[v.heroId];
      const prev = rollUi;
      const base: RollUi | null = reroll
        ? prev && { ...prev, offer: false }
        : check
          ? { stat: check.stat, bonus: hero.stats[check.stat], advantage: check.advantage, rolling: false, result: null, chips: [], offer: false, slipped: false } // prettier-ignore
          : null;
      if (!base) return;
      setRollUi({ ...base, rolling: true, result: null, slipped: false });
      const [r] = await Promise.all([
        demoApi('roll', { method: 'POST', body: JSON.stringify(reroll ? { reroll: true } : {}) }).catch(() => null), // prettier-ignore
        new Promise((done) => setTimeout(done, reducedMotion ? 0 : ROLL_MIN_MS)),
      ]);
      if (r && isPaused(r)) return leave(PAUSED_PATH);
      if (r?.status === 404) return leave('/demo');
      // A reroll that didn't reach the engine keeps its offer; a refusal (409) doesn't.
      if (r?.status !== 200)
        return setRollUi({ ...base, rolling: false, slipped: true, offer: !!prev?.offer && reroll && r?.status !== 409 }); // prettier-ignore
      const result = r.body as DemoRollResult;
      // The sheet's tokens and the reroll chance come from the engine, not from guessing here.
      const s = await demoApi('session').catch(() => null);
      const next = s?.status === 200 ? (s.body as DemoSessionView) : null;
      if (next) {
        viewRef.current = next;
        setView(next);
      }
      const me = next?.state.heroes.find((h) => h.id === next.heroId);
      if (reroll) setGlow((g) => ({ ...g, token: g.token + 1 }));
      setRollUi({
        ...base,
        rolling: false,
        result,
        chips: [...base.chips, ...(reroll ? [{ type: 'token', amount: -1 } as const] : []), rollChip(result)], // prettier-ignore
        // No fresh view, no offer: it comes from the engine's `canReroll`, never a guess.
        offer: result.check?.success === false && !!me && me.tokens > 0 && next!.state.canReroll.includes(next!.heroId), // prettier-ignore
      });
    },
    [leave, rollUi],
  );

  /** The card closes into its chips, at the end of the newest turn. */
  const endRoll = useCallback(() => {
    const chips = rollUi?.chips ?? [];
    setRollUi(null);
    if (chips.length)
      setTurns((ts) => {
        const last = ts.at(-1);
        return last ? [...ts.slice(0, -1), { ...last, parts: append(last.parts, { chips }) }] : ts;
      });
  }, [rollUi]);

  return { view, turns, live, phase, slow, choices, glow, rollUi, send, retry, roll, endRoll };
}
