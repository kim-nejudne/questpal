import type { Db } from '../db/database.js';
import { createAuth, type AuthConfig } from './auth.js';

/**
 * Makes `email` an admin (creating the account without a password if it is new) and returns a
 * one-time link, valid 24 h, where its owner sets the password. The token rides in the URL
 * fragment, so it never reaches a server log; Better Auth stores only its hash.
 */
export async function createAdminLink(db: Db, config: AuthConfig, email: string): Promise<string> {
  let token: string | undefined;
  const auth = createAuth(db, config, async (data) => {
    token = data.token;
  });
  const { internalAdapter } = await auth.$context;
  const found = await internalAdapter.findUserByEmail(email);
  if (found) await internalAdapter.updateUser(found.user.id, { role: 'admin' });
  else
    await internalAdapter.createUser(
      {
        email,
        name: email.split('@')[0]!,
        emailVerified: true,
        role: 'admin',
      },
      { method: 'admin' },
    );
  await auth.api.requestPasswordReset({ body: { email } });
  if (!token) throw new Error('no setup token was issued');
  return `${config.webOrigin}/login/setup#${token}`;
}
