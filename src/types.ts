import type { Direction, Tile } from './config';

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
  /** Its player disconnected this round: it stands still, and doesn't count toward the last one standing. */
  idle: boolean;
  maxBombs: number;
  bombRange: number;
  speed: number;
  /** Inputs send a running count of bomb presses; a bomb drops when it changes. */
  bombPresses: number;
}

export interface Bomb {
  x: number;
  y: number;
  fuse: number;
  range: number;
  owner: number;
}

/** What a human wants to do this tick. */
export interface Intent {
  direction: Direction;
  bombPresses: number;
}

/** Returns a human's intent, or null if that player has disconnected (their robot then stands idle). */
export type ReadIntent = (player: Player) => Intent | null;

export interface Round {
  grid: Tile[];
  players: Player[];
  bombs: Bomb[];
  /** Tile index -> seconds of flame left. */
  flames: Map<number, number>;
  /** Seconds since the countdown ended. */
  time: number;
  countdown: number;
  over: boolean;
  /** Player index, or -1 for none / draw. */
  winner: number;
  message: string;
  /** How many SUDDEN_DEATH_TILES have become walls. */
  suddenDeathStep: number;
  /** End the round as soon as every human is dead (solo mode). */
  endWhenNoHumans: boolean;
  /** Source of randomness in [0, 1). Injected so tests can seed it. */
  rng: () => number;
}

/**
 * Compact round state sent to guests. See encodeSnapshot for the key meanings.
 * Arrives from the network, so decodeSnapshot treats every field as untrusted.
 */
export interface WireSnapshot {
  g: string;
  p: [x: number, y: number, alive: 0 | 1, facing: number, name: string, peerId: string][];
  b: [x: number, y: number, fuse: number][];
  f: number[];
  c: number;
  m: string;
  o: 0 | 1;
  w: number[];
  sd: 0 | 1;
}

/** A decoded snapshot, ready to draw. */
export interface SnapshotView {
  grid: string;
  players: { x: number; y: number; alive: boolean; facing: number; name: string; peerId: string }[];
  bombs: { x: number; y: number; fuse: number }[];
  flames: number[];
  countdown: number;
  message: string;
  over: boolean;
  wins: number[];
  suddenDeath: boolean;
}
