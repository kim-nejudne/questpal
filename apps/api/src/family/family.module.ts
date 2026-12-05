import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PlayModule } from '../play/play.module.js';
import { FamilyController, FamilyGuard, FamilyService } from './family.js';
import { LibraryController, LibraryService } from './library.js';

@Module({
  imports: [PlayModule],
  controllers: [FamilyController, LibraryController],
  providers: [FamilyService, LibraryService, { provide: APP_GUARD, useClass: FamilyGuard }],
  exports: [FamilyService],
})
export class FamilyModule {}
