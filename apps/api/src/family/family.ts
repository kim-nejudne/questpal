// The family dashboard (spec §4.3, §10.2, F54): the parent PIN, kid profiles and parent settings.
// Every query takes the family from FamilyGuard (the session's user → `family_members`), never from
// the body or URL; a kid id from the URL is always matched together with that family.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  createParamDecorator,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import {
  CreateKid,
  KIDS_MAX,
  PIN_LOCK_MINUTES,
  PIN_TRIES,
  SetPin,
  UpdateFamilySettings,
  UpdateKid,
  VerifyPin,
  type FamilySettings,
  type FamilyView,
  type KidProfile,
} from '@questpal/shared';
import { fromNodeHeaders } from 'better-auth/node';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { refuseCrossOrigin } from '../auth/auth.module.js';
import { AUTH, type Auth } from '../auth/auth.js';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { familyMembers, kidProfiles, parentSettings } from '../db/schema.js';
import { codeCheck } from '../guardrails/code-layer.js';
import { zodDto } from '../http/zod-body.pipe.js';

type Request = IncomingMessage & { path: string };
type Response = ServerResponse & { locals: Record<string, unknown> };

export const NO_PIN = 'no_pin';
export const WRONG_PIN = 'wrong_pin';
export const PIN_LOCKED = 'pin_locked';
export const PIN_REQUIRED = 'pin_required';
export const VOICE_NOTICE = 'voice_notice';
export const TOO_MANY_KIDS = 'too_many_kids';
export const PIN_CHANGED = 'pin_changed';

type SettingsRow = typeof parentSettings.$inferSelect;
type KidRow = typeof kidProfiles.$inferSelect;

const kidView = (k: KidRow): KidProfile => ({
  id: k.id,
  nickname: k.nickname,
  ageGroup: k.ageGroup,
  avatarId: k.avatarId,
  strictness: k.strictness,
  micEnabled: k.micEnabled,
  realDice: k.realDice,
});

const settingsView = (s: SettingsRow): FamilySettings => ({
  pinSet: s.pinHash !== null,
  sessionLimitMin: s.sessionLimitMin,
  tableReadAloud: s.tableReadAloud,
  voiceNoticeSeen: s.voiceNoticeAt !== null,
});

/** A nickname must also pass the input classifier's code layer (§6): no links, tags or injections. */
function checkNickname(nickname: string | undefined): void {
  if (nickname !== undefined && codeCheck(nickname))
    throw new BadRequestException({ error: 'invalid_body', fields: ['nickname'] });
}

/**
 * Global guard: every `/api/family` route needs a signed-in user who belongs to a family (401
 * without a session, 403 without a family, e.g. the admin). Keyed on the path, as AdminGuard is.
 */
@Injectable()
export class FamilyGuard implements CanActivate {
  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    if (!/^\/api\/family(\/|$)/i.test(req.path)) return true;
    refuseCrossOrigin(req, this.auth);
    const found = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!found) throw new UnauthorizedException();
    const [member] = await this.db
      .select({ familyId: familyMembers.familyId })
      .from(familyMembers)
      .where(eq(familyMembers.userId, found.user.id));
    if (!member) throw new ForbiddenException({ error: 'no_family' });
    http.getResponse<Response>().locals.familyId = member.familyId;
    http.getResponse<Response>().locals.userId = found.user.id;
    return true;
  }
}

/** The signed-in parent's user id, as FamilyGuard resolved it. */
export const ParentId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getResponse<Response>().locals.userId as string,
);

/** The signed-in parent's family id, as FamilyGuard resolved it. */
export const FamilyId = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getResponse<Response>().locals.familyId as string,
);

@Injectable()
export class FamilyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  /** The family's settings row, made with the defaults on first read. */
  private async settings(familyId: string): Promise<SettingsRow> {
    await this.db.insert(parentSettings).values({ familyId }).onConflictDoNothing();
    const [row] = await this.db
      .select()
      .from(parentSettings)
      .where(eq(parentSettings.familyId, familyId));
    return row!;
  }

  async view(familyId: string): Promise<FamilyView> {
    const settings = await this.settings(familyId);
    const kids = await this.db
      .select()
      .from(kidProfiles)
      .where(eq(kidProfiles.familyId, familyId))
      .orderBy(asc(kidProfiles.createdAt), asc(kidProfiles.id));
    return { settings: settingsView(settings), kids: kids.map(kidView) };
  }

  async updateSettings(familyId: string, body: UpdateFamilySettings): Promise<FamilySettings> {
    await this.settings(familyId);
    const [row] = await this.db
      .update(parentSettings)
      .set(body)
      .where(eq(parentSettings.familyId, familyId))
      .returning();
    return settingsView(row!);
  }

  /** Records the one-time voice notice (§10.4); a kid's mic can't turn on before it. */
  async voiceNotice(familyId: string): Promise<FamilySettings> {
    const s = await this.settings(familyId);
    if (s.voiceNoticeAt) return settingsView(s);
    const [row] = await this.db
      .update(parentSettings)
      .set({ voiceNoticeAt: this.now() })
      .where(eq(parentSettings.familyId, familyId))
      .returning();
    return settingsView(row!);
  }

  /**
   * Checks the PIN under a row lock, so racing guesses queue: 5 wrong tries in a row lock it for 5
   * minutes (§10.2); a right one resets the count. The 5th wrong try answers with the lock.
   */
  async verifyPin(familyId: string, pin: string): Promise<void> {
    await this.settings(familyId);
    const password = (await this.auth.$context).password;
    const now = this.now();
    const outcome = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(parentSettings)
        .where(eq(parentSettings.familyId, familyId))
        .for('update');
      if (!row?.pinHash) return { error: NO_PIN } as const;
      if (row.pinLockedUntil && row.pinLockedUntil > now)
        return { error: PIN_LOCKED, until: row.pinLockedUntil } as const;
      const ok = await password.verify({ hash: row.pinHash, password: pin });
      const fails = ok ? 0 : row.pinFails + 1;
      const until = fails >= PIN_TRIES ? new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000) : null;
      await tx
        .update(parentSettings)
        .set({ pinFails: until ? 0 : fails, pinLockedUntil: until })
        .where(eq(parentSettings.familyId, familyId));
      if (ok) return null;
      if (until) return { error: PIN_LOCKED, until } as const;
      return { error: WRONG_PIN, triesLeft: PIN_TRIES - fails } as const;
    });
    if (!outcome) return;
    if (outcome.error === NO_PIN) throw new ConflictException({ error: NO_PIN });
    if (outcome.error === WRONG_PIN)
      throw new ForbiddenException({ error: WRONG_PIN, triesLeft: outcome.triesLeft });
    throw new HttpException({ error: PIN_LOCKED, until: outcome.until.toISOString() }, 429);
  }

  /**
   * A grown-up's action at the shared table (F67's resume): needs the PIN when the family set one
   * (with the lockout); without one there is nothing to ask.
   */
  async grownUp(familyId: string, pin: string | undefined): Promise<void> {
    if (!(await this.settings(familyId)).pinHash) return;
    if (!pin) throw new ForbiddenException({ error: PIN_REQUIRED });
    await this.verifyPin(familyId, pin);
  }

  /** The first PIN needs no current one; a change needs the current PIN (with the lockout). */
  // SPEC-QUESTION: §10.2 names no F54 screen behind the PIN; it guards its own change (DECISIONS 75).
  async setPin(familyId: string, { pin, currentPin }: SetPin): Promise<FamilySettings> {
    const s = await this.settings(familyId);
    if (s.pinHash) {
      if (currentPin === undefined)
        throw new BadRequestException({ error: 'invalid_body', fields: ['currentPin'] });
      await this.verifyPin(familyId, currentPin);
    }
    const pinHash = await (await this.auth.$context).password.hash(pin);
    // Compare-and-set on the hash read above: of two racing sets or changes, only one lands.
    const [row] = await this.db
      .update(parentSettings)
      .set({ pinHash, pinFails: 0, pinLockedUntil: null })
      .where(
        and(
          eq(parentSettings.familyId, familyId),
          s.pinHash ? eq(parentSettings.pinHash, s.pinHash) : isNull(parentSettings.pinHash),
        ),
      )
      .returning();
    if (!row) throw new ConflictException({ error: PIN_CHANGED });
    return settingsView(row);
  }

  async kid(familyId: string, id: string): Promise<KidProfile> {
    const [row] = await this.db
      .select()
      .from(kidProfiles)
      .where(and(eq(kidProfiles.id, id), eq(kidProfiles.familyId, familyId)));
    if (!row) throw new NotFoundException();
    return kidView(row);
  }

  /** At most 8 kids; the count runs under the settings row's lock, so two adds can't pass it. */
  // SPEC-QUESTION: the spec sets no number of kids; 8 bounds a 1–4 player table's family (DECISIONS 75).
  async addKid(familyId: string, body: CreateKid): Promise<KidProfile> {
    checkNickname(body.nickname);
    await this.settings(familyId);
    return this.db.transaction(async (tx) => {
      await tx
        .select({ id: parentSettings.familyId })
        .from(parentSettings)
        .where(eq(parentSettings.familyId, familyId))
        .for('update');
      const [{ n }] = (await tx
        .select({ n: count() })
        .from(kidProfiles)
        .where(eq(kidProfiles.familyId, familyId))) as [{ n: number }];
      if (n >= KIDS_MAX) throw new ConflictException({ error: TOO_MANY_KIDS });
      // Mic off and digital dice until a parent changes them (§10.4).
      const [row] = await tx
        .insert(kidProfiles)
        .values({ ...body, familyId })
        .returning();
      return kidView(row!);
    });
  }

  async updateKid(familyId: string, id: string, body: UpdateKid): Promise<KidProfile> {
    checkNickname(body.nickname);
    const kid = await this.kid(familyId, id); // another family's kid is 404 before anything else
    if (body.micEnabled && !(await this.settings(familyId)).voiceNoticeAt)
      throw new ConflictException({ error: VOICE_NOTICE });
    if (Object.keys(body).length === 0) return kid;
    const [row] = await this.db
      .update(kidProfiles)
      .set(body)
      .where(and(eq(kidProfiles.id, id), eq(kidProfiles.familyId, familyId)))
      .returning();
    if (!row) throw new NotFoundException();
    return kidView(row);
  }
}

class UpdateFamilySettingsBody extends zodDto(UpdateFamilySettings) {}
class SetPinBody extends zodDto(SetPin) {}
class VerifyPinBody extends zodDto(VerifyPin) {}
class CreateKidBody extends zodDto(CreateKid) {}
class UpdateKidBody extends zodDto(UpdateKid) {}

/** Under `/api/family`, so FamilyGuard resolves the family first. */
@Controller('family')
export class FamilyController {
  constructor(private readonly family: FamilyService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  view(@FamilyId() familyId: string): Promise<FamilyView> {
    return this.family.view(familyId);
  }

  @Patch('settings')
  @Header('Cache-Control', 'private, no-store')
  settings(
    @FamilyId() familyId: string,
    @Body() body: UpdateFamilySettingsBody,
  ): Promise<FamilySettings> {
    return this.family.updateSettings(familyId, body);
  }

  @Post('voice-notice')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  voiceNotice(@FamilyId() familyId: string): Promise<FamilySettings> {
    return this.family.voiceNotice(familyId);
  }

  @Post('pin')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  setPin(@FamilyId() familyId: string, @Body() body: SetPinBody): Promise<FamilySettings> {
    return this.family.setPin(familyId, body);
  }

  /** For screens behind the PIN (the generation approval screen's spoilers). */
  @Post('pin/verify')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async verifyPin(
    @FamilyId() familyId: string,
    @Body() body: VerifyPinBody,
  ): Promise<{ ok: true }> {
    await this.family.verifyPin(familyId, body.pin);
    return { ok: true };
  }

  @Post('kids')
  @Header('Cache-Control', 'private, no-store')
  addKid(@FamilyId() familyId: string, @Body() body: CreateKidBody): Promise<KidProfile> {
    return this.family.addKid(familyId, body);
  }

  @Get('kids/:id')
  @Header('Cache-Control', 'private, no-store')
  kid(@FamilyId() familyId: string, @Param('id', ParseUUIDPipe) id: string): Promise<KidProfile> {
    return this.family.kid(familyId, id);
  }

  @Patch('kids/:id')
  @Header('Cache-Control', 'private, no-store')
  updateKid(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateKidBody,
  ): Promise<KidProfile> {
    return this.family.updateKid(familyId, id, body);
  }
}
