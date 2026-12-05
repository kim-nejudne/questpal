'use client';
// The TV's narration (spec §4.8 "Narration reveal", DESIGN.md `/table/:id`): "The DM is writing…"
// with the quill, then the checked reply typed at `--typewriter-cps` (40; 0 under reduced motion, so
// it shows at once) while speech runs on its own, the spoken sentence underlined where the browser
// reports boundaries. A tap shows the rest. Model text is only ever a text node.
import { useEffect, useState } from 'react';
import { EventChip } from '../../../components/event-chip';
import { Ornament } from '../../../components/panel';
import { sentenceRanges } from '../../../lib/speech';
import type { TvReply } from '../../../lib/tv';

/** How many characters of `text` are showing; `reveal()` shows them all. */
function useTypewriter(text: string): [number, () => void] {
  // Client only: the screen renders after the table loads. Typed is keyed per reply, so this runs once each.
  const [cps] = useState(() => Number(getComputedStyle(document.documentElement).getPropertyValue('--typewriter-cps'))); // prettier-ignore
  const [shown, setShown] = useState(cps > 0 ? 0 : text.length);
  useEffect(() => {
    if (!(cps > 0)) return;
    const start = performance.now();
    let frame = 0;
    const tick = (t: number) => {
      const n = Math.min(text.length, Math.floor(((t - start) / 1000) * cps));
      setShown((s) => Math.max(s, n)); // never back over a tap's reveal
      if (n < text.length) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, cps]);
  return [shown, () => setShown(text.length)];
}

/** The newest reply, typed out; `spoken` is the sentence read-aloud is in, if it reports one. */
function Typed({ reply, spoken }: { reply: TvReply; spoken: number | null }) {
  const { text } = reply;
  const [shown, reveal] = useTypewriter(text);
  const typing = shown < text.length;
  const body = sentenceRanges(text).map(([a, b], i) => {
    const part = text.slice(a, Math.min(b, shown));
    return part ? <span key={i} className={i === spoken ? 'tv-spoken' : undefined}>{part}</span> : null; // prettier-ignore
  });
  return (
    <>
      {typing ? (
        // While it types, the whole reply is one big tap target: "Tapping the narration reveals the rest."
        <button type="button" className="tv-reply tv-reveal" aria-label="Show the whole story now" onClick={reveal}>
          {body}
          <span className="caret" aria-hidden="true" />
        </button> // prettier-ignore
      ) : (
        <p className="tv-reply">{body}</p>
      )}
      {!typing && <Chips reply={reply} />}
    </>
  );
}

function Chips({ reply }: { reply: TvReply }) {
  if (!reply.chips.length) return null;
  return (
    <div className="tv-chips">
      {reply.chips.map((c, i) => (
        <EventChip key={i} {...c} tv />
      ))}
    </div>
  );
}

type StoryProps = {
  replies: TvReply[];
  writing: boolean;
  spoken: number | null;
  ended: boolean;
  /** Shown when there is no story yet: the lobby's big join card. */
  empty: React.ReactNode;
};

export function TvStory({ replies, writing, spoken, ended, empty }: StoryProps) {
  const newest = replies.at(-1);
  const older = writing ? replies : replies.slice(0, -1);
  return (
    <main
      className={newest || writing ? 'panel tv-story tv-fade' : 'panel tv-story'}
      aria-label="Story"
    >
      {!newest && !writing && !ended && empty}
      {older.map((r, i) => (
        <div key={r.id} className="tv-old">
          {i > 0 && <Ornament />}
          <p>{r.text}</p>
          <Chips reply={r} />
        </div>
      ))}
      {writing ? (
        <>
          {older.length > 0 && <Ornament />}
          <p className="tv-writing">
            The DM is writing…
            <span className="caret" aria-hidden="true" />
          </p>
        </>
      ) : (
        newest && (
          <>
            {older.length > 0 && <Ornament />}
            <Typed key={newest.id} reply={newest} spoken={spoken} />
          </>
        )
      )}
      {ended && (
        <>
          {newest && <Ornament />}
          <p className="tv-end">This session is over. See you next time, heroes!</p>
        </>
      )}
      {/* Whole replies only (§4.8): the typing never reaches the live region. */}
      <p className="sr-only" aria-live="polite">
        {newest?.text ?? ''}
      </p>
    </main>
  );
}
