import {
  All,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Inject,
  Injectable,
  Module,
  Res,
  Req,
  UnauthorizedException,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CLOCK, type Clock } from '../clock.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { SlidingWindow } from '../demo/limits.js';
import { AUTH, createAuth, type Auth, type AuthConfig } from './auth.js';
import { EVAL_INGEST_PATH } from '../evals/eval-runs.module.js';
import { AdminInvitesController, InvitesController, InvitesService } from './invites.js';

// Express's request and response, as far as this file uses them (no @types/express here).
type Request = IncomingMessage & { path: string; ip?: string; body?: unknown };
type Response = ServerResponse & { locals: Record<string, unknown> };

export const LOGIN_TRIES = 5;
export const LOGIN_WINDOW_MS = 15 * 60_000;
export const TOO_MANY_TRIES = 'Too many tries. Wait 15 minutes, then try again.';

/**
 * 5 sign-in tries per 15 minutes per IP and per email (spec F36). In memory: one API container.
 * Every try counts, so anyone can lock an email out for 15 minutes; accepted (DECISIONS 58).
 */
@Injectable()
export class LoginLimits {
  private readonly perIp = new SlidingWindow(LOGIN_WINDOW_MS);
  private readonly perEmail = new SlidingWindow(LOGIN_WINDOW_MS);

  constructor(@Inject(CLOCK) private readonly now: Clock) {}

  /** Counts a try, or 429 once either key has used its 5. */
  take(ip: string, email: string): void {
    const t = this.now().getTime();
    if (this.perIp.count(ip, t) >= LOGIN_TRIES || this.perEmail.count(email, t) >= LOGIN_TRIES)
      throw new HttpException({ error: 'too_many_tries', message: TOO_MANY_TRIES }, 429);
    this.perIp.add(ip, t);
    this.perEmail.add(email, t);
  }
}

/**
 * A sibling *.kimnejudne.dev site is same-site, so SameSite=Lax still sends the cookie on its POSTs:
 * a state change must come from our own origin (browsers always send Origin on a POST).
 */
export function refuseCrossOrigin(req: IncomingMessage, auth: Auth): void {
  const origin = req.headers.origin;
  if (req.method !== 'GET' && req.method !== 'HEAD' && origin !== undefined)
    if (origin !== new URL(String(auth.options.baseURL)).origin) throw new ForbiddenException();
}

/**
 * Global guard: every `/api/admin` route needs a session whose user is an admin (401 without a
 * session, 403 for a parent). Keyed on the path, so a new admin route can't forget it.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(AUTH) private readonly auth: Auth) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    // `i`: Express routes /api/ADMIN/me to the same handler.
    if (!/^\/api\/admin(\/|$)/i.test(req.path)) return true;
    // The eval runner has no session: EvalTokenGuard checks its bearer token instead (DECISIONS 62).
    if (EVAL_INGEST_PATH.test(req.path)) return true;
    refuseCrossOrigin(req, this.auth);
    const found = await this.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!found) throw new UnauthorizedException();
    if (found.user.role !== 'admin') throw new ForbiddenException();
    http.getResponse<Response>().locals.admin = found.user;
    return true;
  }
}

/** Better Auth's routes under `/api/auth/*`; Better Auth validates its own bodies. */
@Controller('auth')
export class AuthController {
  private readonly handler: ReturnType<typeof toNodeHandler>;

  constructor(
    @Inject(AUTH) auth: Auth,
    private readonly limits: LoginLimits,
  ) {
    this.handler = toNodeHandler(auth);
  }

  @All('*path')
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (req.method === 'POST' && /^\/api\/auth\/sign-in\/email\/?$/i.test(req.path)) {
      const email = (req.body as { email?: unknown } | undefined)?.email;
      this.limits.take(
        req.ip ?? '',
        String(email ?? '')
          .trim()
          .toLowerCase()
          .slice(0, 254),
      );
    }
    await this.handler(req, res);
  }
}

@Controller('admin')
export class AdminController {
  /** Who is signed in; AdminGuard has already checked the role. */
  @Get('me')
  me(@Res({ passthrough: true }) res: Response): { email: string; role: 'admin' } {
    return { email: (res.locals.admin as { email: string }).email, role: 'admin' };
  }
}

@Module({})
export class AuthModule {
  static forRoot(config: AuthConfig): DynamicModule {
    return {
      module: AuthModule,
      // AUTH for the family module's guard and PIN hashing (F54).
      global: true,
      exports: [AUTH],
      controllers: [AuthController, AdminController, InvitesController, AdminInvitesController],
      providers: [
        { provide: AUTH, inject: [DB], useFactory: (db: Db) => createAuth(db, config) },
        LoginLimits,
        InvitesService,
        { provide: APP_GUARD, useClass: AdminGuard },
      ],
    };
  }
}
