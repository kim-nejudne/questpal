import { Module } from '@nestjs/common';
import { cryptoRng } from '../game/rng.js';
import { OutputGuard } from '../guardrails/output-guard.js';
import { PlayModule } from '../play/play.module.js';
import { TurnGate } from './turn-gate.js';
import { RNG, TurnService } from './turn.service.js';

@Module({
  imports: [PlayModule],
  providers: [TurnService, TurnGate, OutputGuard, { provide: RNG, useValue: cryptoRng }],
  exports: [TurnService, TurnGate, RNG],
})
export class TurnsModule {}
