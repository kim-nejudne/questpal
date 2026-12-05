import { Module } from '@nestjs/common';
import { AdminGenerationController, AdminGenerationService } from './admin-generation.js';
import { GenerationService } from './generation.service.js';

// `/admin/generate` (F49) is here; the family screens call the service.
@Module({
  controllers: [AdminGenerationController],
  providers: [GenerationService, AdminGenerationService],
  exports: [GenerationService],
})
export class GenerationModule {}
