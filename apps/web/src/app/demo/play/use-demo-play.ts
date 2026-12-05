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
import type { EventChipProps } from '../../../components/event-chip';
import { demoApi, isPaused, PAUSED_PATH } from '../../../lib/demo-api';
import { sseFrames } from '../../../lib/sse';
import { chipFor, sheetKeyOf, type SheetKey, type ToolEvent } from './chips';
import type { Part, StoryTurn } from './story';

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
  const [rollText, setRollText] = useState<string | null>(null);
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
    setTurns(restored(v));
    setLive(null);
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
      setRollText(null);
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
        const chips = pending
          .map((e) => chipFor(e, game, v.heroId))
          .filter((c): c is EventChipProps => c !== null);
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
          case 'done': {
            flush();
            finished = true;
            const done = turn;
            setTurns((ts) => [...ts, done]);
            setLive(null);
            setChoices(e.choices);
            setPhase(e.ended ? 'ended' : 'ready');
            break;
          }
          case 'error':
            finished = true;
            setLive(null); // the stored story never had this turn; Retry plays it again
            if (e.error === 'paused') return leave(PAUSED_PATH);
            setPhase('error');
            break;
          case 'trace':
            break; // F35's 🔧 panel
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

  /** shortcut: the plain 🎲 button and its sentence; F28 builds the roll card and the die. */
  const roll = useCallback(async () => {
    setPhase('waiting');
    const r = await demoApi('roll', { method: 'POST', body: '{}' }).catch(() => null);
    if (r && isPaused(r)) return leave(PAUSED_PATH);
    setRollText(
      r?.status === 200
        ? (r.body as DemoRollResult).text
        : 'The dice slipped! Tap Roll to try again.',
    );
    await load();
  }, [leave, load]);

  return { view, turns, live, phase, choices, glow, rollText, send, retry, roll };
}
