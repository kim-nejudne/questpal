import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PlayModule } from '../play/play.module.js';
import { DeleteController, DeleteService } from './delete.js';
import { FamilyController, FamilyGuard, FamilyService } from './family.js';
import { LibraryController, LibraryService } from './library.js';
import { TranscriptsController, TranscriptsService } from './transcripts.js';

@Module({
  imports: [PlayModule],
  controllers: [FamilyController, LibraryController, TranscriptsController, DeleteController],
  providers: [
    FamilyService,
    LibraryService,
    TranscriptsService,
    DeleteService,
    { provide: APP_GUARD, useClass: FamilyGuard },
  ],
  exports: [FamilyService],
})
export class FamilyModule {}
