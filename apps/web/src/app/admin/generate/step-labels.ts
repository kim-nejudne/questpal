// Generation step names and states in words, for /admin/generate and the public /workshop.
import type { GenerationStep } from '@questpal/shared';

export const STEP: Record<GenerationStep['step'], string> = {
  gate: 'Idea safety check',
  outline: 'Outline',
  expansion: 'Full campaign',
  validate: 'Code checks',
  balance: 'Balance',
  repair: 'Repair',
  review: 'Safety and fit review',
  store: 'Save',
};
export const STATUS: Record<GenerationStep['status'], string> = {
  ok: 'Done',
  skipped: 'Skipped',
  rejected: 'Turned away',
  failed: 'Failed',
};
export const STEP_ICON = {
  ok: 'check',
  skipped: 'zzz',
  rejected: 'raised-hand',
  failed: 'raised-hand',
} as const;
