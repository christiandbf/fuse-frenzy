/*
 * Game simulation. Runs only on the authoritative machine: the host online,
 * or the local machine in solo and same-keyboard modes. Guests never run it;
 * they render the snapshots the host sends (see encodeSnapshot).
 *
 * No DOM (enforced by tsconfig.sim.json), so it can be tested headless.
 */

import {
  COLS,
  DIRECTION,
  DIRECTION_VECTORS,
  type Direction,
  isFixedWall,
  isPowerUp,
  ROWS,
  RULES,
  SPAWN_POINTS,
  TILE,
  type Tile,
  tileIndex,
  tileX,
  tileY,
} from '../config';
import type { Bomb, Player, ReadIntent, Round, Seat, WireSnapshot } from '../types';
import { blastTiles, bombAt, isWalkable, placeBomb, SUDDEN_DEATH_TILES, tileUnder } from './board';
import { chooseBotMove } from './bot';

export { SUDDEN_DEATH_TILES } from './board';

/* ---------- round setup ---------- */

export interface RoundOptions {
  /** End the round as soon as every human is dead (solo mode: no point watching bots fight). */
  endWhenNoHumans: boolean;
  /** Source of randomness in [0, 1). Defaults to Math.random. */
  rng?: () => number;
}

/** Create a new round for up to four seats. */
export function createRound(
  seats: readonly Seat[],
  { endWhenNoHumans, rng = Math.random }: RoundOptions,
): Round {
  return {
    grid: generateGrid(rng),
    players: seats.map(createPlayer),
    bombs: [],
    flames: new Map(),
    time: 0,
    countdown: RULES.countdownSeconds,
    over: false,
    winner: -1,
    message: '',
    suddenDeathStep: 0,
    endWhenNoHumans,
    rng,
  };
}

function generateGrid(rng: () => number): Tile[] {
  const grid: Tile[] = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const nearSpawn = SPAWN_POINTS.some(
        ([sx, sy]) => Math.abs(sx - x) + Math.abs(sy - y) < RULES.spawnClearDistance,
      );
      if (isFixedWall(x, y)) grid.push(TILE.WALL);
      else if (!nearSpawn && rng() < RULES.crateChance) grid.push(TILE.CRATE);
      else grid.push(TILE.FLOOR);
    }
  }
  return grid;
}

function createPlayer(seat: Seat, index: number): Player {
  const spawn = SPAWN_POINTS[index];
  if (!spawn) throw new RangeError(`No spawn point for seat ${index}`);
  const [x, y] = spawn;
  return {
    index,
    name: seat.name,
    kind: seat.kind,
    id: seat.id,
    x,
    y,
    targetX: x,
    targetY: y,
    facing: DIRECTION.DOWN,
    alive: true,
    idle: false,
    maxBombs: RULES.startBombs,
    bombRange: RULES.startRange,
    speed: RULES.startSpeed,
    bombPresses: seat.bombPresses ?? 0,
  };
}

/* ---------- actions ---------- */

function explode(round: Round, bomb: Bomb): void {
  round.bombs.splice(round.bombs.indexOf(bomb), 1);
  for (const index of blastTiles(round, bomb.x, bomb.y, bomb.range)) {
    const tile = round.grid[index];
    if (tile === TILE.CRATE) round.grid[index] = randomCrateDrop(round.rng);
    // A power-up revealed by this blast survives it; one already lying there burns.
    else if (isPowerUp(tile) && !round.flames.has(index)) round.grid[index] = TILE.FLOOR;
    round.flames.set(index, RULES.flameSeconds);

    const chained = bombAt(round, tileX(index), tileY(index));
    if (chained) explode(round, chained);
  }
}

function randomCrateDrop(rng: () => number): Tile {
  const roll = rng();
  if (roll < RULES.bombUpDropBelow) return TILE.BOMB_UP;
  if (roll < RULES.rangeUpDropBelow) return TILE.RANGE_UP;
  if (roll < RULES.speedUpDropBelow) return TILE.SPEED_UP;
  return TILE.FLOOR;
}

/**
 * Move a player for dt seconds. Players walk from tile centre to tile centre;
 * they can reverse mid-step but only turn once they reach a centre.
 */
function movePlayer(round: Round, player: Player, direction: Direction, dt: number): void {
  let distanceLeft = player.speed * dt;
  while (distanceLeft > 1e-6) {
    const [dx, dy] = DIRECTION_VECTORS[direction];
    const atTarget = player.x === player.targetX && player.y === player.targetY;
    if (atTarget) {
      if (direction === DIRECTION.NONE) return;
      player.facing = direction;
      const nextX = player.targetX + dx;
      const nextY = player.targetY + dy;
      if (!isWalkable(round, nextX, nextY)) return;
      player.targetX = nextX;
      player.targetY = nextY;
    } else if (
      direction !== DIRECTION.NONE &&
      (player.targetX - player.x) * dx + (player.targetY - player.y) * dy < 0
    ) {
      // Pressing the opposite way mid-step: head back to the tile we came from.
      player.targetX += dx;
      player.targetY += dy;
      player.facing = direction;
    }

    const toTarget = Math.abs(player.targetX - player.x) + Math.abs(player.targetY - player.y);
    const step = Math.min(toTarget, distanceLeft);
    if (step === toTarget) {
      player.x = player.targetX;
      player.y = player.targetY;
    } else {
      player.x += Math.sign(player.targetX - player.x) * step;
      player.y += Math.sign(player.targetY - player.y) * step;
    }
    distanceLeft -= step;
  }
}

function collectPowerUp(round: Round, player: Player): void {
  const index = tileUnder(player);
  const tile = round.grid[index];
  if (tile === TILE.BOMB_UP) player.maxBombs = Math.min(RULES.maxBombs, player.maxBombs + 1);
  if (tile === TILE.RANGE_UP) player.bombRange = Math.min(RULES.maxRange, player.bombRange + 1);
  if (tile === TILE.SPEED_UP) player.speed = Math.min(RULES.maxSpeed, player.speed + RULES.speedStep);
  if (isPowerUp(tile)) round.grid[index] = TILE.FLOOR;
}

/* ---------- one simulation tick ---------- */

/**
 * Advance the round by dt seconds.
 * @param readIntent Called for each living non-bot player.
 * @returns true on the tick the round ends.
 */
export function simulateStep(round: Round, dt: number, readIntent: ReadIntent): boolean {
  if (round.countdown > 0) {
    round.countdown -= dt;
    return false;
  }
  if (round.over) return false;
  round.time += dt;

  for (const player of round.players) {
    if (player.alive) updatePlayer(round, player, dt, readIntent);
  }
  updateBombs(round, dt);
  updateFlames(round, dt);
  advanceSuddenDeath(round);
  killPlayersInWallsOrFlames(round);
  return checkRoundOver(round);
}

function updatePlayer(round: Round, player: Player, dt: number, readIntent: ReadIntent): void {
  let direction: Direction;
  if (player.kind === 'bot') {
    direction = chooseBotMove(round, player); // may place a bomb itself
  } else {
    // Disconnected (null): the robot finishes its step, then stands idle until the round ends.
    const intent = player.idle ? null : readIntent(player);
    if (!intent) {
      player.idle = true;
      movePlayer(round, player, DIRECTION.NONE, dt);
      return;
    }
    direction = intent.direction;
    if (intent.bombPresses !== player.bombPresses) {
      player.bombPresses = intent.bombPresses;
      placeBomb(round, player);
    }
  }
  movePlayer(round, player, direction, dt);
  collectPowerUp(round, player);
}

function updateBombs(round: Round, dt: number): void {
  // Iterate over a copy: chain reactions remove other bombs from the list.
  for (const bomb of [...round.bombs]) {
    if (!round.bombs.includes(bomb)) continue;
    bomb.fuse -= dt;
    if (bomb.fuse <= 0 || round.flames.has(tileIndex(bomb.x, bomb.y))) explode(round, bomb);
  }
}

function updateFlames(round: Round, dt: number): void {
  for (const [index, secondsLeft] of round.flames) {
    if (secondsLeft - dt <= 0) round.flames.delete(index);
    else round.flames.set(index, secondsLeft - dt);
  }
}

function advanceSuddenDeath(round: Round): void {
  while (
    round.time > RULES.suddenDeathStart + round.suddenDeathStep * RULES.suddenDeathTileInterval &&
    round.suddenDeathStep < SUDDEN_DEATH_TILES.length
  ) {
    const index = SUDDEN_DEATH_TILES[round.suddenDeathStep++] as number;
    round.grid[index] = TILE.WALL;
    round.flames.delete(index);
    round.bombs = round.bombs.filter(bomb => tileIndex(bomb.x, bomb.y) !== index);
  }
}

function killPlayersInWallsOrFlames(round: Round): void {
  for (const player of round.players) {
    const index = tileUnder(player);
    if (round.grid[index] === TILE.WALL || round.flames.has(index)) player.alive = false;
  }
}

function checkRoundOver(round: Round): boolean {
  // Idle robots can still be blown up, but they don't keep a round going and can't win it.
  const alive = round.players.filter(player => player.alive && !player.idle);
  const humansAlive = alive.some(player => player.kind !== 'bot');
  const humansLost = round.endWhenNoHumans && !humansAlive;
  if (alive.length >= 2 && !humansLost) return false;

  round.over = true;
  const [survivor] = alive;
  if (alive.length === 1 && survivor) {
    round.winner = survivor.index;
    round.message = `${survivor.name} wins the round!`;
  } else {
    round.message = humansLost ? 'The bots got you!' : 'Draw!';
  }
  return true;
}

/* ---------- snapshot (network format) ---------- */

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Compact copy of the round for guests (~400 bytes; keep it under ~1 KiB, one network packet).
 * Short keys and arrays keep it small. decodeSnapshot (ui/render.ts) reads it.
 *
 *   g  grid as one string            p  players: [x, y, alive 0|1, facing, name, peerId]
 *   b  bombs: [x, y, fuse]           f  tile indexes on fire
 *   c  countdown, whole seconds      m  message      o  over 0|1
 *   w  wins per seat                 sd sudden death warning 0|1
 */
export function encodeSnapshot(round: Round, wins: readonly number[]): WireSnapshot {
  return {
    g: round.grid.join(''),
    p: round.players.map(p => [
      round2(p.x),
      round2(p.y),
      p.alive ? 1 : 0,
      p.facing,
      p.name,
      p.kind === 'net' ? String(p.id) : '',
    ]),
    b: round.bombs.map(bomb => [bomb.x, bomb.y, round2(bomb.fuse)]),
    f: [...round.flames.keys()],
    c: Math.ceil(round.countdown),
    m: round.message,
    o: round.over ? 1 : 0,
    w: [...wins],
    sd: round.time > RULES.suddenDeathWarning ? 1 : 0,
  };
}
