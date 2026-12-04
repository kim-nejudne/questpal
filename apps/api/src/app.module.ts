import { Module, type DynamicModule } from '@nestjs/common';
import { ClockModule } from './clock.js';
import type { Database } from './db/database.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { LlmModule } from './llm/llm.module.js';
import type { LlmConfig } from './llm/llm.service.js';
import { SpendModule } from './spend/spend.module.js';

@Module({ controllers: [HealthController] })
export class AppModule {
  /** Tests and dev default to the fake LLM with no keys. */
  static register(database: Database, llm: LlmConfig = { mode: 'fake', keys: {} }): DynamicModule {
    return {
      module: AppModule,
      imports: [DbModule.forRoot(database), ClockModule, SpendModule, LlmModule.forRoot(llm)],
    };
  }
}
