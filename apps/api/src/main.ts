import { loadEnv, type Env } from './config/env.js';
import { createApp } from './create-app.js';
import { openDatabase, type Database } from './db/database.js';
import { NO_DEMO_LIMITS } from './demo/limits.js';
import { startupMessage } from './startup-message.js';

let env: Env;
let db: Database;
try {
  env = loadEnv(process.env);
  // Pending migrations run here, under the advisory lock, before the app listens (spec §13 CI/CD).
  db = await openDatabase(env);
} catch (err) {
  console.error(
    `Start-up failed: ${startupMessage(err, [process.env.DATABASE_URL, process.env.DATABASE_URL_UNPOOLED])}`,
  );
  process.exit(1);
}
const app = await createApp(db, {
  llm: {
    mode: env.LLM_MODE,
    keys: {
      demo: env.ANTHROPIC_API_KEY_DEMO,
      family: env.ANTHROPIC_API_KEY_FAMILY,
      reserve: env.ANTHROPIC_API_KEY_RESERVE,
    },
  },
  alerts: { ntfyTopic: env.NTFY_TOPIC },
  cookieSecret: env.COOKIE_SECRET,
  auth: { secret: env.BETTER_AUTH_SECRET, webOrigin: env.WEB_ORIGIN },
  evalIngestToken: env.EVAL_INGEST_TOKEN,
  embeddings: { mode: env.EMBEDDINGS_MODE, apiKey: env.VOYAGE_API_KEY },
  demo: {
    turnstileSecret: env.TURNSTILE_SECRET_KEY,
    limits:
      env.PGLITE_DEMO_LIMITS === 'off' && env.DATABASE_URL.startsWith('pglite://')
        ? NO_DEMO_LIMITS
        : undefined,
  },
});
if (env.LLM_MODE === 'live' && !env.TURNSTILE_SECRET_KEY)
  console.warn('TURNSTILE_SECRET_KEY is unset: the demo stays paused (not configured).');
await app.listen(env.PORT, '0.0.0.0');

// In the container Node is PID 1, which has no default SIGTERM action: without this, `docker stop`
// waits 10 s and kills. Open connections get 4 s to finish, then the process exits anyway.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    setTimeout(() => process.exit(0), 4000).unref();
    void app.close().finally(() => process.exit(0));
  });
}
