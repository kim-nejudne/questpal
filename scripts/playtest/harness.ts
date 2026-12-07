// Playtest harness: plain playwright, one isolated browser context per role (spec §11, DESIGN.md targets).
import { existsSync, mkdirSync } from 'node:fs';
import { chromium, devices, type Browser, type BrowserContextOptions, type Page } from 'playwright';

export const BASE_URL = process.env.PLAYTEST_URL ?? 'http://localhost:3000';

// DESIGN.md "Targets": phones 390×844 (primary) and 360×640, tablet 820×1180, desktop, TV.
export const DEVICES = {
  // Playwright's iPhone 13 viewport is 390×664 (browser chrome removed); DESIGN.md targets 390×844.
  phone: { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } },
  android: devices['Pixel 7'],
  small: { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 } },
  wide: { viewport: { width: 1440, height: 900 } },
  tv: { viewport: { width: 1920, height: 1080 } },
} satisfies Record<string, BrowserContextOptions>;

export type DeviceName = keyof typeof DEVICES;

/** The token Cloudflare's test site keys hand out; the API's fake-mode test secret passes it. */
export const TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
/**
 * Stands in for Cloudflare's Turnstile script, so playtests run offline: an invisible widget that
 * passes a moment after it renders and after each reset. `window.__turnstile` counts them.
 */
const FAKE_TURNSTILE = `(() => {
  const t = (window.__turnstile = { renders: 0, resets: 0 });
  const pass = (o) => setTimeout(() => o.callback('${TURNSTILE_TOKEN}'), 50);
  const widgets = {};
  window.turnstile = {
    render(el, o) { t.renders++; t.action = o.action; widgets.w = o; pass(o); return 'w'; },
    reset() { t.resets++; if (widgets.w) pass(widgets.w); },
    remove() { delete widgets.w; },
  };
})();`;

export interface Role {
  name: string;
  page: Page;
  /** Console errors and uncaught page errors seen by this role. */
  errors: string[];
}

export class Harness {
  readonly roles = new Map<string, Role>();
  private browser: Browser | undefined;

  constructor(
    readonly scenario: string,
    readonly baseUrl = BASE_URL,
  ) {}

  async launch(): Promise<void> {
    // Fall back to the system Chromium when Playwright's own build isn't downloaded.
    const bundled = existsSync(chromium.executablePath());
    this.browser = await chromium.launch(bundled ? {} : { executablePath: '/usr/bin/chromium' });
  }

  async openRole(name: string, device: DeviceName, path = '/'): Promise<Role> {
    if (!this.browser) throw new Error('call launch() first');
    const { defaultBrowserType: _ignored, ...options } = DEVICES[
      device
    ] as BrowserContextOptions & {
      defaultBrowserType?: string;
    };
    const context = await this.browser.newContext({ ...options, baseURL: this.baseUrl });
    await context.route('https://challenges.cloudflare.com/turnstile/**', (r) =>
      r.fulfill({ contentType: 'text/javascript', body: FAKE_TURNSTILE }),
    );
    const page = await context.newPage();
    const role: Role = { name, page, errors: [] };
    page.on('console', (msg) => {
      if (msg.type() === 'error') role.errors.push(msg.text());
    });
    page.on('pageerror', (err) => role.errors.push(err.message));
    this.roles.set(name, role);
    await page.goto(path);
    return role;
  }

  async screenshot(step: string): Promise<void> {
    const dir = `.playtest/${this.scenario}`;
    mkdirSync(dir, { recursive: true });
    for (const role of this.roles.values()) {
      await role.page.screenshot({ path: `${dir}/${role.name}-${step}.png`, fullPage: true });
    }
  }

  async closeAll(): Promise<void> {
    await this.browser?.close();
  }
}
