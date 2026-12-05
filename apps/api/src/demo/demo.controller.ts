import { Body, Controller, Get, Inject, NotFoundException, Post, Req, Res } from '@nestjs/common';
import { StartDemoSession, type DemoSessionView } from '@questpal/shared';
import { RequireFlags } from '../flags/flags.service.js';
import { zodDto } from '../http/zod-body.pipe.js';
import { DemoService } from './demo.service.js';
import { GUEST_COOKIE, GUEST_COOKIE_MAX_AGE_MS, readGuestId, signGuestId } from './guest-cookie.js';

export const GUEST_SECRET = Symbol('GUEST_SECRET');

class StartBody extends zodDto(StartDemoSession) {}

type Request = { headers: Record<string, string | string[] | undefined> };
type Response = { cookie(name: string, value: string, options: object): void };

@Controller('demo')
@RequireFlags(['demo_enabled'])
export class DemoController {
  constructor(
    @Inject(DemoService) private readonly demo: DemoService,
    @Inject(GUEST_SECRET) private readonly secret: string,
  ) {}

  @Post('sessions')
  async start(
    @Body() body: StartBody,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DemoSessionView> {
    const ua = req.headers['user-agent'];
    const { guestId, view } = await this.demo.start(body, typeof ua === 'string' ? ua : undefined);
    // Secure is fine on http://localhost too: browsers treat it as a secure context.
    res.cookie(GUEST_COOKIE, signGuestId(guestId, this.secret), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api',
      maxAge: GUEST_COOKIE_MAX_AGE_MS,
    });
    return view;
  }

  /** Refresh, back or a second tab: the same session from the server (§4.2). */
  @Get('session')
  async current(@Req() req: Request): Promise<DemoSessionView> {
    const cookie = req.headers.cookie;
    const guestId = readGuestId(typeof cookie === 'string' ? cookie : undefined, this.secret);
    const view = guestId && (await this.demo.view(guestId));
    if (!view) throw new NotFoundException({ error: 'no_session' });
    return view;
  }
}
