import { randomBytes } from 'node:crypto';
import { Module, type DynamicModule } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AdminModule } from './admin/admin.module.js';
import { AlertsModule } from './alerts/alerts.module.js';
import { AuthModule } from './auth/auth.module.js';
import type { AuthConfig } from './auth/auth.js';
import type { AlertConfig } from './alerts/alert.service.js';
import { ClockModule } from './clock.js';
import type { Database } from './db/database.js';
import { DbModule } from './db/db.module.js';
import { FamilyModule } from './family/family.module.js';
import { EvalsModule } from './evals/eval-runs.module.js';
import { DemoModule } from './demo/demo.module.js';
import type { DemoLimitsConfig } from './demo/limits.js';
import { TEST_SECRET_PASS } from './demo/turnstile.js';
import { FlagsModule } from './flags/flags.module.js';
import { GenerationModule } from './generation/generation.module.js';
import { LabModule } from './lab/lab.module.js';
import { HealthController } from './health.controller.js';
import { LlmModule } from './llm/llm.module.js';
import type { EmbeddingConfig } from './memory/embedding.service.js';
import { MemoryModule } from './memory/memory.module.js';
import { PlayModule } from './play/play.module.js';
import { RetentionModule } from './retention/retention.service.js';
import type { LlmConfig } from './llm/llm.service.js';
import { SpendModule } from './spend/spend.module.js';
import { TablesModule } from './tables/tables.module.js';
import { TurnsModule } from './turns/turns.module.js';

/** `limits` defaults to the spec's (DEMO_LIMITS). */
export type DemoConfig = { turnstileSecret?: string; limits?: DemoLimitsConfig };

@Module({ controllers: [HealthController] })
export class AppModule {
  /** Tests and dev default to the fake LLM with no keys, and to in-memory alerts. */
  static register(
    database: Database,
    llm: LlmConfig = { mode: 'fake', keys: {} },
    alerts: AlertConfig = {},
    // Tests: a random secret, so guest cookies last only as long as this process.
    cookieSecret = randomBytes(32).toString('base64'),
    demo: DemoConfig = {},
    // Tests: a random secret and the local web origin (host-only cookies).
    auth: AuthConfig = {
      secret: randomBytes(32).toString('base64'),
      webOrigin: 'http://localhost:3000',
    },
    // Unset: the eval ingest refuses every request.
    evalIngestToken?: string,
    // Tests and dev: the fake hash embedding (§13.1).
    embeddings: EmbeddingConfig = { mode: 'fake' },
  ): DynamicModule {
    // Fake mode (dev, tests, CI) passes Turnstile with Cloudflare's test secret; live mode without a
    // secret is "not configured" and the demo stays paused (DECISIONS 54).
    const turnstileSecret =
      demo.turnstileSecret ?? (llm.mode === 'live' ? undefined : TEST_SECRET_PASS);
    return {
      module: AppModule,
      imports: [
        DbModule.forRoot(database),
        ClockModule,
        AlertsModule.forRoot(alerts),
        FlagsModule,
        SpendModule,
        LlmModule.forRoot(llm),
        MemoryModule.forRoot(embeddings),
        PlayModule,
        TurnsModule,
        DemoModule.forRoot(cookieSecret, turnstileSecret, demo.limits),
        AuthModule.forRoot(auth),
        AdminModule,
        FamilyModule,
        TablesModule,
        EvalsModule.forRoot(evalIngestToken),
        LabModule,
        GenerationModule,
        ScheduleModule.forRoot(),
        RetentionModule,
      ],
    };
  }
}
