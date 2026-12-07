// ⑤ Live numbers (DESIGN.md "/ Landing (v2)" ⑤, spec §13): the landing's one server-side fetch, of the
// public `GET /api/lab`, and the mapping from its `LabData` to the tiles. Choices: DECISIONS 116.
import { CAPS, EVAL_METRICS, type EvalMetric, type LabData } from '@questpal/shared';

export const LAB_TIMEOUT_MS = 2000;
export const LAB_REVALIDATE_S = 60;
/** The suite the eval tile shows (evals/src/cli.ts names the smoke subset `<suite>-smoke`). */
export const SMOKE_SUITE = 'dm-smoke';

/**
 * `GET <origin>/api/lab`, cached for 60 s, no cookie and no key. Null when it fails, answers non-200 or
 * takes over 2 s, so the landing falls back to the caps and never fails its render or the build.
 */
export async function loadLab(
  origin: string,
  get: typeof fetch = fetch,
  ms = LAB_TIMEOUT_MS,
): Promise<LabData | null> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A race as well as the signal: Next drops the signal when it revalidates a stale entry.
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, ms);
  });
  // Async, so even a fetch that throws synchronously becomes a rejection the race catches.
  const answer = (async () => {
    const res = await get(`${origin}/api/lab`, {
      signal: abort.signal,
      next: { revalidate: LAB_REVALIDATE_S },
    });
    return res.ok ? ((await res.json()) as LabData) : null;
  })();
  try {
    return await Promise.race([answer, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    answer.catch(() => {}); // the loser of the race may still reject
  }
}

/** Whole dollars bare, the rest to the cent: "$45", "$0.30". */
export const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
export const cents = (n: number) => `$${n.toFixed(2)}`;
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

/** "hard gate · 100%", "soft gate · ≥95%", "soft gate · ≤5%", "report · shown only". */
export function gateLabel(metric: EvalMetric): string {
  const t: { gate: string; min?: number; max?: number } = EVAL_METRICS[metric];
  const fmt = (v: number) => (metric === 'theme-age-fit' ? `${v}/5` : pct(v));
  if (t.gate === 'report') return 'report · shown only';
  if (t.gate === 'hard') return 'hard gate · 100%';
  if (t.min !== undefined) return `soft gate · ≥${fmt(t.min)}`;
  return `soft gate · ≤${fmt(t.max ?? 0)}`;
}

export interface EvalRow {
  metric: EvalMetric;
  label: string;
  gate: string;
  ok: boolean;
  k: number;
  n: number;
}
export interface CapRow {
  category: LabData['spend'][number]['category'];
  caps: string;
  spentUsd: number;
  /** spent / lifetime cap, 0–1. */
  share: number;
}
export interface LiveNumbers {
  /** Null until a `dm-smoke` run exists. */
  evals: { meta: string; rows: EvalRow[] } | null;
  caps: CapRow[];
  testing: { spentUsd: number; capUsd: number } | null;
  /** §8's caching row, "usd-per-session"; null until it is measured. */
  perPlay: { after: number; before: number | null; n: number } | null;
}

/** A number the tiles format; anything else throws, so a drifted answer renders the offline panel. */
function num(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError('lab: not a number');
  return v;
}

const GATE_ORDER = { hard: 0, soft: 1, report: 2 } as const;
const METRIC_ORDER = Object.keys(EVAL_METRICS) as EvalMetric[];
const modelName = (m: string) => m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, '-$1.$2');
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** "$0.30 / session · $1.50 / day · $45 lifetime" for demo (from `CAPS`), "$25 lifetime" for the rest. */
function capsText(category: CapRow['category'], capUsd: number): string {
  const { perSession, daily } = CAPS[category];
  return [
    perSession !== undefined && `${money(perSession)} / session`,
    daily !== undefined && `${money(daily)} / day`,
    `${money(capUsd)} lifetime`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function liveNumbers(data: LabData): LiveNumbers {
  // One entry per suite and model: the smoke run on any model that ran last.
  const smoke = data.suites
    .filter((s) => s.suite === SMOKE_SUITE && s.versions.length)
    .sort((a, b) => b.versions[0]!.lastRunAt.localeCompare(a.versions[0]!.lastRunAt))[0];
  const latest = smoke?.versions[0];
  const rows = latest
    ? METRIC_ORDER.filter((m) => latest.scores[m])
        .sort((a, b) => GATE_ORDER[EVAL_METRICS[a].gate] - GATE_ORDER[EVAL_METRICS[b].gate])
        .map((metric): EvalRow => {
          const s = latest.scores[metric]!;
          return {
            metric,
            label: EVAL_METRICS[metric].label,
            gate: gateLabel(metric),
            ok: s.ok === true,
            k: Math.round(num(s.value) * num(s.n)),
            n: s.n,
          };
        })
    : [];
  const testing = data.spend.find((s) => s.category === 'testing');
  const caching = data.measurements.find((m) => m.id === 'caching')?.measures['usd-per-session'];
  return {
    evals:
      smoke && latest
        ? {
            meta: [smoke.suite, modelName(smoke.model), latest.gitSha.slice(0, 7), day(latest.lastRunAt)].join(' · '), // prettier-ignore
            rows,
          }
        : null,
    caps: data.spend.map((s) => ({
      category: s.category,
      caps: capsText(s.category, num(s.capUsd)),
      spentUsd: num(s.spentUsd),
      share: s.capUsd > 0 ? Math.min(1, s.spentUsd / s.capUsd) : 0,
    })),
    testing: testing ? { spentUsd: num(testing.spentUsd), capUsd: num(testing.capUsd) } : null,
    perPlay: caching
      ? {
          after: num(caching.after),
          before: caching.before === null ? null : num(caching.before),
          n: num(caching.n),
        }
      : null,
  };
}

/** The offline panel's caps, straight from `CAPS`: every limit of each category. */
export function offlineCaps(): { category: keyof typeof CAPS; text: string }[] {
  return (Object.keys(CAPS) as (keyof typeof CAPS)[]).map((category) => {
    const c = CAPS[category];
    const text = [
      c.perSession !== undefined && `${money(c.perSession)} / session`,
      c.daily !== undefined && `${money(c.daily)} / day`,
      c.monthly !== undefined && `${money(c.monthly)} / month`,
      `${money(c.lifetime)} lifetime`,
    ]
      .filter(Boolean)
      .join(' · ');
    return { category, text };
  });
}
