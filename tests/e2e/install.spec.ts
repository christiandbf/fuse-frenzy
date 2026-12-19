import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';

const DIST = join(import.meta.dirname, '../../dist');
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

/** Hosts the build under a subfolder, as GitHub Pages does, and can go down, go slow or publish a new version. */
class Site {
  title = 'Version 1';
  delayMs = 0;
  status = 200;
  private server: Server | null = null;
  private port = 0;

  get url(): string {
    return `http://localhost:${this.port}/fuse-frenzy/`;
  }

  async start(): Promise<void> {
    const server = createServer(async (request, response) => {
      const path = (request.url ?? '').split('?')[0]?.replace('/fuse-frenzy/', '') || 'index.html';
      await new Promise(resolve => setTimeout(resolve, this.delayMs));
      try {
        let body: string | Buffer = await readFile(join(DIST, path));
        if (path === 'index.html') {
          body = String(body).replace('<title>Fuse Frenzy</title>', `<title>${this.title}</title>`);
        }
        // The same caching GitHub Pages asks for: the service worker must see past it.
        response.writeHead(this.status, {
          'content-type': CONTENT_TYPES[extname(path)] ?? 'application/octet-stream',
          'cache-control': 'max-age=600',
        });
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>(resolve => server.listen(this.port, 'localhost', resolve));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

let site: Site;
test.beforeEach(async () => {
  site = new Site();
  await site.start();
});
test.afterEach(() => site.stop());

/** Opens the site and waits until its service worker has saved the game and handles the page. */
async function visit(page: Page): Promise<void> {
  await page.goto(site.url);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
}

test('the manifest and every icon it names load from a subfolder', async ({ page }) => {
  await page.goto(site.url);
  const icons = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const appleIcon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
    if (!link || !appleIcon) throw new Error('Missing link');
    const manifest = await (await fetch(link.href)).json();
    const sizeOf = async (src: string) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    };
    const found = [{ declared: '180x180', actual: await sizeOf(appleIcon.href) }];
    for (const icon of manifest.icons) {
      found.push({ declared: icon.sizes, actual: await sizeOf(new URL(icon.src, link.href).href) });
    }
    return found;
  });
  expect(icons).toHaveLength(4);
  for (const icon of icons) expect(icon.actual).toBe(icon.declared);
});

test('Chromium finds nothing that stops the game from being installed', async ({ page, context }) => {
  await visit(page);
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // Test contexts are incognito, where nothing can be installed.
  expect(installabilityErrors.map(error => error.errorId).filter(id => id !== 'in-incognito')).toEqual([]);
});

test('after one visit, a solo round starts with the site unreachable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await visit(page);
  await site.stop();
  await page.reload();
  await expect(page).toHaveTitle('Version 1');
  await page.click('#solo');
  await expect.poll(() => page.evaluate(() => window.fuseFrenzy?.round?.time ?? 0)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('a new version is used on the next visit, and is the one saved for offline', async ({ page }) => {
  await visit(page);
  site.title = 'Version 2';
  await page.goto(site.url);
  await expect(page).toHaveTitle('Version 2');
  await site.stop();
  await page.goto(site.url);
  await expect(page).toHaveTitle('Version 2');
});

test('a server error falls back to the saved game', async ({ page }) => {
  await visit(page);
  site.status = 503;
  site.title = 'Broken';
  await page.goto(site.url);
  await expect(page).toHaveTitle('Version 1');
});

test('a slow network gets the saved game after 3 seconds, and the new one next time', async ({ page }) => {
  await visit(page);
  site.title = 'Version 2';
  site.delayMs = 6000;
  const start = Date.now();
  await page.goto(site.url, { waitUntil: 'commit' });
  expect(Date.now() - start).toBeLessThan(5500);
  await expect(page).toHaveTitle('Version 1');

  // The slow answer still arrives and is saved.
  await expect
    .poll(
      () =>
        page.evaluate(
          async url => (await (await caches.match(url))?.text())?.includes('Version 2'),
          site.url,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
});

/** Stands in for Chrome deciding the page can be installed. */
const offerInstall = (page: Page) =>
  page.evaluate(() => {
    const prompt = async () => {
      document.body.dataset.prompted = 'yes';
    };
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }));
  });

test('the Install button shows only while the browser offers to install', async ({ page }) => {
  await page.goto(site.url);
  const button = page.locator('#install');
  await expect(button).toBeHidden();
  await expect(page.locator('#install-apple')).toBeHidden();

  await offerInstall(page);
  await button.click();
  await expect(page.locator('body')).toHaveAttribute('data-prompted', 'yes');
  await expect(button).toBeHidden();

  await offerInstall(page);
  await expect(button).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(button).toBeHidden();
});

test.describe('on an iPhone', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  });

  test('the menu says how to install by hand, but not inside the installed app', async ({ page }) => {
    await page.goto(site.url);
    await expect(page.locator('#install-apple')).toContainText('Add to Home Screen');

    await page.addInitScript(() => Object.assign(navigator, { standalone: true }));
    await page.reload();
    await expect(page.locator('#solo')).toBeVisible();
    await expect(page.locator('#install-apple')).toBeHidden();
  });
});

test('opened from disk, the game plays with no install offer and no errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(pathToFileURL(join(DIST, 'index.html')).href);
  await expect(page.locator('#install')).toBeHidden();
  await page.click('#solo');
  await expect.poll(() => page.evaluate(() => window.fuseFrenzy?.round?.time ?? 0)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
