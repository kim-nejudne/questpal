import { Module } from '@nestjs/common';
import { AdminGenerationController, AdminGenerationService } from './admin-generation.js';
import { GenerationService } from './generation.service.js';
import { WorkshopController, WorkshopService } from './workshop.js';

// `/admin/generate` (F49) and the public `/workshop` (F50) are here; the family screens call the service.
@Module({
  controllers: [AdminGenerationController, WorkshopController],
  providers: [GenerationService, AdminGenerationService, WorkshopService],
  exports: [GenerationService],
})
export class GenerationModule {}
