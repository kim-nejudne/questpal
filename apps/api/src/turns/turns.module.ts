import { Module } from '@nestjs/common';
import { cryptoRng } from '../game/rng.js';
import { PlayModule } from '../play/play.module.js';
import { RNG, TurnService } from './turn.service.js';

@Module({
  imports: [PlayModule],
  providers: [TurnService, { provide: RNG, useValue: cryptoRng }],
  exports: [TurnService],
})
export class TurnsModule {}
