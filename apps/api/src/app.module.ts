import { Module, type DynamicModule } from '@nestjs/common';
import { ClockModule } from './clock.js';
import type { Database } from './db/database.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './health.controller.js';
import { SpendModule } from './spend/spend.module.js';

@Module({ controllers: [HealthController] })
export class AppModule {
  static register(database: Database): DynamicModule {
    return {
      module: AppModule,
      imports: [DbModule.forRoot(database), ClockModule, SpendModule],
    };
  }
}
