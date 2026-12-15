import { type BrowserContext, expect, type Page, test } from '@playwright/test';

/** Stand-in for the claude.ai room: tabs in one browser context share presence over a BroadcastChannel. */
function installMockRoom(): void {
  type Presence = Record<string, unknown>;
  (window as unknown as { claude: unknown }).claude = {
    use: async () => ({
      join: async (name: string) => {
        const me = Math.random().toString(36).slice(2);
        const channel = new BroadcastChannel(name);
        const all: Record<string, Presence> = { [me]: {} };
        const send = () => channel.postMessage({ id: me, presence: all[me] });
        channel.onmessage = (event: MessageEvent<{ id: string; presence: Presence }>) => {
          const isNew = !all[event.data.id];
          all[event.data.id] = event.data.presence;
          if (isNew) send();
        };
        return {
          presence: async (update: Presence) => {
            Object.assign(all[me] as Presence, update);
            send();
          },
          peers: () =>
            Object.entries(all).map(([id, presence]) => ({ peer: id, sameTab: id === me, presence })),
          leave: async () => {},
        };
      },
    }),
  };
}

async function openPage(context: BrowserContext, errors: string[]): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  return page;
}

const guestPosition = (host: Page) =>
  host.evaluate(() => {
    const player = window.fuseFrenzy?.round?.players[1];
    return player ? { x: player.x, y: player.y, name: player.name } : null;
  });

test('a guest joins a hosted room, moves and drops a bomb', async ({ context }) => {
  await context.addInitScript(installMockRoom);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  const guest = await openPage(context, errors);

  await host.bringToFront();
  await host.fill('#name', 'Ana');
  await host.click('#host');
  await expect(host.locator('#status')).toContainText('Room code:');
  const code = await host.evaluate(() => window.fuseFrenzy?.roomCode ?? '');
  expect(code).toMatch(/^[A-Z0-9]{4}$/);

  await guest.bringToFront();
  await guest.fill('#name', 'Luis');
  await guest.fill('#code', code);
  await guest.click('#join');

  await host.bringToFront();
  await expect(host.locator('#status')).toContainText('2/4 players');
  await host.click('#start');
  // Wait out the countdown.
  await expect
    .poll(() => host.evaluate(() => window.fuseFrenzy?.round?.countdown ?? 1))
    .toBeLessThanOrEqual(0);
  const before = await guestPosition(host);
  expect(before?.name).toBe('Luis');

  await guest.bringToFront();
  await expect(guest.locator('#status')).toContainText('You are Red');
  await guest.keyboard.press('Space');
  await expect
    .poll(() => host.evaluate(() => window.fuseFrenzy?.round?.bombs.filter(b => b.owner === 1).length))
    .toBe(1);

  await guest.keyboard.down('a');
  await guest.waitForTimeout(500);
  await guest.keyboard.up('a');
  await expect.poll(async () => (await guestPosition(host))?.x).toBeLessThan(before?.x ?? 0);
  expect(errors).toEqual([]);
});

test('solo mode starts a round against three bots', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  await expect(page.locator('#net')).toContainText('Online play is unavailable');
  await page.click('#solo');
  await expect(page.locator('#status')).toContainText('You are Blue');
  await expect(page.locator('#score span')).toHaveCount(4);
  await page.waitForTimeout(3000); // countdown plus a second of bot play
  expect(await page.evaluate(() => window.fuseFrenzy?.round?.time ?? 0)).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
