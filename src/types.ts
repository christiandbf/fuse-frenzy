import type {
  BoardSize,
  CelebrationName,
  Direction,
  GameOptions,
  MovingDirection,
  PowerUpTile,
  Tile,
} from './config';
import type { BombView } from './wire';

/** Who controls a seat: keyboard/touch on this machine, an online guest, or the AI. */
export type SeatKind = 'local' | 'net' | 'bot';

/**
 * One seat at the start of a round. id is the local input slot for 'local',
 * the peer id for 'net', and absent for 'bot'.
 */
export interface Seat {
  name: string;
  kind: SeatKind;
  id?: number | string;
  bombPresses?: number;
}

export interface Player {
  index: number;
  name: string;
  kind: SeatKind;
  id: number | string | undefined;
  /** Position is fractional while walking; target is the tile being walked to. */
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  facing: Direction;
  alive: boolean;
  /** Round time of its Elimination by a Flame or a sudden-death wall, or null. */
  eliminatedAt: number | null;
  /** Its player disconnected this round: it stands still, and doesn't count toward the last one standing. */
  idle: boolean;
  maxBombs: number;
  bombRange: number;
  speed: number;
  /** Has the Kick Power-up: walking into a Bomb sends it sliding. */
  kick: boolean;
  /** Has the Shove Power-up: walking into a robot knocks it back a tile. */
  shove: boolean;
  /** Being shoved: it slides to its target tile and can't steer until it arrives. */
  shoved: boolean;
  /** Inputs send a running count of bomb presses; a bomb drops when it changes. */
  bombPresses: number;
}

export interface Bomb {
  x: number;
  y: number;
  fuse: number;
  range: number;
  owner: number;
  /**
   * Set while kicked: the direction it slides, and how far it is from the centre of its tile (x, y)
   * along it, from -0.5 to 0.5: (x, y) is the tile it mostly sits on. Absent while it stands still.
   */
  slide?: { direction: MovingDirection; progress: number };
}

/** What a human wants to do this tick. */
export interface Intent {
  direction: Direction;
  bombPresses: number;
}

/** Returns a human's intent, or null if that player has disconnected (their robot then stands idle). */
export type ReadIntent = (player: Player) => Intent | null;

export interface Round {
  board: BoardSize;
  /** The options the Round was created with (shown to Guests). */
  options: GameOptions;
  grid: Tile[];
  players: Player[];
  bombs: Bomb[];
  /** Tile index -> seconds of flame left. */
  flames: Map<number, number>;
  /** Seconds since the countdown ended. */
  time: number;
  countdown: number;
  over: boolean;
  /** Seconds since the round ended: the board holds still on the final Elimination before a Celebration. */
  overSeconds: number;
  /** Player index, or -1 for none / draw. */
  winner: number;
  message: string;
  /** The winner's Celebration once the round is over, or null (still playing, or no winner). */
  celebration: Celebration | null;
  /** Where the last player to be eliminated stood: the winner turns to face it. */
  lastEliminated: { x: number; y: number } | null;
  /** Sudden-death order for this board: walls fill these tile indexes one by one. */
  suddenDeathTiles: readonly number[];
  /** Seconds between two sudden-death walls. */
  suddenDeathInterval: number;
  /** How many suddenDeathTiles have become walls. */
  suddenDeathStep: number;
  /** What a destroyed crate leaves: the first entry whose threshold a roll falls below, else floor. */
  crateDrops: readonly { tile: PowerUpTile; below: number }[];
  /** End the round as soon as every human is dead (solo mode). */
  endWhenNoHumans: boolean;
  /** Source of randomness in [0, 1). Injected so tests can seed it. */
  rng: () => number;
}

export interface Celebration {
  /** null while the winner is still picking. */
  name: CelebrationName | null;
  /** Seconds since the winner began picking, while picking; seconds since it started, once picked. */
  seconds: number;
  /** The winner's direction last tick: a pick takes a fresh press, not a key still held from play. */
  lastDirection: Direction | null;
}

/**
 * Compact round state sent to guests. See encodeSnapshot for the key meanings.
 * Arrives from the network, so decodeSnapshot treats every field as untrusted.
 */
export interface WireSnapshot {
  g: string;
  p: [x: number, y: number, alive: 0 | 1, facing: number, name: string, peerId: string][];
  b: string;
  f: string;
  c: number;
  m: string;
  o: 0 | 1;
  w: number[];
  sd: 0 | 1;
  /** Only once a round has a winner: [winner seat, celebration (0 picking, else CELEBRATIONS index + 1), seconds]. */
  ce?: [seat: number, celebration: number, seconds: number];
  /** Only while some robot shows its Elimination mark: packed with packMarks. */
  e?: string;
  op: [board: number, bots: number, powerUps: number, dropRate: number]; // see encodeOptions
}

/** A decoded snapshot, ready to draw. */
export interface SnapshotView {
  board: BoardSize;
  options: GameOptions;
  grid: string;
  players: { x: number; y: number; alive: boolean; facing: number; name: string; peerId: string }[];
  bombs: BombView[];
  flames: number[];
  countdown: number;
  message: string;
  over: boolean;
  wins: number[];
  suddenDeath: boolean;
  /** The winner's Celebration (name null while they pick), or null. */
  celebration: { seat: number; name: CelebrationName | null; seconds: number } | null;
  /** Eliminated robots still marked where they were caught, with seconds since their Elimination. */
  eliminations: { seat: number; seconds: number }[];
}
