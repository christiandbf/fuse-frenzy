/*
 * Board queries and the actions bots and humans share (placing, kicking a bomb; shoving a robot).
 * Used by both the simulation and the bot AI. No DOM.
 */

import {
  type BoardSize,
  DIRECTION_VECTORS,
  MOVING_DIRECTIONS,
  type MovingDirection,
  RULES,
  TILE,
  tileIndex,
} from '../config';
import type { Bomb, Player, Round } from '../types';

/**
 * Sudden-death order: the board's rings, outermost first, each walked
 * clockwise from its top-left corner, every inner tile exactly once.
 */
export function suddenDeathOrder(board: BoardSize): number[] {
  const tiles: number[] = [];
  const at = (x: number, y: number) => tiles.push(tileIndex(board, x, y));
  for (let ring = 1; ; ring++) {
    const left = ring;
    const top = ring;
    const right = board.cols - 1 - ring;
    const bottom = board.rows - 1 - ring;
    if (left > right || top > bottom) break;
    for (let x = left; x <= right; x++) at(x, top);
    for (let y = top + 1; y <= bottom; y++) at(right, y);
    if (top < bottom) for (let x = right - 1; x >= left; x--) at(x, bottom);
    if (left < right) for (let y = bottom - 1; y > top; y--) at(left, y);
  }
  return tiles;
}

export const bombAt = (round: Round, x: number, y: number): Bomb | undefined =>
  round.bombs.find(bomb => bomb.x === x && bomb.y === y);

export function isWalkable(round: Round, x: number, y: number): boolean {
  const tile = round.grid[tileIndex(round.board, x, y)];
  return tile !== TILE.WALL && tile !== TILE.CRATE && !bombAt(round, x, y);
}

/** Index of the tile a player mostly stands on. */
export const tileUnder = (round: Round, player: Player): number =>
  tileIndex(round.board, Math.round(player.x), Math.round(player.y));

/** A robot still in the Round that mostly stands on (x, y), other than `except`. */
export const robotOn = (round: Round, x: number, y: number, except?: Player): Player | undefined =>
  round.players.find(
    player => player !== except && player.alive && tileUnder(round, player) === tileIndex(round.board, x, y),
  );

/**
 * Whether a sliding Bomb must stop before (x, y): anything but bare floor (a Flame is floor),
 * a Bomb, or a robot standing on it or walking into it.
 */
function stopsSlide(round: Round, x: number, y: number): boolean {
  const index = tileIndex(round.board, x, y);
  return (
    round.grid[index] !== TILE.FLOOR ||
    !!bombAt(round, x, y) ||
    round.players.some(
      player =>
        player.alive &&
        (tileUnder(round, player) === index ||
          tileIndex(round.board, player.targetX, player.targetY) === index),
    )
  );
}

/** Kick the Bomb standing still at (x, y) towards `direction`, if the tile beyond it is free. */
export function kickBomb(round: Round, x: number, y: number, direction: MovingDirection): void {
  const bomb = bombAt(round, x, y);
  const [dx, dy] = DIRECTION_VECTORS[direction];
  if (bomb && !bomb.slide && !stopsSlide(round, x + dx, y + dy)) bomb.slide = { direction, progress: 0 };
}

/**
 * Move a sliding Bomb on by dt seconds. Its tile is the one it mostly sits on: it moves to the
 * next tile halfway there. It stops at its tile's centre when the next tile is taken (snapping
 * back if it had passed the centre), and stops moving when it enters a Flame, which sets it off.
 */
export function slideBomb(round: Round, bomb: Bomb, dt: number): void {
  const slide = bomb.slide;
  if (!slide) return;
  const [dx, dy] = DIRECTION_VECTORS[slide.direction];
  slide.progress += RULES.kickSpeed * dt;
  for (;;) {
    if (slide.progress >= 0 && stopsSlide(round, bomb.x + dx, bomb.y + dy)) {
      delete bomb.slide;
      return;
    }
    if (slide.progress < 0.5) return;
    bomb.x += dx;
    bomb.y += dy;
    slide.progress -= 1;
    if (round.flames.has(tileIndex(round.board, bomb.x, bomb.y))) return;
  }
}

/** The tiles a Bomb will sit on from now, as things stand: its own, then the rest of its slide. */
export function slidePath(round: Round, bomb: Bomb): { x: number; y: number }[] {
  const path = [{ x: bomb.x, y: bomb.y }];
  if (!bomb.slide) return path;
  const [dx, dy] = DIRECTION_VECTORS[bomb.slide.direction];
  for (let { x, y } = bomb; !stopsSlide(round, x + dx, y + dy); ) {
    x += dx;
    y += dy;
    path.push({ x, y });
  }
  return path;
}

/**
 * Shove `target` one tile towards `direction`, if that tile can be walked on and it isn't
 * already being shoved: it snaps to the tile it mostly stands on, then slides.
 */
export function shoveRobot(round: Round, target: Player, direction: MovingDirection): void {
  const [dx, dy] = DIRECTION_VECTORS[direction];
  const x = Math.round(target.x);
  const y = Math.round(target.y);
  if (target.shoved || !isWalkable(round, x + dx, y + dy)) return;
  Object.assign(target, { x, y, targetX: x + dx, targetY: y + dy, shoved: true });
}

/**
 * Tiles an explosion at (x, y) would hit. Each arm stops at a wall, and
 * includes but stops at the first crate, power-up or bomb.
 */
export function blastTiles(round: Round, x: number, y: number, range: number): number[] {
  const tiles = [tileIndex(round.board, x, y)];
  for (const direction of MOVING_DIRECTIONS) {
    const [dx, dy] = DIRECTION_VECTORS[direction];
    for (let distance = 1; distance <= range; distance++) {
      const bx = x + dx * distance;
      const by = y + dy * distance;
      const index = tileIndex(round.board, bx, by);
      const tile = round.grid[index];
      if (tile === TILE.WALL) break;
      tiles.push(index);
      if (tile !== TILE.FLOOR || bombAt(round, bx, by)) break;
    }
  }
  return tiles;
}

export const bombsOwnedBy = (round: Round, player: Player): Bomb[] =>
  round.bombs.filter(bomb => bomb.owner === player.index);

export function placeBomb(round: Round, player: Player): void {
  const x = Math.round(player.x);
  const y = Math.round(player.y);
  if (!player.alive || bombAt(round, x, y) || bombsOwnedBy(round, player).length >= player.maxBombs) return;
  round.bombs.push({ x, y, fuse: RULES.bombFuseSeconds, range: player.bombRange, owner: player.index });
}
