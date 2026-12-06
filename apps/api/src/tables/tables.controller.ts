// HTTP for tables, joins and the per-device streams (spec §4.5, §7.13, F57). The table and seat
// streams are reached straight on the API host (EventSource withCredentials), so createApp allows
// CORS from WEB_ORIGIN on exactly these two paths (TABLE_STREAM_PATH).
import {
  Body,
  Controller,
  createParamDecorator,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import {
  CreateHero,
  JoinLookup,
  JoinSeat,
  OpenTable,
  projectEvent,
  ResumeTable,
  projectGame,
  SeatAction,
  SeatDevice,
  SeatLevelUp,
  SeatRoll,
  StartTable,
  type DemoRollResult,
  type HeroOptions,
  type EngineEvent,
  type JoinedSeat,
  type JoinView,
  type SeatInfo,
  type TableStreamEvent,
  type TableView,
  type TurnChoice,
  type Visibility,
} from '@questpal/shared';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { refuseCrossOrigin } from '../auth/auth.module.js';
import { AUTH, isLocal, type Auth } from '../auth/auth.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { events, gameState, tables } from '../db/schema.js';
import { SSE_HEARTBEAT_MS } from '../demo/demo.controller.js';
import { FamilyId, FamilyService } from '../family/family.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { PlayRepository } from '../play/play.repository.js';
import { TableHub } from '../play/table-hub.js';
import { HeroService } from './heroes.js';
import { RoundService } from './rounds.js';
import { SeatActions } from './seat-actions.js';
import { TablesService, type SeatSession } from './tables.js';

export const SEAT_COOKIE = 'qp_seat';
/** The two stream routes, the only ones answered with CORS headers (to WEB_ORIGIN). */
export const TABLE_STREAM_PATH = /^\/api\/(family\/tables\/[^/]+|seat)\/stream\/?$/i;
const PAGE = 200;

class OpenTableBody extends zodDto(OpenTable) {}
class ResumeTableBody extends zodDto(ResumeTable) {}
class JoinLookupBody extends zodDto(JoinLookup) {}
class JoinSeatBody extends zodDto(JoinSeat) {}
class SeatActionBody extends zodDto(SeatAction) {}
class SeatRollBody extends zodDto(SeatRoll) {}
class SeatDeviceBody extends zodDto(SeatDevice) {}
class SeatLevelUpBody extends zodDto(SeatLevelUp) {}
class CreateHeroBody extends zodDto(CreateHero) {}
class StartTableBody extends zodDto(StartTable) {}

type Request = IncomingMessage & { ip?: string; path: string };
type CookieResponse = { cookie(name: string, value: string, options: object): void };

const ipOf = (req: Request) => req.ip ?? 'unknown';

function cookieValue(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  return header
    ?.split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

/** The id after which a reconnecting EventSource wants events (0: the session's start). */
function lastEventId(req: Request): number {
  const v = req.headers['last-event-id'];
  return typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : 0;
}

/** A held-back note (F67) reaches only its own hero's seat: the TV and the other seats never learn of it. */
export function ownNotes<T extends TableStreamEvent | null>(round: T, viewer: Visibility): T {
  if (round?.type !== 'round' || !round.notes) return round;
  const { notes, ...rest } = round;
  const heroId = viewer.startsWith('hero:') ? viewer.slice(5) : null;
  const mine = heroId ? notes[heroId] : undefined;
  return (mine ? { ...rest, notes: { [heroId!]: mine } } : rest) as T;
}

/** What a stream's device may see now; null when it may no longer listen (a removed seat). */
type Viewer = () => Promise<{ viewer: Visibility; ended: boolean } | null>;

@Controller()
export class TableStreams {
  private readonly logger = new Logger(TableStreams.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(TableHub) private readonly hub: TableHub,
    @Inject(PlayRepository) private readonly play: PlayRepository,
    @Inject(RoundService) private readonly rounds: RoundService,
  ) {}

  /**
   * Streams the table session's log from `Last-Event-ID` (gap-free: appends commit in id order per
   * playthrough, see lockLog), each row as this device's projection, then live as rows are appended.
   * A `dm_reply` row (written only after the output check) goes out as `reply`. Between rows, live
   * messages without ids: `state` (the projected game, whenever the snapshot moved; first thing on
   * connect) and the round's `round` / `writing` (F61). The stream ends after the session's end; a
   * device that may no longer listen gets 204, which stops EventSource from reconnecting.
   */
  async serve(req: Request, res: ServerResponse, tableId: string, viewerOf: Viewer): Promise<void> {
    const first = await viewerOf();
    let cursor = lastEventId(req);
    if (!first || (first.ended && !(await this.rows(tableId, cursor, first.viewer, 1)).length)) {
      res.statusCode = 204;
      res.end();
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const [table] = await this.db
      .select({ playthroughId: tables.playthroughId })
      .from(tables)
      .where(eq(tables.id, tableId));
    let stateSeq: number | null = null;
    let roundSent = 'null';
    void this.rounds.wake(tableId);

    let closed = false;
    let running = false;
    let again = false;
    const write = (chunk: string) => {
      if (!closed && !res.writableEnded && !res.destroyed) res.write(chunk);
    };
    // Each heartbeat also re-checks the viewer, so a seat that only expired by time still closes.
    const heartbeat = setInterval(() => {
      write(': heartbeat\n\n');
      void drain();
    }, SSE_HEARTBEAT_MS);
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    };
    /** The game as players may see it, when it moved since this stream last sent it. */
    const sendState = async () => {
      if (!table) return;
      const [snap] = await this.db
        .select({ seq: gameState.eventSeq })
        .from(gameState)
        .where(eq(gameState.playthroughId, table.playthroughId));
      if (!snap || snap.seq === stateSeq) return;
      const { state, eventSeq } = await this.play.load(table.playthroughId);
      stateSeq = eventSeq;
      const data: TableStreamEvent = { type: 'state', state: projectGame(state) };
      write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const drain = async (): Promise<void> => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          const now = await viewerOf();
          if (!now) return close();
          await sendState();
          for (;;) {
            const rows = await this.rows(tableId, cursor, now.viewer, PAGE);
            for (const row of rows) {
              const event = projectEvent(row.payload as EngineEvent, now.viewer);
              if (event) {
                const data: TableStreamEvent =
                  event.type === 'dm_reply'
                    ? { type: 'reply', text: String(event.text), choices: event.choices as TurnChoice[] } // prettier-ignore
                    : { type: 'tool_event', event };
                write(`id: ${row.id}\ndata: ${JSON.stringify(data)}\n\n`);
              }
              cursor = row.id;
            }
            if (rows.length < PAGE || closed) break;
          }
          if (now.ended) return close();
          await sendState();
          const round = ownNotes(this.rounds.view(tableId), now.viewer);
          const key = JSON.stringify(round);
          if (round && key !== roundSent) write(`data: ${key}\n\n`);
          roundSent = key;
        } while (again && !closed);
      } catch (err) {
        this.logger.warn(`Table stream failed: ${(err as Error).name}`);
        close();
      } finally {
        running = false;
      }
    };
    const unsubscribe = this.hub.subscribe(tableId, () => void drain());
    req.on('close', close);
    await drain();
  }

  /** The table session's rows after `cursor` this viewer may see, oldest first. */
  private rows(tableId: string, cursor: number, viewer: Visibility, limit: number) {
    return this.db
      .select({ id: events.id, payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.tableId, tableId),
          gt(events.id, cursor),
          inArray(events.visibility, viewer === 'public' ? ['public'] : ['public', viewer]),
        ),
      )
      .orderBy(asc(events.id))
      .limit(limit);
  }
}

/** The parent's side, behind FamilyGuard (`/api/family`): the family comes from the session. */
@Controller('family/tables')
export class FamilyTablesController {
  constructor(
    @Inject(TablesService) private readonly tables: TablesService,
    @Inject(TableStreams) private readonly streams: TableStreams,
    @Inject(RoundService) private readonly rounds: RoundService,
    @Inject(FamilyService) private readonly family: FamilyService,
  ) {}

  @Post()
  open(@FamilyId() familyId: string, @Body() body: OpenTableBody): Promise<TableView> {
    return this.tables.open(familyId, body.playthroughId);
  }

  @Delete(':id/seats/:seatNo')
  @HttpCode(204)
  removeSeat(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('seatNo', ParseIntPipe) seatNo: number,
  ): Promise<void> {
    return this.tables.removeSeat(familyId, id, seatNo);
  }

  @Post(':id/end')
  @HttpCode(204)
  end(@FamilyId() familyId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.tables.end(familyId, id);
  }

  /**
   * A grown-up resumes a table a worry paused (§10.1, F67): 204; the PIN when the family has one
   * (403 `pin_required` / `wrong_pin`, 429 locked). A table that isn't paused just carries on.
   */
  @Post(':id/resume')
  @HttpCode(204)
  async resume(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResumeTableBody,
  ): Promise<void> {
    if (!(await this.tables.ofFamily(familyId, id))) throw new NotFoundException();
    await this.family.grownUp(familyId, body.pin);
    await this.rounds.resume(id);
  }

  /** The table device's stream: public rows only. */
  @Get(':id/stream')
  async stream(
    @FamilyId() familyId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: Request,
    @Res() res: ServerResponse,
  ): Promise<void> {
    if (!(await this.tables.ofFamily(familyId, id))) throw new NotFoundException();
    await this.streams.serve(req, res, id, async () => {
      const status = await this.tables.status(id);
      return status ? { viewer: 'public', ended: status === 'ended' } : null;
    });
  }
}

/**
 * A device POST's seat: same origin, and the seat cookie (the hero is never in the body). A guard,
 * so a caller with no seat gets 401 `no_seat` before the body pipe can name the body's fields (B09).
 */
@Injectable()
export class SeatGuard implements CanActivate {
  constructor(
    @Inject(TablesService) private readonly tables: TablesService,
    @Inject(AUTH) private readonly auth: Auth,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { seat?: SeatSession }>();
    refuseCrossOrigin(req, this.auth);
    const seat = await this.tables.seatOf(cookieValue(req, SEAT_COOKIE));
    if (!seat) throw new UnauthorizedException({ error: 'no_seat' });
    req.seat = seat;
    return true;
  }
}

/** The seat SeatGuard resolved. */
const MySeat = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) =>
    ctx.switchToHttp().getRequest<{ seat: SeatSession }>().seat,
);

/** The kid devices' side: no account, only the code or QR, then the seat cookie. */
@Controller()
export class JoinController {
  constructor(
    @Inject(TablesService) private readonly tables: TablesService,
    @Inject(TableStreams) private readonly streams: TableStreams,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(RoundService) private readonly rounds: RoundService,
    @Inject(SeatActions) private readonly actions: SeatActions,
    @Inject(HeroService) private readonly heroes: HeroService,
  ) {}

  @Post('join/preview')
  @HttpCode(200)
  preview(@Body() body: JoinLookupBody, @Req() req: Request): Promise<JoinView> {
    refuseCrossOrigin(req, this.auth);
    return this.tables.preview(body, ipOf(req));
  }

  @Post('join')
  async join(
    @Body() body: JoinSeatBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: CookieResponse,
  ): Promise<JoinedSeat> {
    refuseCrossOrigin(req, this.auth);
    const { seat, token, expires } = await this.tables.join(body, ipOf(req));
    // Domain = the web host, so the API host (a subdomain) receives it on the stream (§7.13).
    const host = new URL(String(this.auth.options.baseURL)).hostname;
    res.cookie(SEAT_COOKIE, token, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api',
      expires,
      ...(isLocal(host) ? {} : { domain: host }),
    });
    void this.rounds.wake(seat.tableId); // the last hero seat taken: the DM opens the story
    return seat;
  }

  /** The player device's start (F60); 401 once the seat is gone, so the phone offers to join again. */
  @Get('seat')
  async seat(@Req() req: Request): Promise<SeatInfo> {
    const seat = await this.tables.seatOf(cookieValue(req, SEAT_COOKIE));
    const info = seat && (await this.tables.seatInfo(seat));
    if (!info) throw new UnauthorizedException({ error: 'no_seat' });
    return info;
  }

  /**
   * The seat's draft and Ready for the open round (F61): 204, or 409 while the DM writes, before a
   * round opens, or for a knocked-out hero. The hero comes from the seat token, never the body.
   */
  @Post('seat/action')
  @HttpCode(204)
  @UseGuards(SeatGuard)
  act(@MySeat() seat: SeatSession, @Body() body: SeatActionBody): Promise<void> {
    return this.rounds.act(seat, body);
  }

  /**
   * The seat's 🎲 for the DM's check, or the token reroll (F63): the engine's numbers, or 409 when no
   * round is open, real dice disagree with the kid's setting, or the engine refuses.
   */
  @Post('seat/roll')
  @HttpCode(200)
  @UseGuards(SeatGuard)
  roll(@MySeat() seat: SeatSession, @Body() body: SeatRollBody): Promise<DemoRollResult> {
    return this.actions.roll(seat, body);
  }

  /** 🧪 potion, ⭐ token or 🛡️ Shield Up (F63): 204, or 409 off the hero's turn or when refused. */
  @Post('seat/device')
  @HttpCode(204)
  @UseGuards(SeatGuard)
  device(@MySeat() seat: SeatSession, @Body() body: SeatDeviceBody): Promise<void> {
    return this.actions.device(seat, body);
  }

  /** The chapter-end level-up choice (F65): 204, or 409 while the DM writes or when refused. */
  @Post('seat/level-up')
  @HttpCode(204)
  @UseGuards(SeatGuard)
  levelUp(@MySeat() seat: SeatSession, @Body() body: SeatLevelUpBody): Promise<void> {
    return this.actions.levelUp(seat, body);
  }

  /** What a seat may make its hero from (F64): the archetype cards and the family's free kids. */
  @Get('seat/hero')
  @UseGuards(SeatGuard)
  heroOptions(@MySeat() seat: SeatSession): Promise<HeroOptions> {
    return this.heroes.options(seat);
  }

  /** The seat's hero on a new playthrough (F64): 204, or 409 once it has one or the game started. */
  @Post('seat/hero')
  @HttpCode(204)
  @UseGuards(SeatGuard)
  createHero(@MySeat() seat: SeatSession, @Body() body: CreateHeroBody): Promise<void> {
    return this.heroes.create(seat, body);
  }

  /** Starts play once every joined seat has a hero (F64); the DM opens Chapter 1. */
  @Post('seat/start')
  @HttpCode(204)
  @UseGuards(SeatGuard)
  start(@MySeat() seat: SeatSession, @Body() body: StartTableBody): Promise<void> {
    return this.heroes.start(seat, body);
  }

  /** A seat's stream: public rows and its own hero's (`hero:<id>`), never another hero's. */
  @Get('seat/stream')
  async stream(@Req() req: Request, @Res() res: ServerResponse): Promise<void> {
    const seat = await this.tables.seatOf(cookieValue(req, SEAT_COOKIE));
    if (!seat) throw new UnauthorizedException({ error: 'no_seat' });
    await this.streams.serve(req, res, seat.tableId, () => this.tables.seatState(seat.seatId));
  }
}
