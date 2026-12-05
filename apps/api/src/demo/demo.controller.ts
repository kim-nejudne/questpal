import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import {
  DemoRoll,
  DemoTurn,
  SNACK_BREAK,
  StartDemoSession,
  type DemoOneShotCard,
  type DemoRollResult,
  type DemoSessionView,
  type TurnStreamEvent,
} from '@questpal/shared';
import { RequireFlags } from '../flags/flags.service.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { DemoService } from './demo.service.js';
import { GUEST_COOKIE, GUEST_COOKIE_MAX_AGE_MS, readGuestId, signGuestId } from './guest-cookie.js';

export const GUEST_SECRET = Symbol('GUEST_SECRET');

class StartBody extends zodDto(StartDemoSession) {}
class TurnBody extends zodDto(DemoTurn) {}
class RollBody extends zodDto(DemoRoll) {}

type Request = { headers: Record<string, string | string[] | undefined> };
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
  const cookie = req.headers.cookie;
  const guestId = readGuestId(typeof cookie === 'string' ? cookie : undefined, secret);
  if (!guestId) throw new NotFoundException({ error: 'no_session' });
  return guestId;
}

@Controller('demo')
@RequireFlags(['demo_enabled'])
export class DemoController {
  constructor(
    @Inject(DemoService) private readonly demo: DemoService,
    @Inject(GUEST_SECRET) private readonly secret: string,
  ) {}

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
    const ua = req.headers['user-agent'];
    const { guestId, view } = await this.demo.start(body, typeof ua === 'string' ? ua : undefined);
    // Secure is fine on http://localhost too: browsers treat it as a secure context.
    res.cookie(GUEST_COOKIE, signGuestId(guestId, this.secret), {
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
      await this.demo.turn(guestId, body, emit);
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
