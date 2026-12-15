/*
 * Board queries and the one action bots and humans share (placing a bomb).
 * Used by both the simulation and the bot AI. No DOM.
 */

import { COLS, DIRECTION_VECTORS, MOVING_DIRECTIONS, ROWS, RULES, TILE, tileIndex } from '../config';
import type { Bomb, Player, Round } from '../types';

/**
 * Sudden-death order: the board's rings, outermost first, each walked
 * clockwise from its top-left corner. Walls fill these tiles one by one.
 */
export const SUDDEN_DEATH_TILES: readonly number[] = (() => {
  const tiles: number[] = [];
  for (let ring = 1; ring < 7; ring++) {
    const left = ring;
    const top = ring;
    const right = COLS - 1 - ring;
    const bottom = ROWS - 1 - ring;
    for (let x = left; x <= right; x++) tiles.push(tileIndex(x, top));
    for (let y = top + 1; y <= bottom; y++) tiles.push(tileIndex(right, y));
    for (let x = right - 1; x >= left; x--) tiles.push(tileIndex(x, bottom));
    for (let y = bottom - 1; y > top; y--) tiles.push(tileIndex(left, y));
  }
  return tiles;
})();

export const bombAt = (round: Round, x: number, y: number): Bomb | undefined =>
  round.bombs.find(bomb => bomb.x === x && bomb.y === y);

export function isWalkable(round: Round, x: number, y: number): boolean {
  const tile = round.grid[tileIndex(x, y)];
  return tile !== TILE.WALL && tile !== TILE.CRATE && !bombAt(round, x, y);
}

/** Index of the tile a player mostly stands on. */
export const tileUnder = (player: Player): number => tileIndex(Math.round(player.x), Math.round(player.y));

/**
 * Tiles an explosion at (x, y) would hit. Each arm stops at a wall, and
 * includes but stops at the first crate, power-up or bomb.
 */
export function blastTiles(round: Round, x: number, y: number, range: number): number[] {
  const tiles = [tileIndex(x, y)];
  for (const direction of MOVING_DIRECTIONS) {
    const [dx, dy] = DIRECTION_VECTORS[direction];
    for (let distance = 1; distance <= range; distance++) {
      const bx = x + dx * distance;
      const by = y + dy * distance;
      const index = tileIndex(bx, by);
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
