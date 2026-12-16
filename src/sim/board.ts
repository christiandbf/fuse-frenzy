/*
 * Board queries and the one action bots and humans share (placing a bomb).
 * Used by both the simulation and the bot AI. No DOM.
 */

import { type BoardSize, DIRECTION_VECTORS, MOVING_DIRECTIONS, RULES, TILE, tileIndex } from '../config';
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
