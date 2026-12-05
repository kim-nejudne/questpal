'use client';
// `/seat`, the player device (spec §4.1, §4.6, §4.8, F60; mock `mocks-src/seat.html`, phone explore
// and tablet). The seat cookie finds the seat (`GET /api/seat`); the seat's own stream (straight to
// the API host) carries the table's messages projected for this seat's hero, reduced by `seatAfter`.
// The kid drafts an action by mic (only when the parent enabled it, §10.4) or by typing, can tap a
// suggestion, and taps "I'm ready!"; the draft and Ready go to the round (`POST /api/seat/action`,
// F61). SPEC-QUESTION: DECISIONS 80, 81.
import {
  DEMO_TEXT_MAX,
  skinFor,
  THEMES,
  type SeatInfo,
  type Stat,
  type TableStreamEvent,
  type ThemeId,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useReducer, useRef, useState } from 'react';
import { Button } from '../../components/button';
import { HpBar } from '../../components/hp-bar';
import { CHOICE_ICON, Icon, type IconName } from '../../components/icon';
import { Panel } from '../../components/panel';
import { Portrait } from '../../components/portrait';
import { TextSizeControl } from '../../components/text-size-control';
import { seatStreamUrl } from '../../lib/join';
import { listen, useListen } from '../../lib/listen';
import { askOf, myHero, seatAfter, seatStart, thinkingLine, type Seat } from '../../lib/seat';
import { secondsLeft } from '../../lib/tv';
import { useNow } from '../../lib/use-now';
import { ARCHETYPE, portraitOf } from '../demo/archetypes';
import { STAT } from '../demo/play/chips';
import { useSkin } from '../demo/skin';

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
          <Turn info={info} s={s} heroName={hero?.name} />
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
          {side === 'dice' && <DicePanel s={s} />}
          {side === 'hero' && <HeroPanel s={s} heroId={info.heroId} />}
          {side === 'story' && <StoryPanel s={s} />}
        </section>
      </div>

      <nav className="seat-tabs" aria-label="Sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className="seat-tab"
            aria-label={t.long ?? t.label}
            aria-pressed={tab === t.id}
            onClick={() => pick(t.id)}
          >
            <Icon name={t.icon} size={22} />
            {t.label}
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
function Turn({ info, s, heroName }: { info: SeatInfo; s: Seat; heroName?: string }) {
  const ask = askOf(s, info.heroId);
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

  // The round went to the DM (or the session ended): this round's draft is done with.
  const done = s.writing || s.ended;
  const [wasDone, setWasDone] = useState(done);
  if (done !== wasDone) {
    setWasDone(done);
    if (done) {
      setDraft('');
      setReady(false);
      setMissed(false);
    }
  }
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
  if (ask.kind === 'lobby')
    return (
      <Panel className="seat-ask">
        <small>
          <Icon name="scroll" /> {info.title}
        </small>
        <p className="seat-q">
          {heroName ? `You’re ${heroName}!` : `You’re in Seat ${info.seatNo}!`}
        </p>
        <small>Look at the table screen: the adventure starts there.</small>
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
  const lead = asking ? 'The DM asks everyone:' : ask.kind === 'writing' ? 'The DM is writing…' : 'The DM is telling the story'; // prettier-ignore
  return (
    <>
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

      {showMic && (
        <button
          type="button"
          className={mic.listening ? 'seat-mic seat-mic-on' : 'seat-mic'}
          aria-pressed={mic.listening}
          onClick={talk}
        >
          <Icon name="mic" size={44} />
          {mic.listening ? 'Listening… tap to stop' : 'Tap to talk'}
        </button>
      )}
      {showMic && mic.problem && (
        <p className="seat-note" role="alert">
          <Icon name="raised-hand" /> {PROBLEM[mic.problem]}
        </p>
      )}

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
            {draft.length}/{DEMO_TEXT_MAX}
          </small>
        </div>
      </div>

      {asking &&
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

      <div className="seat-spacer" />
      {asking && (
        // Sticky, so the main action stays on screen when the Turn tab scrolls (150% text).
        <div className="seat-ready">
          {!draft.trim() && (
            <p className="seat-note">Say or type what you do, then tap I’m ready.</p>
          )}
          {missed && (
            <p className="seat-note" role="status">
              <Icon name="raised-hand" /> The DM didn’t get that. Tap I’m ready again.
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
            {ready ? 'Ready! Tap to change' : 'I’m ready!'}
          </Button>
        </div>
      )}
    </>
  );
}

function DicePanel({ s }: { s: Seat }) {
  return (
    <Panel className="seat-card">
      <h2>
        <Icon name="game-die" /> Dice
      </h2>
      <p>No roll right now. When the DM asks for one, it shows up here.</p>
      {s.lastRoll && (
        <p>
          Last roll: <b>{s.lastRoll.line}</b> · {s.lastRoll.detail}
        </p>
      )}
    </Panel>
  );
}

function HeroPanel({ s, heroId }: { s: Seat; heroId: string | null }) {
  const hero = myHero(s, heroId);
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
      <Panel className="seat-card">
        <h2>Text size</h2>
        <TextSizeControl />
      </Panel>
    </>
  );
}

function StoryPanel({ s }: { s: Seat }) {
  return (
    <Panel className="seat-card seat-story">
      <h2>
        <Icon name="scroll" /> Story so far
      </h2>
      {s.replies.length ? (
        s.replies.map((r) => <p key={r.id}>{r.text}</p>)
      ) : (
        <p>The story starts on the table screen.</p>
      )}
    </Panel>
  );
}
