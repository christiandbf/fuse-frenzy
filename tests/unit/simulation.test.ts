import { describe, expect, test } from 'vitest';
import {
  BOARD_SIZES,
  type BoardSizeName,
  DEFAULT_OPTIONS,
  DIRECTION,
  type GameOptions,
  isPowerUp,
  POWER_UP_KINDS,
  type PowerUpKind,
  RULES,
  spawnPoints,
  TILE,
  type Tile,
  tileIndex,
  tileX,
  tileY,
} from '../../src/config';
import { dangerousTiles } from '../../src/sim/bot';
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
/** Power-up settings with only `kinds` switched on. */
const only = (...kinds: PowerUpKind[]): GameOptions['powerUps'] =>
  Object.fromEntries(POWER_UP_KINDS.map(kind => [kind, kinds.includes(kind)])) as GameOptions['powerUps'];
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
    const drops = dropsWith(withOptions({ powerUps: only('speed') }));
    expect(drops.length).toBeGreaterThan(0);
    expect(new Set(drops)).toEqual(new Set([TILE.SPEED_UP]));
  });

  test('nothing drops with every power-up off, or the drop rate off', () => {
    expect(dropsWith(withOptions({ powerUps: only() }))).toEqual([]);
    expect(dropsWith(withOptions({ dropRate: 'off' }))).toEqual([]);
  });

  test('switching a power-up off removes its share of the drop rate', () => {
    const total = (options: GameOptions) => {
      const round = createRound(bots(), { endWhenNoHumans: false, rng: seededRng(1), options });
      return round.crateDrops.at(-1)?.below ?? 0;
    };
    expect(total(DEFAULT_OPTIONS)).toBeCloseTo(0.38);
    const shares = RULES.powerUpShares;
    const allShares = shares.bomb + shares.range + shares.speed + shares.kick + shares.shove;
    expect(total(withOptions({ powerUps: { ...DEFAULT_OPTIONS.powerUps, speed: false } }))).toBeCloseTo(
      0.38 * (1 - shares.speed / allShares),
    );
    expect(total(withOptions({ dropRate: 'many', powerUps: only('speed') }))).toBeCloseTo(
      (0.6 * shares.speed) / allShares,
    );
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

describe('kick and shove', () => {
  /**
   * Two local players on an empty board (no crates), past the countdown. Each moves by
   * its own intent: set `intents[seat].direction` and step.
   */
  function arena(
    you: { x: number; y: number; kick?: boolean; shove?: boolean },
    them: { x: number; y: number },
  ) {
    const round = createRound(
      [
        { name: 'You', kind: 'local', id: 0 },
        { name: 'Them', kind: 'local', id: 1 },
      ],
      { endWhenNoHumans: false, rng: seededRng(1) },
    );
    round.countdown = 0;
    round.grid = round.grid.map(tile => (tile === TILE.WALL ? tile : TILE.FLOOR));
    const [a, b] = round.players as [Round['players'][number], Round['players'][number]];
    Object.assign(a, { x: you.x, y: you.y, targetX: you.x, targetY: you.y });
    Object.assign(a, { kick: !!you.kick, shove: !!you.shove });
    Object.assign(b, { x: them.x, y: them.y, targetX: them.x, targetY: them.y });
    const intents: Intent[] = [
      { direction: DIRECTION.NONE, bombPresses: 0 },
      { direction: DIRECTION.NONE, bombPresses: 0 },
    ];
    const step = (ticks = 1) => {
      for (let i = 0; i < ticks; i++) simulateStep(round, TICK, player => intents[player.index] ?? null);
    };
    const at = (x: number, y: number) => y * round.board.cols + x;
    return { round, you: a, them: b, intents, step, at };
  }

  test('walking onto a Kick or a Shove Power-up gives it for the rest of the round', () => {
    const { round, you, intents, step, at } = arena({ x: 1, y: 1 }, { x: 1, y: 11 });
    round.grid[at(2, 1)] = TILE.KICK;
    round.grid[at(3, 1)] = TILE.SHOVE;
    expect(you).toMatchObject({ kick: false, shove: false });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step(40);
    expect(you).toMatchObject({ kick: true, shove: true });
    expect(round.grid[at(2, 1)]).toBe(TILE.FLOOR);
    expect(round.grid[at(3, 1)]).toBe(TILE.FLOOR);
  });

  test('a kicked Bomb slides until a wall stops it, its fuse still burning', () => {
    const { round, you, intents, step } = arena({ x: 2, y: 1, kick: true }, { x: 1, y: 11 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(5);
    expect(round.bombs[0]?.slide?.direction).toBe(DIRECTION.RIGHT);
    step(60);
    expect(round.bombs[0]).toMatchObject({ x: COLS - 2, y: 1, owner: 1 });
    expect(round.bombs[0]?.slide).toBeUndefined();
    expect(round.bombs[0]?.fuse).toBeCloseTo(2 - 66 * TICK);
    expect(you).toMatchObject({ x: 2, y: 1 });
  });

  test('without Kick, walking into a Bomb leaves it where it is', () => {
    const { round, you, intents, step } = arena({ x: 2, y: 1 }, { x: 1, y: 11 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step(30);
    expect(round.bombs[0]).toMatchObject({ x: 3, y: 1 });
    expect(you).toMatchObject({ x: 2, y: 1 });
  });

  test.each([
    ['a crate', TILE.CRATE],
    ['a Power-up', TILE.SPEED_UP],
  ] as const)('a kicked Bomb stops before %s', (_, tile) => {
    const { round, intents, step, at } = arena({ x: 2, y: 1, kick: true }, { x: 1, y: 11 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 1 });
    round.grid[at(8, 1)] = tile;
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(60);
    expect(round.bombs[0]).toMatchObject({ x: 7, y: 1 });
    expect(round.grid[at(8, 1)]).toBe(tile);
  });

  test.each([
    ['another Bomb', 9, 8],
    ['a robot', 6, 5],
  ] as const)('a kicked Bomb stops before %s', (what, blockX, stopX) => {
    const { round, intents, step } = arena(
      { x: 2, y: 1, kick: true },
      { x: what === 'a robot' ? 6 : 1, y: what === 'a robot' ? 1 : 11 },
    );
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 0 });
    if (what === 'another Bomb') round.bombs.push({ x: blockX, y: 1, fuse: 2, range: 1, owner: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(60);
    expect(round.bombs[0]).toMatchObject({ x: stopX, y: 1 });
  });

  test('a sliding Bomb counts as on the tile it mostly sits on', () => {
    const { round, intents, step } = arena({ x: 2, y: 1, kick: true }, { x: 1, y: 11 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(3); // 4 ticks: 0.67 of a tile from (3, 1)
    expect(round.bombs[0]).toMatchObject({ x: 4, y: 1 });
    expect(round.bombs[0]?.slide?.progress).toBeCloseTo(4 / 6 - 1);
  });

  test('a robot heading into the tile a Bomb slides towards stops it, and never stands on it', () => {
    const { round, them, intents, step } = arena({ x: 2, y: 1, kick: true }, { x: 7, y: 1 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 0 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(12); // the Bomb is just past the centre of (5, 1)
    intents[1] = { direction: DIRECTION.LEFT, bombPresses: 0 }; // into (6, 1), where it is heading
    step(60);
    expect(round.bombs[0]).toMatchObject({ x: 5, y: 1 });
    expect(round.bombs[0]?.slide).toBeUndefined();
    expect(them).toMatchObject({ x: 6, y: 1 });
  });

  test('bots see the danger where a sliding Bomb will stop', () => {
    const { round, intents, step } = arena({ x: 2, y: 1, kick: true }, { x: 1, y: 11 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    const at = (x: number, y: number) => y * COLS + x;
    const danger = dangerousTiles(round);
    expect(danger.has(at(COLS - 2, 1))).toBe(true); // where it stops, against the wall
    expect(danger.has(at(COLS - 2, 2))).toBe(true); // and its blast from there
  });

  test('a kicked Bomb that slides into a Flame goes off there', () => {
    const { round, intents, step, at } = arena({ x: 2, y: 1, kick: true }, { x: 1, y: 11 });
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 1, owner: 1 });
    round.flames.set(at(6, 1), 5);
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(30);
    expect(round.bombs).toEqual([]);
    expect(round.flames.has(at(7, 1))).toBe(true); // range 1, from (6, 1)
  });

  test('you can walk off the Bomb you just dropped without kicking it', () => {
    const { round, intents, step } = arena({ x: 2, y: 1, kick: true }, { x: 1, y: 11 });
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 1 };
    step();
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 1 };
    step(30);
    expect(round.bombs[0]).toMatchObject({ x: 2, y: 1 });
    expect(round.bombs[0]?.slide).toBeUndefined();
  });

  test('a Shove knocks the other robot back one tile, and it cannot steer meanwhile', () => {
    const { you, them, intents, step } = arena({ x: 2, y: 1, shove: true }, { x: 3, y: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    intents[1] = { direction: DIRECTION.LEFT, bombPresses: 0 };
    step();
    intents[0] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(3);
    expect(them.x).toBeGreaterThan(3); // still sliding right, though pressing left
    intents[1] = { direction: DIRECTION.NONE, bombPresses: 0 };
    step(10);
    expect(them).toMatchObject({ x: 4, y: 1, shoved: false });
    expect(you).toMatchObject({ x: 2, y: 1 });
  });

  test('a Shove that has nowhere to send the robot blocks you instead', () => {
    const { round, you, them, intents, step, at } = arena({ x: 2, y: 1, shove: true }, { x: 3, y: 1 });
    round.grid[at(4, 1)] = TILE.CRATE;
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step(30);
    expect(them).toMatchObject({ x: 3, y: 1 });
    expect(you).toMatchObject({ x: 2, y: 1 });
  });

  test('without Shove, robots walk through each other', () => {
    const { you, them, intents, step } = arena({ x: 2, y: 1 }, { x: 3, y: 1 });
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step(30);
    expect(them).toMatchObject({ x: 3, y: 1 });
    expect(you.x).toBeGreaterThan(3);
  });

  test('an Idle robot can be shoved, into a Flame', () => {
    const { round, them, intents, step, at } = arena({ x: 2, y: 1, shove: true }, { x: 3, y: 1 });
    round.players.push({ ...them, index: 2, kind: 'bot', name: 'Bot' }); // keeps the round going
    round.players[2] = Object.assign(round.players[2] as Round['players'][number], {
      x: 1,
      y: 11,
      targetX: 1,
      targetY: 11,
    });
    intents.length = 1; // seat 1 disconnects: its robot stands idle
    step();
    expect(them.idle).toBe(true);
    round.flames.set(at(4, 1), 5);
    intents[0] = { direction: DIRECTION.RIGHT, bombPresses: 0 };
    step(10);
    expect(them).toMatchObject({ alive: false, targetX: 4 }); // caught once mostly on the Flame
  });
});

describe('Power-ups scatter on an Elimination', () => {
  type Robot = Round['players'][number];
  const still: Intent = { direction: DIRECTION.NONE, bombPresses: 0 };

  /** `seats` local players on an empty board (no crates), past the countdown, standing still. */
  function arena(seats = 3, seed = 7) {
    const round = createRound(
      Array.from({ length: seats }, (_, i) => ({ name: `P${i}`, kind: 'local' as const, id: i })),
      { endWhenNoHumans: false, rng: seededRng(seed) },
    );
    round.countdown = 0;
    round.grid = round.grid.map(tile => (tile === TILE.WALL ? tile : TILE.FLOOR));
    const robots = round.players as Robot[];
    const step = () => simulateStep(round, TICK, () => still);
    const at = (x: number, y: number) => tileIndex(round.board, x, y);
    const powerUps = () => round.grid.filter(isPowerUp);
    /** Leave only these tiles as floor; every other open tile becomes a crate. */
    const floorOnly = (...tiles: number[]) => {
      round.grid = round.grid.map((tile, i) => (tile === TILE.WALL || tiles.includes(i) ? tile : TILE.CRATE));
    };
    const place = (robot: Robot, x: number, y: number) =>
      Object.assign(robot, { x, y, targetX: x, targetY: y });
    /** Catch a robot in a Flame where it stands. */
    const burn = (robot: Robot) => {
      round.grid[at(robot.x, robot.y)] = TILE.FLOOR;
      round.flames.set(at(robot.x, robot.y), 0.5);
    };
    return { round, robots, step, at, powerUps, floorOnly, place, burn };
  }
  /** 2 Bomb, 1 range, 3 Speed, Kick and Shove: 8 Power-ups gained. */
  const loaded = (robot: Robot) =>
    Object.assign(robot, {
      maxBombs: RULES.startBombs + 2,
      bombRange: RULES.startRange + 1,
      speed: RULES.startSpeed + 3 * RULES.speedStep,
      kick: true,
      shove: true,
    });
  const count = (tiles: Tile[], tile: Tile) => tiles.filter(t => t === tile).length;

  test('every Power-up the robot gained lands on the board', () => {
    const { round, robots, step, powerUps, burn } = arena();
    burn(loaded(robots[0] as Robot));
    step();
    expect(round.over).toBe(false);
    const tiles = powerUps();
    expect(tiles).toHaveLength(8);
    expect(count(tiles, TILE.BOMB_UP)).toBe(2);
    expect(count(tiles, TILE.RANGE_UP)).toBe(1);
    expect(count(tiles, TILE.SPEED_UP)).toBe(3);
    expect(count(tiles, TILE.KICK)).toBe(1);
    expect(count(tiles, TILE.SHOVE)).toBe(1);
  });

  test('a robot with the starting Bombs, range and speed drops nothing', () => {
    const { robots, step, powerUps, burn } = arena();
    burn(robots[0] as Robot);
    step();
    expect(powerUps()).toEqual([]);
  });

  test('they land only on free floor: no Flame, Bomb, robot or other Power-up', () => {
    const { round, robots, step, at, floorOnly, place, burn } = arena();
    const [victim, a, b] = robots as [Robot, Robot, Robot];
    // Ten floor tiles, five of them taken: a robot, a Bomb, a Power-up, a Flame, another robot.
    floorOnly(
      at(5, 5),
      at(6, 5),
      at(7, 5),
      at(5, 7),
      at(6, 7),
      at(7, 7),
      at(5, 9),
      at(6, 9),
      at(7, 9),
      at(9, 9),
    );
    burn(place(loaded(victim), 3, 3));
    place(a, 6, 5);
    place(b, 9, 9);
    round.bombs.push({ x: 7, y: 5, fuse: 2, range: 1, owner: 1 });
    round.grid[at(5, 9)] = TILE.RANGE_UP;
    round.flames.set(at(6, 9), 0.5);
    step();
    expect(round.over).toBe(false);
    const landed = round.grid.flatMap((tile, i) => (isPowerUp(tile) && i !== at(5, 9) ? [i] : []));
    expect(landed).toEqual([at(5, 5), at(5, 7), at(6, 7), at(7, 7), at(7, 9)]);
  });

  test('without room for them all, the extras are lost', () => {
    const { robots, step, at, powerUps, floorOnly, burn } = arena();
    floorOnly(at(5, 5), at(6, 5), at(7, 5));
    burn(loaded(robots[0] as Robot));
    step();
    expect(powerUps()).toHaveLength(3);
  });

  test('robots eliminated on the same tick drop in Seat order, onto tiles still free', () => {
    const { round, robots, step, at, floorOnly, place, burn } = arena(4);
    const [first, second, a, b] = robots as [Robot, Robot, Robot, Robot];
    floorOnly(at(7, 7)); // room for one Power-up only
    burn(place(Object.assign(second, { shove: true }), 3, 3));
    burn(place(Object.assign(first, { kick: true }), 5, 5));
    place(a, 11, 11);
    place(b, 11, 9);
    step();
    expect(round.over).toBe(false);
    expect(round.grid[at(7, 7)]).toBe(TILE.KICK);
    expect(round.grid.filter(isPowerUp)).toEqual([TILE.KICK]);
  });

  test('a Sudden death wall scatters them too, even onto a tile about to be walled', () => {
    const { round, robots, step, floorOnly, place } = arena();
    const [victim, a, b] = robots as [Robot, Robot, Robot];
    const [wallNow, wallNext] = round.suddenDeathTiles as [number, number];
    const xy = (index: number) => [tileX(round.board, index), tileY(round.board, index)] as const;
    floorOnly(wallNow, wallNext);
    place(Object.assign(victim, { kick: true }), ...xy(wallNow));
    place(a, 7, 7);
    place(b, 9, 7);
    round.time = RULES.suddenDeathStart; // the next tick walls `wallNow` in
    step();
    expect(victim.alive).toBe(false);
    expect(round.grid[wallNow]).toBe(TILE.WALL);
    expect(round.grid[wallNext]).toBe(TILE.KICK);
  });

  test('nothing scatters when the Elimination ends the Round', () => {
    const { round, robots, step, powerUps, burn } = arena(2);
    burn(loaded(robots[0] as Robot));
    step();
    expect(round.over).toBe(true);
    expect(powerUps()).toEqual([]);
  });

  test('an Idle robot keeps its Power-ups until it is blown up', () => {
    const { round, robots, powerUps, burn } = arena();
    const leaver = loaded(robots[0] as Robot);
    const step = () => simulateStep(round, TICK, player => (player === leaver ? null : still));
    step();
    expect(leaver.idle).toBe(true);
    expect(powerUps()).toEqual([]);
    burn(leaver);
    step();
    expect(powerUps()).toHaveLength(8);
  });

  test('where they land comes from the seed', () => {
    const scatter = (seed: number) => {
      const { round, robots, step, burn } = arena(4, seed);
      for (const robot of robots.slice(0, 2)) burn(loaded(robot));
      step();
      expect(round.over).toBe(false);
      expect(round.grid.filter(isPowerUp)).toHaveLength(16);
      return [...round.grid];
    };
    expect(scatter(7)).toEqual(scatter(7));
    expect(scatter(7)).not.toEqual(scatter(8));
  });
});
