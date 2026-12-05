import { Module } from '@nestjs/common';
import { GenerationService } from './generation.service.js';

// No route yet: /admin/generate (F49) and the family screens call the service.
@Module({ providers: [GenerationService], exports: [GenerationService] })
export class GenerationModule {}
