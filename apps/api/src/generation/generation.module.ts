import { Module } from '@nestjs/common';
import { AdminGenerationController, AdminGenerationService } from './admin-generation.js';
import { FamilyGenerationController, FamilyGenerationService } from './family-generation.js';
import { GenerationService } from './generation.service.js';
import { WorkshopController, WorkshopService } from './workshop.js';

// `/admin/generate` (F49), the public `/workshop` (F50) and `/family/generate` (F72).
@Module({
  controllers: [AdminGenerationController, WorkshopController, FamilyGenerationController],
  providers: [GenerationService, AdminGenerationService, WorkshopService, FamilyGenerationService],
  exports: [GenerationService],
})
export class GenerationModule {}
