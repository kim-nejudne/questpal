import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { Database } from './database.js';

/** Injection token for the Drizzle instance (`@Inject(DB) db: Db`). */
export const DB = Symbol('DB');
const DATABASE = Symbol('DATABASE');

@Global()
@Module({})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  static forRoot(database: Database): DynamicModule {
    return {
      module: DbModule,
      providers: [
        { provide: DATABASE, useValue: database },
        { provide: DB, useValue: database.db },
      ],
      exports: [DB],
    };
  }

  // app.close() (SIGTERM through enableShutdownHooks, or a test) ends the pool after the server stops.
  async onApplicationShutdown(): Promise<void> {
    await this.database.close();
  }
}
