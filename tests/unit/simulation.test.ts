import { describe, expect, test } from 'vitest';
import {
  BOARD_SIZES,
  type BoardSizeName,
  DEFAULT_OPTIONS,
  DIRECTION,
  type GameOptions,
  isPowerUp,
  RULES,
  spawnPoints,
  TILE,
} from '../../src/config';
import {
  createRound,
  encodeSnapshot,
  nextRoundReady,
  simulateStep,
  suddenDeathOrder,
} from '../../src/sim/simulation';
import type { Intent, Round, Seat } from '../../src/types';

/** Deterministic random numbers in [0, 1), so every run plays the same rounds. */
function seededRng(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const bots = (count = 4): Seat[] =>
  Array.from({ length: count }, (_, i) => ({ name: `Bot ${i}`, kind: 'bot' }));
const { cols: COLS, rows: ROWS } = BOARD_SIZES.normal;
const withOptions = (changes: Partial<GameOptions>): GameOptions => ({ ...DEFAULT_OPTIONS, ...changes });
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

  test.each(['normal', 'large'] as BoardSizeName[])('%s: sudden death covers every inner tile once', name => {
    const board = BOARD_SIZES[name];
    const order = suddenDeathOrder(board);
    expect(order).toHaveLength((board.cols - 2) * (board.rows - 2));
    expect(new Set(order).size).toBe(order.length);
    for (const index of order) {
      const [x, y] = [index % board.cols, Math.floor(index / board.cols)];
      expect(x > 0 && y > 0 && x < board.cols - 1 && y < board.rows - 1, `tile ${x},${y}`).toBe(true);
    }
  });

  test.each(['normal', 'large'] as BoardSizeName[])(
    '%s: eight seats each start on clear floor that can move',
    name => {
      const round = createRound(bots(8), {
        endWhenNoHumans: false,
        rng: seededRng(3),
        options: withOptions({ board: name }),
      });
      const { cols } = round.board;
      expect(round.grid).toHaveLength(cols * round.board.rows);
      const seen = new Set<string>();
      for (const player of round.players) {
        seen.add(`${player.x},${player.y}`);
        expect(round.grid[player.y * cols + player.x]).toBe(TILE.FLOOR);
        const exits = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ].filter(([dx = 0, dy = 0]) => round.grid[(player.y + dy) * cols + player.x + dx] === TILE.FLOOR);
        expect(exits.length, `seat ${player.index}`).toBeGreaterThan(0);
      }
      expect(seen.size).toBe(8);
    },
  );

  test('a four-seat round clears only the corners', () => {
    const round = createRound(bots(4), { endWhenNoHumans: false, rng: seededRng(1) });
    expect(round.players.map(p => [p.x, p.y])).toEqual(spawnPoints(round.board).slice(0, 4));
  });

  test('a large board takes as long to close in as a normal one', () => {
    const normal = createRound(bots(), { endWhenNoHumans: false, rng: seededRng(1) });
    const large = createRound(bots(), {
      endWhenNoHumans: false,
      rng: seededRng(1),
      options: withOptions({ board: 'large' }),
    });
    const duration = (round: typeof normal) => round.suddenDeathInterval * round.suddenDeathTiles.length;
    expect(duration(large)).toBeCloseTo(duration(normal));
    expect(large.suddenDeathInterval).toBeLessThan(normal.suddenDeathInterval);
  });
});

describe('power-up options', () => {
  /** Blow up every crate on a fresh board at once and list what they leave behind. */
  function dropsWith(options: GameOptions): string[] {
    const round = createRound(bots(), { endWhenNoHumans: false, rng: seededRng(11), options });
    const crates = round.grid.flatMap((tile, index) => (tile === TILE.CRATE ? [index] : []));
    for (const index of crates) {
      round.bombs.push({
        x: index % round.board.cols,
        y: Math.floor(index / round.board.cols),
        fuse: 0,
        range: 0,
        owner: 0,
      });
    }
    round.countdown = 0;
    simulateStep(round, TICK, noHumans);
    return round.grid.filter(isPowerUp);
  }

  test('switched-off power-ups never drop', () => {
    const drops = dropsWith(withOptions({ powerUps: { bomb: false, range: false, speed: true } }));
    expect(drops.length).toBeGreaterThan(0);
    expect(new Set(drops)).toEqual(new Set([TILE.SPEED_UP]));
  });

  test('nothing drops with every power-up off, or the drop rate off', () => {
    expect(dropsWith(withOptions({ powerUps: { bomb: false, range: false, speed: false } }))).toEqual([]);
    expect(dropsWith(withOptions({ dropRate: 'off' }))).toEqual([]);
  });

  test('switching a power-up off removes its share of the drop rate', () => {
    const total = (options: GameOptions) => {
      const round = createRound(bots(), { endWhenNoHumans: false, rng: seededRng(1), options });
      return round.crateDrops.at(-1)?.below ?? 0;
    };
    expect(total(DEFAULT_OPTIONS)).toBeCloseTo(0.38);
    expect(total(withOptions({ powerUps: { bomb: true, range: true, speed: false } }))).toBeCloseTo(0.28);
    expect(
      total(withOptions({ dropRate: 'many', powerUps: { bomb: false, range: false, speed: true } })),
    ).toBeCloseTo((0.6 * 0.1) / 0.38);
  });

  test('more drop with a higher drop rate', () => {
    const few = dropsWith(withOptions({ dropRate: 'few' })).length;
    const many = dropsWith(withOptions({ dropRate: 'many' })).length;
    expect(many).toBeGreaterThan(few);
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

  test.runIf(process.env.SOAK)(
    'soak: 50 eight-bot rounds on each board never get stuck',
    () => {
      const rng = seededRng(8);
      for (const board of ['normal', 'large'] as BoardSizeName[]) {
        for (let n = 0; n < 50; n++) {
          const round = createRound(bots(8), {
            endWhenNoHumans: false,
            rng,
            options: withOptions({ board }),
          });
          playToEnd(round);
          expect(round.over, `${board} round ${n} did not finish`).toBe(true);
        }
      }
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

describe('celebration', () => {
  const PAUSE_TICKS = Math.ceil(RULES.eliminationPauseSeconds / TICK) + 1;

  /**
   * You (seat 0, local) and three bots, through the countdown: the bots are then eliminated, so you win.
   * Unless `holdOnWin`, it also plays through the pause on the final Elimination, up to the pick.
   */
  function winAsHuman(intent: { direction: Intent['direction'] | null }, { holdOnWin = false } = {}) {
    const round = createRound([{ name: 'You', kind: 'local', id: 0 }, ...bots().slice(1)], {
      endWhenNoHumans: false,
      rng: seededRng(1),
    });
    const readIntent = (): Intent | null =>
      intent.direction === null ? null : { direction: intent.direction, bombPresses: 0 };
    for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, readIntent);
    round.bombs.push({ x: 1, y: 3, fuse: 2, range: 2, owner: 0 });
    round.flames.set(round.board.cols * 5 + 5, 0.4);
    // The last bot falls on a flame to your right.
    for (const bot of round.players.slice(1, 3)) bot.alive = false;
    const last = round.players[3] as Round['players'][number];
    last.x = last.targetX = 4;
    last.y = last.targetY = 1;
    round.flames.set(round.board.cols + 4, 0.4);
    const step = (ticks = 1) => {
      for (let i = 0; i < ticks; i++) simulateStep(round, TICK, readIntent);
    };
    step();
    if (!holdOnWin) step(PAUSE_TICKS);
    return { round, step };
  }

  test('a win first holds still on the final Elimination, the eliminated robot marked', () => {
    const intent = { direction: DIRECTION.NONE as Intent['direction'] };
    const { round, step } = winAsHuman(intent, { holdOnWin: true });
    expect(round).toMatchObject({ over: true, winner: 0, celebration: null });
    expect(round.flames.size).toBeGreaterThan(0);
    expect(round.bombs).toHaveLength(1);
    expect(encodeSnapshot(round, [0, 0, 0, 0]).e).toBe('DA'); // seat 3, just now
    expect(nextRoundReady(round)).toBe(false);

    // A press during the pause picks nothing, and the board stays as it was.
    step(5);
    intent.direction = DIRECTION.UP;
    step(PAUSE_TICKS - 10);
    expect(round.celebration).toBeNull();
    expect(round.flames.size).toBeGreaterThan(0);
    expect(encodeSnapshot(round, [0, 0, 0, 0]).e?.charAt(0)).toBe('D');

    step(10);
    expect(round.celebration?.name).toBeNull();
    expect(encodeSnapshot(round, [0, 0, 0, 0]).e).toBeUndefined();
    step(10); // still held from the pause: not a fresh press
    expect(round.celebration?.name).toBeNull();
  });

  test('a win clears every flame and bomb, and the winner faces where the last opponent fell', () => {
    const { round } = winAsHuman({ direction: DIRECTION.NONE });
    expect(round).toMatchObject({ over: true, winner: 0 });
    expect(round.bombs).toEqual([]);
    expect(round.flames.size).toBe(0);
    expect(round.celebration?.name).toBeNull();
    expect(round.players[0]?.facing).toBe(DIRECTION.RIGHT);
  });

  test('a fresh press picks, and the first pick is final', () => {
    const intent = { direction: DIRECTION.NONE as Intent['direction'] };
    const { round, step } = winAsHuman(intent);
    step(10);
    intent.direction = DIRECTION.UP;
    step();
    expect(round.celebration?.name).toBe('shush');
    intent.direction = DIRECTION.LEFT;
    step();
    expect(round.celebration?.name).toBe('shush');
  });

  test.each([
    [DIRECTION.UP, 'shush'],
    [DIRECTION.RIGHT, 'kneeSlide'],
    [DIRECTION.DOWN, 'calmDown'],
    [DIRECTION.LEFT, 'robotDance'],
  ] as const)('direction %i picks %s', (direction, name) => {
    const intent = { direction: DIRECTION.NONE as Intent['direction'] };
    const { round, step } = winAsHuman(intent);
    step(5);
    intent.direction = direction;
    step();
    expect(round.celebration?.name).toBe(name);
  });

  test('a key still held from play does not pick; the default plays when time is up', () => {
    const { round, step } = winAsHuman({ direction: DIRECTION.UP });
    step(Math.floor(RULES.celebrationPickSeconds / TICK) - 5);
    expect(round.celebration?.name).toBeNull();
    step(10);
    expect(round.celebration).toMatchObject({ name: 'robotDance' });
  });

  test('a winner who disconnects gets the default', () => {
    const intent = { direction: DIRECTION.NONE as Intent['direction'] | null };
    const { round, step } = winAsHuman(intent);
    intent.direction = null;
    step(Math.ceil(RULES.celebrationPickSeconds / TICK) + 1);
    expect(round.celebration?.name).toBe('robotDance');
  });

  test('a winning bot picks after a pause, any of the four', () => {
    const picks = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const round = createRound(bots(2), { endWhenNoHumans: false, rng: seededRng(seed) });
      for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, noHumans);
      (round.players[1] as Round['players'][number]).alive = false;
      for (let tick = 0; tick <= PAUSE_TICKS; tick++) simulateStep(round, TICK, noHumans);
      for (let tick = 0; tick < Math.floor(RULES.botCelebrationPickSeconds / TICK) - 2; tick++) {
        simulateStep(round, TICK, noHumans);
      }
      expect(round.celebration?.name).toBeNull();
      for (let tick = 0; tick < 5; tick++) simulateStep(round, TICK, noHumans);
      expect(round.celebration?.name).not.toBeNull();
      picks.add(round.celebration?.name ?? '');
    }
    expect([...picks].sort()).toEqual(['calmDown', 'kneeSlide', 'robotDance', 'shush']);
  });

  test('the next round waits until the celebration has played', () => {
    const intent = { direction: DIRECTION.NONE as Intent['direction'] };
    const { round, step } = winAsHuman(intent);
    expect(nextRoundReady(round)).toBe(false);
    step(5);
    intent.direction = DIRECTION.DOWN;
    step();
    expect(nextRoundReady(round)).toBe(false);
    step(Math.floor(RULES.celebrationSeconds / TICK) - 5);
    expect(nextRoundReady(round)).toBe(false);
    step(10);
    expect(nextRoundReady(round)).toBe(true);
  });

  test('an eliminated robot stays marked for a moment during play', () => {
    const round = createRound(bots(3), { endWhenNoHumans: false, rng: seededRng(1) });
    for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, noHumans);
    const victim = round.players[2] as Round['players'][number];
    round.flames.set(round.board.cols * Math.round(victim.y) + Math.round(victim.x), 0.1);
    simulateStep(round, TICK, noHumans);
    expect(victim).toMatchObject({ alive: false, eliminatedAt: round.time });
    expect(round.over).toBe(false);
    expect(encodeSnapshot(round, [0, 0, 0]).e).toBe('CA'); // seat 2, just now
    for (let tick = 0; tick < Math.floor(RULES.eliminationMarkSeconds / TICK) - 2; tick++) {
      simulateStep(round, TICK, noHumans);
    }
    expect(encodeSnapshot(round, [0, 0, 0]).e?.charAt(0)).toBe('C');
    for (let tick = 0; tick < 4; tick++) simulateStep(round, TICK, noHumans);
    expect(encodeSnapshot(round, [0, 0, 0]).e).toBeUndefined();
  });

  test('a draw has no celebration and the next round can start at once', () => {
    const round = createRound(bots(2), { endWhenNoHumans: false, rng: seededRng(1) });
    for (let tick = 0; tick < 130; tick++) simulateStep(round, TICK, noHumans);
    expect(nextRoundReady(round)).toBe(false); // still playing
    for (const bot of round.players) bot.alive = false;
    simulateStep(round, TICK, noHumans);
    expect(round).toMatchObject({ over: true, winner: -1, celebration: null });
    expect(nextRoundReady(round)).toBe(true);
  });
});
