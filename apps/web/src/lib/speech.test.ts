import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BLOCKED_MS,
  pickVoice,
  READ_ALOUD_KEY,
  ReadAloud,
  sentenceRanges,
  sentences,
  SPEECH_RATE,
} from './speech';

class FakeUtterance {
  rate = 1;
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onboundary: (() => void) | null = null;
  constructor(readonly text: string) {}
}

const voice = (lang: string, isDefault = false) =>
  ({ lang, default: isDefault, name: lang }) as SpeechSynthesisVoice;

/** Records what would be heard; `start()`/`end()` play the browser's events. */
function fakeSynth(voices = [voice('de-DE', true), voice('en-GB'), voice('en-US')]) {
  const queue: FakeUtterance[] = [];
  const heard: string[] = [];
  let onVoices: () => void = () => {};
  const synth = {
    speaking: false,
    speak: vi.fn((u: FakeUtterance) => void queue.push(u)),
    cancel: vi.fn(() => void queue.splice(0)),
    getVoices: () => voices,
    addEventListener: (_: string, cb: () => void) => void (onVoices = cb),
    removeEventListener: () => {},
  };
  return {
    synth,
    queue,
    heard,
    setVoices(v: SpeechSynthesisVoice[]) {
      voices = v;
      onVoices();
    },
    /** Speaks the whole queue. */
    play() {
      for (const u of queue.splice(0)) {
        heard.push(u.text);
        u.onstart?.();
        u.onend?.();
      }
    },
  };
}

function memStore(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; // prettier-ignore
}

const make = (f = fakeSynth(), store = memStore()) =>
  new ReadAloud(f.synth as unknown as SpeechSynthesis, store);

describe('read-aloud', () => {
  beforeEach(() => {
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('speaks a checked reply, a sentence at a time, in English at 0.95', () => {
    const f = fakeSynth();
    const ra = make(f);
    expect(ra.ui).toMatchObject({ available: true, on: true, replay: false });
    ra.begin();
    ra.pass('The door creaks. What do you do?');
    expect(f.queue.map((u) => [u.text, u.rate, u.lang])).toEqual([
      ['The door creaks.', SPEECH_RATE, 'en-US'],
      ['What do you do?', SPEECH_RATE, 'en-US'],
    ]);
    f.queue[0]!.onstart?.();
    expect(ra.ui.speaking).toBe(true);
    f.play();
    expect(ra.ui.speaking).toBe(false);
    expect(ra.ui.replay).toBe(true);
  });

  it('never speaks a retracted reply, not even through Hear again', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.begin();
    ra.pass('A safe reply.');
    f.play();
    ra.begin();
    ra.retract();
    ra.pass('An unsafe reply.');
    expect(f.queue).toEqual([]);
    ra.hearAgain();
    f.play();
    expect(f.heard).toEqual(['A safe reply.', 'A safe reply.']);
    // A restore after the retract (a dropped stream) holds stored, checked text: Hear again takes it.
    ra.pass('The stored reply.', false);
    expect(f.queue).toEqual([]);
    ra.hearAgain();
    f.play();
    expect(f.heard.at(-1)).toBe('The stored reply.');
  });

  it('a retract speaks only the redirect, and Hear again repeats the redirect, never the reply', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.begin();
    ra.retract('The DM tries again.');
    ra.pass('An unsafe reply.'); // the stream's done, after the retract
    f.play();
    ra.hearAgain();
    f.play();
    expect(f.heard).toEqual(['The DM tries again.', 'The DM tries again.']);
  });

  it('speaks nothing before a reply passes, and a send stops the current one', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.hearAgain(); // nothing checked yet
    ra.begin();
    expect(f.synth.speak).not.toHaveBeenCalled();
    ra.pass('One. Two.');
    f.queue[0]!.onstart?.();
    ra.begin();
    expect(f.synth.cancel).toHaveBeenCalled();
    expect(f.queue).toEqual([]);
    expect(ra.ui.speaking).toBe(false);
    // An event from the cancelled utterance is ignored.
    f.synth.speak.mock.calls[0]![0].onstart?.();
    expect(ra.ui.speaking).toBe(false);
  });

  it('a restored reply is not spoken but Hear again speaks it', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.pass('From before the refresh.', false);
    expect(f.queue).toEqual([]);
    ra.hearAgain();
    f.play();
    expect(f.heard).toEqual(['From before the refresh.']);
  });

  it('mute stops at once and persists; muted replies stay quiet', () => {
    const f = fakeSynth();
    const store = memStore();
    const ra = make(f, store);
    ra.pass('Hello there.');
    f.queue[0]!.onstart?.();
    ra.toggle();
    expect(ra.ui).toMatchObject({ on: false, speaking: false });
    expect(f.synth.cancel).toHaveBeenCalled();
    expect(store.m.get(READ_ALOUD_KEY)).toBe('0');
    ra.pass('Quiet now.');
    expect(f.queue).toEqual([]);
    expect(make(fakeSynth(), store).ui.on).toBe(false);
    ra.toggle();
    expect(store.m.get(READ_ALOUD_KEY)).toBe('1');
    expect(f.queue).toEqual([]); // un-muting waits for the next reply
  });

  it('blocked autoplay shows the hint; the tap speaks the newest reply', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.pass('First reply.');
    f.queue.splice(0); // the browser never starts it
    vi.advanceTimersByTime(BLOCKED_MS);
    expect(ra.ui.blocked).toBe(true);
    ra.pass('Second reply.'); // held until the tap
    expect(f.queue).toEqual([]);
    ra.hearAgain();
    expect(ra.ui.blocked).toBe(false);
    f.play();
    expect(f.heard).toEqual(['Second reply.']);
  });

  it('a not-allowed error is blocked too, and the toggle is the tap', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.pass('Hi.');
    f.queue[0]!.onerror?.({ error: 'not-allowed' });
    expect(ra.ui).toMatchObject({ blocked: true, on: true });
    ra.toggle();
    expect(ra.ui).toMatchObject({ blocked: false, on: true });
    f.play();
    expect(f.heard).toEqual(['Hi.']);
  });

  it('the spoken sentence follows boundary events and clears when speech ends or stops', () => {
    const f = fakeSynth();
    const ra = make(f);
    ra.pass('One. Two. Three.');
    const [one, two, three] = f.queue;
    one!.onstart?.();
    expect(ra.ui.spoken).toBeNull(); // no boundary yet: this voice reports none, so no underline
    one!.onboundary?.();
    expect(ra.ui.spoken).toBe(0);
    one!.onend?.();
    two!.onstart?.();
    two!.onboundary?.();
    expect(ra.ui.spoken).toBe(1);
    two!.onend?.();
    three!.onboundary?.();
    three!.onend?.();
    expect(ra.ui.spoken).toBeNull();
    ra.pass('Again. And.');
    f.queue[0]!.onboundary?.();
    expect(ra.ui.spoken).toBe(0);
    ra.stop();
    expect(ra.ui.spoken).toBeNull();
    two!.onboundary?.(); // a cancelled utterance's late event changes nothing
    expect(ra.ui.spoken).toBeNull();
  });

  it('setOn follows the family’s table setting and keeps it', () => {
    const store = memStore();
    const ra = make(fakeSynth(), store);
    ra.setOn(false);
    expect(ra.ui.on).toBe(false);
    expect(store.m.get(READ_ALOUD_KEY)).toBe('0');
  });

  it('no voices or no speechSynthesis: unavailable, and nothing throws', () => {
    const f = fakeSynth([]);
    const ra = make(f);
    expect(ra.ui.available).toBe(false);
    f.setVoices([voice('en-US')]);
    expect(ra.ui.available).toBe(true);
    const none = new ReadAloud(undefined, undefined);
    expect(none.ui.available).toBe(false);
    none.pass('x.');
    none.hearAgain();
    none.toggle();
  });
});

describe('voices and sentences', () => {
  it('prefers an English default, then US English, then any English', () => {
    expect(pickVoice([voice('en-GB', true), voice('en-US')])?.lang).toBe('en-GB');
    expect(pickVoice([voice('fr-FR', true), voice('en-GB'), voice('en_US')])?.lang).toBe('en_US');
    expect(pickVoice([voice('fr-FR'), voice('en-AU')])?.lang).toBe('en-AU');
    expect(pickVoice([voice('fr-FR')])).toBeUndefined();
  });

  it('splits on sentence ends and keeps a trailing fragment', () => {
    expect(sentences('Wow! Is it “real?” Yes… then')).toEqual(['Wow!', 'Is it “real?”', 'Yes…', 'then']); // prettier-ignore
    expect(sentences('  ')).toEqual([]);
  });

  it('sentence ranges cover the whole text, one per spoken sentence, in order', () => {
    const text = 'A goblin snorts.  “Who goes there?” he squeaks!\n\nWhat now';
    const ranges = sentenceRanges(text);
    expect(ranges.map(([a, b]) => text.slice(a, b).trim())).toEqual(sentences(text));
    expect(ranges.map(([a, b]) => text.slice(a, b)).join('')).toBe(text);
    expect(sentenceRanges('')).toEqual([]);
  });
});

describe('a refusing browser', () => {
  it('a speak() that throws leaves read-aloud quiet instead of throwing into the turn', () => {
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const f = fakeSynth();
    f.synth.speak.mockImplementation(() => {
      throw new TypeError('nope');
    });
    const ra = make(f);
    expect(() => ra.pass('Hello.')).not.toThrow();
    expect(ra.ui).toMatchObject({ speaking: false, replay: true });
    vi.unstubAllGlobals();
  });
});
