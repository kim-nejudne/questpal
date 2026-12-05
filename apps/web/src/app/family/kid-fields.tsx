'use client';
// The kid profile's fields, shared by /family's Add a kid and /family/kids/:id (spec §4.3, F54).
import {
  AVATAR_IDS,
  KID_NICKNAME_MAX,
  KidNickname,
  type AgeGroupId,
  type AvatarId,
} from '@questpal/shared';
import type { Ref } from 'react';
import { Button } from '../../components/button';
import { Icon, type IconName } from '../../components/icon';

// Every avatar id is an icon in the bundled set (checked by the type below).
const AVATAR_ICON: Record<AvatarId, IconName> = Object.fromEntries(
  AVATAR_IDS.map((a) => [a, a satisfies IconName]),
) as Record<AvatarId, IconName>;
export const avatarIcon = (a: AvatarId): IconName => AVATAR_ICON[a];

const AVATAR_LABEL: Record<AvatarId, string> = {
  mage: 'Wizard',
  shield: 'Shield',
  bow: 'Bow',
  'crystal-ball': 'Crystal ball',
  telescope: 'Telescope',
  star: 'Star',
  sparkles: 'Sparkles',
  map: 'Map',
};

export const AGE_LABEL: Record<AgeGroupId, string> = { '6-8': '6–8', '9-10': '9–10', '11-12': '11–12' }; // prettier-ignore
const AGES = Object.keys(AGE_LABEL) as AgeGroupId[];

export const NICKNAME_RULE = `A nickname, not a full name: up to ${KID_NICKNAME_MAX} letters, spaces, ’ or -.`;
/** The API's rule; the API also runs the classifier's code layer on it. */
export const nicknameOk = (v: string) => KidNickname.safeParse(v).success;

export function NicknameField({
  id,
  defaultValue,
  invalid,
  onEdit,
}: {
  id: string;
  defaultValue?: string;
  invalid: boolean;
  /** Clears the field's error once the parent types again. */
  onEdit: () => void;
}) {
  return (
    <div className="account-field">
      <label htmlFor={id}>Nickname</label>
      <input
        id={id}
        name="nickname"
        className="field"
        maxLength={KID_NICKNAME_MAX}
        autoComplete="off"
        defaultValue={defaultValue}
        required
        onChange={onEdit}
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-help`}
      />
      <span id={`${id}-help`} className={invalid ? 'account-help account-error' : 'account-help'}>
        {NICKNAME_RULE}
      </span>
    </div>
  );
}

export function Segmented<T extends string>({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="account-field">
      <span id={id} className="family-label">
        {label}
      </span>
      <div className="segmented family-segmented" role="group" aria-labelledby={id}>
        {options.map((o) => (
          <Button key={o.id} aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
            {o.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function AgeGroupField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: AgeGroupId;
  onChange: (v: AgeGroupId) => void;
}) {
  return (
    <Segmented
      id={id}
      label="Age group"
      options={AGES.map((a) => ({ id: a, label: AGE_LABEL[a] }))}
      value={value}
      onChange={onChange}
    />
  );
}

export function AvatarField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: AvatarId;
  onChange: (v: AvatarId) => void;
}) {
  return (
    <div className="account-field">
      <span id={id} className="family-label">
        Avatar
      </span>
      <div className="family-avatars" role="group" aria-labelledby={id}>
        {AVATAR_IDS.map((a) => (
          <Button
            key={a}
            variant="icon"
            icon={avatarIcon(a)}
            aria-label={AVATAR_LABEL[a]}
            aria-pressed={value === a}
            onClick={() => onChange(a)}
          />
        ))}
      </div>
    </div>
  );
}

/** A large on/off toggle with its state in words (the /admin switches' pattern). */
export function Toggle({
  label,
  on,
  onClick,
  loading,
  ref,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  loading?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <Button
      ref={ref}
      className="family-toggle"
      aria-pressed={on}
      loading={loading}
      onClick={onClick}
    >
      <span>{label}</span>
      {/* The state is aria-pressed for screen readers; the toggle's name stays put. */}
      <span className="family-toggle-state" aria-hidden="true">
        <Icon name={on ? 'check' : 'zzz'} /> {on ? 'ON' : 'OFF'}
      </span>
    </Button>
  );
}
