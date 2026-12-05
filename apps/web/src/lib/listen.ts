'use client';
// The seat's mic (spec §4.6, §10.4, F60): the browser's Web Speech `SpeechRecognition`, turning what
// a kid says into the editable draft. On-device where the browser has it: Chrome's `processLocally`
// once its English pack is installed (`SpeechRecognition.available()` says so); otherwise the
// browser's own service (Google for Chrome, Apple for Safari), which the parent's mic notice names.
// We never install a language pack on a kid's phone. SPEC-QUESTION: DECISIONS 80.
import { useEffect, useSyncExternalStore } from 'react';
import { DEMO_TEXT_MAX } from '@questpal/shared';

export const LISTEN_LANG = 'en-US';

/** `denied`: the browser or the person refused the mic. `failed`: anything else went wrong. */
export type ListenProblem = 'denied' | 'failed';
export type ListenUi = {
  /** The browser has speech recognition; otherwise the seat shows only the text box. */
  available: boolean;
  listening: boolean;
  problem: ListenProblem | null;
  /** Recognition runs on this device (nothing leaves it). */
  local: boolean;
};

type Alternative = { transcript: string };
type ResultList = ArrayLike<ArrayLike<Alternative> & { isFinal: boolean }>;
/** The part of `SpeechRecognition` we use (also `webkitSpeechRecognition`), so tests pass a fake. */
export type Recognizer = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  processLocally?: boolean;
  start(): void;
  abort(): void;
  stop(): void;
  onstart: (() => void) | null;
  onresult: ((e: { results: ResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
export type RecognizerClass = {
  new (): Recognizer;
  /** Chrome 139+: whether a language is recognized on the device. */
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
};

/** `base` and what was heard, one space apart, cut to the action limit. */
export const joinSpoken = (base: string, heard: string): string =>
  [base.trim(), heard.trim()].filter(Boolean).join(' ').slice(0, DEMO_TEXT_MAX);

export class Listen {
  ui: ListenUi;
  private rec: Recognizer | null = null;
  /** Bumped on every stop, so events from an aborted recognizer are ignored. */
  private gen = 0;
  private listeners = new Set<() => void>();

  constructor(private readonly Rec: RecognizerClass | undefined) {
    this.ui = { available: !!Rec, listening: false, problem: null, local: false };
    // Asked once up front: `start()` must run inside the tap (Safari), so it can't wait for this.
    void Rec?.available?.({ langs: [LISTEN_LANG], processLocally: true })
      .then((a) => this.set({ local: a === 'available' }))
      .catch(() => {});
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };

  /** Starts listening from a tap; each result calls `onText` with `base` plus what was heard. */
  start(base: string, onText: (text: string) => void): void {
    if (!this.Rec) return;
    this.stop();
    const gen = this.gen;
    const mine = () => gen === this.gen;
    const rec = new this.Rec();
    rec.lang = LISTEN_LANG;
    rec.interimResults = true;
    // One phrase per tap: Chrome on Android repeats words in continuous mode.
    rec.continuous = false;
    if (this.ui.local) rec.processLocally = true;
    rec.onstart = () => mine() && this.set({ listening: true });
    rec.onresult = (e) => {
      if (!mine()) return;
      const heard = Array.from(e.results, (r) => r[0]?.transcript ?? '').join(' ');
      onText(joinSpoken(base, heard));
    };
    rec.onerror = (e) => {
      if (!mine()) return;
      // A quiet kid (`no-speech`) or our own stop (`aborted`) is not a problem worth a message.
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      const denied = e.error === 'not-allowed' || e.error === 'service-not-allowed';
      this.set({ problem: denied ? 'denied' : 'failed' });
    };
    rec.onend = () => {
      if (mine()) this.set({ listening: false });
    };
    this.rec = rec;
    this.set({ problem: null, listening: true });
    try {
      rec.start();
    } catch {
      this.rec = null;
      this.set({ listening: false, problem: 'failed' });
    }
  }

  /** Tap to stop: keeps what was heard so far. */
  finish(): void {
    this.rec?.stop();
  }

  /** Drops the recognizer at once (leaving the page, sending, clearing). */
  stop(): void {
    this.gen++;
    this.rec?.abort();
    this.rec = null;
    this.set({ listening: false });
  }

  private set(patch: Partial<ListenUi>): void {
    const next = { ...this.ui, ...patch };
    if ((Object.keys(patch) as (keyof ListenUi)[]).every((k) => next[k] === this.ui[k])) return;
    this.ui = next;
    for (const cb of this.listeners) cb();
  }
}

let shared: Listen | undefined;

/** The page's one recognizer (client only). */
export function listen(): Listen {
  if (!shared) {
    const w = window as unknown as Record<string, RecognizerClass | undefined>;
    shared = new Listen(w.SpeechRecognition ?? w.webkitSpeechRecognition);
    window.addEventListener('pagehide', () => shared?.stop());
  }
  return shared;
}

const NONE: ListenUi = { available: false, listening: false, problem: null, local: false };
const noSubscribe = () => () => {};

/**
 * The mic's state; leaving the page (unmount) stops listening. Only a seat whose kid has the mic
 * (`enabled`) touches `SpeechRecognition` at all: its on-device probe crashed Playwright's headless
 * Chromium during the build, so a kid without the mic never reaches it.
 */
export function useListen(enabled: boolean): ListenUi {
  const l = typeof window === 'undefined' || !enabled ? null : listen();
  const ui = useSyncExternalStore(l ? l.subscribe : noSubscribe, () => l?.ui ?? NONE, () => NONE); // prettier-ignore
  useEffect(() => () => l?.stop(), [l]);
  return ui;
}
