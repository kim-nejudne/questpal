import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import type { AlertConfig } from './alerts/alert.service.js';
import type { Database } from './db/database.js';
import type { LlmConfig } from './llm/llm.service.js';
import { ZodBodyPipe } from './http/zod-body.pipe.js';

/** `database` is already migrated (openDatabase in main.ts, testDatabase in tests). */
export async function createApp(
  database: Database,
  options: { logger?: false; llm?: LlmConfig; alerts?: AlertConfig; cookieSecret?: string } = {},
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(database, options.llm, options.alerts, options.cookieSecret),
    options,
  );
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  app.useGlobalPipes(new ZodBodyPipe());
  app.enableShutdownHooks();
  return app;
}
