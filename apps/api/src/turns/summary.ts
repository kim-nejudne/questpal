// The rolling summary's request and reply (spec §7.4 step 6, §7.12, DECISIONS 44).
import { SummaryOutput } from '@questpal/prompts';
import { actionsText, escapeTags, FOLD_ROUNDS, RAW_ROUNDS, type PastRound } from '../dm/context.js';

/** The oldest rounds to fold, if folding them still leaves more than RAW_ROUNDS raw. */
export const roundsToFold = (rounds: PastRound[]): PastRound[] =>
  rounds.length - FOLD_ROUNDS > RAW_ROUNDS ? rounds.slice(0, FOLD_ROUNDS) : [];

/** The current summary and the rounds to fold. Both come from player text, so both are escaped. */
export function foldRequest(summary: string | null, rounds: PastRound[]): string {
  return [
    `<summary>${summary ? escapeTags(summary) : 'No summary yet.'}</summary>`,
    ...rounds.map(
      (r) =>
        `<round>\n${actionsText(r.actions)}\n<narration>${escapeTags(r.narration)}</narration>\n</round>`,
    ),
  ].join('\n');
}

/** The summary from the model's JSON reply (fenced or not); null if it is not a valid one. */
export function parseSummary(text: string): string | null {
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    const parsed = SummaryOutput.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data.summary.trim() || null : null;
  } catch {
    return null;
  }
}
