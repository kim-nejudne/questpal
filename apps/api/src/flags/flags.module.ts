import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FlagGuard, FlagsService } from './flags.service.js';

@Global()
@Module({
  providers: [FlagsService, { provide: APP_GUARD, useClass: FlagGuard }],
  exports: [FlagsService],
})
export class FlagsModule {}
