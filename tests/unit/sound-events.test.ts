import { describe, expect, test } from 'vitest';
import { BOARD_SIZES, DEFAULT_OPTIONS, TILE } from '../../src/config';
import type { SnapshotView } from '../../src/types';
import { soundEvents } from '../../src/ui/sound-events';

const { cols: COLS, rows: ROWS } = BOARD_SIZES.normal;
const at = (x: number, y: number) => y * COLS + x;

function view(changes: Partial<SnapshotView> = {}): SnapshotView {
  return {
    board: BOARD_SIZES.normal,
    options: DEFAULT_OPTIONS,
    grid: TILE.FLOOR.repeat(COLS * ROWS),
    players: [
      { x: 1, y: 1, alive: true, facing: 0, name: 'You', peerId: '' },
      { x: 5, y: 5, alive: true, facing: 0, name: 'Bot', peerId: '' },
    ],
    bombs: [],
    flames: [],
    countdown: 0,
    message: '',
    over: false,
    wins: [0, 0],
    suddenDeath: false,
    celebration: null,
    eliminations: [],
    ...changes,
  };
}

const withGrid = (tiles: Record<number, string>) => {
  const grid = [...TILE.FLOOR.repeat(COLS * ROWS)];
  for (const [index, tile] of Object.entries(tiles)) grid[Number(index)] = tile;
  return grid.join('');
};

const moved = (base: SnapshotView, seat: number, x: number, y: number): SnapshotView => ({
  ...base,
  players: base.players.map((player, i) => (i === seat ? { ...player, x, y } : player)),
});

describe('soundEvents', () => {
  test('nothing changes, nothing plays', () => {
    expect(soundEvents(view(), view(), [0])).toEqual([]);
    expect(soundEvents(view(), null, [0])).toEqual([]);
  });

  test('beeps each countdown number, then the start', () => {
    const three = view({ countdown: 2 });
    expect(soundEvents(null, three, [0])).toEqual([{ kind: 'countdown', secondsLeft: 2 }]);
    expect(soundEvents(three, view({ countdown: 1 }), [0])).toEqual([{ kind: 'countdown', secondsLeft: 1 }]);
    expect(soundEvents(view({ countdown: 1 }), view(), [0])).toEqual([{ kind: 'countdown', secondsLeft: 0 }]);
  });

  test('a guest joining mid-round hears nothing for the first frame', () => {
    expect(soundEvents(null, view(), [0])).toEqual([]);
  });

  test('steps only for players on this device, once per tile', () => {
    const start = view();
    expect(soundEvents(start, moved(start, 0, 1.4, 1), [0])).toEqual([]);
    expect(soundEvents(moved(start, 0, 1.4, 1), moved(start, 0, 1.6, 1), [0])).toEqual([{ kind: 'step' }]);
    expect(soundEvents(start, moved(start, 1, 6, 5), [0])).toEqual([]);
  });

  test('a new round is not a step, and nothing else carries over', () => {
    const over = view({ over: true, bombs: [{ x: 3, y: 3, fuse: 1 }], players: view().players.slice() });
    const fresh = moved(view({ countdown: 2, flames: [at(3, 3)] }), 0, 2, 1);
    expect(soundEvents(over, fresh, [0])).toEqual([{ kind: 'countdown', secondsLeft: 2 }]);
  });

  test('bombs dropped, louder when our own', () => {
    const start = view();
    expect(soundEvents(start, view({ bombs: [{ x: 1, y: 1, fuse: 2.3 }] }), [0])).toEqual([
      { kind: 'bomb', own: true },
    ]);
    expect(soundEvents(start, view({ bombs: [{ x: 5, y: 5, fuse: 2.3 }] }), [0])).toEqual([
      { kind: 'bomb', own: false },
    ]);
  });

  test('a bomb belongs to the nearest player, even with another one on the same tile', () => {
    // A bot steps onto our tile just as we drop a bomb there.
    const before = moved(view(), 1, 1.6, 1);
    const after = moved(view({ bombs: [{ x: 1, y: 1, fuse: 2.3 }] }), 1, 1.4, 1);
    expect(soundEvents(before, after, [0])).toEqual([{ kind: 'bomb', own: true }]);
    // The bot drops one beside us while we stand a step away.
    const ours = moved(view(), 0, 1.6, 1);
    const theirs = moved(moved(view({ bombs: [{ x: 2, y: 1, fuse: 2.3 }] }), 0, 1.6, 1), 1, 2, 1);
    expect(soundEvents(ours, theirs, [0])).toEqual([{ kind: 'bomb', own: false }]);
  });

  test('a tie goes to the other player, so a doubtful bomb plays quietly', () => {
    // We stood still on the tile; a bot is on it now and drops a bomb there.
    const before = moved(view(), 1, 2, 1);
    const after = moved(view({ bombs: [{ x: 1, y: 1, fuse: 2.3 }] }), 1, 1, 1);
    expect(soundEvents(before, after, [0])).toEqual([{ kind: 'bomb', own: false }]);
  });

  test('our own bomb is still ours once we have walked off its tile (a late guest snapshot)', () => {
    const dropping = moved(view(), 0, 1.4, 1);
    const walkedOn = moved(view({ bombs: [{ x: 1, y: 1, fuse: 2.2 }] }), 0, 1.9, 1);
    expect(soundEvents(dropping, walkedOn, [0])).toEqual([{ kind: 'step' }, { kind: 'bomb', own: true }]);
  });

  test('a chain reaction is one explosion that counts its bombs', () => {
    const armed = view({
      bombs: [
        { x: 3, y: 3, fuse: 0.01 },
        { x: 5, y: 3, fuse: 1 },
        { x: 9, y: 9, fuse: 2 },
      ],
    });
    const blown = view({ bombs: [{ x: 9, y: 9, fuse: 2 }], flames: [at(3, 3), at(4, 3), at(5, 3)] });
    expect(soundEvents(armed, blown, [0])).toEqual([{ kind: 'explosion', count: 2 }]);
  });

  test('a kicked Bomb sliding onto the next tile is not a new Bomb', () => {
    const slide = { dx: 1, dy: 0, progress: 0.4 };
    const sliding = view({ bombs: [{ x: 3, y: 3, fuse: 2, slide }] });
    const onward = view({ bombs: [{ x: 4, y: 3, fuse: 1.9, slide: { ...slide, progress: -0.4 } }] });
    const stopped = view({ bombs: [{ x: 4, y: 3, fuse: 1.9 }] });
    expect(soundEvents(sliding, onward, [0])).toEqual([]);
    expect(soundEvents(sliding, stopped, [0])).toEqual([]);
  });

  test('a kicked Bomb that slides into a Flame is heard going off', () => {
    const sliding = view({ bombs: [{ x: 3, y: 3, fuse: 2, slide: { dx: 0, dy: 1, progress: 0.4 } }] });
    const blown = view({ flames: [at(3, 4), at(3, 5)] });
    expect(soundEvents(sliding, blown, [0])).toEqual([{ kind: 'explosion', count: 1 }]);
  });

  test('collecting a power-up, but not one that burns', () => {
    const before = view({
      grid: withGrid({ [at(1, 1)]: TILE.RANGE_UP, [at(5, 5)]: TILE.SPEED_UP, [at(8, 8)]: TILE.BOMB_UP }),
    });
    const after = view({ flames: [at(8, 8)] });
    expect(soundEvents(before, after, [0])).toEqual([
      { kind: 'collect', powerUp: TILE.RANGE_UP, own: true },
      { kind: 'collect', powerUp: TILE.SPEED_UP, own: false },
    ]);
  });

  test('eliminated players neither step nor collect, but their Elimination is heard', () => {
    const before = view({ grid: withGrid({ [at(2, 1)]: TILE.BOMB_UP }) });
    const dead = moved(before, 0, 2, 1);
    const after = {
      ...dead,
      grid: withGrid({}),
      players: dead.players.map((p, i) => (i === 0 ? { ...p, alive: false } : p)),
    };
    expect(soundEvents(before, after, [0])).toEqual([{ kind: 'elimination', own: true }]);
    expect(soundEvents(after, after, [0])).toEqual([]);
    expect(soundEvents(before, after, [1])).toEqual([{ kind: 'elimination', own: false }]);
  });

  test('a celebration sounds once, when it starts', () => {
    const picking = view({ over: true, celebration: { seat: 0, name: null, seconds: 1 } });
    const started = view({ over: true, celebration: { seat: 0, name: 'shush', seconds: 0 } });
    expect(soundEvents(picking, started, [0])).toEqual([{ kind: 'celebration', name: 'shush' }]);
    expect(
      soundEvents(started, { ...started, celebration: { seat: 0, name: 'shush', seconds: 0.1 } }, [0]),
    ).toEqual([]);
  });
});
