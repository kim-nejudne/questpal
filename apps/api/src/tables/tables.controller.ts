// HTTP for tables, joins and the per-device streams (spec §4.5, §7.13, F57). The table and seat
// streams are reached straight on the API host (EventSource withCredentials), so createApp allows
// CORS from WEB_ORIGIN on exactly these two paths (TABLE_STREAM_PATH).
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  JoinLookup,
  JoinSeat,
  OpenTable,
  projectEvent,
  type EngineEvent,
  type JoinedSeat,
  type JoinView,
  type SeatInfo,
  type TableStreamEvent,
  type TableView,
  type Visibility,
} from '@questpal/shared';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { refuseCrossOrigin } from '../auth/auth.module.js';
import { AUTH, isLocal, type Auth } from '../auth/auth.js';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { events } from '../db/schema.js';
import { SSE_HEARTBEAT_MS } from '../demo/demo.controller.js';
import { FamilyId } from '../family/family.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { TableHub } from '../play/table-hub.js';
import { TablesService } from './tables.js';

export const SEAT_COOKIE = 'qp_seat';
/** The two stream routes, the only ones answered with CORS headers (to WEB_ORIGIN). */
export const TABLE_STREAM_PATH = /^\/api\/(family\/tables\/[^/]+|seat)\/stream\/?$/i;
const PAGE = 200;

class OpenTableBody extends zodDto(OpenTable) {}
class JoinLookupBody extends zodDto(JoinLookup) {}
class JoinSeatBody extends zodDto(JoinSeat) {}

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

/** What a stream's device may see now; null when it may no longer listen (a removed seat). */
type Viewer = () => Promise<{ viewer: Visibility; ended: boolean } | null>;

@Controller()
export class TableStreams {
  private readonly logger = new Logger(TableStreams.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(TableHub) private readonly hub: TableHub,
  ) {}

  /**
   * Streams the table session's log from `Last-Event-ID` (gap-free: appends commit in id order per
   * playthrough, see lockLog), each row as this device's projection, then live as rows are appended.
   * The stream ends after the session's end; a device that may no longer listen gets 204, which
   * stops EventSource from reconnecting.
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
          for (;;) {
            const rows = await this.rows(tableId, cursor, now.viewer, PAGE);
            for (const row of rows) {
              const event = projectEvent(row.payload as EngineEvent, now.viewer);
              if (event) {
                const data: TableStreamEvent = { type: 'tool_event', event };
                write(`id: ${row.id}\ndata: ${JSON.stringify(data)}\n\n`);
              }
              cursor = row.id;
            }
            if (rows.length < PAGE || closed) break;
          }
          if (now.ended) return close();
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

/** The kid devices' side: no account, only the code or QR, then the seat cookie. */
@Controller()
export class JoinController {
  constructor(
    @Inject(TablesService) private readonly tables: TablesService,
    @Inject(TableStreams) private readonly streams: TableStreams,
    @Inject(AUTH) private readonly auth: Auth,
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

  /** A seat's stream: public rows and its own hero's (`hero:<id>`), never another hero's. */
  @Get('seat/stream')
  async stream(@Req() req: Request, @Res() res: ServerResponse): Promise<void> {
    const seat = await this.tables.seatOf(cookieValue(req, SEAT_COOKIE));
    if (!seat) throw new UnauthorizedException({ error: 'no_seat' });
    await this.streams.serve(req, res, seat.tableId, () => this.tables.seatState(seat.seatId));
  }
}
