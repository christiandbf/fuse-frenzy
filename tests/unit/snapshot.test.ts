import { describe, expect, test } from 'vitest';
import {
  botsToSeat,
  DEFAULT_OPTIONS,
  decodeOptions,
  describeOptions,
  encodeOptions,
  type GameOptions,
  MAX_PLAYERS,
  RULES,
  sanitizeOptions,
} from '../../src/config';
import { createRound, encodeSnapshot } from '../../src/sim/simulation';
import type { Seat } from '../../src/types';
import { decodeSnapshot } from '../../src/ui/render';

const LARGE: GameOptions = { ...DEFAULT_OPTIONS, board: 'large', bots: 3, dropRate: 'few' };

describe('bots to seat', () => {
  test('fill tops the round up to four', () => {
    expect(botsToSeat('fill', 1, 4)).toBe(3);
    expect(botsToSeat('fill', 3, 8)).toBe(1);
    expect(botsToSeat('fill', 6, 8)).toBe(0);
  });

  test('a fixed count gives way to humans', () => {
    expect(botsToSeat(7, 1, 8)).toBe(7);
    expect(botsToSeat(7, 4, 8)).toBe(4);
    expect(botsToSeat(3, 8, 8)).toBe(0);
    expect(botsToSeat(0, 2, 8)).toBe(0);
  });
});

describe('options', () => {
  test('survive the trip through the snapshot', () => {
    const options: GameOptions = {
      board: 'large',
      bots: 5,
      powerUps: { bomb: true, range: false, speed: true, kick: false, shove: true },
      dropRate: 'many',
    };
    expect(decodeOptions(encodeOptions(options))).toEqual(options);
    expect(decodeOptions(encodeOptions(DEFAULT_OPTIONS))).toEqual(DEFAULT_OPTIONS);
  });

  test('from the network are rejected when out of range', () => {
    for (const bad of [
      null,
      [0, 0, 0],
      [0, -1, 32, 2],
      [0, -1, -1, 2],
      [9, -1, 7, 2],
      [0, 8, 7, 2],
      [0, -1, 7, 9],
      [0, 1.5, 7, 2],
      'x',
    ]) {
      expect(() => decodeOptions(bad), JSON.stringify(bad)).toThrow();
    }
  });

  test('from storage fall back to defaults field by field', () => {
    expect(sanitizeOptions(null)).toEqual(DEFAULT_OPTIONS);
    expect(sanitizeOptions({ board: 'huge', bots: 99, dropRate: 'few', powerUps: { speed: false } })).toEqual(
      {
        ...DEFAULT_OPTIONS,
        dropRate: 'few',
        powerUps: { ...DEFAULT_OPTIONS.powerUps, speed: false },
      },
    );
  });

  test('read as one line', () => {
    expect(describeOptions(DEFAULT_OPTIONS)).toBe('Normal board · bots fill to 4 · power-ups: Normal');
    expect(
      describeOptions({ ...LARGE, powerUps: { ...DEFAULT_OPTIONS.powerUps, speed: false, shove: false } }),
    ).toBe('Large board · 3 bots · power-ups: Few (no Speed, Shove)');
    const allOff = { bomb: false, range: false, speed: false, kick: false, shove: false };
    expect(describeOptions({ ...LARGE, powerUps: allOff })).toBe('Large board · 3 bots · power-ups: Off');
  });
});

describe('snapshot', () => {
  /** The widest name allowed in UTF-8: ten characters of three bytes each. */
  const WIDE_NAME = '爆弾爆弾爆弾爆弾爆弾';
  const guests = (count: number): Seat[] =>
    Array.from({ length: count }, (_, i) => ({
      name: WIDE_NAME,
      kind: 'net',
      id: `${i}`.padStart(8, 'x'),
    }));

  test('decodes to the round it was made from', () => {
    const round = createRound(guests(8), { endWhenNoHumans: false, options: LARGE, rng: () => 0.5 });
    round.bombs.push({ x: 3, y: 1, fuse: 1.26, range: 2, owner: 0 });
    round.flames.set(round.board.cols + 5, 0.4).set(round.board.cols * 3 + 1, 0.2);
    const view = decodeSnapshot(encodeSnapshot(round, [1, 2, 3, 4, 5, 6, 7, 8]));
    expect(view?.board).toEqual(round.board);
    expect(view?.options).toEqual(LARGE);
    expect(view?.grid).toBe(round.grid.join(''));
    expect(view?.bombs).toEqual([{ x: 3, y: 1, fuse: 1.3 }]);
    expect(view?.flames.sort((a, b) => a - b)).toEqual([...round.flames.keys()].sort((a, b) => a - b));
    expect(view?.wins).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  test('stays under 1 KiB at worst: eight players on a Large board, every bomb out', () => {
    const round = createRound(guests(MAX_PLAYERS), {
      endWhenNoHumans: false,
      options: LARGE,
      rng: () => 0.9,
    });
    for (const player of round.players) {
      player.x += 0.33;
      player.y += 0.67;
      player.facing = 4;
    }
    // Every player holds the most bombs (5) and has them all out; flames cover a third of the open tiles.
    const open = round.grid.flatMap((tile, index) => (tile !== '#' ? [index] : []));
    for (let i = 0; i < MAX_PLAYERS * 5; i++) {
      const index = open[i * 3] as number;
      round.bombs.push({
        x: index % round.board.cols,
        y: Math.floor(index / round.board.cols),
        fuse: 1.23,
        range: 7,
        owner: 0,
      });
    }
    for (const index of open.filter((_, i) => i % 3 === 1)) round.flames.set(index, 0.3);
    round.message = `${WIDE_NAME} wins the round!`;
    round.winner = 0;
    const bytes = () => {
      const message = JSON.stringify({
        q: 1_000_000,
        s: encodeSnapshot(round, Array(MAX_PLAYERS).fill(999)),
      });
      return new TextEncoder().encode(message).length; // the data channel sends UTF-8
    };
    // Holding still on the final Elimination: everyone else was caught by the last blast, all marked.
    round.over = true;
    round.time = 123.45;
    for (const player of round.players.slice(1))
      Object.assign(player, { alive: false, eliminatedAt: 123.45 });
    round.overSeconds = 0.99;
    expect(encodeSnapshot(round, []).e).toHaveLength((MAX_PLAYERS - 1) * 2); // two characters a mark
    expect(bytes()).toBeLessThan(1024);
    // Then the Celebration, once the marks are gone.
    round.celebration = { name: 'robotDance', seconds: 1234.56, lastDirection: null };
    expect(bytes()).toBeLessThan(1024);
  });

  test('carries the slide of a kicked Bomb, even its largest value on a Large board', () => {
    const round = createRound(guests(2), { endWhenNoHumans: false, options: LARGE, rng: () => 0.5 });
    const { cols, rows } = round.board;
    round.bombs.push({ x: 3, y: 1, fuse: 2, range: 2, owner: 0 });
    round.bombs.push({ x: 5, y: 1, fuse: 2, range: 2, owner: 1, slide: { direction: 1, progress: -0.5 } });
    round.bombs.push({
      x: cols - 1,
      y: rows - 1,
      fuse: RULES.bombFuseSeconds,
      range: 2,
      owner: 1,
      slide: { direction: 4, progress: 0.49 },
    });
    expect(decodeSnapshot(encodeSnapshot(round, [0, 0]))?.bombs).toEqual([
      { x: 3, y: 1, fuse: 2 },
      { x: 5, y: 1, fuse: 2, slide: { dx: 0, dy: -1, progress: -0.5 } },
      { x: cols - 1, y: rows - 1, fuse: RULES.bombFuseSeconds, slide: { dx: 1, dy: 0, progress: 0.375 } },
    ]);
  });

  test('carries the Elimination marks, and ignores marks that make no sense', () => {
    const round = createRound(guests(3), { endWhenNoHumans: false, rng: () => 0.5 });
    round.time = 10;
    Object.assign(round.players[1] as (typeof round.players)[number], { alive: false, eliminatedAt: 9.8 });
    Object.assign(round.players[2] as (typeof round.players)[number], { alive: false, eliminatedAt: 2 });
    const wire = encodeSnapshot(round, [0, 0, 0]);
    expect(decodeSnapshot(wire)?.eliminations).toEqual([{ seat: 1, seconds: 0.2 }]);
    const marks = (e: unknown) => decodeSnapshot({ ...wire, e: e as string })?.eliminations;
    expect(marks(undefined)).toEqual([]);
    expect(marks('AK')).toEqual([]); // seat 0 is alive
    expect(marks('HK')).toEqual([]); // no such seat
    expect(marks('CKBe')).toEqual([
      { seat: 2, seconds: 0.1 },
      { seat: 1, seconds: 0.3 },
    ]);
    for (const bad of ['B', 'B!']) expect(() => marks(bad), bad).toThrow();
  });

  test('carries the celebration only once there is a winner', () => {
    const round = createRound(guests(4), { endWhenNoHumans: false, rng: () => 0.5 });
    expect(encodeSnapshot(round, [0, 0, 0, 0]).ce).toBeUndefined();
    expect(decodeSnapshot(encodeSnapshot(round, [0, 0, 0, 0]))?.celebration).toBeNull();

    round.winner = 2;
    round.celebration = { name: null, seconds: 0.456, lastDirection: null };
    expect(decodeSnapshot(encodeSnapshot(round, [0, 0, 0, 0]))?.celebration).toEqual({
      seat: 2,
      name: null,
      seconds: 0.46,
    });
    round.celebration = { name: 'calmDown', seconds: 1, lastDirection: null };
    expect(decodeSnapshot(encodeSnapshot(round, [0, 0, 0, 0]))?.celebration).toEqual({
      seat: 2,
      name: 'calmDown',
      seconds: 1,
    });
  });

  test('a celebration that makes no sense is ignored', () => {
    const round = createRound(guests(2), { endWhenNoHumans: false, rng: () => 0.5 });
    const wire = encodeSnapshot(round, [0, 0]);
    const celebration = (ce: unknown) =>
      decodeSnapshot({ ...wire, ce: ce as [number, number, number] })?.celebration;
    expect(celebration([1, 1, 0])).toMatchObject({ seat: 1, name: 'shush' });
    expect(celebration([5, 1, 0])).toBeNull(); // no such seat
    expect(celebration([1, 9, 0])).toBeNull(); // no such celebration
    expect(celebration([1, 1, -1])).toBeNull();
    expect(celebration([1, 1, 'x'])).toBeNull();
    expect(celebration('junk')).toBeNull();
    round.players[1] = { ...(round.players[1] as (typeof round.players)[number]), alive: false };
    expect(decodeSnapshot({ ...encodeSnapshot(round, [0, 0]), ce: [1, 1, 0] })?.celebration).toBeNull();
  });

  test('a grid that does not fit the board is bad data', () => {
    const round = createRound(guests(2), { endWhenNoHumans: false, rng: () => 0.5 });
    const wire = encodeSnapshot(round, [0, 0]);
    expect(() => decodeSnapshot({ ...wire, op: encodeOptions(LARGE) })).toThrow();
    expect(() => decodeSnapshot({ ...wire, f: `${wire.f}A` })).toThrow();
    expect(() => decodeSnapshot({ ...wire, b: '___' })).toThrow();
    expect(() => decodeSnapshot({ ...wire, b: 'AB' })).toThrow();
  });
});
