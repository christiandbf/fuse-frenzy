import { expect, test } from '@playwright/test';

/*
 * Uses the real public relays and STUN servers in ONLINE (src/config.ts), so it
 * needs the internet and is not part of CI: run it with `npm run test:e2e:live`
 * to check that the relays still work.
 */

test('a guest finds a host through the public relays', async ({ context }) => {
  test.setTimeout(60_000);
  const errors: string[] = [];
  const host = await context.newPage();
  const guest = await context.newPage();
  for (const page of [host, guest]) page.on('pageerror', error => errors.push(String(error)));

  await host.goto('/');
  await host.fill('#name', 'Ana');
  await host.click('#host');
  await expect(host.locator('#status')).toContainText('Room code:', { timeout: 20_000 });
  const code = await host.evaluate(() => window.fuseFrenzy?.roomCode ?? '');

  await guest.goto('/');
  await guest.fill('#name', 'Luis');
  await guest.fill('#code', code);
  await guest.click('#join');
  await expect(guest.locator('#status')).toContainText('Waiting for the host to start', { timeout: 30_000 });
  await expect(host.locator('#status')).toContainText('2/4 players');
  expect(errors).toEqual([]);
});
