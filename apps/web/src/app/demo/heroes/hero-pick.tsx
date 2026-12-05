'use client';
import {
  HERO_NAME_MAX,
  SNACK_BREAK,
  StartDemoSession,
  type ArchetypeId,
  type DemoHeroCard,
} from '@questpal/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../../../components/button';
import { Icon, type IconName } from '../../../components/icon';
import { Panel } from '../../../components/panel';
import { Portrait } from '../../../components/portrait';
import { demoApi, fieldRejected, isPaused, PAUSED_PATH } from '../../../lib/demo-api';
import { skinOf } from '../skin';
import { useOneShots } from '../use-one-shots';

type AgeGroup = StartDemoSession['ageGroup'];
const LEVELS: { id: AgeGroup; label: string }[] = [
  { id: '6-8', label: '6–8' },
  { id: '9-10', label: '9–10' },
  { id: '11-12', label: '11–12' },
];
// Noto stand-ins until each skin's archetype portraits exist (DESIGN.md "Icons", DECISIONS 47).
const PORTRAIT: Record<ArchetypeId, IconName> = {
  protector: 'shield',
  sharpshooter: 'bow',
  trickster: 'telescope',
  brain: 'crystal-ball',
};
const ARCHETYPE: Record<ArchetypeId, string> = {
  protector: 'Protector',
  sharpshooter: 'Sharpshooter',
  trickster: 'Trickster',
  brain: 'Brain',
};
const signed = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);
const NAME_RULE = 'Use letters, spaces, apostrophes and hyphens only.';

/** Speech in iOS Safari starts only from a tap: speak nothing now so read-aloud may talk later. */
function primeSpeech() {
  if ('speechSynthesis' in window) window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}

export function HeroPick({ oneShotId }: { oneShotId: string }) {
  const router = useRouter();
  const [oneShots, retry] = useOneShots();
  const card = oneShots.state === 'ready' ? oneShots.cards.find((c) => c.id === oneShotId) : null;
  const [archetype, setArchetype] = useState<ArchetypeId>('protector');
  const [name, setName] = useState('');
  const [level, setLevel] = useState<AgeGroup>('9-10');
  const [nameError, setNameError] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);

  // An unknown one-shot (an old link) goes back to the theme pick.
  useEffect(() => {
    if (oneShots.state === 'ready' && !card) router.replace('/demo');
  }, [oneShots.state, card, router]);
  // The page wears the adventure's skin while it is open.
  const skin = card && skinOf(card.skin);
  useEffect(() => {
    if (!skin) return;
    const root = document.documentElement;
    const before = root.dataset.skin;
    root.dataset.skin = skin;
    return () => {
      if (before) root.dataset.skin = before;
      else delete root.dataset.skin;
    };
  }, [skin]);

  if (oneShots.state === 'error')
    return (
      <Panel className="demo-status" role="alert">
        <p>{SNACK_BREAK}.</p>
        <Button onClick={retry}>Try again</Button>
      </Panel>
    );
  if (!card)
    return (
      <p className="demo-status" role="status">
        Opening the adventure book…
      </p>
    );

  const hero = card.heroes.find((h) => h.archetype === archetype) ?? card.heroes[0]!;
  const nameOk = (v: string) => !v.trim() || StartDemoSession.shape.name.safeParse(v).success;

  async function start() {
    if (!nameOk(name)) return setNameError(true);
    primeSpeech(); // inside the tap, before any await
    setStarting(true);
    setFailed(false);
    const body: StartDemoSession = {
      oneShotId,
      archetype: hero.archetype,
      ageGroup: level,
      ...(name.trim() ? { name: name.trim() } : {}),
    };
    try {
      const r = await demoApi('sessions', { method: 'POST', body: JSON.stringify(body) });
      if (r.status === 201) return router.push('/demo/play');
      if (isPaused(r)) return router.replace(PAUSED_PATH);
      if (fieldRejected(r, 'name')) setNameError(true);
      else setFailed(true);
    } catch {
      setFailed(true);
    }
    setStarting(false);
  }

  return (
    <>
      <header className="demo-heading">
        <span className="demo-kicker">{card.title}</span>
        <h1 className="demo-title">Pick your hero</h1>
      </header>
      <div className="demo-heroes" role="group" aria-label="Heroes">
        {card.heroes.map((h) => (
          <HeroButton
            key={h.archetype}
            hero={h}
            picked={h.archetype === hero.archetype}
            onPick={() => setArchetype(h.archetype)}
          />
        ))}
      </div>

      <div className="demo-field">
        <label htmlFor="hero-name">Hero name (optional)</label>
        <input
          id="hero-name"
          className="field"
          value={name}
          maxLength={HERO_NAME_MAX}
          placeholder={hero.name}
          autoComplete="off"
          aria-invalid={nameError || undefined}
          aria-describedby="hero-name-help"
          onChange={(e) => {
            setName(e.target.value);
            setNameError(!nameOk(e.target.value));
          }}
        />
        <span id="hero-name-help" className={nameError ? 'demo-help demo-help-error' : 'demo-help'}>
          {nameError
            ? NAME_RULE
            : `Up to ${HERO_NAME_MAX} letters. Leave it empty to be ${hero.name}.`}
        </span>
      </div>

      <div className="demo-field">
        <span id="reading-level">Reading level</span>
        <div className="segmented" role="group" aria-labelledby="reading-level">
          {LEVELS.map((l) => (
            <Button key={l.id} aria-pressed={level === l.id} onClick={() => setLevel(l.id)}>
              {l.label}
            </Button>
          ))}
        </div>
      </div>

      <p className="demo-privacy">
        No sign-up. We keep this adventure’s story for 30 days, then delete it, and use no tracking
        cookies. <a href="/privacy">Privacy</a>
      </p>

      {failed && (
        <p className="demo-help demo-help-error" role="alert">
          <ErrorText>{SNACK_BREAK}. Tap Start adventure to try again.</ErrorText>
        </p>
      )}
      <Button variant="primary" size="xl" icon="swords" loading={starting} onClick={start}>
        Start adventure
      </Button>
    </>
  );
}

/** An error line: an icon plus words, never color alone. */
function ErrorText({ children }: { children: ReactNode }) {
  return (
    <>
      <Icon name="raised-hand" /> {children}
    </>
  );
}

function HeroButton({
  hero,
  picked,
  onPick,
}: {
  hero: DemoHeroCard;
  picked: boolean;
  onPick: () => void;
}) {
  const { strong, quick, clever } = hero.stats;
  return (
    <Button className="demo-hero" aria-pressed={picked} onClick={onPick}>
      <Portrait icon={PORTRAIT[hero.archetype]} size={52} />
      <span className="demo-hero-text">
        <span className="demo-hero-name">
          {hero.name} <span className="demo-hero-archetype">· {ARCHETYPE[hero.archetype]}</span>
        </span>
        <span className="demo-hero-stats">
          <span className="demo-stat">Strong {signed(strong)}</span> ·{' '}
          <span className="demo-stat">Quick {signed(quick)}</span> ·{' '}
          <span className="demo-stat">Clever {signed(clever)}</span> ·{' '}
          <span className="demo-stat">HP {hero.hp}</span>
        </span>
        <span className="demo-hero-move">
          {hero.move.name}: {hero.move.description}
        </span>
      </span>
    </Button>
  );
}
