import { Module, type DynamicModule } from '@nestjs/common';
import { PlayModule } from '../play/play.module.js';
import { TurnsModule } from '../turns/turns.module.js';
import { DemoController, GUEST_SECRET } from './demo.controller.js';
import { DemoService } from './demo.service.js';

@Module({})
export class DemoModule {
  /** `cookieSecret` signs the guest cookie (COOKIE_SECRET in production). */
  static forRoot(cookieSecret: string): DynamicModule {
    return {
      module: DemoModule,
      imports: [PlayModule, TurnsModule],
      controllers: [DemoController],
      providers: [DemoService, { provide: GUEST_SECRET, useValue: cookieSecret }],
    };
  }
}
