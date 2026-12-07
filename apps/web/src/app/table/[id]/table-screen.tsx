'use client';
// `/table/:id`, the TV table screen (spec §4.6, §4.8, F59; mock `mocks-src/table.html`, explore and
// combat, F62).
// Opening it makes or resumes the table session (F57); the table's stream (straight to the API host)
// drives everything else through `tvAfter`. The screen shows only what the stream and the table
// carry: engine state through the projection, checked replies only.
import {
  skinFor,
  TABLE_PAUSE,
  type Condition,
  type FamilyView,
  type PlayerGame,
  type PlayerHero,
  type SeatView,
  type TableStreamEvent,
  type TableView,
  type ThemeId,
} from '@questpal/shared';
import Link from 'next/link';
import { useEffect, useReducer, useRef, useState } from 'react';
import { Button } from '../../../components/button';
import { ChapterMap } from '../../../components/chapter-map';
import { Die } from '../../../components/die';
import { HpBar } from '../../../components/hp-bar';
import { Icon, type IconName } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { Portrait } from '../../../components/portrait';
import { TextSizeControl } from '../../../components/text-size-control';
import { errorOf, familyApi } from '../../../lib/family-api';
import { readAloud, useReadAloud } from '../../../lib/speech';
import { tableStreamUrl } from '../../../lib/table';
import {
  cardState,
  chapterEnd,
  monsterName,
  orderNames,
  roundLine,
  secondsLeft,
  turnOf,
  tvAfter,
  tvStart,
  type CardState,
  type Tv,
} from '../../../lib/tv';
import { useNow } from '../../../lib/use-now';
import { portraitOf } from '../../demo/archetypes';
import { useSkin } from '../../demo/skin';
import { NotReady, PinInput } from '../../family/family-panel';
import { JoinCard } from './join-card';
import { TvStory } from './tv-story';

type Load =
  | { state: 'loading' | 'signed-out' | 'no-family' | 'error' }
  | { state: 'missing' }
  | { state: 'ready'; table: TableView };

async function openTable(playthroughId: string): Promise<Load> {
  const r = await familyApi('/tables', { playthroughId }).catch(() => null);
  if (r?.status === 401) return { state: 'signed-out' };
  if (r?.status === 403) return { state: 'no-family' };
  if (r?.status === 404 || r?.status === 400) return { state: 'missing' };
  if (r?.status !== 201) return { state: 'error' };
  return { state: 'ready', table: r.body as TableView };
}

export function TableScreen({ playthroughId }: { playthroughId: string }) {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const retry = async () => setLoad(await openTable(playthroughId));

  useEffect(() => {
    void openTable(playthroughId).then(setLoad);
  }, [playthroughId]);

  if (load.state === 'ready') return <TvScreen table={load.table} />;
  return (
    <main className="account-page family-page">
      <h1>Table</h1>
      {load.state === 'missing' ? (
        <Panel className="account-done">
          <p>
            This playthrough isn’t open for your family. Start or continue one from the library.
          </p>
          <Link className="btn btn-primary" href="/family/library">
            Family library
          </Link>
        </Panel>
      ) : (
        <NotReady load={load} retry={retry} />
      )}
    </main>
  );
}

const STATE: Record<CardState, { icon: IconName; word: string; ok?: true }> = {
  waiting: { icon: 'zzz', word: 'Waiting' },
  thinking: { icon: 'writing-hand', word: 'Thinking…' },
  ready: { icon: 'check', word: 'Ready', ok: true },
  turn: { icon: 'play', word: 'Your turn' },
  next: { icon: 'hourglass', word: 'Next' },
  watching: { icon: 'eyes', word: 'Watching' },
  spotlight: { icon: 'flashlight', word: 'Spotlight' },
  listening: { icon: 'eyes', word: 'Listening' },
};
/** A monster's condition in words, never its HP (§4.6, DESIGN.md "Monster card"). */
const CONDITION: Record<Condition, IconName> = {
  Fine: 'muscle',
  Scratched: 'bandage',
  Wobbly: 'dizzy-face',
  'Ready to run': 'runner',
};

/** DESIGN.md "Die": the TV center die stays 2 s (`--dur-big-die`). */
const BIG_DIE_MS = 2000;

function TvScreen({ table }: { table: TableView }) {
  const [tv, dispatch] = useReducer(tvAfter, table, tvStart);
  const [link, setLink] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const speech = useReadAloud();
  const now = useNow();
  const settings = useRef<HTMLDialogElement>(null);
  const game = tv.game;
  useSkin(game ? skinFor(game.campaign.meta.themeId as ThemeId) : null);

  useEffect(() => {
    const source = new EventSource(
      tableStreamUrl(process.env.NEXT_PUBLIC_API_ORIGIN ?? '', table.id),
      { withCredentials: true },
    );
    source.onopen = () => setLink('live');
    source.onerror = () => setLink('reconnecting');
    source.onmessage = (m: MessageEvent<string>) => {
      let msg: TableStreamEvent;
      try {
        msg = JSON.parse(m.data) as TableStreamEvent;
      } catch {
        return; // a broken frame is skipped, never a crashed table
      }
      dispatch(msg);
    };
    return () => source.close();
  }, [table.id]);

  // Read-aloud is the family's table setting (D31); the 🔊 toggle here changes it. Nothing is
  // spoken before it is known, so a family that turned it off never hears a word.
  const [setting, setSetting] = useState(false);
  /** Resuming a paused table asks for the parent PIN when the family has one (F67). */
  const [pinSet, setPinSet] = useState(true);
  useEffect(() => {
    void familyApi('')
      .then((r) => {
        if (r.status !== 200) return;
        const { settings } = r.body as FamilyView;
        readAloud().setOn(settings.tableReadAloud);
        setPinSet(settings.pinSet);
      })
      .catch(() => {})
      .finally(() => setSetting(true));
  }, []);
  const toggleSpeech = () => {
    const ra = readAloud();
    ra.toggle();
    void familyApi('/settings', { tableReadAloud: ra.ui.on }, 'PATCH').catch(() => {});
  };

  // Each checked reply is spoken once it arrives (only checked replies reach the table's stream).
  const newest = tv.replies.at(-1);
  useEffect(() => {
    if (newest && setting) readAloud().pass(newest.text);
  }, [newest, setting]);

  // Each new roll shows the big center die for 2 s (DESIGN.md "Die"); the Last roll card has its words.
  // shortcut: a page load replays the session, so its newest roll shows again; add a replay marker to the stream if that bothers.
  const [dieFor, setDieFor] = useState(0);
  const [bigDie, setBigDie] = useState(false);
  if (tv.rolls !== dieFor) {
    setDieFor(tv.rolls);
    setBigDie(true);
  }
  useEffect(() => {
    if (!bigDie) return;
    const t = setTimeout(() => setBigDie(false), BIG_DIE_MS);
    return () => clearTimeout(t);
  }, [bigDie, dieFor]);

  const chapter = game?.campaign.chapters.find((c) => c.id === game.chapterId);
  const ended = chapterEnd(tv);
  const open = !tv.ended && tv.seats.some((s) => !s.taken);
  const lobby = !tv.replies.length && !tv.writing;
  const speaker = speech.on && !speech.blocked;

  return (
    <div className="tv">
      <header className="tv-top">
        <h1>{table.title}</h1>
        <span className="tv-chapter">
          {chapter ? `Chapter ${chapter.number} · ${chapter.title}` : `Session ${table.sessionNo}`}
        </span>
        {/* Only a problem is worth the couch's attention: nothing while live or after the end. */}
        <span className="tv-link" role="status">
          {tv.ended || link === 'live'
            ? ''
            : link === 'connecting'
              ? '○ Connecting…'
              : '○ Reconnecting…'}
        </span>
        {speech.available && speech.blocked && (
          // The browser wants a tap before it talks; this tap is it.
          <Button className="tv-btn" icon="point-up" onClick={() => readAloud().hearAgain()}>
            Tap to hear the DM
          </Button>
        )}
        {/* Hidden without voices: the table is then text only (§9.1a). */}
        {speech.available && (
          <Button
            className="tv-btn"
            icon={speaker ? 'speaker' : 'muted'}
            aria-pressed={speaker}
            onClick={toggleSpeech}
          >
            {speaker ? 'Reading aloud' : 'Read aloud off'}
            {speech.speaking && (
              <span className="waves" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            )}
          </Button>
        )}
        {speech.available && speech.replay && (
          <Button className="tv-btn" icon="repeat" onClick={() => readAloud().hearAgain()}>
            Hear again
          </Button>
        )}
        <Button className="tv-btn" onClick={() => settings.current?.showModal()}>
          Settings
        </Button>
      </header>

      <div className="tv-main">
        {tv.paused ? (
          // The form waits for the family's settings, so the PIN field never flashes in or out.
          <PauseCard tableId={table.id} pinSet={setting ? pinSet : null} />
        ) : (
          <TvStory
            replies={tv.replies}
            writing={tv.writing}
            spoken={speech.spoken}
            ended={tv.ended}
            empty={
              table.lastTime ? (
                <LastTime title={table.title} text={table.lastTime} />
              ) : open ? (
                <JoinCard table={table} now={now} big />
              ) : (
                <p className="tv-end">Everyone is here! The adventure starts soon.</p>
              )
            }
          />
        )}
        <aside className="tv-side">
          {/* The chapter end takes the map's place until everyone has picked (the side column is full). */}
          {ended ? (
            <Panel accent as="section" className="tv-card tv-levelup" aria-labelledby="tv-levelup">
              <h2 id="tv-levelup" className="tv-levelup-title">
                <Icon name="sparkles" /> Chapter {ended.number} complete!
              </h2>
              <p>
                Everyone levels up: <Icon name="heart" /> +2 max HP.
              </p>
              <p className="tv-muted">
                <Icon name="writing-hand" /> {ended.choosing.length} of {ended.seated} picking a
                level-up on their device: {ended.choosing.join(', ')}
              </p>
            </Panel>
          ) : (
            <MapCard game={game} />
          )}
          <Panel as="section" className="tv-card tv-dice" aria-labelledby="tv-roll">
            <Die value={tv.lastRoll?.die ?? '?'} size={120} />
            <div>
              <h2 id="tv-roll" className="tv-label">
                <Icon name="game-die" /> Last roll
              </h2>
              {tv.lastRoll ? (
                <>
                  <b>{tv.lastRoll.line}</b>
                  <span className="tv-muted">{tv.lastRoll.detail}</span>
                </>
              ) : (
                <span className="tv-muted">No rolls yet</span>
              )}
            </div>
          </Panel>
          {/* The recap holds the story panel, so the join card waits beside it. */}
          {open && (!lobby || table.lastTime) && <JoinCard table={table} now={now} />}
        </aside>
      </div>

      <WaitingRow tv={tv} now={now} lobby={lobby} />

      <ul className="tv-strip" aria-label="Party">
        {/* In a fight the strip is the fight: open seats make room for the monsters. */}
        {tv.seats
          .filter((s) => s.taken || !game?.combat)
          .map((s) => (
            <SeatCard key={s.seatNo} seat={s} tv={tv} />
          ))}
        {/* Heroes without a seat (the solo player's companion) are at the table too. */}
        {game?.heroes
          .filter((h) => !tv.seats.some((s) => s.heroId === h.id))
          .map((h) => (
            <HeroCard key={h.id} hero={h} game={game} tv={tv} />
          ))}
        {game?.combat?.monsters
          .filter((m) => m.status === 'active')
          .map((m) => (
            <li
              key={m.id}
              className={
                turnOf(tv)?.mode === 'combat' ? 'tv-hero tv-monster tv-dim' : 'tv-hero tv-monster'
              }
            >
              <Portrait icon="goblin" size={64} />
              <div className="tv-hero-text">
                <h3>{monsterName(game, m.monsterId)}</h3>
                <p className="tv-state">
                  <Icon name={CONDITION[m.condition]} /> {m.condition}
                </p>
              </div>
            </li>
          ))}
      </ul>

      {bigDie && tv.lastRoll && (
        <div key={dieFor} className="tv-bigdie" aria-hidden="true">
          <Die value={tv.lastRoll.die} size={200} />
        </div>
      )}

      <Settings
        ref={settings}
        table={table}
        seats={tv.seats}
        ended={tv.ended}
        onRemoved={(seatNo) =>
          dispatch({ type: 'tool_event', event: { type: 'seat_removed', seatNo } })
        }
      />
    </div>
  );
}

/**
 * "Last time on…" (§4.7 step 2): the last session's kid recap, stored when it ended and passed by
 * the output check; no model call. It holds the story panel until this session's first reply.
 */
function LastTime({ title, text }: { title: string; text: string }) {
  return (
    <section className="tv-lasttime" aria-labelledby="tv-lasttime">
      <h2 id="tv-lasttime">
        <Icon name="book" /> Last time on {title}…
      </h2>
      <p className="tv-reply">{text}</p>
    </section>
  );
}

function MapCard({ game }: { game: PlayerGame | null }) {
  return (
    <Panel as="section" className="tv-card tv-map" aria-labelledby="tv-map">
      <h2 id="tv-map" className="tv-label">
        <Icon name="map" /> Chapter map
      </h2>
      {game ? (
        <div className="tv-map-art">
          <ChapterMap game={game} />
        </div>
      ) : (
        <p className="tv-place tv-muted">The map appears when the adventure starts.</p>
      )}
    </Panel>
  );
}

const RING = 2 * Math.PI * 32;

function WaitingRow({ tv, now, lobby }: { tv: Tv; now: number; lobby: boolean }) {
  const line = roundLine(tv);
  const turn = turnOf(tv);
  const name = (id?: string) => tv.game?.heroes.find((h) => h.id === id)?.name ?? 'A hero';
  if (turn?.mode === 'combat')
    return (
      <div className="tv-wait" role="status">
        <span className="tv-banner">
          <Icon name="swords" /> {name(turn.asked[0])}’s turn!
        </span>
        <span className="tv-muted">Order: {orderNames(tv.game).join(' → ')}</span>
      </div>
    );
  if (line && tv.round) {
    const left = secondsLeft(tv.round.endsAt, now);
    const spotlight = turn?.mode === 'spotlight';
    return (
      <div className="tv-wait" role="status">
        <svg className="tv-ring" viewBox="0 0 76 76" aria-hidden="true">
          <circle cx="38" cy="38" r="32" className="tv-ring-track" />
          <circle
            cx="38"
            cy="38"
            r="32"
            className="tv-ring-fill"
            strokeDasharray={RING}
            strokeDashoffset={RING * (1 - left / 60)}
            transform="rotate(-90 38 38)"
          />
          <text x="38" y="45">
            {left} s
          </text>
        </svg>
        {spotlight ? (
          <span>
            <Icon name="flashlight" /> Spotlight: {turn.asked.map(name).join(' and ')}
          </span>
        ) : line.waiting.length ? (
          `Waiting for: ${line.waiting.join(', ')}`
        ) : (
          'Everyone is ready!'
        )}
        {(!spotlight || line.total > 1) && (
          <span className="tv-muted">
            · {line.ready} of {line.total} ready
          </span>
        )}
      </div>
    );
  }
  const joined = tv.seats.filter((s) => s.taken).length;
  if (!lobby && !tv.notice) return <div className="tv-wait" role="status" />;
  return (
    <div className="tv-wait" role="status">
      <Icon name="mobile-phone" />
      {tv.notice ?? 'Waiting for players…'}
      {lobby && (
        <span className="tv-muted">
          · {joined} of {tv.seats.length} joined
        </span>
      )}
    </div>
  );
}

function SeatCard({ seat, tv }: { seat: SeatView; tv: Tv }) {
  const hero = tv.game?.heroes.find((h) => h.id === seat.heroId);
  if (hero && tv.game) return <HeroCard hero={hero} game={tv.game} tv={tv} taken={seat.taken} />;
  if (!seat.taken)
    return (
      <li className="tv-hero tv-open">
        <b>＋ Seat {seat.seatNo} is open</b>
        {!tv.ended && <span>Scan the QR to join</span>}
      </li>
    );
  return (
    <li className="tv-hero">
      <Portrait icon="mobile-phone" size={80} />
      <div className="tv-hero-text">
        <h3>{seat.name ?? `Seat ${seat.seatNo}`}</h3>
        <p className="tv-state tv-ok">
          <Icon name="check" /> Joined
        </p>
      </div>
    </li>
  );
}

function HeroCard({
  hero,
  game,
  tv,
  taken,
}: {
  hero: PlayerHero;
  game: PlayerGame;
  tv: Tv;
  taken?: boolean;
}) {
  const skin = skinFor(game.campaign.meta.themeId as ThemeId);
  const arch = game.campaign.archetypes.find((a) => a.archetype === hero.archetype)?.themedName;
  const state = cardState(tv, hero.id);
  const s = state && STATE[state];
  // A fight lifts the card on turn and dims the rest (§4.8 TV cues).
  const fight = turnOf(tv)?.mode === 'combat';
  const cls = !fight ? 'tv-hero' : state === 'turn' || state === 'ready' ? 'tv-hero tv-active' : 'tv-hero tv-dim'; // prettier-ignore
  return (
    <li className={cls}>
      <Portrait icon={portraitOf(hero.archetype, skin)} size={80} />
      <div className="tv-hero-text">
        <h3>
          {hero.name} {arch && <span className="tv-arch">· {arch}</span>}
        </h3>
        <p className="tv-hpline">
          <HpBar hp={hero.hp} max={hero.hpMax} tv />
          <span>
            <Icon name="star" /> {hero.tokens}
          </span>
        </p>
        <p className={s?.ok ? 'tv-state tv-ok' : 'tv-state'}>
          {s ? (
            <>
              <Icon name={s.icon} /> {s.word}
            </>
          ) : taken === false ? (
            '＋ Open · scan to join'
          ) : null}
        </p>
      </div>
    </li>
  );
}

const RESUME_ERROR: Record<string, string> = {
  pin_required: 'Enter your parent PIN to carry on.',
  wrong_pin: 'That PIN isn’t right. Try again.',
  pin_locked: 'Too many tries. Try again in 5 minutes.',
};

/**
 * A real-world worry paused the table (§10.1, F67): our gentle words for the couch, and a grown-up's
 * Resume behind the parent PIN. The stream's next `round` replaces this card.
 */
function PauseCard({ tableId, pinSet }: { tableId: string; pinSet: boolean | null }) {
  const [busy, setBusy] = useState(false);
  /** Resumed: the stream's next round replaces the card; until then it says so. */
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState('');

  async function resume(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const pin = new FormData(form).get('pin');
    setFailed('');
    setBusy(true);
    const r = await familyApi(`/tables/${tableId}/resume`, pinSet ? { pin } : {}).catch(() => null);
    setBusy(false);
    if (r?.status === 204) return setDone(true);
    form.reset();
    setFailed(RESUME_ERROR[errorOf(r) ?? ''] ?? 'Couldn’t resume. Try again.');
  }

  return (
    <Panel as="section" className="tv-card tv-pause" aria-labelledby="tv-pause">
      <h2 id="tv-pause" className="tv-pause-title">
        <Icon name="family" /> {TABLE_PAUSE.title}
      </h2>
      <p className="tv-pause-text" role="status">
        {TABLE_PAUSE.text}
      </p>
      {pinSet !== null && (
        <form className="tv-pause-form" onSubmit={(e) => void resume(e)}>
          {pinSet && (
            <PinInput
              id="tv-pause-pin"
              name="pin"
              label="Grown-ups: parent PIN"
              bad={!!failed}
              autoComplete="off"
            />
          )}
          <Button
            type="submit"
            variant="primary"
            icon="play"
            loading={busy || done}
            disabled={done}
          >
            {done ? 'Resuming…' : 'Resume the adventure'}
          </Button>
        </form>
      )}
      {pinSet === false && (
        <p className="tv-muted">
          Grown-ups: set a parent PIN on the family page so only you can resume.
        </p>
      )}
      {/* Always there, so an error never moves the card. */}
      <p id="pin-error" className="account-error" role="alert">
        {failed}
      </p>
    </Panel>
  );
}

type SettingsProps = {
  ref: React.Ref<HTMLDialogElement>;
  table: TableView;
  seats: SeatView[];
  ended: boolean;
  onRemoved: (seatNo: number) => void;
};

/** The table's settings (§4.8): text size, the parent's seat removal (F57) and End session (§4.7). */
function Settings({ ref, table, seats, ended, onRemoved }: SettingsProps) {
  const [removing, setRemoving] = useState<number | null>(null);
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState('');

  /** The players stop (§4.7 step 1): the stream's `table_ended` then shows the session as over. */
  async function end() {
    setFailed('');
    setEnding(true);
    const r = await familyApi(`/tables/${table.id}/end`, {}).catch(() => null);
    setEnding(false);
    // 404: already ended (from another screen, the time limit or idle).
    if (r?.status !== 204 && r?.status !== 404) return setFailed('Couldn’t end the session. Try again.'); // prettier-ignore
    if (ref && typeof ref === 'object') ref.current?.close();
  }

  async function remove(seatNo: number) {
    setFailed('');
    setRemoving(seatNo);
    const r = await fetch(`/api/family/tables/${table.id}/seats/${seatNo}`, { method: 'DELETE' }).catch(() => null); // prettier-ignore
    setRemoving(null);
    // 404: already free (removed from another screen, or the session ended).
    if (r?.status !== 204 && r?.status !== 404) return setFailed('Couldn’t remove that seat. Try again.'); // prettier-ignore
    onRemoved(seatNo);
  }

  const taken = seats.filter((s) => s.taken);
  return (
    <dialog ref={ref} className="panel tv-settings" aria-labelledby="tv-settings">
      <h2 id="tv-settings">Table settings</h2>
      <h3>Text size</h3>
      <TextSizeControl />
      <h3>Seats</h3>
      {taken.length ? (
        <ul className="tv-seat-list">
          {taken.map((s) => {
            const label = `Seat ${s.seatNo}${s.name ? `: ${s.name}` : ''}`;
            return (
              <li key={s.seatNo}>
                <span>{label}</span>
                <Button
                  onClick={() => void remove(s.seatNo)}
                  loading={removing === s.seatNo}
                  disabled={removing !== null}
                  aria-label={`Remove ${label}`}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="tv-muted">Nobody has joined yet.</p>
      )}
      {!ended && (
        <>
          <h3>Session</h3>
          <p className="tv-muted">
            Ends today’s session for every device. The adventure is saved: Continue picks it up.
          </p>
          <Button icon="stopwatch" onClick={() => void end()} loading={ending} disabled={ending}>
            End session
          </Button>
        </>
      )}
      {failed && (
        <p className="account-error" role="alert">
          {failed}
        </p>
      )}
      <form method="dialog" className="tv-settings-actions">
        <Link className="btn" href="/family/library">
          Back to the library
        </Link>
        <button className="btn btn-primary" type="submit">
          Done
        </button>
      </form>
    </dialog>
  );
}
