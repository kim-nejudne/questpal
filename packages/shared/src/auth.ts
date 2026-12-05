// Shared by the API's Better Auth config and the web's password forms (F36), and parent invites (F53).
import { z } from 'zod';

export const MIN_PASSWORD_LENGTH = 12;
/** Better Auth's own upper bound; the invite form checks the same. */
export const MAX_PASSWORD_LENGTH = 128;
export const INVITE_TTL_DAYS = 7;

/** `POST /api/admin/invites`: a new family, or the second parent of `familyId`. */
export const CreateInvite = z.strictObject({ familyId: z.uuid().optional() });
export type CreateInvite = z.infer<typeof CreateInvite>;

/** `POST /api/invites/redeem`: the link's token rides in the body, never in an API URL. */
export const RedeemInvite = z.strictObject({
  token: z.string().min(1).max(100),
  // Trimmed and lowercased, as Better Auth stores and signs in emails.
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
});
export type RedeemInvite = z.infer<typeof RedeemInvite>;

/** A freshly made invite: the link exists only in this reply (the database keeps its hash). */
export type AdminInvite = { url: string; expiresAt: string; familyId: string | null };
/** `GET /api/admin/families`: who is in each family, for the second-parent invite. */
export type AdminFamily = { id: string; name: string; members: string[] };
