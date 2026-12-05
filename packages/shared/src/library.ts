// The family library (spec §4.4, F55): library campaigns plus the family's own, as cards. Only
// player-safe fields: the title and the public summary, never a `dmOnly` field.
import { AGE_GROUPS, type AgeGroupId } from './age-groups.js';
import { Campaign } from './campaign.js';

export const CAMPAIGN_LENGTHS = Campaign.shape.meta.shape.length.options;
export type CampaignLength = (typeof CAMPAIGN_LENGTHS)[number];

/** `in-progress`: approved, with a playthrough of this family still going. */
export type LibraryStatus = 'draft' | 'approved' | 'in-progress';

export type LibraryCard = {
  id: string; // the campaign id
  title: string;
  themeId: string;
  length: CampaignLength;
  ageRange: { min: number; max: number };
  hook: string; // `meta.summary.public`
  source: 'library' | 'family';
  status: LibraryStatus;
  /** This family's playthroughs still going, newest first. */
  playthroughs: { id: string; startedAt: string }[];
};

/** `GET /api/family/library`. */
export type LibraryView = { campaigns: LibraryCard[] };

/** `POST /api/family/library/:id/start`. */
export type StartedPlaythrough = { playthroughId: string };

export type LibraryFilter = { themeId?: string; length?: CampaignLength; ageGroup?: AgeGroupId };

/** A campaign fits an age group when their age ranges overlap. */
export const fitsAgeGroup = (range: { min: number; max: number }, group: AgeGroupId): boolean =>
  range.min <= AGE_GROUPS[group].maxAge && range.max >= AGE_GROUPS[group].minAge;

export const filterLibrary = (cards: LibraryCard[], f: LibraryFilter): LibraryCard[] =>
  cards.filter(
    (c) =>
      (!f.themeId || c.themeId === f.themeId) &&
      (!f.length || c.length === f.length) &&
      (!f.ageGroup || fitsAgeGroup(c.ageRange, f.ageGroup)),
  );
