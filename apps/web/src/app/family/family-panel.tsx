'use client';
// `/family` (spec §4.3, §10.2, F54): the parent's kids, the parent PIN and the play settings.
import {
  KIDS_MAX,
  PIN_TRIES,
  SESSION_LIMIT_DEFAULT,
  type AgeGroupId,
  type AvatarId,
  type FamilySettings,
  type FamilyView,
  type KidProfile,
} from '@questpal/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/button';
import { Icon } from '../../components/icon';
import { Panel } from '../../components/panel';
import { Portrait } from '../../components/portrait';
import { familyApi } from '../../lib/family-api';
import { DeleteButton } from './delete-button';
import {
  AGE_LABEL,
  AgeGroupField,
  AvatarField,
  NicknameField,
  Toggle,
  avatarIcon,
  nicknameOk,
} from './kid-fields';

type Load =
  | { state: 'loading' }
  | { state: 'signed-out' }
  | { state: 'no-family' }
  | { state: 'error' }
  | { state: 'ready'; view: FamilyView };

export async function fetchFamily(): Promise<Load> {
  const r = await familyApi('').catch(() => null);
  if (r?.status === 401) return { state: 'signed-out' };
  if (r?.status === 403) return { state: 'no-family' };
  if (r?.status !== 200) return { state: 'error' };
  return { state: 'ready', view: r.body as FamilyView };
}

/** Loading, signed out, no family and error: the states every family page shares. */
export function NotReady({ load, retry }: { load: { state: Load['state'] }; retry: () => void }) {
  if (load.state === 'loading') return <p className="account-help">Loading…</p>;
  if (load.state === 'signed-out')
    return (
      <Panel className="account-done">
        <p>Log in to see your family.</p>
        <Link className="btn btn-primary" href="/login">
          Family login
        </Link>
      </Panel>
    );
  if (load.state === 'no-family')
    return (
      <Panel className="account-done">
        <p>This account has no family. Parents join QuestPal by an invite link.</p>
      </Panel>
    );
  return (
    <Panel className="account-done">
      <p role="alert">Couldn’t load your family. Try again in a moment.</p>
      <Button onClick={retry}>Try again</Button>
    </Panel>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { timeStyle: 'short' });

/** The message for a refused PIN check (shared with screens behind the PIN). */
export function pinMessage(status: number | undefined, body: unknown): string {
  const b = body as { triesLeft?: number; until?: string } | null;
  if (status === 403)
    return `That PIN isn’t right. ${b?.triesLeft ?? PIN_TRIES} ${b?.triesLeft === 1 ? 'try' : 'tries'} left.`;
  if (status === 429 && b?.until)
    return `Too many wrong tries. The PIN is locked until ${time(b.until)}.`;
  return 'Something went wrong. Try again in a moment.';
}

export function FamilyPanel() {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const refresh = async () => setLoad(await fetchFamily());

  useEffect(() => {
    void fetchFamily().then(setLoad);
  }, []);

  if (load.state !== 'ready') return <NotReady load={load} retry={refresh} />;
  const { kids, settings } = load.view;
  const setSettings = (s: FamilySettings) =>
    setLoad({ state: 'ready', view: { ...load.view, settings: s } });
  return (
    <>
      <Kids kids={kids} onAdded={refresh} />
      <PinCard settings={settings} onSet={setSettings} />
      <PlaySettings settings={settings} onSaved={setSettings} />
      <Panel as="section" className="family-card" aria-labelledby="family-delete">
        <h2 id="family-delete">Delete your family</h2>
        <DeleteButton path="" label="Delete family" onDeleted={() => router.push('/')}>
          This deletes your family for good: every kid, campaign, adventure, transcript and memory,
          and the parent accounts, which are logged out.
        </DeleteButton>
      </Panel>
    </>
  );
}

function KidCard({ kid }: { kid: KidProfile }) {
  return (
    <li className="family-kid">
      <Portrait icon={avatarIcon(kid.avatarId)} size={52} />
      <div className="family-kid-text">
        <strong>{kid.nickname}</strong>
        <ul className="family-kid-meta account-help">
          <li>Ages {AGE_LABEL[kid.ageGroup]}</li>
          {kid.strictness === 'extra-gentle' && <li>Extra gentle</li>}
          <li>
            <Icon name="mic" /> Mic {kid.micEnabled ? 'on' : 'off'}
          </li>
          {kid.realDice && (
            <li>
              <Icon name="game-die" /> Real dice
            </li>
          )}
        </ul>
      </div>
      <Link
        className="btn btn-sm"
        href={`/family/kids/${kid.id}`}
        aria-label={`Edit ${kid.nickname}`}
      >
        <Icon name="writing-hand" /> Edit
      </Link>
    </li>
  );
}

function Kids({ kids, onAdded }: { kids: KidProfile[]; onAdded: () => Promise<void> }) {
  return (
    <Panel as="section" className="family-card" aria-labelledby="family-kids">
      <h2 id="family-kids">Kids</h2>
      {kids.length === 0 ? (
        <p className="account-help">No kids yet. Add each player below.</p>
      ) : (
        <ul className="family-kids">
          {kids.map((k) => (
            <KidCard key={k.id} kid={k} />
          ))}
        </ul>
      )}
      {kids.length < KIDS_MAX ? (
        <AddKid onAdded={onAdded} />
      ) : (
        <p className="account-help">That’s {KIDS_MAX} kids, the most a family can have.</p>
      )}
    </Panel>
  );
}

function AddKid({ onAdded }: { onAdded: () => Promise<void> }) {
  const [ageGroup, setAgeGroup] = useState<AgeGroupId>('9-10');
  const [avatarId, setAvatarId] = useState<AvatarId>('mage');
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const nickname = String(new FormData(form).get('nickname')).trim();
    setInvalid(!nicknameOk(nickname));
    if (!nicknameOk(nickname)) return setMessage('Check the nickname.');
    setBusy(true);
    setMessage('');
    const r = await familyApi('/kids', { nickname, ageGroup, avatarId }).catch(() => null);
    setBusy(false);
    if (r?.status === 201) {
      form.reset();
      setMessage(`Added ${nickname}. Mic is off and dice are on screen; Edit changes them.`);
      return onAdded();
    }
    // A 400 here is the API's code layer refusing the name (a link or an instruction).
    if (r?.status === 400) setInvalid(true);
    setMessage(r?.status === 400 ? 'Check the nickname.' : 'Couldn’t add the kid. Try again.');
  }

  return (
    <form className="account-form family-add" onSubmit={add} noValidate>
      <h3>Add a kid</h3>
      <NicknameField id="add-nickname" invalid={invalid} onEdit={() => setInvalid(false)} />
      <AgeGroupField id="add-age" value={ageGroup} onChange={setAgeGroup} />
      <AvatarField id="add-avatar" value={avatarId} onChange={setAvatarId} />
      <p className="account-help" role="status">
        {message}
      </p>
      <Button type="submit" variant="primary" icon="sparkles" loading={busy}>
        Add kid
      </Button>
    </form>
  );
}

function PinCard({
  settings,
  onSet,
}: {
  settings: FamilySettings;
  onSet: (s: FamilySettings) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  // The field the error is about, so only it is marked invalid.
  const [bad, setBad] = useState<'currentPin' | 'pin' | 'confirm' | null>(null);
  const fail = (text: string, field: typeof bad) => {
    setError(text);
    setBad(field);
  };
  const change = settings.pinSet;

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const pin = String(data.get('pin'));
    const currentPin = change ? String(data.get('currentPin')) : undefined;
    setMessage('');
    if (!/^\d{4,8}$/.test(pin)) return fail('A PIN is 4 to 8 digits.', 'pin');
    if (pin !== String(data.get('confirm'))) return fail('The two PINs don’t match.', 'confirm');
    if (currentPin !== undefined && !/^\d{4,8}$/.test(currentPin))
      return fail('Type your current PIN.', 'currentPin');
    fail('', null);
    setBusy(true);
    const r = await familyApi('/pin', { pin, currentPin }).catch(() => null);
    setBusy(false);
    if (r?.status === 200) {
      form.reset();
      setMessage(change ? 'PIN changed.' : 'PIN set.');
      return onSet(r.body as FamilySettings);
    }
    // A wrong or locked PIN is the current one; anything else names no field.
    fail(
      pinMessage(r?.status, r?.body),
      change && [403, 429].includes(r?.status ?? 0) ? 'currentPin' : null,
    );
  }

  return (
    <Panel as="section" className="family-card" aria-labelledby="family-pin">
      <h2 id="family-pin">Parent PIN</h2>
      <p className="account-help">
        <Icon name="lock" /> {change ? 'Your PIN is set.' : 'No PIN yet.'} It keeps grown-up
        screens, like campaign spoilers, away from kids. 4 to 8 digits; 5 wrong tries lock it for 5
        minutes.
      </p>
      <form className="account-form" onSubmit={save} noValidate>
        {change && (
          <PinInput
            id="pin-current"
            name="currentPin"
            label="Current PIN"
            bad={bad === 'currentPin'}
          />
        )}
        <PinInput id="pin-new" name="pin" label={change ? 'New PIN' : 'PIN'} bad={bad === 'pin'} />
        <PinInput id="pin-confirm" name="confirm" label="Type it again" bad={bad === 'confirm'} />
        <p id="pin-error" className="account-error" role="alert">
          {error}
        </p>
        <p className="account-help" role="status">
          {message}
        </p>
        <Button type="submit" variant="primary" icon="lock" loading={busy}>
          {change ? 'Change PIN' : 'Set PIN'}
        </Button>
      </form>
    </Panel>
  );
}

export function PinInput({
  id,
  name,
  label,
  bad,
  autoComplete,
}: {
  id: string;
  name: string;
  label: string;
  bad: boolean;
  /** Defaults to the password-manager hints for setting or changing the PIN. */
  autoComplete?: string;
}) {
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={name}
        type="password"
        className="field"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={8}
        autoComplete={autoComplete ?? (name === 'currentPin' ? 'current-password' : 'new-password')}
        required
        aria-invalid={bad || undefined}
        aria-describedby={bad ? 'pin-error' : undefined}
      />
    </div>
  );
}

const LIMITS = [null, 20, 30, SESSION_LIMIT_DEFAULT, 60, 75, 90];

function PlaySettings({
  settings,
  onSaved,
}: {
  settings: FamilySettings;
  onSaved: (s: FamilySettings) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function save(change: Partial<FamilySettings>, done: string) {
    setBusy(true);
    setMessage('Saving…');
    const r = await familyApi('/settings', change, 'PATCH').catch(() => null);
    setBusy(false);
    if (r?.status !== 200) return setMessage('Couldn’t save. Try again.');
    onSaved(r.body as FamilySettings);
    setMessage(done);
  }

  // A saved value outside the menu (the API takes any 20–90) still shows.
  const options = LIMITS.includes(settings.sessionLimitMin)
    ? LIMITS
    : [...LIMITS, settings.sessionLimitMin];
  return (
    <Panel as="section" className="family-card" aria-labelledby="family-settings">
      <h2 id="family-settings">Play settings</h2>
      <div className="account-field">
        <label htmlFor="session-limit">Session time limit</label>
        <select
          id="session-limit"
          className="field"
          value={settings.sessionLimitMin ?? 'off'}
          disabled={busy}
          onChange={(e) => {
            const v = e.target.value === 'off' ? null : Number(e.target.value);
            void save(
              { sessionLimitMin: v },
              v === null ? 'Time limit off.' : `Time limit: ${v} minutes.`,
            );
          }}
        >
          {options.map((m) => (
            <option key={m ?? 'off'} value={m ?? 'off'}>
              {m === null ? 'Off' : `${m} minutes`}
            </option>
          ))}
        </select>
        <span className="account-help">The table wraps up the story when time is up.</span>
      </div>
      <Toggle
        label="Table read-aloud"
        on={settings.tableReadAloud}
        loading={busy}
        onClick={() =>
          void save(
            { tableReadAloud: !settings.tableReadAloud },
            `Table read-aloud is now ${settings.tableReadAloud ? 'OFF' : 'ON'}.`,
          )
        }
      />
      <span className="account-help">The TV reads the story out loud. Kids can still mute it.</span>
      <p className="account-help" role="status">
        {message}
      </p>
    </Panel>
  );
}
