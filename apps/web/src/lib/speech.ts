'use client';
// Read-aloud (spec §9.1a, design I-6): the browser's `speechSynthesis`, $0, nothing leaves the
// device. Only a reply that finished streaming and passed the output check is ever spoken: the play
// screen calls `begin()` when the visitor sends, `retract(redirect)` if the check fails and
// `pass(text)` with the checked reply. Streamed text never reaches this module.
import { useEffect, useSyncExternalStore } from 'react';

export const READ_ALOUD_KEY = 'questpal:read-aloud';
export const SPEECH_RATE = 0.95;
/** iOS Safari drops speech without a tap silently: no start within this long counts as blocked. */
export const BLOCKED_MS = 3000;

export type SpeechUi = {
  /** A `speechSynthesis` with at least one voice; otherwise the toggle is hidden. */
  available: boolean;
  /** The visitor's choice (on by default, kept in localStorage). */
  on: boolean;
  /** The browser refused to speak without a tap: show 🔇 and "Tap to hear the DM". */
  blocked: boolean;
  speaking: boolean;
  /** There is a checked reply for 🔁 Hear again. */
  replay: boolean;
  /**
   * Which sentence of the newest reply (`sentences()` index) is being spoken, once the browser
   * reports a boundary in it; null otherwise (and always with voices that report none). The TV
   * underlines it (§4.8).
   */
  spoken: number | null;
};

type Synth = Pick<
  SpeechSynthesis,
  'speak' | 'cancel' | 'getVoices' | 'speaking' | 'addEventListener' | 'removeEventListener'
>;
type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** The default voice if it is English, else US English, else any English, else the browser's. */
export function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const en = (v: SpeechSynthesisVoice) => /^en\b/i.test(v.lang);
  return (
    voices.find((v) => v.default && en(v)) ??
    voices.find((v) => /^en[-_]US$/i.test(v.lang)) ??
    voices.find(en)
  );
}

const SENTENCE = /[^.!?…]+(?:[.!?…]+["”’)]*|$)/g;

/**
 * Each sentence's `[start, end)` in `text`, back to back so together they cover all of it (the
 * spaces after a sentence belong to it): what the TV underlines while that sentence is spoken.
 */
export function sentenceRanges(text: string): [number, number][] {
  const starts = [...text.matchAll(SENTENCE)].filter((m) => m[0].trim()).map((m) => m.index);
  return starts.map((s, i) => [i === 0 ? 0 : s, starts[i + 1] ?? text.length]);
}

/** One utterance per sentence: desktop Chrome cuts a single utterance off after about 15 s. */
export const sentences = (text: string): string[] =>
  sentenceRanges(text).map(([a, b]) => text.slice(a, b).trim());

export class ReadAloud {
  ui: SpeechUi;
  private newest: string | null = null;
  /** The reply streaming now failed its output check: it must never be spoken. */
  private retracted = false;
  /** Bumped on every stop, so events from cancelled utterances are ignored. */
  private gen = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();

  constructor(
    private synth: Synth | undefined,
    private store: Store | undefined,
  ) {
    let on = true;
    try {
      on = store?.getItem(READ_ALOUD_KEY) !== '0';
    } catch {
      // Storage blocked: on by default.
    }
    this.ui = { available: this.hasVoices(), on, blocked: false, speaking: false, replay: false, spoken: null }; // prettier-ignore
    // Chrome loads its voices after the page; the toggle appears when they arrive.
    synth?.addEventListener('voiceschanged', () => this.set({ available: this.hasVoices() }));
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };

  /** The visitor sent an action: stop talking; the next reply speaks only once it passes. */
  begin(): void {
    this.stop();
    this.retracted = false;
  }

  /**
   * The reply failed the output check: it is never spoken, and a later `pass` of this reply is
   * ignored. `instead` (our safe redirect) is spoken and becomes the Hear again reply.
   */
  retract(instead?: string): void {
    this.stop();
    this.retracted = false;
    if (instead) this.pass(instead);
    this.retracted = true;
  }

  /** A checked reply: becomes the one Hear again repeats, and is spoken now when on and `speak`. */
  pass(text: string, speak = true): void {
    // A live reply after a retract is the retracted one; a restore (`speak` false) is stored, checked text.
    if (!text.trim() || (speak && this.retracted)) return;
    this.newest = text;
    this.set({ replay: true });
    if (speak && this.ui.on && !this.ui.blocked) this.say(text);
  }

  /** 🔊/🔇. Muting stops at once; un-muting a blocked toggle is the tap that lets speech start. */
  toggle(): void {
    if (this.ui.on && !this.ui.blocked) {
      this.stop();
      return this.setOn(false);
    }
    const wasBlocked = this.ui.blocked;
    this.setOn(true);
    if (wasBlocked) this.hearAgain();
  }

  /** 🔁 Hear again, or "Tap to hear the DM": the newest checked reply, from a tap. */
  hearAgain(): void {
    this.setOn(true);
    this.set({ blocked: false });
    if (this.newest) this.say(this.newest);
  }

  stop(): void {
    this.gen++;
    clearTimeout(this.timer);
    this.synth?.cancel();
    this.set({ speaking: false, spoken: null });
  }

  private say(text: string): void {
    if (!this.synth) return;
    this.stop();
    try {
      this.queue(text);
    } catch {
      // Read-aloud is extra: a browser that refuses it leaves the story as text, never a stuck turn.
      this.stop();
    }
  }

  private queue(text: string): void {
    const synth = this.synth!;
    const gen = this.gen;
    const mine = () => gen === this.gen;
    const voice = pickVoice(synth.getVoices());
    const parts = sentences(text);
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.rate = SPEECH_RATE;
      u.lang = voice?.lang ?? 'en-US';
      if (voice) u.voice = voice;
      u.onstart = () => {
        if (!mine()) return;
        clearTimeout(this.timer);
        this.set({ speaking: true, blocked: false });
      };
      u.onboundary = () => {
        if (mine()) this.set({ spoken: i });
      };
      u.onend = () => {
        if (mine() && i === parts.length - 1) this.set({ speaking: false, spoken: null });
      };
      u.onerror = (e) => {
        if (!mine()) return;
        clearTimeout(this.timer);
        this.set({
          speaking: false,
          spoken: null,
          ...(e.error === 'not-allowed' && { blocked: true }),
        });
      };
      synth.speak(u);
    });
    this.timer = setTimeout(() => {
      if (mine() && !this.ui.speaking && !synth.speaking) this.set({ blocked: true });
    }, BLOCKED_MS);
  }

  private hasVoices(): boolean {
    return (this.synth?.getVoices().length ?? 0) > 0;
  }

  /** The family's table setting (D31), or the visitor's 🔊/🔇: kept on this device too. */
  setOn(on: boolean): void {
    if (!on) this.stop();
    try {
      this.store?.setItem(READ_ALOUD_KEY, on ? '1' : '0');
    } catch {
      // Private mode or a full quota: the choice still holds on this page.
    }
    this.set({ on });
  }

  private set(patch: Partial<SpeechUi>): void {
    const next = { ...this.ui, ...patch };
    if ((Object.keys(patch) as (keyof SpeechUi)[]).every((k) => next[k] === this.ui[k])) return;
    this.ui = next;
    for (const cb of this.listeners) cb();
  }
}

let shared: ReadAloud | undefined;

/** The page's one read-aloud (client only). */
export function readAloud(): ReadAloud {
  if (!shared) {
    const synth = 'speechSynthesis' in window ? window.speechSynthesis : undefined;
    let store: Store | undefined;
    try {
      store = window.localStorage;
    } catch {
      // Storage blocked.
    }
    shared = new ReadAloud(synth, store);
    window.addEventListener('pagehide', () => shared?.stop());
  }
  return shared;
}

const SILENT: SpeechUi = { available: false, on: true, blocked: false, speaking: false, replay: false, spoken: null }; // prettier-ignore
const noSubscribe = () => () => {};

/** The toggle's state; leaving the page (unmount) stops speech. */
export function useReadAloud(): SpeechUi {
  const ra = typeof window === 'undefined' ? null : readAloud();
  const ui = useSyncExternalStore(ra ? ra.subscribe : noSubscribe, () => ra?.ui ?? SILENT, () => SILENT); // prettier-ignore
  useEffect(() => () => ra?.stop(), [ra]);
  return ui;
}
