'use client';
// "Create a hero" (spec §4.5 step 2, DESIGN.md `/join/:code`, F64): on a new playthrough a joined
// device makes its seat's hero: who is playing (one of the family's kids, or a friend), the
// archetype card by its theme name, a name, a look, and the Sharpshooter's pet. Shown on `/join`
// right after joining, and on `/seat` for a seat that has no hero yet (a reload).
import {
  CreateHero,
  HERO_LOOK_MAX,
  HERO_NAME_MAX,
  type ArchetypeId,
  type HeroOptions,
} from '@questpal/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import { Portrait } from '../../components/portrait';
import { HeroButton } from '../demo/heroes/hero-pick';
import { useSkin } from '../demo/skin';
import { avatarIcon } from '../family/kid-fields';

type Field = 'name' | 'look' | 'petName';
const NAME_RULE = 'Use letters, spaces, apostrophes and hyphens only.';
const OTHER_WORDS = 'Let’s use different words here.';
const OFFLINE = 'We couldn’t reach the table. Try again.';

async function loadOptions(): Promise<HeroOptions | null> {
  try {
    const r = await fetch('/api/seat/hero', { cache: 'no-store' });
    return r.ok ? ((await r.json()) as HeroOptions) : null;
  } catch {
    return null;
  }
}

/** `onDone` runs once the seat has its hero (or already had one, or play began). */
export function HeroCreate({ title, onDone }: { title: string; onDone: () => void }) {
  const [options, setOptions] = useState<HeroOptions | null | 'error'>(null);
  const [kid, setKid] = useState<string | null | undefined>(undefined); // undefined: not picked yet
  const [archetype, setArchetype] = useState<ArchetypeId>('protector');
  const [text, setText] = useState<Record<Field, string>>({ name: '', look: '', petName: '' });
  const [bad, setBad] = useState<Partial<Record<Field, string>>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useSkin(options && options !== 'error' ? options.skin : undefined);

  const reload = () => void loadOptions().then((o) => setOptions(o ?? 'error'));
  useEffect(reload, []);

  if (options === 'error')
    return (
      <Panel className="demo-status" role="alert">
        <p>{OFFLINE}</p>
        <Button icon="repeat" onClick={() => (setOptions(null), reload())}>
          Try again
        </Button>
      </Panel>
    );
  if (!options)
    return (
      <p className="demo-status" role="status">
        Opening the hero book…
      </p>
    );

  const hero = options.heroes.find((h) => h.archetype === archetype) ?? options.heroes[0]!;
  const pet = hero.archetype === 'sharpshooter';
  // A family without kid profiles (or all taken) skips the question: a friend plays.
  const who = options.kids.length ? kid : null;
  const shape = CreateHero.safeParse({
    kidProfileId: who ?? null,
    archetype: hero.archetype,
    ...(text.name.trim() ? { name: text.name } : {}),
    ...(text.look.trim() ? { look: text.look } : {}),
    ...(pet && text.petName.trim() ? { petName: text.petName } : {}),
  });
  const edit = (f: Field, v: string) => {
    setText({ ...text, [f]: v });
    setBad({ ...bad, [f]: undefined });
  };

  async function save() {
    if (!shape.success) {
      const fields = new Set(shape.error.issues.map((i) => String(i.path[0])));
      return setBad({
        ...(fields.has('name') ? { name: NAME_RULE } : {}),
        ...(fields.has('petName') ? { petName: NAME_RULE } : {}),
      });
    }
    setSaving(true);
    setFailed(null);
    const r = await fetch('/api/seat/hero', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(shape.data),
    }).catch(() => null);
    setSaving(false);
    if (r?.status === 204) return onDone();
    const body = (await r?.json().catch(() => null)) as { error?: string; field?: Field } | null;
    if (r?.status === 422 && body?.field) return setBad({ [body.field]: OTHER_WORDS });
    if (body?.error === 'kid_taken') {
      setKid(undefined);
      setFailed('Someone else is already playing as that kid. Pick again.');
      return reload();
    }
    // The seat has a hero already, or play began: the seat screen shows what is true now.
    if (r?.status === 409) return onDone();
    setFailed(OFFLINE);
  }

  return (
    <>
      <header className="demo-heading">
        <span className="demo-kicker">{title}</span>
        <h1 className="demo-title">Create a hero</h1>
      </header>
      {options.kids.length > 0 && (
        <div className="demo-field">
          <span id="who-plays">Who’s playing?</span>
          <div className="demo-heroes" role="group" aria-labelledby="who-plays">
            {options.kids.map((k) => (
              <Button
                key={k.id}
                className="demo-hero hero-who"
                aria-pressed={kid === k.id}
                onClick={() => setKid(k.id)}
              >
                <Portrait icon={avatarIcon(k.avatarId)} size={52} />
                <span className="demo-hero-name">{k.nickname}</span>
              </Button>
            ))}
            <Button
              className="demo-hero hero-who"
              aria-pressed={kid === null}
              onClick={() => setKid(null)}
            >
              <Portrait icon="handshake" size={52} />
              <span className="demo-hero-name">A friend</span>
            </Button>
          </div>
        </div>
      )}
      <div className="demo-field">
        <span id="pick-hero">Pick a hero card</span>
        <div className="demo-heroes" role="group" aria-labelledby="pick-hero">
          {options.heroes.map((h) => (
            <HeroButton
              key={h.archetype}
              hero={h}
              skin={options.skin}
              picked={h.archetype === hero.archetype}
              onPick={() => setArchetype(h.archetype)}
            />
          ))}
        </div>
      </div>
      <TextField
        id="hero-name"
        label="Hero name (optional)"
        max={HERO_NAME_MAX}
        placeholder={hero.name}
        value={text.name}
        error={bad.name}
        help={`Up to ${HERO_NAME_MAX} letters. Leave it empty to be ${hero.name}.`}
        onChange={(v) => edit('name', v)}
      />
      <TextField
        id="hero-look"
        label="What does your hero look like? (optional)"
        max={HERO_LOOK_MAX}
        placeholder="A red cape and muddy boots"
        value={text.look}
        error={bad.look}
        help={`Up to ${HERO_LOOK_MAX} characters.`}
        onChange={(v) => edit('look', v)}
      />
      {pet && (
        <TextField
          id="hero-pet"
          label="Your pet’s name (optional)"
          max={HERO_NAME_MAX}
          placeholder="Pepper"
          value={text.petName}
          error={bad.petName}
          help="Your animal friend helps once per rest."
          onChange={(v) => edit('petName', v)}
        />
      )}
      {failed && (
        <p className="demo-help demo-help-error" role="alert">
          <Icon name="raised-hand" /> {failed}
        </p>
      )}
      {who === undefined && (
        <p className="demo-help" id="hero-who-help">
          Tap who’s playing first.
        </p>
      )}
      <Button
        variant="primary"
        size="xl"
        icon="check"
        loading={saving}
        disabled={who === undefined}
        aria-describedby={who === undefined ? 'hero-who-help' : undefined}
        onClick={save}
      >
        This is my hero!
      </Button>
    </>
  );
}

function TextField(p: {
  id: string;
  label: string;
  max: number;
  placeholder: string;
  value: string;
  error: string | undefined;
  help: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="demo-field">
      <label htmlFor={p.id}>{p.label}</label>
      <input
        id={p.id}
        className="field"
        value={p.value}
        maxLength={p.max}
        placeholder={p.placeholder}
        autoComplete="off"
        aria-invalid={p.error ? true : undefined}
        aria-describedby={`${p.id}-help`}
        onChange={(e) => p.onChange(e.target.value)}
      />
      <span id={`${p.id}-help`} className={p.error ? 'demo-help demo-help-error' : 'demo-help'}>
        {p.error ? (
          <>
            <Icon name="raised-hand" /> {p.error}
          </>
        ) : (
          p.help
        )}
      </span>
    </div>
  );
}
