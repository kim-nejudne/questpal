// Eval results in (spec §11.3): the runner posts each run's scores with EVAL_INGEST_TOKEN, and reads
// the testing ledger before a paid run. CI never holds the database URL. DECISIONS 62.
import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  Module,
  Post,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
} from '@nestjs/common';
import {
  EvalRunIngest,
  scoreMetric,
  type EvalLedger,
  type EvalLogs,
  type EvalMetric,
  type ModelId,
} from '@questpal/shared';
import { sql } from 'drizzle-orm';
import { createHash, timingSafeEqual } from 'node:crypto';
import { CLOCK, type Clock } from '../clock.js';
import type { IncomingMessage } from 'node:http';
import type { Db } from '../db/database.js';
import { DB } from '../db/db.module.js';
import { evalRuns } from '../db/schema.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { CAPS } from '../spend/caps.js';
import { evalLogs } from './eval-logs.js';

export const EVAL_INGEST_TOKEN = Symbol('EVAL_INGEST_TOKEN');
/** The routes AdminGuard leaves to EvalTokenGuard (`i`, as Express matches case-insensitively). */
export const EVAL_INGEST_PATH = /^\/api\/admin\/eval-runs(\/ledger|\/logs)?\/?$/i;

const digest = (s: string) => createHash('sha256').update(s).digest();

/** `Authorization: Bearer <EVAL_INGEST_TOKEN>`; with no token configured nothing gets in. */
@Injectable()
export class EvalTokenGuard implements CanActivate {
  constructor(@Inject(EVAL_INGEST_TOKEN) private readonly token: string | undefined) {}

  canActivate(context: ExecutionContext): boolean {
    const header = context.switchToHttp().getRequest<IncomingMessage>().headers.authorization ?? '';
    const given = /^Bearer (\S+)$/.exec(header)?.[1];
    // Hashing first gives equal lengths, so the comparison takes the same time for any input.
    if (!this.token || !given || !timingSafeEqual(digest(given), digest(this.token)))
      throw new UnauthorizedException();
    return true;
  }
}

class EvalRunBody extends zodDto(EvalRunIngest) {}

@Controller('admin/eval-runs')
@UseGuards(EvalTokenGuard)
export class EvalRunsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly now: Clock,
  ) {}

  /** Stored whatever it cost: the money is spent, and the ledger must count it. */
  @Post()
  @Header('Cache-Control', 'no-store')
  async ingest(@Body() body: EvalRunBody): Promise<{ id: string }> {
    const [row] = await this.db
      .insert(evalRuns)
      .values({
        ...body,
        model: body.model as ModelId,
        // `/lab` publishes these: a pass is the threshold's verdict, not the poster's.
        scores: Object.fromEntries(
          Object.entries(body.scores).map(([m, s]) => [
            m,
            scoreMetric(m as EvalMetric, s.value, s.n),
          ]),
        ),
      })
      .returning({ id: evalRuns.id });
    return { id: row!.id };
  }

  /** §8's log-based measurements read production aggregates here (F79a). */
  @Get('logs')
  @Header('Cache-Control', 'no-store')
  logs(): Promise<EvalLogs> {
    return evalLogs(this.db, this.now());
  }

  @Get('ledger')
  @Header('Cache-Control', 'no-store')
  async ledger(): Promise<EvalLedger> {
    const [row] = await this.db
      .select({ spent: sql`coalesce(sum(${evalRuns.costUsd}), 0)`.mapWith(Number) })
      .from(evalRuns);
    return { spentUsd: row!.spent, capUsd: CAPS.testing.lifetime };
  }
}

@Module({})
export class EvalsModule {
  static forRoot(token: string | undefined): DynamicModule {
    return {
      module: EvalsModule,
      controllers: [EvalRunsController],
      providers: [{ provide: EVAL_INGEST_TOKEN, useValue: token }, EvalTokenGuard],
    };
  }
}
