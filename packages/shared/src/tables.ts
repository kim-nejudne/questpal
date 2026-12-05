// Tables, seats and joins (spec §4.5 join security, §7.13 streams, F57; DECISIONS 77).
import { z } from 'zod';
import { ArchetypeId, Stat } from './campaign.js';
import { DEMO_TEXT_MAX, HeroName, type DemoHeroCard } from './demo.js';
import { Pin, type AvatarId } from './family.js';
import type { SkinId } from './themes.js';
import type { PlayerEvent, PlayerGame } from './projection.js';
import type { TurnChoice } from './turn-events.js';

/** The typed code's letters: no I, L or O (and no digits, so no 0 or 1) to misread. */
export const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';
export const JOIN_CODE_LENGTH = 4;
/** A typed code joins only this long after the table opens (and only until Chapter 1 opens). */
export const LOBBY_MINUTES = 30;
export const JOIN_TRIES_PER_HOUR = 10;
export const MAX_SEATS = 4;
/** A table session left open longer than this ends when the table is opened again. */
export const TABLE_SESSION_HOURS = 12;
/** The DM hears "wrap up" this long before the parent's session time limit (§7.12, §10.2). */
export const WRAP_UP_MINUTES = 5;
/** A table where no one has acted for this long ends its session (§4.7). */
export const IDLE_END_MINUTES = 30;

/** A typed code as players might enter it: case and surrounding spaces don't matter. */
export const JoinCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(new RegExp(`^[${JOIN_CODE_ALPHABET}]{${JOIN_CODE_LENGTH}}$`));
/** The QR's 128-bit token, base64url. */
export const JoinToken = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

export const JoinLookup = z.strictObject({ code: JoinCode, token: JoinToken.optional() });
export type JoinLookup = z.infer<typeof JoinLookup>;

export const JoinSeat = z.strictObject({
  code: JoinCode,
  token: JoinToken.optional(),
  seatNo: z.int().min(1).max(MAX_SEATS),
});
export type JoinSeat = z.infer<typeof JoinSeat>;

/** A gathered round lasts this long before the DM resolves it with the drafts it has (§4.6). */
export const ROUND_SECONDS = 60;

/**
 * `POST /api/seat/action` (the seat cookie, F61): the seat's draft for the open round (≤280, the
 * demo's limit) and whether the kid tapped Ready. Ready needs words.
 */
export const SeatAction = z
  .strictObject({ text: z.string().max(DEMO_TEXT_MAX), ready: z.boolean() })
  .refine((a) => !a.ready || a.text.trim().length > 0, { message: 'ready needs text' });
export type SeatAction = z.infer<typeof SeatAction>;

/**
 * `POST /api/seat/roll` (F63): the seat's hero rolls for the DM's check, or `reroll` spends a Hero
 * Token on the last failed one. `d20` is the number a kid rolled on real dice: required when the
 * kid's parent turned real dice on, refused otherwise. Answered with the demo's `DemoRollResult`.
 */
export const SeatRoll = z.strictObject({
  reroll: z.literal(true).optional(),
  d20: z.int().min(1).max(20).optional(),
});
export type SeatRoll = z.infer<typeof SeatRoll>;

/** `POST /api/seat/device` (F63): the device actions that skip the DM (§4.6), on the hero's turn. */
export const SEAT_DEVICE_ACTIONS = ['potion', 'token', 'shield'] as const;
export const SeatDevice = z.strictObject({ action: z.enum(SEAT_DEVICE_ACTIONS) });
export type SeatDevice = z.infer<typeof SeatDevice>;

/**
 * `POST /api/seat/level-up` (F65): the hero's owed chapter-end choice (§4.6), +1 to a stat or one
 * more use of a once-per-rest move. The engine checks that a choice is owed and the move is its own.
 */
export const SeatLevelUp = z.strictObject({
  choice: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('stat'), stat: Stat }),
    z.strictObject({ kind: z.literal('move'), moveId: z.string().min(1).max(64) }),
  ]),
});
export type SeatLevelUp = z.infer<typeof SeatLevelUp>;

/** A hero's look, as the kid describes it (§4.5). */
export const HERO_LOOK_MAX = 80;

/**
 * `POST /api/seat/hero` (the seat cookie, F64): a hero for the seat on a new playthrough, before the
 * DM opens Chapter 1. The name defaults to the archetype's themed name; the pet is the
 * Sharpshooter's only. `kidProfileId` is who plays it (one of the family's kids, or null for a
 * friend without a profile).
 */
export const CreateHero = z
  .strictObject({
    kidProfileId: z.uuid().nullable(),
    archetype: ArchetypeId,
    name: HeroName.optional(),
    look: z.string().trim().min(1).max(HERO_LOOK_MAX).optional(),
    petName: HeroName.optional(),
  })
  .refine((h) => h.petName === undefined || h.archetype === 'sharpshooter', {
    path: ['petName'],
    message: 'only the sharpshooter has a pet',
  });
export type CreateHero = z.infer<typeof CreateHero>;

/** `POST /api/seat/start` (F64): every joined seat has a hero; a solo player may add the AI companion. */
export const StartTable = z.strictObject({ companion: z.boolean() });
export type StartTable = z.infer<typeof StartTable>;

/** A kid of the family a seat may play as: nickname and avatar only. */
export type SeatKid = { id: string; nickname: string; avatarId: AvatarId };

/** `GET /api/seat/hero` (F64): the campaign's archetype cards and the family's kids without a hero yet. */
export type HeroOptions = { skin: SkinId; heroes: DemoHeroCard[]; kids: SeatKid[] };

export const OpenTable = z.strictObject({ playthroughId: z.uuid() });
export type OpenTable = z.infer<typeof OpenTable>;

/** A seat as anyone at the table may see it: no kid profile, no token. */
export type SeatView = {
  seatNo: number;
  heroId: string | null;
  name: string | null;
  /** The seat's hero's archetype, for the join screen's portrait (F58); null before heroes exist. */
  archetype: ArchetypeId | null;
  taken: boolean;
};

/** What a code or QR shows before picking a seat (F58). */
export type JoinView = { title: string; lobbyOpen: boolean; seats: SeatView[] };

export type TableStatus = 'lobby' | 'playing' | 'ended';

/** The table device's view, from opening it. `joinToken` is the QR's, new on every open. */
export type TableView = {
  id: string;
  playthroughId: string;
  title: string;
  code: string;
  joinToken: string;
  status: TableStatus;
  sessionNo: number;
  lobbyUntil: string;
  seats: SeatView[];
  /** "Last time on…" (§4.7): the last session's checked kid recap, stored at its end; null if none. */
  lastTime: string | null;
};

export type JoinedSeat = { tableId: string; seatNo: number; heroId: string | null };

/**
 * `GET /api/seat` (the seat cookie): what the player device needs before its stream (F60). `mic`:
 * the seat's kid may use the mic (their profile's setting, off until a parent turns it on, §10.4);
 * false before the seat has a hero or when the hero has no kid profile.
 */
export type SeatInfo = {
  tableId: string;
  seatNo: number;
  heroId: string | null;
  title: string;
  themeId: string;
  status: TableStatus;
  /** The game exists (its heroes are made, F64); before, the seat makes its hero and may start play. */
  started: boolean;
  mic: boolean;
  /** The kid's parent turned real dice on: the device asks for the number rolled (F63). */
  realDice: boolean;
  seats: SeatView[];
};

/**
 * A hero's part in the round, for the TV's hero cards (§4.8 TV cues): `waiting` may only draft
 * (not their combat turn, or another hero has the spotlight); the others may send.
 */
export type RoundHeroState = 'waiting' | 'thinking' | 'ready';

/**
 * Who a round asks (§4.6, F62): `party` everyone; `spotlight` the heroes the DM's `end_turn` named;
 * `combat` the hero whose turn it is in the fight's fixed order.
 */
export type RoundMode = 'party' | 'spotlight' | 'combat';

/**
 * One message of a table session's stream (§7.13). `tool_event`: one row of the session's event log,
 * already this device's projection; the row's id is the SSE id, for Last-Event-ID replay. The rest
 * are what the TV draws (F59, DECISIONS 79), sent by the round loop (F61) and hero creation (F64):
 * `state` the projected game now; `writing` a round went to the DM; `reply` a DM reply, sent only
 * after it passed the output check (§7.10), so the TV may reveal and speak it, with the DM's
 * `choices` (`end_turn`, checked with it) for the devices' suggestion buttons (F60); `round` who the
 * open round waits for, until `endsAt` (60 s after it opened), and whom it asks (`mode`; absent is
 * `party`).
 */
export type TableStreamEvent =
  | { type: 'tool_event'; event: PlayerEvent }
  | { type: 'state'; state: PlayerGame }
  | { type: 'writing' }
  | { type: 'reply'; text: string; choices?: TurnChoice[] }
  | {
      type: 'round';
      endsAt: string;
      heroes: Record<string, RoundHeroState>;
      mode?: RoundMode;
      /** Why this seat's hero's last words were held back (F67): each seat's stream carries only its own. */
      notes?: Record<string, KidNote>;
    }
  /** A kid's words sounded like a real-world worry (§10.1): no rounds until a grown-up resumes. */
  | { type: 'paused' };

/**
 * What a kid's own device says when their words were held back (§10.1 kid input, F67). Our fixed
 * text, never the model's and never their words, so it needs no output check. `redirect`: unsafe,
 * rude or rule-bending words; `off-topic`: a link or code (the DM never sees either).
 */
export const KID_NOTES = {
  'personal-info':
    'Psst! Let’s keep real names, places and secrets out of the story, so they stay safe with you. What does your hero do next?',
  redirect:
    'Whoa, the story magic fizzles on that one! Our adventure stays kind and fun. What does your hero do instead?',
  'off-topic':
    'The DM’s crystal ball only shows this adventure! Let’s get back to the story. What does your hero do next?',
} as const;
export type KidNote = keyof typeof KID_NOTES;

/** The table's gentle pause (§10.1 real-world worry): our words, the same on every device. */
export const TABLE_PAUSE = {
  title: 'Let’s take a little break',
  text: 'The adventure will wait right here. A grown-up is coming to check in.',
} as const;

/** `POST /api/family/tables/:id/resume`: the parent PIN, required when the family has one. */
export const ResumeTable = z.strictObject({ pin: Pin.optional() });
export type ResumeTable = z.infer<typeof ResumeTable>;

/** `/join/<code>#<token>`, the QR's link. */
export const joinPath = (code: string, token: string): string => `/join/${code}#${token}`;
