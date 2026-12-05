'use client';
// The narration panel (DESIGN.md "Narration panel", spec §4.8, design I-1): older turns muted, the
// player's line in a "said" bubble, the ornament between turns, chips inline where tool results
// landed, streamed words fading in behind a gold caret. Model text is only ever a text node.
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../../components/button';
import { EventChip, type EventChipProps } from '../../../components/event-chip';
import { Ornament } from '../../../components/panel';

/** `tool`: the DM tool whose call made the chip, so the 🔧 panel can jump to it (§9.2). */
export type StoryChip = EventChipProps & { tool?: string };
export type Part = { text: string } | { chips: StoryChip[] };
/**
 * `rewrote`: the reply failed its output check and our redirect replaced it (§4.8). `turnId`: the
 * stored turn, from `done`, for the 🔧 panel.
 */
export type StoryTurn = { said?: string; parts: Part[]; rewrote?: boolean; turnId?: string };

/** A chip's tool call: the `nth` chip of `tool` in that turn (rejections counted apart). */
export type ChipTarget = { turnId: string; tool: string; nth: number; rejected: boolean };

/** A turn's whole narration, for the live region and read-aloud. */
export const replyText = (t: StoryTurn): string =>
  t.parts
    .map((p) => ('text' in p ? p.text : ''))
    .join('')
    .trim();

/** Reduced motion shows streamed text a sentence at a time (I-1): up to the last finished sentence. */
export function wholeSentences(text: string): string {
  const m = /^[\s\S]*[.!?…]["”’)]*(?=\s|$)/.exec(text);
  return m ? m[0] : '';
}

const paragraphs = (text: string) => text.split(/\n{2,}/).filter((p) => p.trim());

type StoryProps = {
  turns: StoryTurn[];
  /** The turn streaming now, if any. */
  live: StoryTurn | null;
  /** Shown with the caret before the first word arrives. */
  waitingText: string;
  reducedMotion: boolean;
  /** 🔁 Hear again under the newest finished reply; left out when there is nothing to speak. */
  onHearAgain?: () => void;
  /** Set only while the 🔧 panel is open: chips become buttons that jump to their tool call. */
  onChip?: (target: ChipTarget) => void;
};

export function Story({
  turns,
  live,
  waitingText,
  reducedMotion,
  onHearAgain,
  onChip,
}: StoryProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [unseen, setUnseen] = useState(false);
  const newest = turns.at(-1);

  // Follow new text unless the reader scrolled up; then offer the "↓ New story" pill.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (following.current) el.scrollTop = el.scrollHeight;
    else setUnseen(true);
  }, [turns, live]);

  const onScroll = () => {
    const el = scroller.current!;
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (following.current) setUnseen(false);
  };
  const jump = () => {
    following.current = true;
    setUnseen(false);
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  };

  return (
    <div className="story-wrap">
      <div
        className="panel story"
        ref={scroller}
        onScroll={onScroll}
        // Focusable, so keyboard readers can scroll back through the story.
        tabIndex={0}
        role="region"
        aria-label="Story"
      >
        <div className="story-flow">
          {turns.map((t, i) => (
            <Turn
              key={i}
              turn={t}
              first={i === 0}
              old={i < turns.length - 1 || live !== null}
              onChip={onChip}
            />
          ))}
          {!live && newest && onHearAgain && (
            <Button size="sm" icon="repeat" className="story-hear" onClick={onHearAgain}>
              Hear again
            </Button>
          )}
          {live && (
            <Turn
              turn={live}
              first={turns.length === 0}
              live={{ waitingText, reducedMotion }}
              old={false}
            />
          )}
        </div>
      </div>
      {unseen && (
        <Button size="sm" className="story-new" onClick={jump}>
          ↓ New story
        </Button>
      )}
      {/* Whole replies only (I-1): a streaming reply joins this only once it is done. The
          alternating no-break space makes a repeated line (the same redirect twice) a change. */}
      <p className="sr-only" aria-live="polite" data-testid="story-live">
        {newest ? replyText(newest) + (turns.length % 2 ? '\u00a0' : '') : ''}
      </p>
    </div>
  );
}

type LiveOpts = { waitingText: string; reducedMotion: boolean };

function Turn({
  turn,
  first,
  old,
  live,
  onChip,
}: {
  turn: StoryTurn;
  first: boolean;
  old: boolean;
  live?: LiveOpts;
  onChip?: (target: ChipTarget) => void;
}) {
  const caret = <span className="caret" aria-hidden="true" />;
  const parts = turn.parts;
  // How many chips of the same tool (and kind) came before each one, to find its call.
  const seen = new Map<string, number>();
  const jump = (c: StoryChip): (() => void) | undefined => {
    const { turnId } = turn;
    if (!onChip || !turnId || !c.tool) return undefined;
    const rejected = c.type === 'reject';
    const key = `${c.tool}/${rejected}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const target = { turnId, tool: c.tool, nth, rejected };
    return () => onChip(target);
  };
  const empty = !parts.some((p) => ('text' in p ? p.text.trim() : p.chips.length));
  return (
    <div className={old ? 'story-turn old' : 'story-turn'}>
      {turn.said && <p className="said">{turn.said}</p>}
      {!first && <Ornament />}
      {live && empty && (
        <p className="story-waiting">
          {live.waitingText}
          {caret}
        </p>
      )}
      {parts.map((p, i) => {
        const last = i === parts.length - 1;
        if ('chips' in p)
          return (
            <div key={i} className="chips">
              {p.chips.map(({ tool, ...c }, j) => (
                <EventChip key={j} {...c} onClick={jump({ ...c, tool })} />
              ))}
              {live && last && !empty && caret}
            </div>
          );
        const text = live && last && live.reducedMotion ? wholeSentences(p.text) : p.text;
        const paras = paragraphs(text);
        return paras.map((para, j) => {
          const tail = live && last && j === paras.length - 1;
          return (
            <p key={`${i}-${j}`}>
              {live ? <Words text={para} /> : para}
              {tail && caret}
            </p>
          );
        });
      })}
      {turn.rewrote && <p className="story-rewrote">The DM rewrote that.</p>}
    </div>
  );
}

/** Each word mounts once, so only the newly streamed ones run the fade-in (`--dur-word`). */
function Words({ text }: { text: string }) {
  return text.split(/(\s+)/).map((w, i) =>
    /^\s+$/.test(w) || !w ? (
      w
    ) : (
      <span key={i} className="word">
        {w}
      </span>
    ),
  );
}
