/*
 * Constants shared by every other module: board layout, tile codes,
 * directions, player looks and game tuning.
 */

/* ---------- board ---------- */

export const COLS = 15;
export const ROWS = 13;
export const TILE_SIZE = 40; // pixels per tile on the canvas

export const TILE = {
  WALL: '#', // indestructible
  CRATE: '+', // destroyed by explosions, may drop a power-up
  FLOOR: '.',
  BOMB_UP: 'B', // +1 bomb you can have on the board at once
  RANGE_UP: 'R', // +1 explosion range
  SPEED_UP: 'S', // faster movement
} as const;

export type Tile = (typeof TILE)[keyof typeof TILE];
export type PowerUpTile = typeof TILE.BOMB_UP | typeof TILE.RANGE_UP | typeof TILE.SPEED_UP;

/* ---------- directions ---------- */

// Directions are sent over the network as these numbers, so keep the values.
export const DIRECTION = { NONE: 0, UP: 1, DOWN: 2, LEFT: 3, RIGHT: 4 } as const;
export type Direction = (typeof DIRECTION)[keyof typeof DIRECTION];
export type MovingDirection = Exclude<Direction, typeof DIRECTION.NONE>;

export const MOVING_DIRECTIONS: readonly MovingDirection[] = [
  DIRECTION.UP,
  DIRECTION.DOWN,
  DIRECTION.LEFT,
  DIRECTION.RIGHT,
];

/** [dx, dy] for each Direction value. */
export const DIRECTION_VECTORS: Readonly<Record<Direction, readonly [number, number]>> = {
  [DIRECTION.NONE]: [0, 0],
  [DIRECTION.UP]: [0, -1],
  [DIRECTION.DOWN]: [0, 1],
  [DIRECTION.LEFT]: [-1, 0],
  [DIRECTION.RIGHT]: [1, 0],
};

export const isDirection = (value: number): value is Direction =>
  Number.isInteger(value) && value >= DIRECTION.NONE && value <= DIRECTION.RIGHT;

/* ---------- players ---------- */

export const MAX_PLAYERS = 4;
export const SPAWN_POINTS: readonly (readonly [number, number])[] = [
  [1, 1],
  [COLS - 2, ROWS - 2],
  [COLS - 2, 1],
  [1, ROWS - 2],
];
export const PLAYER_COLORS = ['#4dd4ff', '#ff5d73', '#7ee36b', '#ffb02e'] as const;
export const PLAYER_COLOR_NAMES = ['Blue', 'Red', 'Green', 'Gold'] as const;
export const MAX_NAME_LENGTH = 10;

/* ---------- tuning ---------- */

export const RULES = {
  countdownSeconds: 2,

  crateChance: 0.68, // chance that an open, non-spawn tile starts as a crate
  spawnClearDistance: 3, // tiles within this Manhattan distance of a spawn stay empty

  // Cumulative thresholds for what a destroyed crate leaves behind.
  bombUpDropBelow: 0.14,
  rangeUpDropBelow: 0.28,
  speedUpDropBelow: 0.38,

  bombFuseSeconds: 2.3,
  flameSeconds: 0.5,

  startBombs: 1,
  maxBombs: 5,
  startRange: 2,
  maxRange: 7,
  startSpeed: 3.6, // tiles per second
  maxSpeed: 6,
  speedStep: 0.6,

  suddenDeathStart: 90, // seconds into the round when walls start closing in
  suddenDeathTileInterval: 0.35, // seconds between each new wall tile
  suddenDeathWarning: 85, // seconds when the HUD starts warning
  botSuddenDeathLookahead: { fromTime: 88, tiles: 10 },
} as const;

/* ---------- modes ---------- */

export const MODE = {
  SOLO: 'solo', // one local player against bots
  DUO: 'duo', // two local players on one keyboard, plus bots
  HOST: 'host', // online: runs the simulation and shares snapshots
  GUEST: 'guest', // online: sends input, draws the host's snapshots
} as const;
export type Mode = (typeof MODE)[keyof typeof MODE];

/* ---------- online ---------- */

/** A WebRTC ICE server (same shape as the DOM's RTCIceServer, which this file can't name). */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** TURN servers given when building (vite.config.ts); the published build uses Metered Open Relay (ADR 0002). */
declare const __TURN_SERVERS__: IceServer[];

export const ONLINE = {
  /** Bump when the wire format changes: rooms of different versions never see each other. */
  protocolVersion: 1,
  codeLength: 4,
  codeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', // no look-alikes such as 0/O, 1/I

  /**
   * Public handshake relays, used in parallel (see src/net/relays.ts). URLs
   * containing "mqtt" are MQTT brokers; the rest are WebTorrent trackers.
   */
  relays: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://tracker.openwebtorrent.com',
    'wss://tracker.webtorrent.dev',
  ],
  /**
   * STUN finds each browser's public address. To connect networks that block
   * direct connections, add a TURN server: either here,
   * { urls: 'turn:turn.example.com:3478', username: '…', credential: '…' }
   * or when building, with TURN_URLS (comma-separated), TURN_USERNAME and
   * TURN_CREDENTIAL (see vite.config.ts). Without those, the build has none.
   */
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    ...__TURN_SERVERS__,
  ] as IceServer[],

  snapshotIntervalMs: 60,
  /** Guests resend their input this often, since the state channel drops lost packets. */
  inputResendMs: 100,
  /** How long anyone waits for the first relay to connect. */
  relayTimeoutMs: 8000,
  /** A Host listens this long for another Host already using a new code. */
  codeCheckMs: 2000,
  /** How often a Guest repeats its join request: until the Host answers, and while the Room is full. */
  joinRetryMs: 1500,
  /** A Guest gives up after the Host has not answered for this long (it answers "full" while the Room is full). */
  hostSearchTimeoutMs: 10_000,
  /** After the Host answers, the direct connection must open within this long. */
  connectTimeoutMs: 12_000,
  /**
   * Gathering network candidates for a handshake stops after this long at most,
   * or this long after the first public (STUN) address, whichever is sooner.
   */
  iceGatherTimeoutMs: 6000,
  iceGatherAfterPublicMs: 500,
  /** A Guest tries the direct connection this many times, with a fresh offer each time. */
  connectAttempts: 2,
  /** Peers ping each other this often, and drop a peer that has been silent for the timeout. */
  heartbeatMs: 1000,
  heartbeatTimeoutMs: 4000,
} as const;

/* ---------- shared helpers ---------- */

export const tileIndex = (x: number, y: number): number => y * COLS + x;
export const tileX = (index: number): number => index % COLS;
export const tileY = (index: number): number => Math.floor(index / COLS);

export const isPowerUp = (tile: string | undefined): tile is PowerUpTile =>
  tile === TILE.BOMB_UP || tile === TILE.RANGE_UP || tile === TILE.SPEED_UP;

/** The outer border and every even/even tile are permanent walls. */
export const isFixedWall = (x: number, y: number): boolean =>
  x === 0 || y === 0 || x === COLS - 1 || y === ROWS - 1 || (x % 2 === 0 && y % 2 === 0);

export const sanitizeName = (name: unknown): string => String(name || 'Player').slice(0, MAX_NAME_LENGTH);
