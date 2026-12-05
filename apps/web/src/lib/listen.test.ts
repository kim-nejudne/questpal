import { DEMO_TEXT_MAX } from '@questpal/shared';
import { describe, expect, it } from 'vitest';
import { joinSpoken, Listen, LISTEN_LANG, type Recognizer, type RecognizerClass } from './listen';

/** A fake `SpeechRecognition`: `hear()`, `fail()` and `end()` play the browser's events. */
function fakeRecognizer(availability?: string) {
  const made: FakeRec[] = [];
  class FakeRec implements Recognizer {
    lang = '';
    interimResults = false;
    continuous = true;
    processLocally?: boolean;
    started = false;
    aborted = false;
    onstart: Recognizer['onstart'] = null;
    onresult: Recognizer['onresult'] = null;
    onerror: Recognizer['onerror'] = null;
    onend: Recognizer['onend'] = null;
    constructor() {
      made.push(this);
    }
    start() {
      this.started = true;
      this.onstart?.();
    }
    stop() {
      this.onend?.();
    }
    abort() {
      this.aborted = true;
    }
    /** Results so far in this session: `[text, isFinal]`. */
    hear(...parts: [string, boolean][]) {
      const results = parts.map(([t, isFinal]) => Object.assign([{ transcript: t }], { isFinal }));
      this.onresult?.({ results });
    }
    fail(error: string) {
      this.onerror?.({ error });
      this.onend?.();
    }
    end() {
      this.onend?.();
    }
    static available = availability
      ? async (o: { langs: string[]; processLocally: boolean }) =>
          o.langs[0] === LISTEN_LANG && o.processLocally ? availability : 'unavailable'
      : undefined;
  }
  return { Rec: FakeRec as unknown as RecognizerClass, made };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the seat mic (speech recognition)', () => {
  it('turns what the kid says into the draft, after what was already typed', () => {
    const { Rec, made } = fakeRecognizer();
    const l = new Listen(Rec);
    const texts: string[] = [];
    l.start('I open the door.', (t) => texts.push(t));
    const rec = made[0]!;
    expect(rec.lang).toBe('en-US');
    expect(rec.interimResults).toBe(true);
    expect(l.ui.listening).toBe(true);
    rec.hear(['and sneak', false]);
    rec.hear(['and sneak inside', true]);
    expect(texts).toEqual(['I open the door. and sneak', 'I open the door. and sneak inside']);
    rec.end();
    expect(l.ui.listening).toBe(false);
  });

  it('tap to stop keeps the words; a stop drops a late result', () => {
    const { Rec, made } = fakeRecognizer();
    const l = new Listen(Rec);
    const texts: string[] = [];
    l.start('', (t) => texts.push(t));
    made[0]!.hear(['hello', true]);
    l.finish();
    expect(l.ui.listening).toBe(false);
    l.start('hello', (t) => texts.push(t));
    const second = made[1]!;
    l.stop();
    expect(second.aborted).toBe(true);
    second.hear(['too late', true]);
    second.fail('network');
    expect(texts).toEqual(['hello']);
    expect(l.ui.problem).toBeNull();
  });

  it('a blocked mic says so; a quiet kid is no problem', () => {
    const { Rec, made } = fakeRecognizer();
    const l = new Listen(Rec);
    l.start('', () => {});
    made[0]!.fail('no-speech');
    expect(l.ui).toMatchObject({ listening: false, problem: null });
    l.start('', () => {});
    made[1]!.fail('not-allowed');
    expect(l.ui.problem).toBe('denied');
    l.start('', () => {});
    expect(l.ui.problem).toBeNull();
    made[2]!.fail('network');
    expect(l.ui.problem).toBe('failed');
  });

  it('recognizes on the device only when the browser has the language installed', async () => {
    for (const [availability, local] of [
      ['available', true],
      ['downloadable', false],
      [undefined, false],
    ] as const) {
      const { Rec, made } = fakeRecognizer(availability);
      const l = new Listen(Rec);
      await flush();
      expect(l.ui.local).toBe(local);
      l.start('', () => {});
      expect(made[0]!.processLocally).toBe(local ? true : undefined);
    }
  });

  it('without speech recognition the mic is unavailable and start does nothing', () => {
    const l = new Listen(undefined);
    l.start('x', () => {
      throw new Error('never');
    });
    expect(l.ui).toMatchObject({ available: false, listening: false });
  });

  it('joins the draft and the words and keeps the action limit', () => {
    expect(joinSpoken('  ', ' hi ')).toBe('hi');
    expect(joinSpoken('a', '')).toBe('a');
    expect(joinSpoken('x'.repeat(DEMO_TEXT_MAX), 'more')).toHaveLength(DEMO_TEXT_MAX);
  });
});
