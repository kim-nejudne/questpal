import { Global, Module, type DynamicModule } from '@nestjs/common';
import { SpendModule } from '../spend/spend.module.js';
import { LLM_CONFIG, LlmService, type LlmConfig } from './llm.service.js';

@Global()
@Module({})
export class LlmModule {
  static forRoot(config: LlmConfig): DynamicModule {
    return {
      module: LlmModule,
      imports: [SpendModule],
      providers: [{ provide: LLM_CONFIG, useValue: config }, LlmService],
      exports: [LlmService],
    };
  }
}
