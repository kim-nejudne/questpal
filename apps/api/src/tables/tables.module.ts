import { Module } from '@nestjs/common';
import { FamilyModule } from '../family/family.module.js';
import { InputGuard } from '../guardrails/input-guard.js';
import { PlayModule } from '../play/play.module.js';
import { TurnsModule } from '../turns/turns.module.js';
import { HeroService } from './heroes.js';
import { realTimer, ROUND_TIMER, RoundService } from './rounds.js';
import { SeatActions } from './seat-actions.js';
import { FamilyTablesController, JoinController, TableStreams } from './tables.controller.js';
import { JoinLimits, TablesService } from './tables.js';

@Module({
  imports: [PlayModule, TurnsModule, FamilyModule],
  controllers: [FamilyTablesController, JoinController, TableStreams],
  providers: [
    TablesService,
    JoinLimits,
    TableStreams,
    RoundService,
    SeatActions,
    HeroService,
    InputGuard,
    { provide: ROUND_TIMER, useValue: realTimer },
  ],
})
export class TablesModule {}
