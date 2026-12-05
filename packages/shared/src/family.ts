// The family dashboard's bodies and views (spec §4.3, §10.2, F54). A kid profile holds only these
// fields: no birthday, photo, email or free text (§6, G2).
import { z } from 'zod';
import type { AgeGroupId } from './age-groups.js';

export const KID_NICKNAME_MAX = 20;
export const KIDS_MAX = 8;
export const PIN_TRIES = 5;
export const PIN_LOCK_MINUTES = 5;
export const SESSION_LIMIT_MIN = 20;
export const SESSION_LIMIT_MAX = 90;
export const SESSION_LIMIT_DEFAULT = 45;

/** Picture avatars only; each id is an icon in the web's bundled set (no photos, §6). */
export const AVATAR_IDS = [
  'mage',
  'shield',
  'bow',
  'crystal-ball',
  'telescope',
  'star',
  'sparkles',
  'map',
] as const;
export type AvatarId = (typeof AVATAR_IDS)[number];

export const STRICTNESS = ['standard', 'extra-gentle'] as const;
export type Strictness = (typeof STRICTNESS)[number];

const AgeGroup = z.enum(['6-8', '9-10', '11-12']) satisfies z.ZodType<AgeGroupId>;

/** 4 to 8 digits. */
export const Pin = z.string().regex(/^\d{4,8}$/);

/**
 * As a hero name: letters, marks, spaces, apostrophes and hyphens; no digits, links or tags. The
 * curly ’ too: phone keyboards type it for '.
 */
export const KidNickname = z
  .string()
  .trim()
  .min(1)
  .max(KID_NICKNAME_MAX)
  .regex(/^[\p{L}\p{M}'’ -]+$/u);

export const CreateKid = z.strictObject({
  nickname: KidNickname,
  ageGroup: AgeGroup,
  avatarId: z.enum(AVATAR_IDS),
});
export type CreateKid = z.infer<typeof CreateKid>;

export const UpdateKid = z.strictObject({
  nickname: KidNickname.optional(),
  ageGroup: AgeGroup.optional(),
  avatarId: z.enum(AVATAR_IDS).optional(),
  strictness: z.enum(STRICTNESS).optional(),
  micEnabled: z.boolean().optional(),
  realDice: z.boolean().optional(),
});
export type UpdateKid = z.infer<typeof UpdateKid>;

/** `sessionLimitMin: null` is "off". */
export const UpdateFamilySettings = z.strictObject({
  sessionLimitMin: z.int().min(SESSION_LIMIT_MIN).max(SESSION_LIMIT_MAX).nullable().optional(),
  tableReadAloud: z.boolean().optional(),
});
export type UpdateFamilySettings = z.infer<typeof UpdateFamilySettings>;

/** Setting the first PIN needs no `currentPin`; changing it does. */
export const SetPin = z.strictObject({ pin: Pin, currentPin: Pin.optional() });
export type SetPin = z.infer<typeof SetPin>;

export const VerifyPin = z.strictObject({ pin: Pin });
export type VerifyPin = z.infer<typeof VerifyPin>;

export type KidProfile = {
  id: string;
  nickname: string;
  ageGroup: AgeGroupId;
  avatarId: AvatarId;
  strictness: Strictness;
  micEnabled: boolean;
  realDice: boolean;
};

export type FamilySettings = {
  pinSet: boolean;
  sessionLimitMin: number | null;
  tableReadAloud: boolean;
  /** The parent has read the one-time voice notice; a mic can't turn on before. */
  voiceNoticeSeen: boolean;
};

/** `GET /api/family`. */
export type FamilyView = { settings: FamilySettings; kids: KidProfile[] };
