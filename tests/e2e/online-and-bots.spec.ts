import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import type { RelayFactory } from '../../src/net/relays';

/**
 * Stand-in for the public relays: tabs in one browser context swap handshake
 * messages over a BroadcastChannel. The game connection itself is real WebRTC,
 * with no STUN servers, so the test never leaves this machine.
 */
function installLocalRelay(): void {
  type Message = { kind: 'request' | 'reply'; from?: string; to?: string; rid: string; data: string };
  const localRelay: RelayFactory = (room, handlers) => {
    const me = Math.random().toString(36).slice(2);
    const channel = new BroadcastChannel(`relay-${room}`);
    channel.onmessage = ({ data: message }: MessageEvent<Message>) => {
      if (message.kind === 'request' && message.from !== me && handlers.onRequest) {
        handlers.onRequest(message.rid, message.data, reply =>
          channel.postMessage({ kind: 'reply', to: message.from, rid: message.rid, data: reply }),
        );
      } else if (message.kind === 'reply' && message.to === me) {
        handlers.onReply(message.rid, message.data);
      }
    };
    return {
      isOpen: () => true,
      request: (rid, data) => channel.postMessage({ kind: 'request', from: me, rid, data }),
      close: () => channel.close(),
    };
  };
  window.fuseFrenzyNet = { relays: [localRelay], iceServers: [] };
}

async function openPage(context: BrowserContext, errors: string[]): Promise<Page> {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  return page;
}

async function hostRoom(host: Page): Promise<string> {
  await host.bringToFront();
  await host.fill('#name', 'Ana');
  await host.click('#host');
  await expect(host.locator('#status')).toContainText('Room code:');
  const code = await host.evaluate(() => window.fuseFrenzy?.roomCode ?? '');
  expect(code).toMatch(/^[A-Z0-9]{4}$/);
  return code;
}

async function joinAs(guest: Page, name: string, code: string): Promise<void> {
  await guest.bringToFront();
  await guest.fill('#name', name);
  await guest.fill('#code', code);
  await guest.click('#join');
}

const guestPosition = (host: Page) =>
  host.evaluate(() => {
    const player = window.fuseFrenzy?.round?.players[1];
    return player ? { x: player.x, y: player.y, name: player.name } : null;
  });

test('a guest joins a hosted room, moves and drops a bomb', async ({ context }) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  const guest = await openPage(context, errors);

  const code = await hostRoom(host);
  await joinAs(guest, 'Luis', code);

  await host.bringToFront();
  await expect(host.locator('#status')).toContainText('2/8 players');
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

/** Stops a page's JavaScript, as a frozen tab or dead network would look to the others. Returns a resume function. */
async function freeze(context: BrowserContext, page: Page): Promise<() => Promise<void>> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Debugger.enable');
  await cdp.send('Debugger.pause');
  return async () => {
    await cdp.send('Debugger.resume');
    await cdp.detach();
  };
}

async function startRoundAndWaitOutCountdown(host: Page): Promise<void> {
  await host.bringToFront();
  await host.click('#start');
  await expect
    .poll(() => host.evaluate(() => window.fuseFrenzy?.round?.countdown ?? 1))
    .toBeLessThanOrEqual(0);
}

test('a guest who drops mid-round leaves their robot standing idle', async ({ context }) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  const guest = await openPage(context, errors);
  const code = await hostRoom(host);
  await joinAs(guest, 'Luis', code);
  await expect(host.locator('#status')).toContainText('2/8 players');
  await startRoundAndWaitOutCountdown(host);

  // Sample, every tick on the host, whether it still counts the guest and whether their robot lives.
  // Bots may bomb the idle robot at any time, so what matters is the moment of the drop itself.
  await host.evaluate(() => {
    const samples: { connected: boolean; alive: boolean }[] = [];
    Object.assign(window, { dropSamples: samples });
    setInterval(() => {
      samples.push({
        connected: document.getElementById('status')?.textContent?.includes('2/8 players') ?? false,
        alive: window.fuseFrenzy?.round?.players[1]?.alive ?? false,
      });
    }, 1000 / 60);
  });

  await freeze(context, guest);
  // The host notices once the heartbeat times out.
  await expect(host.locator('#status')).toContainText('1/8 players', { timeout: 8000 });
  await host.waitForTimeout(200); // ~12 ticks after the drop
  const samples = await host.evaluate(
    () => (window as unknown as { dropSamples: { connected: boolean; alive: boolean }[] }).dropSamples,
  );
  const dropAt = samples.findIndex((sample, i) => i > 0 && !sample.connected && samples[i - 1]?.connected);
  expect(dropAt).toBeGreaterThan(0);
  test.skip(!samples[dropAt - 1]?.alive, 'a bot bombed the robot before the drop: nothing to check');
  expect(samples.slice(dropAt, dropAt + 10).every(sample => sample.alive)).toBe(true);
  expect(errors).toEqual([]);
});

test('a guest who lost their connection is told so and can rejoin', async ({ context }) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  const guest = await openPage(context, errors);
  const code = await hostRoom(host);
  await joinAs(guest, 'Luis', code);
  await expect(host.locator('#status')).toContainText('2/8 players');
  await startRoundAndWaitOutCountdown(host);

  const resume = await freeze(context, guest);
  await expect(host.locator('#status')).toContainText('1/8 players', { timeout: 8000 });
  await resume();
  await expect(guest.locator('#status')).toContainText(`Lost the connection to the host. Join ${code} again`);

  await guest.click('#back');
  await joinAs(guest, 'Luis', code);
  await expect(guest.locator('#status')).toContainText('Watching: you join next round');
  await expect(host.locator('#status')).toContainText('2/8 players');
  expect(errors).toEqual([]);
});

test('a guest waits for a seat in a full room, and everyone learns when the host leaves', async ({
  context,
}) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  const code = await hostRoom(host);

  const guests: Page[] = [];
  test.setTimeout(90_000);
  for (const name of ['Luis', 'Mia', 'Noa', 'Pia', 'Rui', 'Sol', 'Teo']) {
    const guest = await openPage(context, errors);
    await joinAs(guest, name, code);
    await expect(guest.locator('#status')).toContainText('Waiting for the host to start');
    guests.push(guest);
  }
  await expect(host.locator('#status')).toContainText('8/8 players');

  const late = await openPage(context, errors);
  await joinAs(late, 'Ola', code);
  await expect(late.locator('#status')).toContainText(`Room ${code} is full. Waiting for a free seat…`);

  // A seat frees up: the waiting guest gets it without doing anything.
  await guests.shift()?.close();
  await expect(late.locator('#status')).toContainText('Waiting for the host to start');
  await expect(host.locator('#status')).toContainText('8/8 players');
  guests.push(late);

  await host.close();
  for (const guest of guests) {
    // The Host's tab sends a goodbye as it closes. (Without it, Guests would see "Lost the connection".)
    await expect(guest.locator('#status')).toContainText('The host left the room.', { timeout: 8000 });
  }
  expect(errors).toEqual([]);
});

/** Makes a page's WebRTC use relayed (TURN) addresses only. With no TURN server, it can't connect to anyone. */
function blockDirectConnections(): void {
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super({ ...config, iceTransportPolicy: 'relay' });
    }
  };
}

test('a guest whose network blocks direct connections retries once, then says why', async ({ context }) => {
  test.setTimeout(60_000);
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  const code = await hostRoom(host);

  const guest = await context.newPage();
  guest.on('pageerror', error => errors.push(String(error)));
  await guest.addInitScript(blockDirectConnections);
  await guest.goto('/');
  await joinAs(guest, 'Luis', code);

  await expect(guest.locator('#status')).toContainText('Connecting again', { timeout: 20_000 });
  await expect(guest.locator('#status')).toContainText('a phone hotspot often works', { timeout: 30_000 });
  await expect(guest.locator('#status')).toContainText('you: local 0 · public 0 · relay 0 / host: local');
  const diagnostics = await guest.evaluate(() => window.fuseFrenzy?.diagnostics);
  expect(diagnostics?.attempt).toBe(2);
  expect(diagnostics?.you).toEqual({ local: 0, public: 0, relay: 0 });
  expect(diagnostics?.host?.local).toBeGreaterThan(0);

  await host.bringToFront();
  await expect(host.locator('#status')).toContainText('1/8 players');
  expect(errors).toEqual([]);
});

test('joining a code nobody hosts says so', async ({ context }) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const guest = await openPage(context, errors);
  await joinAs(guest, 'Luis', 'ZZZZ');
  await expect(guest.locator('#status')).toContainText('Looking for the host');
  await expect(guest.locator('#status')).toContainText('No host found for ZZZZ', { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('solo mode starts a round against three bots', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  await expect(page.locator('#net')).toContainText('Create a room and share its code');
  await page.click('#solo');
  await expect(page.locator('#status')).toContainText('You are Blue');
  await expect(page.locator('#score span')).toHaveCount(4);
  await page.waitForTimeout(3000); // countdown plus a second of bot play
  expect(await page.evaluate(() => window.fuseFrenzy?.round?.time ?? 0)).toBeGreaterThan(0);
  const sounds = () => page.evaluate(() => [...(window.fuseFrenzy?.sounds ?? [])]);
  expect(await sounds()).toContain('countdown');
  // Bots break crates within seconds, and each bomb is heard going down and going off.
  await expect.poll(sounds, { timeout: 15_000 }).toEqual(expect.arrayContaining(['bomb', 'explosion']));
  expect(errors).toEqual([]);
});

test('the winner of a solo round picks a celebration, and Next round waits for it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  await page.click('#solo');
  await expect
    .poll(() => page.evaluate(() => window.fuseFrenzy?.round?.countdown ?? 1))
    .toBeLessThanOrEqual(0);
  // Knock the bots out, as if one last flame had caught them all.
  await page.evaluate(() => {
    for (const bot of window.fuseFrenzy?.round?.players.slice(1) ?? []) bot.alive = false;
  });
  await expect(page.locator('#status')).toContainText('You wins the round!');
  // The board first holds still on the final Elimination; then the picker opens.
  const celebration = () => page.evaluate(() => window.fuseFrenzy?.round?.celebration?.name);
  expect(await celebration()).toBeUndefined();
  await expect(page.locator('#start')).toBeDisabled();
  await expect.poll(celebration).toBeNull();
  await expect(page.locator('#start')).toBeDisabled();

  // Held like a person's tap: the sim reads directions held at each 60 Hz tick.
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(150);
  await page.keyboard.up('KeyW');
  await expect.poll(celebration).toBe('shush');
  await expect
    .poll(() => page.evaluate(() => [...(window.fuseFrenzy?.sounds ?? [])]))
    .toContain('celebration');
  await expect(page.locator('#start')).toBeDisabled();
  await expect(page.locator('#start')).toBeEnabled({ timeout: 5000 });
  await page.click('#start');
  expect(await page.evaluate(() => window.fuseFrenzy?.round?.over)).toBe(false);
  expect(errors).toEqual([]);
});

test("a click held like a person's on Next round starts the next solo round", async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  await page.click('#solo');
  await expect
    .poll(() => page.evaluate(() => window.fuseFrenzy?.round?.countdown ?? 1))
    .toBeLessThanOrEqual(0);
  await page.evaluate(() => {
    const you = window.fuseFrenzy?.round?.players[0];
    if (you) you.alive = false;
  });
  await expect(page.locator('#start')).toBeEnabled();
  // page.click presses and releases within one frame; a person holds the button across several,
  // and the HUD redraws every frame, so the button must survive redraws mid-click.
  const box = await page.locator('#start').boundingBox();
  if (!box) throw new Error('Next round has no box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.fuseFrenzy?.round?.over)).toBe(false);
  expect(errors).toEqual([]);
});

for (const key of ['Enter', 'Space']) {
  test(`${key} on a focused Next round button starts the next solo round`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto('/');
    await page.click('#solo');
    await expect
      .poll(() => page.evaluate(() => window.fuseFrenzy?.round?.countdown ?? 1))
      .toBeLessThanOrEqual(0);
    // The bots got you: Space and Enter are bomb keys, but on a focused button they press it.
    await page.evaluate(() => {
      const you = window.fuseFrenzy?.round?.players[0];
      if (you) you.alive = false;
    });
    await expect(page.locator('#status')).toContainText('The bots got you!');
    await expect(page.locator('#start')).toBeEnabled();
    await page.focus('#start');
    await page.keyboard.press(key);
    await expect.poll(() => page.evaluate(() => window.fuseFrenzy?.round?.over)).toBe(false);
    // The pressed button lets go of focus, so Space drops bombs again.
    await expect(page.locator('#start')).not.toBeFocused();
    expect(errors).toEqual([]);
  });
}

test('a room uses the options chosen when it was created, and guests see them', async ({ context }) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  await host.click('#advanced summary');
  await host.selectOption('#opt-board', 'large');
  await host.selectOption('#opt-bots', '5');
  await host.uncheck('#opt-speed');
  await host.uncheck('#opt-shove');
  await host.selectOption('#opt-rate', 'many');
  const code = await hostRoom(host);
  await expect(host.locator('#options')).toHaveText(
    'Large board · 5 bots · power-ups: Many (no Speed, Shove)',
  );

  const guest = await openPage(context, errors);
  await joinAs(guest, 'Luis', code);
  // A waiting Guest already sees the Room's options.
  await expect(guest.locator('#options')).toHaveText(
    'Large board · 5 bots · power-ups: Many (no Speed, Shove)',
  );
  await expect(host.locator('#status')).toContainText('2/8 players');
  await host.bringToFront();
  await host.click('#start');

  const round = await host.evaluate(() => {
    const r = window.fuseFrenzy?.round;
    return r && { seats: r.players.map(p => p.kind), board: r.board };
  });
  expect(round?.seats).toEqual(['local', 'net', 'bot', 'bot', 'bot', 'bot', 'bot']);
  expect(round?.board).toEqual({ cols: 19, rows: 15 });

  await guest.bringToFront();
  await expect(guest.locator('#options')).toHaveText(
    'Large board · 5 bots · power-ups: Many (no Speed, Shove)',
  );
  await expect(guest.locator('#score span')).toHaveCount(7);
  expect(await guest.evaluate(() => (document.getElementById('c') as HTMLCanvasElement).width)).toBe(19 * 40);
  expect(errors).toEqual([]);
});

test('a room with no bots waits for a second player', async ({ context }) => {
  await context.addInitScript(installLocalRelay);
  const errors: string[] = [];
  const host = await openPage(context, errors);
  await host.click('#advanced summary');
  await host.selectOption('#opt-bots', '0');
  const code = await hostRoom(host);
  await expect(host.locator('#status')).toContainText('Waiting for someone to join');
  await expect(host.locator('#start')).toBeDisabled();

  const guest = await openPage(context, errors);
  await joinAs(guest, 'Luis', code);
  await host.bringToFront();
  await expect(host.locator('#start')).toBeEnabled();
  await host.click('#start');
  expect(await host.evaluate(() => window.fuseFrenzy?.round?.players.length)).toBe(2);
  expect(errors).toEqual([]);
});

test('solo options are remembered, and a solo game keeps at least one bot', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto('/');
  await page.click('#advanced summary');
  await page.selectOption('#opt-bots', '0');
  for (const kind of ['bomb', 'range', 'speed', 'kick', 'shove']) await page.uncheck(`#opt-${kind}`);
  await expect(page.locator('#opt-rate')).toBeDisabled();
  await expect(page.locator('#opt-rate')).toHaveValue('off');
  // Switching one back on brings back the rate chosen before.
  await page.check('#opt-bomb');
  await expect(page.locator('#opt-rate')).toHaveValue('normal');
  await page.uncheck('#opt-bomb');

  await page.reload();
  await expect(page.locator('#opt-bots')).toHaveValue('0');
  await expect(page.locator('#opt-speed')).not.toBeChecked();
  await expect(page.locator('#opt-rate')).toBeDisabled();

  await page.click('#solo');
  await expect(page.locator('#score span')).toHaveCount(2);
  await expect(page.locator('#options')).toHaveText('Normal board · 1 bot · power-ups: Off');
  expect(errors).toEqual([]);
});

test('the tab icon is inlined into the page as a data: URL, not fetched', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml,/);
});

test('the title logo is inlined into the page as markup, not fetched', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1 svg.logo .spark')).toBeVisible();
  await expect(page.locator('img[src*="icon.svg"]')).toHaveCount(0);
});

for (const width of [320, 393]) {
  test(`Advanced options stay inside the menu card on a ${width}px wide phone`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    await page.goto('/');
    await page.click('#advanced summary');
    await expect(page.locator('#opt-shove')).toBeVisible();
    const overflowing = await page.evaluate(() => {
      const card = document.querySelector('#menu')?.getBoundingClientRect();
      if (!card) return ['no menu'];
      return [...document.querySelectorAll('#advanced *')]
        .filter(element => {
          const box = element.getBoundingClientRect();
          return box.width > 0 && (box.left < card.left || box.right > card.right);
        })
        .map(element => element.id || element.tagName);
    });
    expect(overflowing).toEqual([]);
  });
}
