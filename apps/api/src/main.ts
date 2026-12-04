import { loadEnv } from './config/env.js';
import { createApp } from './create-app.js';

const env = loadEnv(process.env);
const app = await createApp();
await app.listen(env.PORT, '0.0.0.0');
