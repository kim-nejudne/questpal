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
  tv: { viewport: { width: 1920, height: 1080 } },
} satisfies Record<string, BrowserContextOptions>;

export type DeviceName = keyof typeof DEVICES;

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
