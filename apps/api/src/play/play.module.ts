import { Module } from '@nestjs/common';
import { PlayRepository } from './play.repository.js';

@Module({ providers: [PlayRepository], exports: [PlayRepository] })
export class PlayModule {}
