// The three age groups and their targets, spec §2.2. Mixed-age tables use the youngest
// player's group for reading level and scariness; difficulty is a campaign setting.

export type AgeGroupId = '6-8' | '9-10' | '11-12';

export type AgeGroup = {
  minAge: number;
  maxAge: number;
  replySentences: { min: number; max: number };
  replyWordCap: number;
  fkGradeMax: number; // Flesch-Kincaid grade
  sentenceWordCap: number | null;
  scariness: { level: 1 | 2 | 3; text: string }; // "Extra gentle" moves one level down (spec §10.1)
  difficulty: { normal: number; hard: number }; // check targets
  fightRounds: { min: number; max: number };
  monsterNote: string | null;
};

export const AGE_GROUPS: Record<AgeGroupId, AgeGroup> = {
  '6-8': {
    minAge: 6,
    maxAge: 8,
    replySentences: { min: 2, max: 4 },
    replyWordCap: 60,
    fkGradeMax: 2.5,
    sentenceWordCap: 10,
    scariness: { level: 1, text: 'Silly-spooky; peril resolved within the same reply' },
    difficulty: { normal: 8, hard: 12 },
    fightRounds: { min: 2, max: 3 },
    monsterNote: 'Monsters flee early',
  },
  '9-10': {
    minAge: 9,
    maxAge: 10,
    replySentences: { min: 3, max: 5 },
    replyWordCap: 90,
    fkGradeMax: 4.5,
    sentenceWordCap: null,
    scariness: { level: 2, text: 'Mild danger, spooky moments' },
    difficulty: { normal: 10, hard: 15 },
    fightRounds: { min: 3, max: 5 },
    monsterNote: null,
  },
  '11-12': {
    minAge: 11,
    maxAge: 12,
    replySentences: { min: 4, max: 6 },
    replyWordCap: 120,
    fkGradeMax: 6.5,
    sentenceWordCap: null,
    scariness: { level: 3, text: 'Suspense and tension allowed' },
    difficulty: { normal: 10, hard: 15 },
    fightRounds: { min: 3, max: 5 },
    monsterNote: 'Monsters use simple tactics',
  },
};

/**
 * "Extra gentle" strictness lowers every check target by this much (§10.1: one step down on
 * difficulty). 2 is the step from 9–10's normal target to 6–8's, and it eases every group, which the
 * next-younger group's targets would not for 11–12 (DECISIONS 87).
 */
export const GENTLE_STEP = 2;
