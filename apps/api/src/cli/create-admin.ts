// On the droplet: `docker compose exec app node dist/cli/create-admin.js <email>` (spec §2.1).
// Prints a one-time setup link (24 h); the password is typed into the web page, never a shell.
import { z } from 'zod';
import { createAdminLink } from '../auth/setup-link.js';
import { loadEnv } from '../config/env.js';
import { openDatabase } from '../db/database.js';

const email = z.email().safeParse(process.argv[2]?.trim().toLowerCase());
if (!email.success) {
  console.error('Usage: node dist/cli/create-admin.js <email>');
  process.exit(2);
}
const env = loadEnv(process.env);
const database = await openDatabase(env);
try {
  const link = await createAdminLink(
    database.db,
    { secret: env.BETTER_AUTH_SECRET, webOrigin: env.WEB_ORIGIN },
    email.data,
  );
  console.log(`${email.data} is an admin now (an existing account keeps its data and gets a new`);
  console.log('password from this link). Open it within 24 hours; it works once:');
  console.log(link);
} finally {
  await database.close();
}
