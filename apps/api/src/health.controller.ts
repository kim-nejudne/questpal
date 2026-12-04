import { Controller, Get } from '@nestjs/common';

// Never touches the database, so Neon can suspend (spec §13 Monitoring).
@Controller('health')
export class HealthController {
  @Get()
  health(): { ok: true } {
    return { ok: true };
  }
}
