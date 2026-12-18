/*
 * Bot AI. Each tick a bot picks one direction, in priority order:
 *   1. If it stands in danger, run to the nearest safe tile.
 *   2. If a bomb here would hit a crate or opponent, and it can then escape,
 *      place the bomb.
 *   3. Otherwise walk towards a power-up, then a good bomb spot, then an opponent.
 * Paths are found with breadth-first search over walkable tiles.
 */

import {
  DIRECTION,
  DIRECTION_VECTORS,
  type Direction,
  isPowerUp,
  MOVING_DIRECTIONS,
  type MovingDirection,
  RULES,
  TILE,
  tileIndex,
} from '../config';
import type { Player, Round } from '../types';
import { blastTiles, bombsOwnedBy, isWalkable, placeBomb, slidePath, tileUnder } from './board';

type TileTest = (x: number, y: number) => boolean;

/** Returns the Direction the bot should move this tick. May place a bomb. */
export function chooseBotMove(round: Round, bot: Player): Direction {
  // Shuffled each tick so bots don't all break ties the same way and move in lockstep.
  const searchOrder = [...MOVING_DIRECTIONS].sort(() => round.rng() - 0.5);
  const danger = dangerousTiles(round);
  const startX = bot.targetX;
  const startY = bot.targetY;

  const firstStepTowards = (isGoal: TileTest, avoidDanger: boolean) =>
    findFirstStep(round, startX, startY, isGoal, { avoid: avoidDanger ? danger : null, searchOrder });
  const isSafe: TileTest = (x, y) => !danger.has(tileIndex(round.board, x, y));

  // 1. Escape danger, even through other dangerous tiles.
  if (!isSafe(startX, startY)) {
    return firstStepTowards(isSafe, false) ?? DIRECTION.NONE;
  }

  // 2. Place a bomb when it's worth it and there is a way out of its blast.
  const isCentredOnTile = Math.abs(bot.x - startX) + Math.abs(bot.y - startY) < 0.05;
  const isWorthBombing: TileTest = (x, y) =>
    blastTiles(round, x, y, bot.bombRange).some(
      index => round.grid[index] === TILE.CRATE || isOpponentOn(round, bot, index),
    );

  if (isCentredOnTile && isWorthBombing(startX, startY) && bombsOwnedBy(round, bot).length === 0) {
    const ownBlast = new Set(blastTiles(round, startX, startY, bot.bombRange));
    const escapeStep = firstStepTowards(
      (x, y) => !ownBlast.has(tileIndex(round.board, x, y)) && isSafe(x, y),
      true,
    );
    if (escapeStep !== null) {
      placeBomb(round, bot);
      return DIRECTION.NONE;
    }
  }

  // 3. Wander with purpose, staying out of danger.
  const isNearOpponent: TileTest = (x, y) =>
    round.players.some(
      other => other !== bot && other.alive && Math.abs(other.x - x) + Math.abs(other.y - y) < 2,
    );

  return (
    firstStepTowards((x, y) => isPowerUp(round.grid[tileIndex(round.board, x, y)]), true) ??
    firstStepTowards(isWorthBombing, true) ??
    firstStepTowards(isNearOpponent, true) ??
    DIRECTION.NONE
  );
}

/**
 * Tiles that are burning, will be hit by a bomb (from anywhere a kicked one may still slide to),
 * or are about to become sudden-death walls.
 */
export function dangerousTiles(round: Round): Set<number> {
  const danger = new Set(round.flames.keys());
  for (const bomb of round.bombs) {
    for (const { x, y } of slidePath(round, bomb)) {
      for (const index of blastTiles(round, x, y, bomb.range)) danger.add(index);
    }
  }
  const lookahead = RULES.botSuddenDeathLookahead;
  if (round.time > lookahead.fromTime) {
    const tiles = Math.ceil(lookahead.seconds / round.suddenDeathInterval);
    const next = round.suddenDeathTiles.slice(round.suddenDeathStep, round.suddenDeathStep + tiles);
    for (const index of next) danger.add(index);
  }
  return danger;
}

function isOpponentOn(round: Round, bot: Player, index: number): boolean {
  return round.players.some(other => other !== bot && other.alive && tileUnder(round, other) === index);
}

/**
 * Breadth-first search from (startX, startY) to the nearest tile where
 * isGoal(x, y) is true, never stepping on burning tiles or tiles in `avoid`.
 * Returns the Direction of the first step (NONE if already at a goal),
 * or null if no goal is reachable.
 */
function findFirstStep(
  round: Round,
  startX: number,
  startY: number,
  isGoal: TileTest,
  { avoid, searchOrder }: { avoid: Set<number> | null; searchOrder: readonly MovingDirection[] },
): Direction | null {
  const queue: { x: number; y: number; firstStep: Direction }[] = [
    { x: startX, y: startY, firstStep: DIRECTION.NONE },
  ];
  const visited = new Set([tileIndex(round.board, startX, startY)]);

  for (const { x, y, firstStep } of queue) {
    if (isGoal(x, y)) return firstStep;

    for (const direction of searchOrder) {
      const [dx, dy] = DIRECTION_VECTORS[direction];
      const nextX = x + dx;
      const nextY = y + dy;
      const index = tileIndex(round.board, nextX, nextY);
      if (visited.has(index) || !isWalkable(round, nextX, nextY) || round.flames.has(index)) continue;
      if (avoid?.has(index)) continue;
      visited.add(index);
      queue.push({ x: nextX, y: nextY, firstStep: firstStep || direction });
    }
  }
  return null;
}
