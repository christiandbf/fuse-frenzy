import { describe, expect, test } from 'vitest';
import { COLS, DIRECTION, ROWS, TILE } from '../../src/config';
import { createRound, encodeSnapshot, SUDDEN_DEATH_TILES, simulateStep } from '../../src/sim/simulation';
import type { Intent, Round, Seat } from '../../src/types';

/** Deterministic random numbers in [0, 1), so every run plays the same rounds. */
function seededRng(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const bots = (): Seat[] => [0, 1, 2, 3].map(i => ({ name: `Bot ${i}`, kind: 'bot' }));
const noHumans = () => null;
const TICK = 1 / 60;
const MAX_TICKS = 9000; // 150 s: well past sudden death

function playToEnd(round: Round, onTick?: (tick: number) => void): void {
  for (let tick = 0; tick < MAX_TICKS && !round.over; tick++) {
    simulateStep(round, TICK, noHumans);
    onTick?.(tick);
  }
}

describe('board', () => {
  test('has a fixed wall border and clear spawn corners', () => {
    const { grid } = createRound(bots(), { endWhenNoHumans: false, rng: seededRng(1) });
    expect(grid).toHaveLength(COLS * ROWS);
    for (let x = 0; x < COLS; x++) expect(grid[x]).toBe(TILE.WALL);
    for (const [x, y] of [
      [1, 1],
      [2, 1],
      [1, 2],
    ] as const) {
      expect(grid[y * COLS + x]).toBe(TILE.FLOOR);
    }
  });

  test('sudden death eventually covers every inner tile', () => {
    const covered = new Set(SUDDEN_DEATH_TILES);
    for (let y = 1; y < ROWS - 1; y++) {
      for (let x = 1; x < COLS - 1; x++) expect(covered.has(y * COLS + x), `tile ${x},${y}`).toBe(true);
    }
  });
});

describe('all-bot rounds', () => {
  test('always finish and snapshots stay small', () => {
    const rng = seededRng(42);
    const wins = [0, 0, 0, 0];
    let largestSnapshot = 0;
    for (let n = 0; n < 20; n++) {
      const round = createRound(bots(), { endWhenNoHumans: false, rng });
      playToEnd(round, tick => {
        if (tick % 60 === 0) {
          largestSnapshot = Math.max(largestSnapshot, JSON.stringify(encodeSnapshot(round, wins)).length);
        }
      });
      expect(round.over, `round ${n} did not finish`).toBe(true);
    }
    expect(largestSnapshot).toBeLessThan(4096); // room presence limit
  }, 30_000);

  // About a minute: run with `npm run test:soak`.
  test.runIf(process.env.SOAK)(
    'soak: 200 rounds never get stuck',
    () => {
      const rng = seededRng(7);
      const result = { win: 0, draw: 0, stuck: 0 };
      for (let n = 0; n < 200; n++) {
        const round = createRound(bots(), { endWhenNoHumans: false, rng });
        playToEnd(round);
        if (!round.over) result.stuck++;
        else if (round.winner < 0) result.draw++;
        else result.win++;
      }
      expect(result.stuck).toBe(0);
      expect(result.win).toBeGreaterThan(result.draw); // README: ~15-25% draws
    },
    300_000,
  );
});

describe('humans', () => {
  test('a disconnected human stands idle instead of leaving the round', () => {
    const round = createRound([{ name: 'Guest', kind: 'net', id: 'peer-1' }, ...bots().slice(1)], {
      endWhenNoHumans: false,
      rng: seededRng(1),
    });
    for (let tick = 0; tick < 200; tick++) simulateStep(round, TICK, noHumans); // past the countdown
    expect(round.players[0]).toMatchObject({ alive: true, x: 1, y: 1 }); // still in the spawn corner
    expect(round.bombs.filter(b => b.owner === 0)).toHaveLength(0);
  });

  test('an idle robot does not count as standing: the last connected player wins', () => {
    const round = createRound(
      [
        { name: 'Gone', kind: 'net', id: 'peer-1' },
        { name: 'You', kind: 'local', id: 0 },
        ...bots().slice(2),
      ],
      { endWhenNoHumans: false, rng: seededRng(1) },
    );
    const readIntent = (player: { kind: string }): Intent | null =>
      player.kind === 'net' ? null : { direction: DIRECTION.NONE, bombPresses: 0 };
    for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, readIntent); // through the countdown
    for (const bot of round.players.slice(2)) bot.alive = false;
    simulateStep(round, TICK, readIntent);
    expect(round).toMatchObject({ over: true, winner: 1, message: 'You wins the round!' });
  });

  test('a round with only idle robots left is a draw', () => {
    const round = createRound(
      [
        { name: 'Gone', kind: 'net', id: 'peer-1' },
        { name: 'Also gone', kind: 'net', id: 'peer-2' },
        ...bots().slice(2),
      ],
      { endWhenNoHumans: false, rng: seededRng(1) },
    );
    for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, noHumans);
    for (const bot of round.players.slice(2)) bot.alive = false;
    simulateStep(round, TICK, noHumans);
    expect(round).toMatchObject({ over: true, winner: -1, message: 'Draw!' });
  });

  test('a human walks and drops a bomb from their intent', () => {
    const round = createRound([{ name: 'You', kind: 'local', id: 0 }, ...bots().slice(1)], {
      endWhenNoHumans: true,
      rng: seededRng(1),
    });
    const intent: Intent = { direction: DIRECTION.NONE, bombPresses: 1 };
    for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, () => intent); // through the countdown
    expect(round.bombs.filter(b => b.owner === 0)).toHaveLength(1);

    intent.direction = DIRECTION.RIGHT; // spawn corner is always clear
    for (let tick = 0; tick < 20; tick++) simulateStep(round, TICK, () => intent);
    expect(round.players[0]?.x).toBeGreaterThan(1);
  });
});
