'use client';
// `/join` and `/join/:code` (spec §4.5, DESIGN.md "/join/:code", F58): a kid's phone finds the table
// by the typed code or the QR's link (`/join/<code>#<token>`), picks an empty seat and gets the seat
// cookie. Then the seats stay live from the seat's own stream, so the phone sees the others join.
// Hero creation on a new playthrough is F64; the seat screen is F60. SPEC-QUESTION: DECISIONS 78.
import {
  JOIN_CODE_LENGTH,
  JoinCode,
  type JoinView,
  type SeatView,
  type TableStreamEvent,
} from '@questpal/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import { Portrait } from '../../components/portrait';
import type { ApiReply } from '../../lib/demo-api';
import { JOIN_PROBLEM, joinProblem, seatStreamUrl, tokenFromHash, type JoinProblem } from '../../lib/join'; // prettier-ignore
import { seatsAfter } from '../../lib/table';
import { ARCHETYPE, portraitOf } from '../demo/archetypes';

type Step =
  | { s: 'code'; problem?: JoinProblem }
  | { s: 'loading' }
  | { s: 'pick'; view: JoinView; problem?: JoinProblem }
  | { s: 'joined'; title: string; seatNo: number; seats: SeatView[] };

async function post(path: string, body: unknown): Promise<ApiReply | null> {
  try {
    const res = await fetch(`/api/${path}`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return null;
  }
}

/** Each step's title takes focus when the step appears, so a screen reader follows the change. */
function Heading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h1 ref={ref} tabIndex={-1} className="demo-title">
      {children}
    </h1>
  );
}

const seatLabel = (s: SeatView) => (s.name ? `Seat ${s.seatNo}: ${s.name}` : `Seat ${s.seatNo}`);

/** Keyed by the code (the pages pass `key`), so a new code starts afresh. */
export function JoinScreen({ code: raw }: { code: string }) {
  const code = raw.trim().toUpperCase();
  const router = useRouter();
  const valid = JoinCode.safeParse(code).success;
  const [step, setStep] = useState<Step>(
    valid ? { s: 'loading' } : raw ? { s: 'code', problem: 'wrong' } : { s: 'code' },
  );
  // The QR's token, read once and dropped from the address bar so it isn't shared or screenshotted.
  const qr = useRef<{ token?: string } | null>(null);

  const load = async (problem?: JoinProblem) => {
    const token = qr.current?.token;
    const r = await post('join/preview', { code, ...(token ? { token } : {}) });
    if (r?.status === 200) setStep({ s: 'pick', view: r.body as JoinView, problem });
    else setStep({ s: 'code', problem: joinProblem(r) });
  };

  useEffect(() => {
    if (!qr.current) {
      qr.current = { token: tokenFromHash(window.location.hash) };
      if (window.location.hash) history.replaceState(null, '', window.location.pathname);
    }
    if (valid) void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once per code (the key)

  async function join(seatNo: number) {
    const token = qr.current?.token;
    const r = await post('join', { code, seatNo, ...(token ? { token } : {}) });
    if (r?.status === 201 && step.s === 'pick') {
      const seats = step.view.seats.map((s) => (s.seatNo === seatNo ? { ...s, taken: true } : s));
      return setStep({ s: 'joined', title: step.view.title, seatNo, seats });
    }
    const problem = joinProblem(r);
    if (problem === 'taken') return load('taken'); // the seats as they are now
    if (problem === 'offline' && step.s === 'pick') return setStep({ ...step, problem });
    setStep({ s: 'code', problem });
  }

  function find(next: string) {
    const upper = next.replace(/\s/g, '').toUpperCase();
    if (!JoinCode.safeParse(upper).success) return setStep({ s: 'code', problem: 'wrong' });
    if (upper === code) {
      setStep({ s: 'loading' });
      void load();
    } else router.push(`/join/${upper}`);
  }

  if (step.s === 'loading')
    return (
      <p className="demo-status" role="status">
        Looking for the table…
      </p>
    );
  if (step.s === 'code') return <CodeForm initial={code} problem={step.problem} onFind={find} />;
  if (step.s === 'pick')
    return (
      <SeatPick
        step={step}
        onJoin={join}
        onAgain={() => {
          setStep({ s: 'loading' });
          void load();
        }}
      />
    );
  return <Joined title={step.title} seatNo={step.seatNo} initial={step.seats} onAgain={find} />;
}

function CodeForm({
  initial,
  problem,
  onFind,
}: {
  initial: string;
  problem?: JoinProblem;
  onFind: (code: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onFind(value);
  };
  return (
    <>
      <header className="demo-heading">
        <Heading>Join the table</Heading>
      </header>
      {problem && (
        <p id="join-problem" className="demo-help demo-help-error" role="alert">
          <Icon name="raised-hand" /> {JOIN_PROBLEM[problem]}
        </p>
      )}
      <form className="join-form" onSubmit={submit} noValidate>
        <div className="demo-field">
          <label htmlFor="join-code">The code on the table screen</label>
          <input
            id="join-code"
            className="field join-code"
            value={value}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="ABCD"
            aria-invalid={problem === 'wrong' || undefined}
            aria-describedby={problem ? 'join-code-help join-problem' : 'join-code-help'}
            // Spaces from a paste go; only the code's 4 letters stay.
            onChange={(e) => setValue(e.target.value.replace(/\s/g, '').toUpperCase().slice(0, JOIN_CODE_LENGTH))} // prettier-ignore
          />
          <span id="join-code-help" className="demo-help">
            {JOIN_CODE_LENGTH} letters. Or scan the QR code with your camera.
          </span>
        </div>
        <Button type="submit" variant="primary" size="xl" icon="magnifier">
          Find my table
        </Button>
      </form>
    </>
  );
}

function SeatPick({
  step,
  onJoin,
  onAgain,
}: {
  step: Extract<Step, { s: 'pick' }>;
  onJoin: (seatNo: number) => Promise<void>;
  onAgain: () => void;
}) {
  const open = step.view.seats.filter((s) => !s.taken);
  const [picked, setPicked] = useState<number | null>(null);
  const [joining, setJoining] = useState(false);
  const seat = open.find((s) => s.seatNo === picked) ?? open[0];
  const heroes = open.some((s) => s.heroId);

  async function confirm() {
    if (!seat) return;
    setJoining(true);
    await onJoin(seat.seatNo);
    setJoining(false);
  }

  return (
    <>
      <header className="demo-heading">
        <span className="demo-kicker">{step.view.title}</span>
        <Heading>{heroes ? 'Pick your hero' : 'Pick your seat'}</Heading>
      </header>
      {open.length ? (
        <div className="demo-heroes" role="group" aria-label="Empty seats">
          {open.map((s) => (
            <Button
              key={s.seatNo}
              className="demo-hero"
              aria-pressed={s.seatNo === seat?.seatNo}
              onClick={() => setPicked(s.seatNo)}
            >
              {/* SPEC-QUESTION: DECISIONS 78: fantasy stand-ins until the seat knows its skin (F60). */}
              <Portrait
                icon={s.archetype ? portraitOf(s.archetype, 'fantasy') : 'mobile-phone'}
                size={52}
              />
              <span className="demo-hero-text">
                <span className="demo-hero-name">
                  {s.name ?? `Seat ${s.seatNo}`}
                  {s.archetype && (
                    <span className="demo-hero-archetype"> · {ARCHETYPE[s.archetype]}</span>
                  )}
                </span>
                <span className="demo-hero-move">{s.name ? `Seat ${s.seatNo}` : 'Open seat'}</span>
              </span>
            </Button>
          ))}
        </div>
      ) : (
        <Panel className="demo-status">
          <p>
            <Icon name="lock" /> Every seat is taken. Ask a grown-up to free one on the table
            screen.
          </p>
          <Button icon="repeat" onClick={onAgain}>
            Check again
          </Button>
        </Panel>
      )}
      {step.problem && (
        <p className="demo-help demo-help-error" role="alert">
          <Icon name="raised-hand" /> {JOIN_PROBLEM[step.problem]}
        </p>
      )}
      {seat && (
        <Button variant="primary" size="xl" icon="check" loading={joining} onClick={confirm}>
          {seat.name ? `Join as ${seat.name}` : `Join Seat ${seat.seatNo}`}
        </Button>
      )}
    </>
  );
}

function Joined({
  title,
  seatNo,
  initial,
  onAgain,
}: {
  title: string;
  seatNo: number;
  initial: SeatView[];
  onAgain: (code: string) => void;
}) {
  const [seats, setSeats] = useState(initial);
  const seatsNow = useRef(initial);
  const [notice, setNotice] = useState('');
  const [link, setLink] = useState<'connecting' | 'live' | 'reconnecting' | 'gone' | 'ended'>(
    'connecting',
  );

  useEffect(() => {
    const source = new EventSource(seatStreamUrl(process.env.NEXT_PUBLIC_API_ORIGIN ?? ''), {
      withCredentials: true,
    });
    source.onopen = () => setLink('live');
    // A closed source got 204/401: the seat was freed or its session is over.
    source.onerror = () =>
      setLink((l) => (l === 'ended' ? l : source.readyState === EventSource.CLOSED ? 'gone' : 'reconnecting')); // prettier-ignore
    source.onmessage = (m: MessageEvent<string>) => {
      const msg = JSON.parse(m.data) as TableStreamEvent;
      if (msg.type !== 'tool_event') return; // the TV's messages (F59) mean nothing here yet
      const { event } = msg;
      if (event.type === 'table_ended') return setLink('ended');
      const next = seatsAfter(seatsNow.current, event);
      seatsNow.current = next.seats;
      setSeats(next.seats);
      if (next.notice) setNotice(next.notice);
    };
    return () => source.close();
  }, []);

  if (link === 'ended')
    return (
      <Panel className="demo-status" role="status">
        <p>This adventure session is over. Thanks for playing!</p>
      </Panel>
    );
  if (link === 'gone')
    return (
      <>
        <Panel className="demo-status" role="alert">
          <p>This phone isn’t at the table any more. Ask a grown-up, or join again.</p>
        </Panel>
        <CodeForm initial="" onFind={onAgain} />
      </>
    );
  const mine = seats.find((s) => s.seatNo === seatNo);
  return (
    <>
      <header className="demo-heading">
        <span className="demo-kicker">
          {title} ·{' '}
          {link === 'live' ? '● Live' : link === 'connecting' ? '○ Connecting…' : '○ Reconnecting…'}
        </span>
        <Heading>{mine?.name ? `You’re ${mine.name}!` : `You’re in Seat ${seatNo}!`}</Heading>
      </header>
      <p>Look at the table screen: the adventure starts there.</p>
      <p role="status" className="join-notice">
        {notice && (
          <>
            <Icon name="mobile-phone" /> {notice}
          </>
        )}
      </p>
      <Panel as="section" className="join-seats" aria-labelledby="join-seats">
        <h2 id="join-seats">At the table</h2>
        <ul>
          {seats.map((s) => (
            <li key={s.seatNo}>
              <span>
                {seatLabel(s)}
                {s.seatNo === seatNo && ' (you)'}
              </span>
              <span className="demo-help">
                {s.taken ? (
                  <>
                    <Icon name="check" /> Joined
                  </>
                ) : (
                  '＋ Open'
                )}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
