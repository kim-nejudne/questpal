'use client';
// One kid's profile (spec §4.1, §10.2, F54): nickname, age group, avatar, strictness, mic and real
// dice. The mic turns on only after the parent has read the one-time voice notice (§10.4).
import type { KidProfile, Strictness } from '@questpal/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../../../components/button';
import { Icon } from '../../../../components/icon';
import { Panel } from '../../../../components/panel';
import { Portrait } from '../../../../components/portrait';
import { errorOf, familyApi } from '../../../../lib/family-api';
import { DeleteButton } from '../../delete-button';
import { fetchFamily, NotReady } from '../../family-panel';
import {
  AgeGroupField,
  AvatarField,
  NicknameField,
  Segmented,
  Toggle,
  avatarIcon,
  nicknameOk,
} from '../../kid-fields';

type Load =
  | Exclude<Awaited<ReturnType<typeof fetchFamily>>, { state: 'ready' }>
  | { state: 'missing' }
  | { state: 'ready'; kid: KidProfile; noticeSeen: boolean };

async function fetchKid(id: string): Promise<Load> {
  const family = await fetchFamily();
  if (family.state !== 'ready') return family;
  const r = await familyApi(`/kids/${encodeURIComponent(id)}`).catch(() => null);
  if (r?.status === 404 || r?.status === 400) return { state: 'missing' };
  if (r?.status !== 200) return { state: 'error' };
  return {
    state: 'ready',
    kid: r.body as KidProfile,
    noticeSeen: family.view.settings.voiceNoticeSeen,
  };
}

const STRICTNESS: { id: Strictness; label: string }[] = [
  { id: 'standard', label: 'Standard' },
  { id: 'extra-gentle', label: 'Extra gentle' },
];

export function KidEditor({ id }: { id: string }) {
  const router = useRouter();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const retry = async () => setLoad(await fetchKid(id));

  useEffect(() => {
    void fetchKid(id).then(setLoad);
  }, [id]);

  if (load.state === 'missing')
    return (
      <Panel className="account-done">
        <p role="alert">We couldn’t find that kid in your family.</p>
      </Panel>
    );
  if (load.state !== 'ready') return <NotReady load={load} retry={retry} />;
  return (
    <>
      <KidForm kid={load.kid} noticeSeen={load.noticeSeen} />
      <Panel as="section" className="family-card" aria-labelledby="kid-delete">
        <h2 id="kid-delete">Delete {load.kid.nickname}</h2>
        <DeleteButton
          path={`/kids/${encodeURIComponent(id)}`}
          label={`Delete ${load.kid.nickname}`}
          onDeleted={() => router.push('/family')}
        >
          This deletes {load.kid.nickname}’s profile and every adventure their hero played, with its
          transcript, for the whole table.
        </DeleteButton>
      </Panel>
    </>
  );
}

export function KidForm({ kid, noticeSeen }: { kid: KidProfile; noticeSeen: boolean }) {
  const [draft, setDraft] = useState(kid);
  const [seen, setSeen] = useState(noticeSeen);
  const [notice, setNotice] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [micButton, setMicButton] = useState<HTMLButtonElement | null>(null);
  const noticeHeading = useRef<HTMLHeadingElement>(null);
  // The notice takes focus when it opens, so a keyboard or screen reader user hears why.
  useEffect(() => {
    if (notice) noticeHeading.current?.focus();
  }, [notice]);
  const set = (change: Partial<KidProfile>) => {
    setDraft((d) => ({ ...d, ...change }));
    setMessage('');
  };

  function mic() {
    if (draft.micEnabled) return set({ micEnabled: false });
    if (!seen) return setNotice(true);
    set({ micEnabled: true });
  }

  async function agree() {
    setBusy(true);
    const r = await familyApi('/voice-notice', {}).catch(() => null);
    setBusy(false);
    if (r?.status !== 200) return setMessage('Couldn’t save. Try again.');
    setSeen(true);
    setNotice(false);
    set({ micEnabled: true });
    micButton?.focus();
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const nickname = String(new FormData(e.currentTarget).get('nickname')).trim();
    setInvalid(!nicknameOk(nickname));
    if (!nicknameOk(nickname)) return setMessage('Check the nickname.');
    setBusy(true);
    setMessage('Saving…');
    const { ageGroup, avatarId, strictness, micEnabled, realDice } = draft;
    const body = { nickname, ageGroup, avatarId, strictness, micEnabled, realDice };
    const r = await familyApi(`/kids/${kid.id}`, body, 'PATCH').catch(() => null);
    setBusy(false);
    if (r?.status === 200) {
      setDraft(r.body as KidProfile);
      return setMessage(`Saved ${nickname}.`);
    }
    if (errorOf(r) === 'voice_notice') {
      setSeen(false);
      setNotice(true);
      return setMessage('Read the voice notice first.');
    }
    if (r?.status === 400) setInvalid(true);
    setMessage(r?.status === 400 ? 'Check the nickname.' : 'Couldn’t save. Try again.');
  }

  return (
    <form className="account-form" onSubmit={save} noValidate>
      <Panel className="family-card">
        <div className="family-kid-head">
          <Portrait icon={avatarIcon(draft.avatarId)} size={64} />
          <h2>{draft.nickname}</h2>
        </div>
        <NicknameField
          id="kid-nickname"
          defaultValue={kid.nickname}
          invalid={invalid}
          onEdit={() => setInvalid(false)}
        />
        <AgeGroupField
          id="kid-age"
          value={draft.ageGroup}
          onChange={(ageGroup) => set({ ageGroup })}
        />
        <AvatarField
          id="kid-avatar"
          value={draft.avatarId}
          onChange={(avatarId) => set({ avatarId })}
        />
      </Panel>

      <Panel className="family-card">
        <h2>Play</h2>
        <Segmented
          id="kid-strictness"
          label="Strictness"
          options={STRICTNESS}
          value={draft.strictness}
          onChange={(strictness) => set({ strictness })}
        />
        <span className="account-help">
          Extra gentle makes the story a step less scary and the fights a step easier than the age
          group’s.
        </span>
        <Toggle label="Microphone" on={draft.micEnabled} onClick={mic} ref={setMicButton} />
        <span className="account-help">
          {draft.micEnabled
            ? `On: ${draft.nickname} can talk to the DM or type.`
            : `Off: ${draft.nickname} types instead of talking.`}
        </span>
        {notice && (
          <Panel accent className="family-notice" role="region" aria-labelledby="voice-notice">
            <h3 id="voice-notice" tabIndex={-1} ref={noticeHeading}>
              <Icon name="mic" /> Before you turn on the mic
            </h3>
            <p>
              The microphone uses your browser’s speech recognition. The browser may send what{' '}
              {draft.nickname} says to its maker to turn it into text (Google for Chrome, Apple for
              Safari). We use on-device recognition where the browser has it. QuestPal keeps only
              the text. You’ll see this once.
            </p>
            <a href="/privacy" target="_blank" rel="noopener">
              Privacy (opens a new tab)
            </a>
            <Button variant="primary" icon="check" loading={busy} onClick={agree}>
              I understand, turn the mic on
            </Button>
            <Button
              onClick={() => {
                setNotice(false);
                micButton?.focus();
              }}
            >
              Keep the mic off
            </Button>
          </Panel>
        )}
        <Toggle
          label="Real dice"
          on={draft.realDice}
          onClick={() => set({ realDice: !draft.realDice })}
        />
        <span className="account-help">
          On: {draft.nickname} rolls a real d20 and picks the number. Off: dice roll on screen.
        </span>
      </Panel>

      <p className="account-help" role="status">
        {message}
      </p>
      <Button type="submit" variant="primary" icon="check" loading={busy}>
        Save
      </Button>
    </form>
  );
}
