import { Module } from '@nestjs/common';
import { FamilyModule } from '../family/family.module.js';
import { AdminGenerationController, AdminGenerationService } from './admin-generation.js';
import { ApprovalController, ApprovalService } from './approval.js';
import { FamilyGenerationController, FamilyGenerationService } from './family-generation.js';
import { GenerationService } from './generation.service.js';
import { WorkshopController, WorkshopService } from './workshop.js';

// `/admin/generate` (F49), the public `/workshop` (F50), `/family/generate` (F72) and its approval
// screen (F73, which checks the parent PIN through FamilyModule).
@Module({
  imports: [FamilyModule],
  controllers: [
    AdminGenerationController,
    WorkshopController,
    FamilyGenerationController,
    ApprovalController,
  ],
  providers: [
    GenerationService,
    AdminGenerationService,
    WorkshopService,
    FamilyGenerationService,
    ApprovalService,
  ],
  exports: [GenerationService],
})
export class GenerationModule {}
