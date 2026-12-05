// The 🔧 panel's data (spec §9.2): each stored turn of a demo playthrough, built from its `turns` row
// and its `llm_calls` rows. Only what players may see: tool args and results go through
// `traceTool` (public args, projected events), and no model or player text is read.
import { loadPrompt, PROMPT_NAMES, type Prompt } from '@questpal/prompts';
import type { DemoTraceTurn } from '@questpal/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/database.js';
import { llmCalls, turns } from '../db/schema.js';
import type { LlmTrace } from '../llm/llm.service.js';
import { storedOutcome, traceTool } from '../turns/trace-tool.js';

let prompts: Map<string, Prompt> | undefined;
/** A prompt hash back to its file's name and version; null for a hash this build doesn't ship. */
function promptOf(hash: string | null): DemoTraceTurn['prompt'] {
  prompts ??= new Map(PROMPT_NAMES.map((n) => [loadPrompt(n).hash, loadPrompt(n)]));
  const p = hash ? prompts.get(hash) : undefined;
  return p ? { name: p.name, version: p.version, hash: p.hash } : null;
}

export async function demoTrace(
  db: Db,
  playthroughId: string,
  party: Set<string>,
): Promise<DemoTraceTurn[]> {
  const rows = await db
    .select({
      id: turns.id,
      safetyVerdict: turns.safetyVerdict,
      promptHash: turns.promptHash,
      memory: turns.memory,
    }) // prettier-ignore
    .from(turns)
    .where(eq(turns.playthroughId, playthroughId))
    .orderBy(asc(turns.roundNo), asc(turns.createdAt), asc(turns.id));
  if (!rows.length) return [];
  const calls = await db
    .select()
    .from(llmCalls)
    .where(
      inArray(
        llmCalls.turnId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(llmCalls.createdAt), asc(llmCalls.id));

  return rows.map((t): DemoTraceTurn => {
    const mine = calls.filter((c) => c.turnId === t.id);
    const dm = mine.filter((c) => c.purpose === 'dm');
    const check = mine.find((c) => c.purpose === 'output-check');
    const verdict = (check?.guardrailVerdicts as LlmTrace['guardrailVerdicts'] | null)?.find(
      (v) => v.stage === 'output',
    );
    const sum = (k: 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens') =>
      dm.reduce((n, c) => n + c[k], 0);
    return {
      turnId: t.id,
      model: dm[0]?.model ?? null,
      inputTokens: sum('inputTokens'),
      cacheReadTokens: sum('cacheReadTokens'),
      cacheWriteTokens: sum('cacheWriteTokens'),
      outputTokens: sum('outputTokens'),
      costUsd: mine.reduce((n, c) => n + c.costUsd, 0),
      firstTokenMs: dm[0]?.ttftMs ?? null,
      totalMs: mine.reduce((n, c) => n + (c.totalMs ?? 0), 0),
      tools: dm.flatMap((c) =>
        ((c.toolCalls as LlmTrace['toolCalls'] | null) ?? []).map((call) =>
          traceTool(call, storedOutcome(call.result), party),
        ),
      ),
      // Demo only: §9.2 shows guard verdicts and cost to the visitor (DECISIONS 57); both verdicts
      // are codes the server wrote from parsed replies (`OutputGuard`, `InputGuard`), never model text.
      guard: {
        input: t.safetyVerdict,
        // A check that never answered (an error, a cap) failed closed: the reply was retracted.
        output: check
          ? {
              verdict: verdict?.verdict ?? 'fail',
              category: verdict?.category ?? null,
              model: check.model,
              ms: check.totalMs,
            }
          : null,
      },
      // The mode is the turn's; the ids are logged on each of its DM calls (`retrieved_fact_ids`).
      memory: t.memory && { ...t.memory, factIds: dm[0]?.retrievedFactIds ?? [] },
      prompt: promptOf(t.promptHash),
    };
  });
}
