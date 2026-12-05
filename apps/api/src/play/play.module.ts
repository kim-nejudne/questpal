import { Module } from '@nestjs/common';
import { PlayRepository } from './play.repository.js';
import { TableHub } from './table-hub.js';

@Module({ providers: [PlayRepository, TableHub], exports: [PlayRepository, TableHub] })
export class PlayModule {}
