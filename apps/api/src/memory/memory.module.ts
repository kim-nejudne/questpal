import { Global, Module, type DynamicModule } from '@nestjs/common';
import { EMBEDDING_CONFIG, EmbeddingService, type EmbeddingConfig } from './embedding.service.js';
import { MemoryService } from './memory.service.js';

@Global()
@Module({})
export class MemoryModule {
  static forRoot(config: EmbeddingConfig): DynamicModule {
    return {
      module: MemoryModule,
      providers: [{ provide: EMBEDDING_CONFIG, useValue: config }, EmbeddingService, MemoryService],
      exports: [EmbeddingService, MemoryService],
    };
  }
}
