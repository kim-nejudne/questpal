import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, type DemoConfig } from './app.module.js';
import type { ServerResponse } from 'node:http';
import { AlertService, type AlertConfig } from './alerts/alert.service.js';
import type { AuthConfig } from './auth/auth.js';
import type { Database } from './db/database.js';
import type { LlmConfig } from './llm/llm.service.js';
import type { EmbeddingConfig } from './memory/embedding.service.js';
import { ZodBodyPipe } from './http/zod-body.pipe.js';
import { TABLE_STREAM_PATH } from './tables/tables.controller.js';

/** `database` is already migrated (openDatabase in main.ts, testDatabase in tests). */
export async function createApp(
  database: Database,
  options: {
    logger?: false;
    llm?: LlmConfig;
    alerts?: AlertConfig;
    cookieSecret?: string;
    demo?: DemoConfig;
    auth?: AuthConfig;
    evalIngestToken?: string;
    embeddings?: EmbeddingConfig;
  } = {},
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(
      database,
      options.llm,
      options.alerts,
      options.cookieSecret,
      options.demo,
      options.auth,
      options.evalIngestToken,
      options.embeddings,
    ),
    options,
  );
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  // req.ip is the address two hops back: Vercel's rewrite, then nginx (spec §9.3 Client IP).
  app.set('trust proxy', 2);
  app.useGlobalPipes(new ZodBodyPipe());
  // Unexpected 5xx answers count toward the error-spike alert (spec §7.11, DECISIONS 98). Not 503:
  // that is a deliberate state (a paused switch, a snack break whose LLM errors already counted).
  const alerts = app.get(AlertService);
  app.use((_req: unknown, res: ServerResponse, next: () => void) => {
    res.on('finish', () => {
      if (res.statusCode >= 500 && res.statusCode !== 503) alerts.httpError(res.statusCode);
    });
    next();
  });
  // The table and seat streams are the only routes a browser reaches on the API host directly
  // (EventSource withCredentials, §7.13): CORS for WEB_ORIGIN there, and nowhere else.
  const webOrigin = options.auth?.webOrigin ?? 'http://localhost:3000';
  app.enableCors((req: { url?: string }, done) =>
    done(
      null,
      TABLE_STREAM_PATH.test((req.url ?? '').split('?')[0]!)
        ? {
            origin: webOrigin,
            credentials: true,
            methods: ['GET'],
            allowedHeaders: ['Last-Event-ID'],
          }
        : { origin: false },
    ),
  );
  app.enableShutdownHooks();
  return app;
}
