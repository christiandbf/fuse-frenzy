/*
 * Game simulation. Runs only on the authoritative machine: the host online,
 * or the local machine in solo and same-keyboard modes. Guests never run it;
 * they render the snapshots the host sends (see encodeSnapshot).
 *
 * No DOM (enforced by tsconfig.sim.json), so it can be tested headless.
 */

import {
  BOARD_SIZES,
  type BoardSize,
  CELEBRATION_BY_DIRECTION,
  CELEBRATIONS,
  type CelebrationName,
  DEFAULT_CELEBRATION,
  DEFAULT_OPTIONS,
  DIRECTION,
  DIRECTION_VECTORS,
  type Direction,
  encodeOptions,
  type GameOptions,
  isFixedWall,
  isPowerUp,
  POWER_UP_KINDS,
  type PowerUpKind,
  type PowerUpTile,
  RULES,
  spawnPoints,
  TILE,
  type Tile,
  tileIndex,
  tileX,
  tileY,
} from '../config';
import type { Bomb, Celebration, Player, ReadIntent, Round, Seat, WireSnapshot } from '../types';
import { openTiles, packBombs, packMarks, packTileSet } from '../wire';
import {
  blastTiles,
  bombAt,
  isWalkable,
  kickBomb,
  placeBomb,
  robotOn,
  shoveRobot,
  slideBomb,
  suddenDeathOrder,
  tileUnder,
} from './board';
import { chooseBotMove } from './bot';

export { suddenDeathOrder } from './board';

/* ---------- round setup ---------- */

export interface RoundOptions {
  /** End the round as soon as every human is dead (solo mode: no point watching bots fight). */
  endWhenNoHumans: boolean;
  /** Board size and power-ups. Defaults to DEFAULT_OPTIONS (bots are seated by the caller). */
  options?: GameOptions;
  /** Source of randomness in [0, 1). Defaults to Math.random. */
  rng?: () => number;
}

/** Create a new round, one player per seat (at most one per spawn point). */
export function createRound(
  seats: readonly Seat[],
  { endWhenNoHumans, options = DEFAULT_OPTIONS, rng = Math.random }: RoundOptions,
): Round {
  const board = BOARD_SIZES[options.board];
  const spawns = spawnPoints(board).slice(0, seats.length);
  if (spawns.length < seats.length) throw new RangeError(`No spawn point for seat ${spawns.length}`);
  const suddenDeathTiles = suddenDeathOrder(board);
  return {
    board,
    options,
    grid: generateGrid(board, spawns, rng),
    players: seats.map((seat, index) =>
      createPlayer(seat, index, spawns[index] as readonly [number, number]),
    ),
    bombs: [],
    flames: new Map(),
    time: 0,
    countdown: RULES.countdownSeconds,
    over: false,
    overSeconds: 0,
    winner: -1,
    message: '',
    celebration: null,
    lastEliminated: null,
    suddenDeathTiles,
    suddenDeathInterval: RULES.suddenDeathSeconds / suddenDeathTiles.length,
    suddenDeathStep: 0,
    crateDrops: crateDrops(options),
    endWhenNoHumans,
    rng,
  };
}

const POWER_UP_TILES: Record<PowerUpKind, PowerUpTile> = {
  bomb: TILE.BOMB_UP,
  range: TILE.RANGE_UP,
  speed: TILE.SPEED_UP,
  kick: TILE.KICK,
  shove: TILE.SHOVE,
};

/**
 * Cumulative drop thresholds. Each power-up keeps its share of the drop rate's
 * chance, so switching one off removes its share: "normal" with Speed off drops
 * something from 28% of crates, not 38%.
 */
function crateDrops({ powerUps, dropRate }: GameOptions): Round['crateDrops'] {
  const allShares = POWER_UP_KINDS.reduce((sum, kind) => sum + RULES.powerUpShares[kind], 0);
  const chance = RULES.powerUpDropChance[dropRate];
  let below = 0;
  return POWER_UP_KINDS.filter(kind => powerUps[kind]).map(kind => {
    below += (chance * RULES.powerUpShares[kind]) / allShares;
    return { tile: POWER_UP_TILES[kind], below };
  });
}

function generateGrid(
  board: BoardSize,
  spawns: readonly (readonly [number, number])[],
  rng: () => number,
): Tile[] {
  const grid: Tile[] = [];
  for (let y = 0; y < board.rows; y++) {
    for (let x = 0; x < board.cols; x++) {
      const nearSpawn = spawns.some(
        ([sx, sy]) => Math.abs(sx - x) + Math.abs(sy - y) < RULES.spawnClearDistance,
      );
      if (isFixedWall(board, x, y)) grid.push(TILE.WALL);
      else if (!nearSpawn && rng() < RULES.crateChance) grid.push(TILE.CRATE);
      else grid.push(TILE.FLOOR);
    }
  }
  return grid;
}

function createPlayer(seat: Seat, index: number, [x, y]: readonly [number, number]): Player {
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
    eliminatedAt: null,
    idle: false,
    maxBombs: RULES.startBombs,
    bombRange: RULES.startRange,
    speed: RULES.startSpeed,
    kick: false,
    shove: false,
    shoved: false,
    bombPresses: seat.bombPresses ?? 0,
  };
}

/* ---------- actions ---------- */

function explode(round: Round, bomb: Bomb): void {
  round.bombs.splice(round.bombs.indexOf(bomb), 1);
  for (const index of blastTiles(round, bomb.x, bomb.y, bomb.range)) {
    const tile = round.grid[index];
    if (tile === TILE.CRATE) round.grid[index] = randomCrateDrop(round);
    // A power-up revealed by this blast survives it; one already lying there burns.
    else if (isPowerUp(tile) && !round.flames.has(index)) round.grid[index] = TILE.FLOOR;
    round.flames.set(index, RULES.flameSeconds);

    const chained = bombAt(round, tileX(round.board, index), tileY(round.board, index));
    if (chained) explode(round, chained);
  }
}

function randomCrateDrop(round: Round): Tile {
  const roll = round.rng();
  return round.crateDrops.find(drop => roll < drop.below)?.tile ?? TILE.FLOOR;
}

/**
 * Move a player for dt seconds. Players walk from tile centre to tile centre;
 * they can reverse mid-step but only turn once they reach a centre. From a centre,
 * walking into a Bomb kicks it (with Kick), and walking into a robot shoves it
 * (with Shove: robots are then solid, even when the Shove has nowhere to send them).
 */
function movePlayer(
  round: Round,
  player: Player,
  direction: Direction,
  dt: number,
  speed = player.speed,
): void {
  let distanceLeft = speed * dt;
  while (distanceLeft > 1e-6) {
    const [dx, dy] = DIRECTION_VECTORS[direction];
    const atTarget = player.x === player.targetX && player.y === player.targetY;
    if (atTarget) {
      if (direction === DIRECTION.NONE) return;
      player.facing = direction;
      const nextX = player.targetX + dx;
      const nextY = player.targetY + dy;
      if (!isWalkable(round, nextX, nextY)) {
        if (player.kick) kickBomb(round, nextX, nextY, direction);
        return;
      }
      const other = player.shove ? robotOn(round, nextX, nextY, player) : undefined;
      if (other) {
        shoveRobot(round, other, direction);
        return;
      }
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
  const index = tileUnder(round, player);
  const tile = round.grid[index];
  if (tile === TILE.BOMB_UP) player.maxBombs = Math.min(RULES.maxBombs, player.maxBombs + 1);
  if (tile === TILE.RANGE_UP) player.bombRange = Math.min(RULES.maxRange, player.bombRange + 1);
  if (tile === TILE.SPEED_UP) player.speed = Math.min(RULES.maxSpeed, player.speed + RULES.speedStep);
  if (tile === TILE.KICK) player.kick = true;
  if (tile === TILE.SHOVE) player.shove = true;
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
  if (round.over) {
    round.overSeconds += dt;
    const winner = round.players[round.winner];
    if (round.celebration) advanceCelebration(round, round.celebration, dt, readIntent);
    else if (winner && round.overSeconds >= RULES.eliminationPauseSeconds) startCelebration(round, winner);
    return false;
  }
  round.time += dt;

  for (const player of round.players) {
    if (player.alive) updatePlayer(round, player, dt, readIntent);
  }
  updateBombs(round, dt);
  updateFlames(round, dt);
  advanceSuddenDeath(round);
  const eliminated = eliminatePlayersInWallsOrFlames(round);
  if (checkRoundOver(round)) return true;
  for (const player of eliminated) scatterPowerUps(round, player);
  return false;
}

function updatePlayer(round: Round, player: Player, dt: number, readIntent: ReadIntent): void {
  let direction: Direction = DIRECTION.NONE;
  if (player.kind === 'bot') {
    if (!player.shoved) direction = chooseBotMove(round, player); // may place a bomb itself
  } else {
    // Disconnected (null): the robot finishes its step, then stands idle until the round ends.
    const intent = player.idle ? null : readIntent(player);
    if (!intent) player.idle = true;
    else {
      direction = intent.direction;
      if (intent.bombPresses !== player.bombPresses) {
        player.bombPresses = intent.bombPresses;
        placeBomb(round, player);
      }
    }
  }
  if (player.shoved) {
    // Knocked back: it slides to its target and can't steer until it arrives.
    movePlayer(round, player, DIRECTION.NONE, dt, RULES.kickSpeed);
    if (player.x === player.targetX && player.y === player.targetY) player.shoved = false;
  } else {
    movePlayer(round, player, player.idle ? DIRECTION.NONE : direction, dt);
  }
  collectPowerUp(round, player);
}

function updateBombs(round: Round, dt: number): void {
  // Iterate over a copy: chain reactions remove other bombs from the list.
  for (const bomb of [...round.bombs]) {
    if (!round.bombs.includes(bomb)) continue;
    slideBomb(round, bomb, dt);
    bomb.fuse -= dt;
    if (bomb.fuse <= 0 || round.flames.has(tileIndex(round.board, bomb.x, bomb.y))) explode(round, bomb);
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
    round.time > RULES.suddenDeathStart + round.suddenDeathStep * round.suddenDeathInterval &&
    round.suddenDeathStep < round.suddenDeathTiles.length
  ) {
    const index = round.suddenDeathTiles[round.suddenDeathStep++] as number;
    round.grid[index] = TILE.WALL;
    round.flames.delete(index);
    round.bombs = round.bombs.filter(bomb => tileIndex(round.board, bomb.x, bomb.y) !== index);
  }
}

/** Eliminate every robot caught in a wall or a Flame; returns them in Seat order. */
function eliminatePlayersInWallsOrFlames(round: Round): Player[] {
  const eliminated: Player[] = [];
  for (const player of round.players) {
    const index = tileUnder(round, player);
    if (player.alive && (round.grid[index] === TILE.WALL || round.flames.has(index))) {
      player.alive = false;
      player.eliminatedAt = round.time;
      round.lastEliminated = { x: tileX(round.board, index), y: tileY(round.board, index) };
      eliminated.push(player);
    }
  }
  return eliminated;
}

/**
 * How many of each Power-up a player gained over its starting Bombs, range and speed.
 * Ones collected at a cap left no trace. Keyed by kind, so a new Power-up can't be left out.
 */
const GAINED: Record<PowerUpKind, (player: Player) => number> = {
  bomb: player => player.maxBombs - RULES.startBombs,
  range: player => player.bombRange - RULES.startRange,
  speed: player => Math.round((player.speed - RULES.startSpeed) / RULES.speedStep),
  kick: player => (player.kick ? 1 : 0),
  shove: player => (player.shove ? 1 : 0),
};

const gainedPowerUps = (player: Player): PowerUpTile[] =>
  POWER_UP_KINDS.flatMap(kind =>
    Array.from({ length: Math.max(0, GAINED[kind](player)) }, () => POWER_UP_TILES[kind]),
  );

/**
 * Scatter an eliminated player's Power-ups onto random free floor across the board:
 * no Bomb, Flame, robot or Power-up on it. Without room for them all, a random few land.
 */
function scatterPowerUps(round: Round, player: Player): void {
  const drops = gainedPowerUps(player);
  if (drops.length === 0) return;
  const free = round.grid.flatMap((tile, index) => {
    const x = tileX(round.board, index);
    const y = tileY(round.board, index);
    const isFree =
      tile === TILE.FLOOR && !round.flames.has(index) && !bombAt(round, x, y) && !robotOn(round, x, y);
    return isFree ? [index] : [];
  });
  while (drops.length > 0 && free.length > 0) {
    const [drop] = drops.splice(Math.floor(round.rng() * drops.length), 1);
    const [index] = free.splice(Math.floor(round.rng() * free.length), 1);
    if (drop !== undefined && index !== undefined) round.grid[index] = drop;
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
    // The board holds still on the final Elimination first, so everyone sees what happened.
  } else {
    round.message = humansLost ? 'The bots got you!' : 'Draw!';
  }
  return true;
}

/* ---------- celebration ---------- */

/** The board goes quiet for the winner: no Flame or Bomb is left, and they turn to where the last opponent fell. */
function startCelebration(round: Round, winner: Player): void {
  round.bombs = [];
  round.flames.clear();
  round.celebration = { name: null, seconds: 0, lastDirection: null };
  if (round.lastEliminated) {
    const dx = round.lastEliminated.x - Math.round(winner.x);
    const dy = round.lastEliminated.y - Math.round(winner.y);
    if (dx !== 0 || dy !== 0) {
      if (Math.abs(dx) >= Math.abs(dy)) winner.facing = dx > 0 ? DIRECTION.RIGHT : DIRECTION.LEFT;
      else winner.facing = dy > 0 ? DIRECTION.DOWN : DIRECTION.UP;
    }
  }
}

function advanceCelebration(
  round: Round,
  celebration: Celebration,
  dt: number,
  readIntent: ReadIntent,
): void {
  celebration.seconds += dt;
  if (celebration.name) return;

  const winner = round.players[round.winner];
  let pick: CelebrationName | null = null;
  if (winner?.kind === 'bot') {
    if (celebration.seconds >= RULES.botCelebrationPickSeconds) {
      pick = CELEBRATIONS[Math.floor(round.rng() * CELEBRATIONS.length)] ?? DEFAULT_CELEBRATION;
    }
  } else if (winner) {
    // A disconnected winner (null) can't pick: the default plays when time is up.
    const direction = readIntent(winner)?.direction ?? null;
    const pressed =
      direction !== null && direction !== DIRECTION.NONE && direction !== celebration.lastDirection;
    // The first tick only notes the key held when the round ended, so it can't pick by itself.
    if (pressed && celebration.seconds > dt) pick = CELEBRATION_BY_DIRECTION[direction];
    celebration.lastDirection = direction;
  }
  if (!pick && celebration.seconds >= RULES.celebrationPickSeconds) pick = DEFAULT_CELEBRATION;
  if (pick) {
    celebration.name = pick;
    celebration.seconds = 0;
  }
}

/**
 * Whether the next round may start: the round is over and, if it had a winner,
 * their Celebration has played for RULES.celebrationSeconds.
 */
export function nextRoundReady(round: Round): boolean {
  if (!round.over) return false;
  if (round.winner < 0) return true;
  const { celebration } = round;
  return !!celebration?.name && celebration.seconds >= RULES.celebrationSeconds;
}

/**
 * The robots still marked where they were eliminated, with seconds since their Elimination.
 * A mark lasts RULES.eliminationMarkSeconds of play; once the round is over the marks of the
 * final moment stay until a Celebration starts, and only their age keeps counting.
 */
function eliminationMarks(round: Round): { seat: number; seconds: number }[] {
  if (round.celebration) return [];
  const marks: { seat: number; seconds: number }[] = [];
  for (const player of round.players) {
    if (player.alive || player.eliminatedAt === null) continue;
    const sinceElimination = round.time - player.eliminatedAt;
    if (sinceElimination < RULES.eliminationMarkSeconds) {
      marks.push({ seat: player.index, seconds: sinceElimination + round.overSeconds });
    }
  }
  return marks;
}

/* ---------- snapshot (network format) ---------- */

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Compact copy of the round for guests (~400 bytes with four players; keep it under
 * ~1 KiB, one network packet, even with eight on a Large board: a unit test checks).
 * Short keys and packed numbers keep it small (src/wire.ts). decodeSnapshot (ui/render.ts) reads it.
 *
 *   g  grid as one string, fixed walls left out (see openTiles)
 *   p  players: [x, y, alive 0|1, facing, name, peerId]
 *   b  bombs, with any Kick slide, packed with packBombs      f  tiles on fire, packed with packTileSet
 *   c  countdown, whole seconds      m  message      o  over 0|1
 *   w  wins per seat                 sd sudden death warning 0|1
 *   ce only once there is a winner: [winner seat, celebration, seconds], celebration
 *      0 while the winner picks (seconds since picking began), else CELEBRATIONS index + 1
 *      (seconds since it started)
 *   e  only while some robot shows its Elimination mark: seat and seconds since, packed with packMarks
 *   op the game options (see encodeOptions): board size, bots, power-ups
 */
export function encodeSnapshot(round: Round, wins: readonly number[]): WireSnapshot {
  const marks = eliminationMarks(round);
  return {
    g: openTiles(round.board)
      .map(index => round.grid[index])
      .join(''),
    p: round.players.map(p => [
      round2(p.x),
      round2(p.y),
      p.alive ? 1 : 0,
      p.facing,
      p.name,
      p.kind === 'net' ? String(p.id) : '',
    ]),
    b: packBombs(round.board, round.bombs),
    f: packTileSet(round.board, round.flames),
    c: Math.ceil(round.countdown),
    m: round.message,
    o: round.over ? 1 : 0,
    w: [...wins],
    sd: round.time > RULES.suddenDeathWarning ? 1 : 0,
    op: encodeOptions(round.options),
    ...(round.celebration && {
      ce: [
        round.winner,
        round.celebration.name ? CELEBRATIONS.indexOf(round.celebration.name) + 1 : 0,
        round2(round.celebration.seconds),
      ],
    }),
    ...(marks.length > 0 && { e: packMarks(marks) }),
  };
}
