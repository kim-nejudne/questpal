import { Module } from '@nestjs/common';
import { PlayModule } from '../play/play.module.js';
import { FamilyTablesController, JoinController, TableStreams } from './tables.controller.js';
import { JoinLimits, TablesService } from './tables.js';

@Module({
  imports: [PlayModule],
  controllers: [FamilyTablesController, JoinController, TableStreams],
  providers: [TablesService, JoinLimits, TableStreams],
})
export class TablesModule {}
