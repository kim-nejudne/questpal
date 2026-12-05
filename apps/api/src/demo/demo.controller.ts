import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  NotFoundException,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  DAILY_LIMIT_MESSAGE,
  DEMO_SESSIONS_PER_DAY,
  DemoRoll,
  DemoTurn,
  SNACK_BREAK,
  StartDemoSession,
  type DemoEndView,
  type DemoOneShotCard,
  type DemoRollResult,
  type DemoSessionView,
  type DemoTraceView,
  type TurnStreamEvent,
} from '@questpal/shared';
import { CLOCK, type Clock } from '../clock.js';
import { RequireFlags } from '../flags/flags.service.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { DemoService } from './demo.service.js';
import {
  GUEST_COOKIE,
  GUEST_COOKIE_MAX_AGE_MS,
  PLAYS_COOKIE,
  readGuestId,
  readPlays,
  signGuestId,
  signPlays,
} from './guest-cookie.js';

export const GUEST_SECRET = Symbol('GUEST_SECRET');

class StartBody extends zodDto(StartDemoSession) {}
class TurnBody extends zodDto(DemoTurn) {}
class RollBody extends zodDto(DemoRoll) {}

/** `ip` is the client two hops back (`trust proxy` = 2: Vercel's rewrite, then nginx; §9.3). */
type Request = { headers: Record<string, string | string[] | undefined>; ip?: string };
type Response = { cookie(name: string, value: string, options: object): void };
type SseResponse = {
  headersSent: boolean;
  writableEnded: boolean;
  destroyed: boolean;
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
};

/** nginx closes a stream after 120 s without data (.claude/rules/api.md). */
export const SSE_HEARTBEAT_MS = 25_000;

/** The guest session id from the signed cookie, or 404: never from the body or URL. */
function guestOf(req: Request, secret: string): string {
  const guestId = readGuestId(cookieOf(req), secret);
  if (!guestId) throw new NotFoundException({ error: 'no_session' });
  return guestId;
}

// Express always sets `ip` for a request off a socket; the fallback only keeps the type honest.
const ipOf = (req: Request) => req.ip ?? 'unknown';

const cookieOf = (req: Request) =>
  typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined;

@Controller('demo')
@RequireFlags(['demo_enabled'])
export class DemoController {
  constructor(
    @Inject(DemoService) private readonly demo: DemoService,
    @Inject(GUEST_SECRET) private readonly secret: string,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  /** Sessions this visitor started today (UTC), from the signed plays cookie. */
  private playsToday(req: Request): { day: string; plays: number } {
    const day = this.now().toISOString().slice(0, 10);
    return { day, plays: readPlays(cookieOf(req), this.secret, day) };
  }

  /** Theme pick: the one-shots a visitor can start, with their heroes. 503 `{paused}` when paused. */
  @Get('one-shots')
  oneShots(): Promise<DemoOneShotCard[]> {
    return this.demo.oneShots();
  }

  @Post('sessions')
  async start(
    @Body() body: StartBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DemoSessionView> {
    // shortcut: read here, written after the start, so two parallel starts can both pass; the
    // per-IP count in DemoLimits.admit is atomic and backstops it.
    const { day, plays } = this.playsToday(req);
    if (plays >= DEMO_SESSIONS_PER_DAY)
      throw new HttpException({ error: 'daily_limit', message: DAILY_LIMIT_MESSAGE }, 429);
    const ua = req.headers['user-agent'];
    const { guestId, view } = await this.demo.start(
      body,
      typeof ua === 'string' ? ua : undefined,
      ipOf(req),
    );
    // Secure is fine on http://localhost too: browsers treat it as a secure context.
    res.cookie(GUEST_COOKIE, signGuestId(guestId, this.secret), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api',
      maxAge: GUEST_COOKIE_MAX_AGE_MS,
    });
    res.cookie(PLAYS_COOKIE, signPlays(day, plays + 1, this.secret), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api',
      maxAge: GUEST_COOKIE_MAX_AGE_MS,
    });
    return view;
  }

  /** Refresh, back or a second tab: the same session from the server (§4.2). */
  @Get('session')
  async current(@Req() req: Request): Promise<DemoSessionView> {
    const view = await this.demo.view(guestOf(req, this.secret));
    if (!view) throw new NotFoundException({ error: 'no_session' });
    return view;
  }

  /** The 🔧 panel (§9.2): this session's turns as players may see them, its cost and strikes. */
  @Get('trace')
  @Header('Cache-Control', 'private, no-store')
  async trace(@Req() req: Request): Promise<DemoTraceView> {
    const trace = await this.demo.trace(guestOf(req, this.secret));
    if (!trace) throw new NotFoundException({ error: 'no_session' });
    return trace;
  }

  /** `/demo/end`: the recap, the session's numbers and how many sessions are left today. */
  @Get('end')
  async end(@Req() req: Request): Promise<DemoEndView> {
    const end = await this.demo.end(guestOf(req, this.secret));
    if (!end) throw new NotFoundException({ error: 'no_session' });
    const playsLeft = Math.max(0, DEMO_SESSIONS_PER_DAY - this.playsToday(req).plays);
    return { ...end, playsLeft };
  }

  /** The 🎲 button: the server rolls and resolves the pending check, or a token rerolls it. */
  @Post('roll')
  @HttpCode(200)
  roll(@Body() body: RollBody, @Req() req: Request): Promise<DemoRollResult> {
    return this.demo.roll(guestOf(req, this.secret), body);
  }
}

/** `POST /api/turns` (§7.13): one demo turn as SSE, through the Vercel rewrite. */
@Controller()
@RequireFlags(['demo_enabled'])
export class DemoTurnsController {
  private readonly logger = new Logger(DemoTurnsController.name);

  constructor(
    @Inject(DemoService) private readonly demo: DemoService,
    @Inject(GUEST_SECRET) private readonly secret: string,
  ) {}

  /**
   * The stream opens with the first event, so refusals before it (no session, a turn in flight, a
   * cut-off turn, paused) are plain JSON errors. A visitor who leaves mid-turn doesn't stop it: the
   * turn finishes and `GET /api/demo/session` restores it (DECISIONS 46).
   */
  @Post('turns')
  async turn(@Body() body: TurnBody, @Req() req: Request, @Res() res: SseResponse): Promise<void> {
    const guestId = guestOf(req, this.secret);
    let id = 0;
    let heartbeat: NodeJS.Timeout | undefined;
    const write = (chunk: string) => {
      if (!res.writableEnded && !res.destroyed) res.write(chunk);
    };
    const emit = (event: TurnStreamEvent) => {
      if (!res.headersSent) {
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        heartbeat = setInterval(() => write(': heartbeat\n\n'), SSE_HEARTBEAT_MS);
      }
      write(`id: ${++id}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    try {
      await this.demo.turn(guestId, body, emit, ipOf(req));
    } catch (err) {
      if (!res.headersSent) throw err;
      this.logger.warn(`Demo turn failed mid-stream: ${(err as Error).name}`);
      emit({ type: 'error', error: 'snack_break', message: SNACK_BREAK });
    } finally {
      clearInterval(heartbeat);
    }
    if (!res.headersSent) res.status(204);
    res.end();
  }
}
