import { loadEnv } from './config/env.js';
import { createApp } from './create-app.js';

const env = loadEnv(process.env);
const app = await createApp();
await app.listen(env.PORT, '0.0.0.0');

// In the container Node is PID 1, which has no default SIGTERM action: without this, `docker stop`
// waits 10 s and kills. Open connections get 4 s to finish, then the process exits anyway.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    setTimeout(() => process.exit(0), 4000).unref();
    void app.close().finally(() => process.exit(0));
  });
}
