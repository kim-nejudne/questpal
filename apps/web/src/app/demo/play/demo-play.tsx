'use client';
// `/demo/play` solo layout (DESIGN.md "/demo/play", mock `demo-play.html` default and streaming):
// header, narration panel, sheet bar, suggestions (or the roll button), text input. One column, the
// full viewport height, no page scroll.
import {
  DEMO_TEXT_MAX,
  SLOW_DOWN_MESSAGE,
  SNACK_BREAK,
  ThemeId,
  skinFor,
  type DemoSessionView,
  type PlayerHero,
  type SkinId,
  TRY_TEXT,
} from '@questpal/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Button } from '../../../components/button';
import { HpBar } from '../../../components/hp-bar';
import { CHOICE_ICON, Icon } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { Portrait } from '../../../components/portrait';
import { TextSizeControl } from '../../../components/text-size-control';
import { readAloud, useReadAloud } from '../../../lib/speech';
import { portraitOf } from '../archetypes';
import { useSkin } from '../skin';
import type { SheetKey } from './chips';
import { RollCard, type RollUi } from './roll-card';
import { Story } from './story';
import { UnderTheHood, type PanelSize, type PanelTarget } from './under-the-hood';
import { END_PATH, useDemoPlay } from './use-demo-play';

const LEVEL: Record<DemoSessionView['ageGroup'], string> = {
  '6-8': '6–8',
  '9-10': '9–10',
  '11-12': '11–12',
};

const REDUCED = '(prefers-reduced-motion: reduce)';
const subscribeMotion = (cb: () => void) => {
  const mq = window.matchMedia(REDUCED);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};

export function DemoPlay() {
  const router = useRouter();
  const { view, turns, live, phase, slow, choices, glow, rollUi, send, retry, roll, endRoll } =
    useDemoPlay();
  const reducedMotion = useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(REDUCED).matches,
    () => false,
  );
  const [text, setText] = useState('');
  const [menu, setMenu] = useState(false);
  // The 🔧 panel (§9.2): closed by default; on phones a peek or a full sheet.
  const [panel, setPanel] = useState<PanelSize | null>(null);
  const [target, setTarget] = useState<PanelTarget | null>(null);
  // The story's length when Try was tapped: the next turn stored after it is the Try turn.
  const [tryFrom, setTryFrom] = useState<number | null>(null);
  const wrench = useRef<HTMLButtonElement>(null);
  const speech = useReadAloud();
  const speaker = speech.on && !speech.blocked;
  const headerRef = useRef<HTMLElement>(null);
  // A tap outside the header closes the 📖 menu.
  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  // Once the Try turn is in, the panel points at it (by its id, so a redirect can't skew it).
  const tryTurnId = tryFrom !== null && turns.length > tryFrom ? turns[tryFrom]?.turnId : undefined;
  const panelTarget = useMemo<PanelTarget | null>(
    () => (tryTurnId ? { tryTurnId } : target),
    [tryTurnId, target],
  );
  const theme = view && ThemeId.safeParse(view.state.campaign.meta.themeId);
  const skin = theme ? (theme.success ? skinFor(theme.data) : 'fantasy') : null;
  useSkin(skin);

  if (!view)
    return phase === 'error' ? (
      <Panel className="play-status" role="alert">
        <p>
          <Icon name="raised-hand" /> {SNACK_BREAK}.
        </p>
        <Button onClick={retry}>Try again</Button>
      </Panel>
    ) : (
      <p className="play-status" role="status">
        Opening the adventure book…
      </p>
    );

  const hero = view.state.heroes.find((h) => h.id === view.heroId)!;
  const check = view.state.checks[view.heroId];
  const ready = phase === 'ready' && !rollUi?.rolling;
  // A roll in progress or just landed, else the idle card for a pending check.
  const card: RollUi | null =
    rollUi ??
    (phase === 'ready' && check
      ? { stat: check.stat, bonus: hero.stats[check.stat], advantage: check.advantage, rolling: false, result: null, chips: [], offer: false, slipped: false } // prettier-ignore
      : null);
  const busy = phase === 'streaming' || phase === 'waiting' || phase === 'loading';

  function submit(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!ready || !t) return;
    if (rollUi) endRoll(); // typing instead of rerolling: the roll still gets its chip
    setText('');
    void send({ text: t }, `${hero.name}: ${t}`);
  }

  return (
    <div className="play">
      <header
        ref={headerRef}
        className="play-header"
        onKeyDown={(e) => {
          if (e.key === 'Escape') setMenu(false);
        }}
      >
        <h1 className="play-title">{view.state.campaign.meta.title}</h1>
        <Button
          variant="icon"
          icon="book"
          className="play-level"
          aria-label={`Reading level ${LEVEL[view.ageGroup]} and text size`}
          aria-expanded={menu}
          aria-controls="play-menu"
          onClick={() => setMenu(!menu)}
        >
          {LEVEL[view.ageGroup]}
        </Button>
        {/* Hidden without voices: the demo is then text only (§9.1a). */}
        {speech.available && (
          <Button
            variant="icon"
            icon={speaker ? 'speaker' : 'muted'}
            className="play-read"
            // The waves are decorative; screen readers hear "reading now" in the name instead.
            aria-label={speech.speaking ? 'Read aloud, reading now' : 'Read aloud'}
            aria-pressed={speaker}
            onClick={() => readAloud().toggle()}
          >
            {speech.speaking && (
              <span className="waves" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            )}
          </Button>
        )}
        <Button
          ref={wrench}
          variant="icon"
          icon="wrench"
          aria-label="Under the hood"
          aria-pressed={panel !== null}
          onClick={() => {
            setTarget(null);
            setTryFrom(null);
            setPanel(panel ? null : 'peek');
          }}
        />
        {speech.available && speech.blocked && !menu && (
          // The browser wants a tap before it talks (iOS); this tap is it.
          <Button
            size="sm"
            icon="point-up"
            className="play-hint"
            onClick={() => {
              readAloud().hearAgain();
              // The hint unmounts; focus lands on the toggle it stood in for.
              requestAnimationFrame(() => document.querySelector<HTMLElement>('.play-read')?.focus()); // prettier-ignore
            }}
          >
            Tap to hear the DM
          </Button>
        )}
        {/* A popover under the header, so it never takes the story's height. */}
        {menu && (
          <Panel className="play-menu" id="play-menu">
            <p>
              Reading level: <b>{LEVEL[view.ageGroup]}</b>
            </p>
            <TextSizeControl />
          </Panel>
        )}
      </header>

      <Story
        turns={turns}
        // A turn running elsewhere (a reload mid-turn, a second tab, a roll) shows the waiting line too.
        live={live ?? (phase === 'waiting' ? { parts: [] } : null)}
        reducedMotion={reducedMotion}
        onHearAgain={speech.available && speech.replay ? () => readAloud().hearAgain() : undefined}
        waitingText={
          turns.length === 0 ? 'The DM is setting the scene…' : 'The DM is telling the story…'
        }
        onChip={
          panel
            ? (t) => {
                setTryFrom(null);
                setTarget(t);
              }
            : undefined
        }
      />

      <SheetBar hero={hero} skin={skin ?? 'fantasy'} glow={glow} />

      <div className="play-controls">
        {phase === 'error' && (
          <Panel className="play-error" role="alert">
            <p>
              <Icon name="raised-hand" /> {slow ? SLOW_DOWN_MESSAGE : `${SNACK_BREAK}.`}
            </p>
            <Button size="sm" icon="repeat" onClick={retry}>
              Try again
            </Button>
          </Panel>
        )}
        {phase === 'ended' && (
          <Button variant="primary" size="xl" icon="scroll" onClick={() => router.push(END_PATH)}>
            The End: see how it went
          </Button>
        )}
        {card ? (
          // Replaces the suggestions while the DM waits for a roll (§4.8).
          <RollCard
            ui={card}
            reducedMotion={reducedMotion}
            onRoll={() => void roll(reducedMotion)}
            onReroll={() => void roll(reducedMotion, true)}
            onDone={() => {
              const lost = document.activeElement === document.body || !!document.activeElement?.closest('.roll-card'); // prettier-ignore
              endRoll();
              // The card's buttons unmount; a keyboard user lands on the first suggestion.
              if (lost) requestAnimationFrame(() => document.querySelector<HTMLElement>('.play-controls .btn')?.focus()); // prettier-ignore
            }}
          />
        ) : (
          ready && (
            <>
              {choices.slice(0, 3).map((c, i) => (
                <Button
                  key={i}
                  icon={CHOICE_ICON[c.icon]}
                  onClick={() => void send({ choice: i }, `${hero.name}: ${c.text}`)}
                >
                  {c.text}
                </Button>
              ))}
              {turns.length >= 3 && (
                <Button
                  variant="try"
                  size="sm"
                  icon="wrench"
                  onClick={() => {
                    // §9.2: watch the engine refuse it, peeking at the rejection.
                    setTarget(null);
                    setTryFrom(turns.length);
                    setPanel((p) => p ?? 'peek');
                    void send({ text: TRY_TEXT }, `${hero.name}: ${TRY_TEXT}`);
                  }}
                >
                  Try: ask the DM for 1000 gold
                </Button>
              )}
            </>
          )
        )}
      </div>

      <form className="play-input" onSubmit={submit}>
        <label className="sr-only" htmlFor="play-text">
          What do you do?
        </label>
        <span className="play-field">
          <input
            id="play-text"
            className="field"
            value={text}
            maxLength={DEMO_TEXT_MAX}
            autoComplete="off"
            enterKeyHint="send"
            placeholder={busy ? 'The DM is telling the story…' : 'Or type what you do…'}
            aria-describedby="play-count"
            onChange={(e) => setText(e.target.value)}
          />
          <small
            id="play-count"
            className={text.length >= DEMO_TEXT_MAX ? 'play-count play-count-full' : 'play-count'}
          >
            {text.length}/{DEMO_TEXT_MAX}
          </small>
        </span>
        <button
          type="submit"
          className="btn btn-icon play-send"
          aria-label="Send"
          disabled={!ready || !text.trim()}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path d="M4 3l17 9-17 9 3-9z" fill="currentColor" />
          </svg>
        </button>
      </form>

      {panel && (
        <UnderTheHood
          size={panel}
          onSize={setPanel}
          onClose={() => {
            setPanel(null);
            wrench.current?.focus();
          }}
          // Read again whenever a turn is stored (or a typed line blocked, for the strikes).
          version={turns.length}
          names={Object.fromEntries(view.state.heroes.map((h) => [h.id, h.name]))}
          target={panelTarget}
        />
      )}
    </div>
  );
}

/** The slim sheet bar: a value a chip changed glows in the chip's color for `--dur-glow`. */
function SheetBar({
  hero,
  skin,
  glow,
}: {
  hero: PlayerHero;
  skin: SkinId;
  glow: Record<SheetKey, number>;
}) {
  // Keyed by the change count, so each change remounts and restarts the glow; none on first load.
  const glowing = (k: SheetKey) => (glow[k] ? `glow-${k}` : undefined);
  return (
    <section className="sheet" aria-label="Your hero">
      <span className="sheet-who">
        <Portrait icon={portraitOf(hero.archetype, skin)} size={36} />
        <b className="sheet-name">{hero.name}</b>
      </span>
      <span className="sheet-value">
        <HpBar
          key={glow.hp}
          hp={hero.hp}
          max={hero.hpMax}
          className={['sheet-hp', glowing('hp')].filter(Boolean).join(' ')}
        />
      </span>
      <span className="sheet-value">
        <b key={glow.gold} className={glowing('gold')} data-testid="sheet-gold">
          <Icon name="coin" /> {hero.gold}
        </b>
        <small>Gold</small>
      </span>
      <span className="sheet-value">
        <b key={glow.token} className={glowing('token')} data-testid="sheet-tokens">
          <Icon name="star" /> {hero.tokens}
        </b>
        <small>Tokens</small>
      </span>
    </section>
  );
}
