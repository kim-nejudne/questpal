import { Module } from '@nestjs/common';
import { SpendService } from './spend.service.js';

@Module({ providers: [SpendService], exports: [SpendService] })
export class SpendModule {}
