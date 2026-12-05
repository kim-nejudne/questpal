import { z } from 'zod';

// The only place the API reads process.env (spec §13 Secrets). Parsed once at start-up; an error
// names the variable and the problem, never its value.

const databaseUrl = z
  .string()
  .regex(
    /^(postgres|postgresql):\/\/\S+$|^pglite:\/\/\S+$/,
    'must be a postgres:// URL, pglite://memory or pglite://<dir>',
  );
const secret = z.string().min(32, 'must be at least 32 characters');
const optional = z.string().optional();
const port = 'must be an integer from 1 to 65535';

const schema = z.object({
  PORT: z.coerce.number(port).int(port).min(1, port).max(65535, port).default(3001),
  DATABASE_URL: databaseUrl,
  DATABASE_URL_UNPOOLED: databaseUrl,
  BETTER_AUTH_SECRET: secret,
  COOKIE_SECRET: secret,
  WEB_ORIGIN: z
    .string()
    .refine(
      (v) => URL.canParse(v) && new URL(v).origin === v,
      'must be an origin like https://host',
    ),
  // fake replays scripted scenarios (dev, tests, Playwright); production sets live.
  LLM_MODE: z.enum(['fake', 'live'], 'must be fake or live').default('fake'),
  ANTHROPIC_API_KEY_DEMO: optional,
  ANTHROPIC_API_KEY_FAMILY: optional,
  ANTHROPIC_API_KEY_RESERVE: optional,
  // fake: a deterministic hash embedding (dev, tests, CI); live: Voyage, full-text only without a key.
  EMBEDDINGS_MODE: z.enum(['fake', 'live'], 'must be fake or live').default('fake'),
  VOYAGE_API_KEY: optional,
  TURNSTILE_SECRET_KEY: optional,
  NTFY_TOPIC: optional,
  // Unset: the eval ingest refuses everything. Long enough that guessing it over HTTP is hopeless.
  EVAL_INGEST_TOKEN: secret.optional(),
  // Dev and CI only: kill switches a pglite:// database starts with on (DECISIONS 49). Ignored on Postgres.
  PGLITE_FLAGS_ON: z
    .string()
    .regex(/^[a-z_]+(,[a-z_]+)*$/, 'must be comma-separated flag names')
    .optional(),
  // Dev and CI only: turns off the per-IP, concurrency and turn-rate limits on a pglite:// database,
  // since playtests start many sessions from one machine (DECISIONS 54). Ignored on Postgres.
  PGLITE_DEMO_LIMITS: z.literal('off', 'must be off').optional(),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: Record<string, string | undefined>): Env {
  // An empty value (`NAME=` in an env file) counts as unset.
  const present = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v !== ''),
  );
  const result = schema.safeParse(present);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const name = String(issue.path[0]);
  // Every check above carries its own message, so Zod's defaults (which can quote input) never show.
  const problem = present[name] === undefined ? 'is required' : issue.message;
  throw new Error(`Invalid environment: ${name} ${problem}`);
}
