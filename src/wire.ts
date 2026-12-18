/*
 * Compact pieces of the snapshot (see encodeSnapshot), shared by the encoder
 * (sim) and the decoder (ui/render.ts). The snapshot must stay under ~1 KiB
 * with eight players on a Large board, so it leaves out what a Guest can work
 * out alone: fixed walls never change, so the grid only lists the other tiles.
 * No DOM.
 */

import {
  type BoardSize,
  DIRECTION_VECTORS,
  isFixedWall,
  type MovingDirection,
  RULES,
  tileIndex,
  tileX,
  tileY,
} from './config';

const openTilesCache = new Map<string, readonly number[]>();

/** Indexes of the tiles that aren't fixed walls, in order: the only ones the snapshot sends. */
export function openTiles(board: BoardSize): readonly number[] {
  const key = `${board.cols}x${board.rows}`;
  let tiles = openTilesCache.get(key);
  if (!tiles) {
    const list: number[] = [];
    for (let y = 0; y < board.rows; y++) {
      for (let x = 0; x < board.cols; x++) if (!isFixedWall(board, x, y)) list.push(tileIndex(board, x, y));
    }
    tiles = list;
    openTilesCache.set(key, tiles);
  }
  return tiles;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Which open tiles are in `set`, as a bitmap, six tiles per character. */
export function packTileSet(board: BoardSize, set: { has(index: number): boolean }): string {
  const tiles = openTiles(board);
  let packed = '';
  for (let start = 0; start < tiles.length; start += 6) {
    let bits = 0;
    for (let bit = 0; bit < 6; bit++) {
      const tile = tiles[start + bit];
      if (tile !== undefined && set.has(tile)) bits |= 1 << bit;
    }
    packed += BASE64[bits];
  }
  return packed;
}

/** The reverse of packTileSet, for data from the network: throws if it doesn't fit the board. */
export function unpackTileSet(board: BoardSize, packed: string): number[] {
  const tiles = openTiles(board);
  if (packed.length !== Math.ceil(tiles.length / 6)) throw new TypeError('tile set does not fit the board');
  const result: number[] = [];
  for (let char = 0; char < packed.length; char++) {
    const bits = BASE64.indexOf(packed.charAt(char));
    if (bits < 0) throw new TypeError('bad tile set');
    for (let bit = 0; bit < 6; bit++) {
      const tile = tiles[char * 6 + bit];
      if (bits & (1 << bit) && tile !== undefined) result.push(tile);
    }
  }
  return result;
}

/** Fuse steps (tenths of a second) a bomb can show: up to RULES.bombFuseSeconds, so the two stay in step. */
const FUSE_STEPS = Math.round(RULES.bombFuseSeconds * 10) + 1;
/** Slide progress is sent in eighths of a tile. */
const SLIDE_STEPS = 8;
/** Slide states a bomb can show: standing still (0), or one of four directions times SLIDE_STEPS. */
const SLIDE_STATES = 1 + 4 * SLIDE_STEPS;
/** Characters per packed bomb: three base64 digits hold 18 bits. */
const BOMB_CHARS = 3;

/**
 * A Bomb as a Guest sees it. slide: only while kicked, the step (dx, dy) it slides along and how
 * far it is from the centre of its tile (x, y) along it, from -0.5 to 0.5.
 */
export interface BombView {
  x: number;
  y: number;
  fuse: number;
  slide?: { dx: number; dy: number; progress: number };
}

/**
 * Bombs as three characters each: tile index, fuse in tenths of a second and slide state
 * (0 standing still, else 1 + (direction - 1) * 8 + eighths of a tile past -0.5 from its centre).
 * The largest, on a Large board, still fits the 18 bits (a unit test checks).
 */
export function packBombs(
  board: BoardSize,
  bombs: readonly {
    x: number;
    y: number;
    fuse: number;
    slide?: { direction: MovingDirection; progress: number };
  }[],
): string {
  return bombs
    .map(({ x, y, fuse, slide }) => {
      const tenths = Math.max(0, Math.min(FUSE_STEPS - 1, Math.round(fuse * 10)));
      const steps = slide
        ? Math.max(0, Math.min(SLIDE_STEPS - 1, Math.floor((slide.progress + 0.5) * SLIDE_STEPS)))
        : 0;
      const slideState = slide ? 1 + (slide.direction - 1) * SLIDE_STEPS + steps : 0;
      let value = (tileIndex(board, x, y) * FUSE_STEPS + tenths) * SLIDE_STATES + slideState;
      let chars = '';
      for (let i = 0; i < BOMB_CHARS; i++, value >>= 6) chars = BASE64.charAt(value & 63) + chars;
      return chars;
    })
    .join('');
}

/** The reverse of packBombs, for data from the network: throws on anything that isn't a bomb on the board. */
export function unpackBombs(board: BoardSize, packed: string): BombView[] {
  if (packed.length % BOMB_CHARS !== 0) throw new TypeError('bad bombs');
  const bombs: BombView[] = [];
  for (let start = 0; start < packed.length; start += BOMB_CHARS) {
    let value = 0;
    for (const char of packed.slice(start, start + BOMB_CHARS)) {
      const digit = BASE64.indexOf(char);
      if (digit < 0) throw new TypeError('bad bombs');
      value = value * 64 + digit;
    }
    const slideState = value % SLIDE_STATES;
    const fuseAndTile = Math.floor(value / SLIDE_STATES);
    const index = Math.floor(fuseAndTile / FUSE_STEPS);
    if (index >= board.cols * board.rows) throw new TypeError('bomb off the board');
    const bomb: BombView = {
      x: tileX(board, index),
      y: tileY(board, index),
      fuse: (fuseAndTile % FUSE_STEPS) / 10,
    };
    if (slideState > 0) {
      const direction = (Math.floor((slideState - 1) / SLIDE_STEPS) + 1) as MovingDirection;
      const [dx, dy] = DIRECTION_VECTORS[direction];
      bomb.slide = { dx, dy, progress: ((slideState - 1) % SLIDE_STEPS) / SLIDE_STEPS - 0.5 };
    }
    bombs.push(bomb);
  }
  return bombs;
}

/** Elimination mark ages are sent in hundredths of a second, held at the most one character holds. */
const MARK_MAX_HUNDREDTHS = 63;

/**
 * Elimination marks as two characters each: seat, and hundredths of a second since the
 * Elimination (held at 0.63 s, past RULES.eliminationMarkSeconds: older marks only matter
 * while the round is over, and then they don't fade).
 */
export function packMarks(marks: readonly { seat: number; seconds: number }[]): string {
  return marks
    .map(({ seat, seconds }) => {
      const hundredths = Math.max(0, Math.min(MARK_MAX_HUNDREDTHS, Math.round(seconds * 100)));
      return BASE64.charAt(seat & 63) + BASE64.charAt(hundredths);
    })
    .join('');
}

/** The reverse of packMarks, for data from the network: throws on anything that isn't marks. */
export function unpackMarks(packed: string): { seat: number; seconds: number }[] {
  if (packed.length % 2 !== 0) throw new TypeError('bad marks');
  const marks: { seat: number; seconds: number }[] = [];
  for (let start = 0; start < packed.length; start += 2) {
    const seat = BASE64.indexOf(packed.charAt(start));
    const hundredths = BASE64.indexOf(packed.charAt(start + 1));
    if (seat < 0 || hundredths < 0 || hundredths > MARK_MAX_HUNDREDTHS) throw new TypeError('bad marks');
    marks.push({ seat, seconds: hundredths / 100 });
  }
  return marks;
}
