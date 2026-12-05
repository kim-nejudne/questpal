import { Module, type DynamicModule } from '@nestjs/common';
import { InputGuard } from '../guardrails/input-guard.js';
import { PlayModule } from '../play/play.module.js';
import { SpendModule } from '../spend/spend.module.js';
import { TurnsModule } from '../turns/turns.module.js';
import { DemoController, DemoTurnsController, GUEST_SECRET } from './demo.controller.js';
import { DemoExportController, DemoStatusController } from './replay.controller.js';
import { DemoService } from './demo.service.js';
import { DEMO_LIMITS, DEMO_LIMITS_CONFIG, DemoLimits, type DemoLimitsConfig } from './limits.js';
import { TURNSTILE_SECRET, TurnstileService } from './turnstile.js';

@Module({})
export class DemoModule {
  /**
   * `cookieSecret` signs the guest cookie (COOKIE_SECRET in production); `turnstileSecret` undefined
   * leaves the demo paused as not configured.
   */
  static forRoot(
    cookieSecret: string,
    turnstileSecret: string | undefined,
    limits: DemoLimitsConfig = DEMO_LIMITS,
  ): DynamicModule {
    return {
      module: DemoModule,
      imports: [PlayModule, TurnsModule, SpendModule],
      controllers: [
        DemoController,
        DemoTurnsController,
        DemoStatusController,
        DemoExportController,
      ],
      providers: [
        DemoService,
        DemoLimits,
        InputGuard,
        TurnstileService,
        { provide: GUEST_SECRET, useValue: cookieSecret },
        { provide: TURNSTILE_SECRET, useValue: turnstileSecret },
        { provide: DEMO_LIMITS_CONFIG, useValue: limits },
      ],
    };
  }
}
