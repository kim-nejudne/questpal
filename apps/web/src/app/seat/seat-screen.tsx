'use client';
// `/seat`, the player device (spec §4.1, §4.6, §4.8, F60; mock `mocks-src/seat.html`, phone explore
// and tablet). The seat cookie finds the seat (`GET /api/seat`); the seat's own stream (straight to
// the API host) carries the table's messages projected for this seat's hero, reduced by `seatAfter`.
// The kid drafts an action by mic (only when the parent enabled it, §10.4) or by typing, can tap a
// suggestion, and taps "I'm ready!"; the draft and Ready go to the round (`POST /api/seat/action`,
// F61). In a fight or a spotlight only the asked devices send; the others draft for their turn
// (F62, mock `seat.html?state=locked`). SPEC-QUESTION: DECISIONS 80, 81, 82.
import {
  DEMO_TEXT_MAX,
  TABLE_PAUSE,
  skinFor,
  THEMES,
  type SeatInfo,
  type SeatView,
  type Stat,
  type TableStreamEvent,
  type ThemeId,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useReducer, useRef, useState } from 'react';
import { Button } from '../../components/button';
import { ChapterMap } from '../../components/chapter-map';
import { HpBar } from '../../components/hp-bar';
import { CHOICE_ICON, Icon, type IconName } from '../../components/icon';
import { Panel } from '../../components/panel';
import { Portrait } from '../../components/portrait';
import { TextSizeControl } from '../../components/text-size-control';
import { seatStreamUrl } from '../../lib/join';
import { listen, useListen } from '../../lib/listen';
import { askOf, gearOf, levelUpOf, movesOf, myHero, noteOf, orderPills, questOf, seatAfter, seatStart, thinkingLine, withMove, type Seat } from '../../lib/seat'; // prettier-ignore
import { secondsLeft } from '../../lib/tv';
import { useNow } from '../../lib/use-now';
import { ARCHETYPE, portraitOf } from '../demo/archetypes';
import { STAT } from '../demo/play/chips';
import { useSkin } from '../demo/skin';
import { HeroCreate } from './hero-create';
import {
  ActNote,
  ActionRow,
  LevelUpCard,
  RollArea,
  useSeatActions,
  type SeatActs,
} from './seat-actions';

type Load = { state: 'loading' | 'gone' | 'error' } | { state: 'ready'; info: SeatInfo };

async function loadSeat(): Promise<Load> {
  try {
    const res = await fetch('/api/seat', { cache: 'no-store' });
    if (res.status === 401) return { state: 'gone' };
    if (!res.ok) return { state: 'error' };
    return { state: 'ready', info: (await res.json()) as SeatInfo };
  } catch {
    return { state: 'error' };
  }
}

export function SeatScreen() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  useEffect(() => {
    void loadSeat().then(setLoad);
  }, []);

  const reload = () => void loadSeat().then(setLoad);
  // A seat without a hero on a new playthrough (a reload mid-creation): make it first (F64).
  if (load.state === 'ready' && !load.info.heroId && load.info.status !== 'ended')
    return (
      <div className="demo-page join-page">
        <HeroCreate title={load.info.title} onDone={reload} />
      </div>
    );
  if (load.state === 'ready') return <SeatDevice info={load.info} onGone={() => setLoad({ state: 'gone' })} />; // prettier-ignore
  if (load.state === 'loading')
    return (
      <p className="seat-status" role="status">
        Finding your seat…
      </p>
    );
  if (load.state === 'gone') return <Gone />;
  return (
    <Panel className="seat-status" role="alert">
      <p>We couldn’t reach the table. Try again.</p>
      <Button
        icon="repeat"
        onClick={() => {
          setLoad({ state: 'loading' });
          void loadSeat().then(setLoad);
        }}
      >
        Try again
      </Button>
    </Panel>
  );
}

/** No seat (never joined, freed by a parent, or the session's time ran out). */
function Gone() {
  return (
    <Panel className="seat-status" role="alert">
      <h1 className="seat-q">This phone isn’t at a table right now.</h1>
      <p>Ask a grown-up, or join with the code.</p>
      <Link className="btn btn-primary btn-xl" href="/join">
        <Icon name="mobile-phone" /> Join a table
      </Link>
    </Panel>
  );
}

type Side = 'dice' | 'hero' | 'story';
const TABS: { id: 'turn' | Side; icon: IconName; label: string; long?: string }[] = [
  { id: 'turn', icon: 'mic', label: 'Turn' },
  { id: 'dice', icon: 'game-die', label: 'Dice' },
  { id: 'hero', icon: 'mage', label: 'My hero' },
  { id: 'story', icon: 'scroll', label: 'Story', long: 'Story so far' },
];
const RECONNECT_GRACE_MS = 2000;
const STAT_ICON: Record<Stat, IconName> = { strong: 'muscle', quick: 'runner', clever: 'brain' };

function SeatDevice({ info, onGone }: { info: SeatInfo; onGone: () => void }) {
  const [s, dispatch] = useReducer(seatAfter, info, seatStart);
  const [link, setLink] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [tab, setTab] = useState<'turn' | Side>('turn');
  const [side, setSide] = useState<Side>('hero');
  const skin = skinFor((Object.hasOwn(THEMES, info.themeId) ? info.themeId : 'fantasy') as ThemeId);
  useSkin(skin);

  useEffect(() => {
    const source = new EventSource(seatStreamUrl(process.env.NEXT_PUBLIC_API_ORIGIN ?? ''), {
      withCredentials: true,
    });
    // A blip that reconnects within RECONNECT_GRACE_MS keeps "● Live", so the pill doesn't flicker.
    let blip: ReturnType<typeof setTimeout> | undefined;
    source.onopen = () => {
      clearTimeout(blip);
      setLink('live');
    };
    // A closed source got 204/401: the seat was freed or its time ran out (a 204 after the end
    // follows `table_ended`, which already shows the end).
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) return onGone();
      clearTimeout(blip);
      blip = setTimeout(() => setLink('reconnecting'), RECONNECT_GRACE_MS);
    };
    source.onmessage = (m: MessageEvent<string>) => {
      let msg: TableStreamEvent;
      try {
        msg = JSON.parse(m.data) as TableStreamEvent;
      } catch {
        return; // a broken frame is skipped, never a crashed seat
      }
      if (msg.type === 'tool_event' && msg.event.type === 'table_ended') source.close();
      dispatch(msg);
    };
    return () => {
      clearTimeout(blip);
      source.close();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- one stream per seat

  const hero = myHero(s, info.heroId);
  const ask = askOf(s, info.heroId);
  const acts = useSeatActions(s.game, info.heroId, info.realDice, ask.kind === 'asking');
  const mine = ask.kind === 'asking' && ask.mine;
  const owed = !!levelUpOf(s.game, hero);
  const arch = hero
    ? (s.game?.campaign.archetypes.find((a) => a.archetype === hero.archetype)?.themedName ?? ARCHETYPE[hero.archetype]) // prettier-ignore
    : null;
  const pick = (id: 'turn' | Side) => {
    setTab(id);
    if (id !== 'turn') setSide(id);
  };

  return (
    <div className="seat">
      <header className="seat-who">
        <Portrait icon={hero ? portraitOf(hero.archetype, skin) : 'mobile-phone'} size={52} />
        <div className="seat-who-text">
          <h1>
            {hero ? hero.name : `Seat ${info.seatNo}`}
            {arch && <span className="seat-arch"> · {arch}</span>}
          </h1>
          <p className="seat-stats">
            {hero ? (
              <>
                <span>
                  <Icon name="heart" /> HP {hero.hp}/{hero.hpMax}
                </span>
                <span>
                  <Icon name="coin" /> Gold {hero.gold}
                </span>
                <span>
                  <Icon name="star" /> Tokens {hero.tokens}
                </span>
              </>
            ) : (
              <span>{info.title}</span>
            )}
          </p>
        </div>
        <span className={link === 'live' ? 'seat-live seat-live-on' : 'seat-live'} role="status">
          {link === 'live' ? '● Live' : link === 'connecting' ? '○ Connecting…' : '○ Reconnecting…'}
        </span>
      </header>

      <div className="seat-cols">
        <section
          id="seat-turn"
          className={tab === 'turn' ? 'seat-turn seat-on' : 'seat-turn'}
          aria-label="Your turn"
        >
          <LevelUpCard game={s.game} hero={hero} open={!!s.round} />
          <Turn info={info} s={s} heroName={hero?.name} acts={acts} />
        </section>
        <section
          className={tab === 'turn' ? 'seat-side' : 'seat-side seat-on'}
          aria-label={
            TABS.find((t) => t.id === side)!.long ?? TABS.find((t) => t.id === side)!.label
          }
        >
          <div className="seat-seg" role="group" aria-label="Sections">
            {TABS.slice(1).map((t) => (
              <button
                key={t.id}
                type="button"
                className="seat-tab"
                aria-pressed={side === t.id}
                onClick={() => pick(t.id)}
              >
                <Icon name={t.icon} /> {t.long ?? t.label}
              </button>
            ))}
          </div>
          {side === 'dice' && <DicePanel s={s} acts={acts} realDice={info.realDice} />}
          {side === 'hero' && <HeroPanel s={s} heroId={info.heroId} acts={acts} mine={mine} />}
          {side === 'story' && <StoryPanel s={s} />}
        </section>
      </div>

      <nav className="seat-tabs" aria-label="Sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="seat-tab"
            aria-label={`${t.long ?? t.label}${t.id === 'turn' && owed ? ', level up waiting' : ''}`}
            aria-pressed={tab === t.id}
            onClick={() => pick(t.id)}
          >
            <Icon name={t.icon} size={22} />
            {/* The level-up card is in the Turn tab: a cue from the other tabs. */}
            <span>
              {t.label}
              {t.id === 'turn' && owed && <Icon name="sparkles" size={16} />}
            </span>
          </button>
        ))}
      </nav>
    </div>
  );
}

const PROBLEM = {
  denied: 'The mic is blocked. Ask a grown-up to allow it, or type instead.',
  failed: 'The mic didn’t catch that. Try again, or type instead.',
};

const SEND_AFTER_MS = 600;
/** §4.8 "Your turn on a device". */
const YOUR_TURN_MS = 1500;
const YOUR_TURN_BUZZ_MS = 200;

/** The seat's draft and Ready for the open round; false when refused (the DM is writing) or lost. */
async function sendAction(text: string, ready: boolean, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch('/api/seat/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, ready: ready && text.trim().length > 0 }),
      signal,
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The Turn tab: what the DM asks, the mic, the draft, suggestions and "I'm ready!". */
function Turn({
  info,
  s,
  heroName,
  acts,
}: {
  info: SeatInfo;
  s: Seat;
  heroName?: string;
  acts: SeatActs;
}) {
  // prettier-ignore
  const ask = askOf(s, info.heroId);
  const hero = myHero(s, info.heroId);
  const now = useNow();
  const mic = useListen(info.mic);
  // Never `listen()` for a kid without the mic (see useListen).
  const rec = () => (info.mic ? listen() : null);
  const [draft, setDraft] = useState('');
  const [ready, setReady] = useState(false);
  /** The newest send to the round failed (shown by Ready). */
  const [missed, setMissed] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const showMic = info.mic && mic.available;

  // Whether the newest round asked this device; kept through `writing` (which clears the round).
  const asked = s.round ? s.round.heroes[info.heroId ?? ''] !== 'waiting' : null;
  const [wasAsked, setWasAsked] = useState(true);
  if (asked !== null && asked !== wasAsked) setWasAsked(asked);

  // The round went to the DM (or the session ended, or the hero is knocked out): its draft is done
  // with. A device the round didn't ask keeps its draft for its own turn.
  const out = ask.kind === 'out';
  // A pause (F67) drops the round's drafts on the server too.
  const done = s.writing || s.ended || out || s.paused;
  const [wasDone, setWasDone] = useState(done);
  if (done !== wasDone) {
    setWasDone(done);
    if (done && (wasAsked || s.ended || out || s.paused)) {
      setDraft('');
      setReady(false);
      setMissed(false);
    }
  }

  // "Your turn!" for 1.5 s and a 200 ms buzz when a fight or a spotlight comes to this device.
  const myTurn = ask.kind === 'asking' && ask.mine && ask.mode !== 'party';
  const [turnShown, setTurnShown] = useState(false);
  const [banner, setBanner] = useState(false);
  if (myTurn !== turnShown) {
    setTurnShown(myTurn);
    if (myTurn) setBanner(true);
  }
  useEffect(() => {
    if (!banner) return;
    navigator.vibrate?.(YOUR_TURN_BUZZ_MS);
    const t = setTimeout(() => setBanner(false), YOUR_TURN_MS);
    return () => clearTimeout(t);
  }, [banner]);
  useEffect(() => {
    if (done && info.mic) listen().stop();
  }, [done, info.mic]);

  // The round hears the draft and Ready shortly after they settle (so the 60 s timer resolves with
  // the words so far), only when they differ from what it has: a new round starts empty. A refused
  // or lost send un-readies and says so, so the kid can tap again. A newer send cancels an older one.
  const round = ask.kind === 'asking' ? ask.endsAt : null;
  const sent = useRef({ round: null as string | null, key: '' });
  useEffect(() => {
    if (!round) return;
    const key = JSON.stringify([draft.trim(), ready]);
    if (key === (sent.current.round === round ? sent.current.key : JSON.stringify(['', false]))) return; // prettier-ignore
    const abort = new AbortController();
    const t = setTimeout(() => {
      void sendAction(draft, ready, abort.signal).then((ok) => {
        if (abort.signal.aborted) return;
        setMissed(!ok);
        if (ok) sent.current = { round, key };
        else if (ready) setReady(false);
      });
    }, SEND_AFTER_MS);
    return () => {
      clearTimeout(t);
      abort.abort();
    };
  }, [draft, ready, round]);

  const edit = (text: string) => {
    setDraft(text.slice(0, DEMO_TEXT_MAX));
    setReady(false);
  };
  const talk = () => {
    if (mic.listening) return rec()?.finish();
    setReady(false);
    rec()?.start(draft, setDraft);
  };
  const fix = () => {
    rec()?.stop();
    const el = box.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  };

  if (ask.kind === 'ended')
    return (
      <Panel className="seat-ask" role="status">
        <p className="seat-q">This adventure session is over. Thanks for playing!</p>
      </Panel>
    );
  if (ask.kind === 'paused')
    return (
      <Panel className="seat-ask" role="status">
        <p className="seat-q">
          <Icon name="family" /> {TABLE_PAUSE.title}
        </p>
        <small>{TABLE_PAUSE.text}</small>
      </Panel>
    );
  // Before the game exists (F64) the seat's name is its new hero's, from the seat list.
  const mine = s.seats.find((x) => x.seatNo === info.seatNo);
  if (ask.kind === 'lobby')
    return (
      <Panel className="seat-ask">
        <small>
          <Icon name="scroll" /> {info.title}
        </small>
        <p className="seat-q">
          {(heroName ?? mine?.name)
            ? `You’re ${heroName ?? mine?.name}!`
            : `You’re in Seat ${info.seatNo}!`}
        </p>
        {!info.started && !s.game && mine?.heroId ? (
          <>
            <small>When everyone at the table has a hero, tap Start.</small>
            <StartPanel seats={s.seats} />
          </>
        ) : (
          <small>Look at the table screen: the adventure starts there.</small>
        )}
        <p role="status" className="seat-notice">
          {s.notice && (
            <>
              <Icon name="mobile-phone" /> {s.notice}
            </>
          )}
        </p>
      </Panel>
    );

  // A knocked-out hero can't act until a friend helps (§4.8 states): the card alone.
  if (ask.kind === 'out')
    return (
      <Panel className="seat-ask" role="status">
        <p className="seat-q">
          <Icon name="dizzy" /> Knocked out: a friend can help you up
        </p>
      </Panel>
    );

  const asking = ask.kind === 'asking';
  const locked = asking && !ask.mine;
  // Why the last words were held back (F67): our note, on this device only.
  const held = noteOf(s, info.heroId);
  const heldNote = held && (
    <p className="seat-note seat-held" role="status">
      <Icon name="raised-hand" /> {held}
    </p>
  );
  const lead = !asking
    ? ask.kind === 'writing' ? 'The DM is writing…' : 'The DM is telling the story'
    : ask.mode === 'combat' ? 'It’s your turn in the fight!'
    : ask.mode === 'spotlight' ? 'The spotlight is on you!'
    : 'The DM asks everyone:'; // prettier-ignore
  const draftBox = (
    <div className="seat-draft">
      <textarea
        ref={box}
        className="field"
        rows={2}
        value={draft}
        maxLength={DEMO_TEXT_MAX}
        aria-label="What you do. You can fix it before sending."
        aria-describedby="seat-count"
        placeholder={showMic ? 'Tap the mic, or type what you do…' : 'Type what you do…'}
        onChange={(e) => edit(e.target.value)}
      />
      <div className="seat-draft-row">
        {draft && (
          <>
            <Button size="sm" icon="pencil" onClick={fix}>
              Fix a word
            </Button>
            <Button
              size="sm"
              icon="wastebasket"
              onClick={() => {
                rec()?.stop();
                edit('');
              }}
            >
              Clear
            </Button>
          </>
        )}
        <small id="seat-count" className="seat-count">
          {locked ? 'Sends when it’s your turn · ' : ''}
          {draft.length}/{DEMO_TEXT_MAX}
        </small>
      </div>
    </div>
  );
  const micButton = showMic && (
    <button
      type="button"
      className={`seat-mic${mic.listening ? ' seat-mic-on' : ''}${locked ? ' seat-mic-small' : ''}`}
      aria-pressed={mic.listening}
      aria-label={locked ? 'Tap to talk' : undefined} // a fixed name: aria-pressed says listening
      onClick={talk}
    >
      <Icon name="mic" size={locked ? 28 : 44} />
      {!locked && (mic.listening ? 'Listening… tap to stop' : 'Tap to talk')}
    </button>
  );
  const micProblem = showMic && mic.problem && (
    <p className="seat-note" role="alert">
      <Icon name="raised-hand" /> {PROBLEM[mic.problem]}
    </p>
  );

  // Not this device's turn (a fight's order, or another hero's spotlight): plan the move.
  if (locked) {
    const pills = orderPills(s, info.heroId);
    const who = ask.asked.join(' and ');
    return (
      <>
        <Panel as="section" className="seat-ask seat-lock" role="status" aria-label="The DM">
          <h2 className="seat-lock-title">
            {ask.mode === 'combat' ? (
              <>
                <Icon name="swords" /> {who}’s turn
              </>
            ) : (
              <>
                <Icon name="flashlight" /> Spotlight: {who}
              </>
            )}
          </h2>
          <p className="seat-lock-sub">
            {ask.next
              ? 'You’re next!'
              : ask.mode === 'combat'
                ? 'Watch the fight'
                : `Listen to ${who}`}
          </p>
          {pills.length > 0 && (
            <ul className="seat-order" aria-label="Fight order">
              {pills.map((p, i) => (
                <li
                  key={`${p.name}-${i}`}
                  className={`seat-pill${p.now ? ' seat-pill-now' : ''}${p.me ? ' seat-pill-me' : ''}`}
                >
                  {p.now && <Icon name="play" />} {p.me ? 'You' : p.name}
                  {p.done && ' ✓'}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {heldNote}
        <RollArea acts={acts} id="seat-roll-turn" />
        <ActNote acts={acts} />
        <p className="seat-note">
          <Icon name="memo" /> Plan your move while you wait
        </p>
        <div className="seat-locked-draft">
          {micButton}
          {draftBox}
        </div>
        {micProblem}
        <div className="seat-spacer" />
        <ActionRow game={s.game} hero={hero} mine={false} acts={acts} onMove={() => {}} />
        <p className="seat-note">
          <Icon name="lock" /> Potions, tokens and moves unlock on your turn.
        </p>
        <div className="seat-ready">
          <Button variant="primary" size="xl" icon="lock" disabled>
            Send on your turn
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      {banner && (
        <p className="seat-yourturn" role="status">
          Your turn!
        </p>
      )}
      <Panel as="section" className="seat-ask" aria-label="The DM">
        <small>
          <Icon name="scroll" /> {lead}
        </small>
        <p className="seat-q" aria-live="polite">
          {asking ? 'What do you do?' : 'Watch the table screen'}
        </p>
        <small>
          {asking ? (
            <>
              <Icon name="stopwatch" /> {secondsLeft(ask.endsAt, now)} s left
              {ask.thinking.length > 0 && ` · ${thinkingLine(ask.thinking)}`}
            </>
          ) : (
            'Plan your next move while you wait'
          )}
        </small>
      </Panel>

      {asking && heldNote}
      {asking && <RollArea acts={acts} id="seat-roll-turn" />}
      {micButton}
      {micProblem}
      {draftBox}

      {asking &&
        !acts.card &&
        s.choices.map((c) => (
          <Button
            key={c.text}
            icon={CHOICE_ICON[c.icon]}
            aria-pressed={draft === c.text}
            onClick={() => edit(c.text)}
          >
            {c.text}
          </Button>
        ))}

      {asking && (
        <ActionRow
          game={s.game}
          hero={hero}
          mine={ask.mine}
          acts={acts}
          onMove={(name) => edit(withMove(draft, name, DEMO_TEXT_MAX))}
        />
      )}
      {asking && <ActNote acts={acts} />}
      <div className="seat-spacer" />
      {asking && (
        // Sticky, so the main action stays on screen when the Turn tab scrolls (150% text).
        <div className="seat-ready">
          {!draft.trim() && (
            <p className="seat-note">
              Say or type what you do, then tap {ask.mode === 'party' ? 'I’m ready' : 'Send'}.
            </p>
          )}
          {missed && (
            <p className="seat-note" role="status">
              <Icon name="raised-hand" /> The DM didn’t get that. Tap{' '}
              {ask.mode === 'party' ? 'I’m ready' : 'Send'} again.
            </p>
          )}
          {/* The label says the state, so no aria-pressed as well (it would be announced twice). */}
          <Button
            variant="primary"
            size="xl"
            icon="check"
            disabled={!draft.trim()}
            onClick={() => {
              if (mic.listening) rec()?.finish();
              setReady((r) => !r);
            }}
          >
            {ask.mode === 'party'
              ? ready
                ? 'Ready! Tap to change'
                : 'I’m ready!'
              : ready
                ? 'Sent! Tap to change'
                : 'Send my move'}
          </Button>
        </div>
      )}
    </>
  );
}

function DicePanel({ s, acts, realDice }: { s: Seat; acts: SeatActs; realDice: boolean }) {
  return (
    <>
      {acts.card && (
        // On a tablet the Turn column, always in view, holds the roll (one card, not two).
        <div className="seat-dice-roll">
          <RollArea acts={acts} id="seat-roll-dice" />
        </div>
      )}
      <Panel className="seat-card">
        <h2>
          <Icon name="game-die" /> Dice
        </h2>
        {acts.card ? (
          <p className="seat-tablet-only">The DM asks for a roll: roll in the Turn column.</p>
        ) : (
          <p>No roll right now. When the DM asks for one, it shows up here.</p>
        )}
        <p>
          {realDice
            ? 'You roll real dice: roll your d20 on the table, then tap the number you got.'
            : 'Tap Roll and the dice roll on the screen.'}
        </p>
        {s.lastRoll && (
          <p>
            Last roll: <b>{s.lastRoll.line}</b> · {s.lastRoll.detail}
          </p>
        )}
      </Panel>
      <ActNote acts={acts} />
    </>
  );
}

function HeroPanel({
  s,
  heroId,
  acts,
  mine,
}: {
  s: Seat;
  heroId: string | null;
  acts: SeatActs;
  mine: boolean;
}) {
  // prettier-ignore
  const hero = myHero(s, heroId);
  const moves = movesOf(s.game, hero);
  const gear = gearOf(s.game, hero);
  return (
    <>
      <Panel className="seat-card">
        <h2>Stats</h2>
        {hero ? (
          <>
            <div className="seat-tiles">
              {(Object.keys(STAT) as Stat[]).map((k) => (
                <div key={k}>
                  <b>{hero.stats[k] < 0 ? `−${-hero.stats[k]}` : `+${hero.stats[k]}`}</b>
                  <small>
                    <Icon name={STAT_ICON[k]} /> {STAT[k]}
                  </small>
                </div>
              ))}
            </div>
            <p className="seat-hp">
              <HpBar hp={hero.hp} max={hero.hpMax} />
              <span>
                <Icon name="shield" /> Defense {hero.defense}
              </span>
            </p>
          </>
        ) : (
          <p>Your hero arrives when the adventure starts.</p>
        )}
      </Panel>
      {hero && moves.length > 0 && (
        <Panel className="seat-card">
          <h2>Moves</h2>
          <ul className="seat-moves">
            {moves.map((m) => (
              <li key={m.id}>
                <span>
                  <Icon name={m.shield ? 'shield' : 'sparkles'} /> <b>{m.name}</b>{' '}
                  <span className="seat-muted">· {m.when}</span>
                </span>
                {m.left !== null && (
                  <span className="seat-uses">
                    {m.left} left
                    <span aria-hidden="true">
                      {Array.from({ length: m.max }, (_, i) => (
                        <i key={i} className={i < m.left! ? 'seat-pip seat-pip-on' : 'seat-pip'} />
                      ))}
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {hero && (
        <Panel className="seat-card">
          <h2>Gear</h2>
          {gear.names.length > 0 && <p>{gear.names.join(' · ')}</p>}
          <p className="seat-gear-counts">
            <span>
              <Icon name="test-tube" /> Potions {gear.potions}
            </span>
            <span>
              <Icon name="coin" /> Gold {hero.gold}
            </span>
            <span>
              <Icon name="star" /> Tokens {hero.tokens}
            </span>
          </p>
        </Panel>
      )}
      {hero && (gear.potions > 0 || hero.tokens > 0) && (
        <>
          <div className="seat-acts seat-acts-2">
            <Button
              icon="test-tube"
              disabled={!mine || !gear.potions || !!acts.busy}
              loading={acts.busy === 'potion'}
              onClick={() => void acts.act('potion')}
            >
              Drink potion{gear.potions ? '' : ' (none left)'}
            </Button>
            <Button
              icon="star"
              disabled={!mine || !hero.tokens || !!acts.busy}
              loading={acts.busy === 'token'}
              onClick={() => void acts.act('token')}
            >
              Spend a token{hero.tokens ? '' : ' (none left)'}
            </Button>
          </div>
          {mine ? (
            <ActNote acts={acts} />
          ) : (
            <p className="seat-note">
              <Icon name="lock" /> Potions and tokens unlock on your turn or when the DM asks.
            </p>
          )}
        </>
      )}
      <Panel className="seat-card">
        <h2>Text size</h2>
        <TextSizeControl />
      </Panel>
    </>
  );
}

/** Story so far: every checked reply, and the quest log, all from the player projection. */
function StoryPanel({ s }: { s: Seat }) {
  const quest = questOf(s.game);
  return (
    <>
      {s.game && (
        <Panel className="seat-card">
          <h2>
            <Icon name="map" /> Chapter map
          </h2>
          <ChapterMap game={s.game} width={320} />
        </Panel>
      )}
      {quest?.chapter && (
        <Panel className="seat-card">
          <h2>
            <Icon name="memo" /> Quest
          </h2>
          <p>
            <b>
              Chapter {quest.chapter.number}: {quest.chapter.title}
            </b>
          </p>
          <p>{quest.chapter.goal}</p>
          {quest.place && <p>Now: {quest.place}</p>}
          {quest.clues.length > 0 && (
            <>
              <h3 className="seat-sub">
                <Icon name="magnifier" /> Clues
              </h3>
              <ul className="seat-list">
                {quest.clues.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </>
          )}
          {quest.people.length > 0 && (
            <>
              <h3 className="seat-sub">
                <Icon name="speech" /> People you met
              </h3>
              <ul className="seat-list">
                {quest.people.map((n) => (
                  <li key={n.name}>
                    <b>{n.name}</b>: {n.short}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
      )}
      <Panel className="seat-card seat-story">
        <h2>
          <Icon name="scroll" /> Story so far
        </h2>
        {s.story.length ? (
          s.story.map((text, i) => <p key={i}>{text}</p>)
        ) : (
          <p>The story starts on the table screen.</p>
        )}
      </Panel>
    </>
  );
}

/**
 * Before Chapter 1 (§4.5 steps 3–4, F64): once every joined seat has a hero, any of them starts the
 * game; a kid alone at the table is offered the AI companion. The stream then brings the game.
 */
function StartPanel({ seats }: { seats: SeatView[] }) {
  const joined = seats.filter((x) => x.taken);
  const making = joined.filter((x) => !x.heroId).map((x) => `Seat ${x.seatNo}`);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function start(companion: boolean) {
    setBusy(true);
    setProblem(null);
    const r = await fetch('/api/seat/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companion }),
    }).catch(() => null);
    setBusy(false);
    const error = (await r?.json().catch(() => null))?.error as string | undefined;
    if (r?.status === 204 || error === 'game_started') return; // the stream brings the game
    setProblem(
      error === 'heroes_unfinished' || error === 'not_solo'
        ? 'Someone else just joined. Wait for their hero, then start.'
        : 'We couldn’t reach the table. Try again.',
    );
  }

  return (
    <div className="seat-start">
      {making.length ? (
        <p role="status">
          <Icon name="hourglass" /> Waiting for {making.join(', ')} to make a hero…
        </p>
      ) : joined.length === 1 ? (
        <>
          <p>Playing on your own? An AI friend can come along and help.</p>
          <Button
            variant="primary"
            size="xl"
            icon="handshake"
            loading={busy}
            onClick={() => start(true)}
          >
            Start with an AI friend
          </Button>
          <Button icon="play" disabled={busy} onClick={() => start(false)}>
            Start on my own
          </Button>
        </>
      ) : (
        <Button variant="primary" size="xl" icon="play" loading={busy} onClick={() => start(false)}>
          Everyone’s here: start!
        </Button>
      )}
      {problem && (
        <p role="alert" className="demo-help demo-help-error">
          <Icon name="raised-hand" /> {problem}
        </p>
      )}
    </div>
  );
}
