import { Global, Module, type DynamicModule } from '@nestjs/common';
import { ALERT_CONFIG, AlertService, type AlertConfig } from './alert.service.js';

@Global()
@Module({})
export class AlertsModule {
  static forRoot(config: AlertConfig): DynamicModule {
    return {
      module: AlertsModule,
      providers: [{ provide: ALERT_CONFIG, useValue: config }, AlertService],
      exports: [AlertService],
    };
  }
}
