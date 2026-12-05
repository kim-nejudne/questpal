// Parent accounts come only from invites (spec §4.3, F53): Kim makes a single-use link in /admin, the
// parent opens `/invite/:token` and sets email and password, which creates a family or joins the one
// the invite names (the second parent). Sign-up stays off; this is the only other way in.
import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  GoneException,
  Header,
  HttpCode,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  CreateInvite,
  INVITE_TTL_DAYS,
  RedeemInvite,
  type AdminFamily,
  type AdminInvite,
  type AdminInviteRow,
} from '@questpal/shared';
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { account, families, familyMembers, invites, user } from '../db/schema.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { AUTH, type Auth } from './auth.js';

const DAY_MS = 24 * 60 * 60_000;
export const INVITE_DEAD = 'invite_dead';
export const EMAIL_TAKEN = 'email_taken';

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

class CreateInviteBody extends zodDto(CreateInvite) {}
class RedeemInviteBody extends zodDto(RedeemInvite) {}

@Injectable()
export class InvitesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  /** A 7-day single-use link; only the token's SHA-256 is stored, so the link is shown once. */
  async create(webOrigin: string, familyId?: string): Promise<AdminInvite> {
    if (familyId) {
      const [found] = await this.db.select().from(families).where(eq(families.id, familyId));
      if (!found) throw new NotFoundException();
    }
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(this.now().getTime() + INVITE_TTL_DAYS * DAY_MS);
    await this.db
      .insert(invites)
      .values({ tokenHash: hashOf(token), familyId: familyId ?? null, expiresAt });
    return {
      url: `${webOrigin}/invite/${token}`,
      expiresAt: expiresAt.toISOString(),
      familyId: familyId ?? null,
    };
  }

  /**
   * Spends the invite and creates the parent (role `parent`, a credential account) and, for a
   * new-family invite, the family, all in one transaction: a refused email leaves the invite unused.
   */
  async redeem({ token, email: address, password }: RedeemInvite): Promise<{ email: string }> {
    const now = this.now();
    const live = and(
      eq(invites.tokenHash, hashOf(token)),
      isNull(invites.usedAt),
      gt(invites.expiresAt, now),
    );
    // A dead token costs one indexed read, never a scrypt run.
    const [found] = await this.db.select({ id: invites.id }).from(invites).where(live);
    if (!found) throw new GoneException({ error: INVITE_DEAD });
    // Hashed outside the transaction: scrypt is slow and needs no lock.
    const hash = await (await this.auth.$context).password.hash(password);
    // The user and credential rows are what Better Auth's sign-in reads (invites.test.ts signs in).
    const created = this.db.transaction(async (tx) => {
      // The conditional update is the single-use check: of two racing redemptions only one matches.
      const [invite] = await tx.update(invites).set({ usedAt: now }).where(live).returning();
      if (!invite) throw new GoneException({ error: INVITE_DEAD });
      const [taken] = await tx.select({ id: user.id }).from(user).where(eq(user.email, address));
      // SPEC-QUESTION: an existing account can't join by invite; one family per user (DECISIONS 74).
      if (taken) throw new ConflictException({ error: EMAIL_TAKEN });

      // SPEC-QUESTION: §4.3 asks no family name; the email's local part names it (DECISIONS 74).
      const local = address.split('@')[0]!;
      const userId = randomUUID();
      await tx.insert(user).values({ id: userId, email: address, name: local, role: 'parent' });
      await tx.insert(account).values({
        id: randomUUID(),
        userId,
        accountId: userId,
        providerId: 'credential',
        password: hash,
      });
      const familyId =
        invite.familyId ??
        (await tx.insert(families).values({ name: local }).returning({ id: families.id }))[0]!.id;
      await tx.insert(familyMembers).values({ userId, familyId });
      return { email: address };
    });
    // Two invites redeemed at once with one new email: the unique email refuses the second.
    return created.catch((e: unknown) => {
      if ((e as { cause?: { code?: string } }).cause?.code === '23505')
        throw new ConflictException({ error: EMAIL_TAKEN });
      throw e;
    });
  }

  /** Every family with its parents' emails, oldest first: /admin's second-parent invite list. */
  async families(): Promise<AdminFamily[]> {
    const rows = await this.db
      .select({ id: families.id, name: families.name, email: user.email })
      .from(families)
      .leftJoin(familyMembers, eq(familyMembers.familyId, families.id))
      .leftJoin(user, eq(user.id, familyMembers.userId))
      .orderBy(asc(families.createdAt), asc(familyMembers.createdAt));
    const byId = new Map<string, AdminFamily>();
    for (const r of rows) {
      const f = byId.get(r.id) ?? { id: r.id, name: r.name, members: [] };
      if (r.email) f.members.push(r.email);
      byId.set(r.id, f);
    }
    return [...byId.values()];
  }

  /** Every invite, newest first; a second-parent invite names its family by its parents' emails. */
  async list(): Promise<AdminInviteRow[]> {
    const [rows, all] = await Promise.all([
      this.db.select().from(invites).orderBy(desc(invites.createdAt), desc(invites.id)),
      this.families(),
    ]);
    const now = this.now().getTime();
    const byId = new Map(all.map((f) => [f.id, f]));
    return rows.map((r) => ({
      id: r.id,
      family: r.familyId ? { id: r.familyId, members: byId.get(r.familyId)?.members ?? [] } : null,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      usedAt: r.usedAt?.toISOString() ?? null,
      status: r.usedAt ? 'used' : r.expiresAt.getTime() > now ? 'pending' : 'expired',
    }));
  }

  /**
   * Deletes an unused invite, so its link answers `invite_dead`. A used one is 409: its account
   * exists and is removed by deleting the family, not here.
   */
  async revoke(id: string): Promise<void> {
    const [gone] = await this.db
      .delete(invites)
      .where(and(eq(invites.id, id), isNull(invites.usedAt)))
      .returning({ id: invites.id });
    if (gone) return;
    const [used] = await this.db.select({ id: invites.id }).from(invites).where(eq(invites.id, id));
    if (used) throw new ConflictException({ error: 'invite_used' });
    throw new NotFoundException();
  }
}

/** `/api/invites/redeem`: public; the token is the credential (32 random bytes). */
@Controller('invites')
export class InvitesController {
  constructor(private readonly invitesService: InvitesService) {}

  @Post('redeem')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  redeem(@Body() body: RedeemInviteBody): Promise<{ email: string }> {
    return this.invitesService.redeem(body);
  }
}

/** Under `/api/admin`, so AdminGuard lets only an admin in. */
@Controller('admin')
export class AdminInvitesController {
  constructor(
    private readonly invitesService: InvitesService,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  @Post('invites')
  @Header('Cache-Control', 'private, no-store')
  create(@Body() body: CreateInviteBody): Promise<AdminInvite> {
    return this.invitesService.create(String(this.auth.options.baseURL), body.familyId);
  }

  @Get('invites')
  @Header('Cache-Control', 'private, no-store')
  list(): Promise<AdminInviteRow[]> {
    return this.invitesService.list();
  }

  @Delete('invites/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'private, no-store')
  revoke(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.invitesService.revoke(id);
  }

  @Get('families')
  @Header('Cache-Control', 'private, no-store')
  families(): Promise<AdminFamily[]> {
    return this.invitesService.families();
  }
}
