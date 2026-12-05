import {
  Controller,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
} from '@nestjs/common';
import type { AdminDemoSession, DemoExport, DemoStatus } from '@questpal/shared';
import { DemoService } from './demo.service.js';

/** `/demo/paused` asks when the demo returns (§9.5). No `@RequireFlags`: it answers while paused. */
@Controller('demo/status')
export class DemoStatusController {
  constructor(@Inject(DemoService) private readonly demo: DemoService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  status(): Promise<DemoStatus> {
    return this.demo.status();
  }
}

/** /admin's replay export (§9.5). Under `/api/admin`, so F36's AdminGuard lets only an admin in. */
@Controller('admin/demo-sessions')
export class DemoExportController {
  constructor(@Inject(DemoService) private readonly demo: DemoService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(): Promise<AdminDemoSession[]> {
    return this.demo.finished();
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async export(@Param('id', ParseUUIDPipe) id: string): Promise<DemoExport> {
    const found = await this.demo.exportSession(id);
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }
}
