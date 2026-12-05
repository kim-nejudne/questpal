import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { FamilyController, FamilyGuard, FamilyService } from './family.js';

@Module({
  controllers: [FamilyController],
  providers: [FamilyService, { provide: APP_GUARD, useClass: FamilyGuard }],
})
export class FamilyModule {}
