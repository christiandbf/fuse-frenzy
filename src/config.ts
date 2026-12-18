/*
 * Constants shared by every other module: board layout, tile codes,
 * directions, player looks and game tuning.
 */

/* ---------- board ---------- */

export const TILE_SIZE = 40; // pixels per tile on the canvas

/** The Board sizes a game can be played on (odd, so the wall pattern closes at the edges). */
export const BOARD_SIZES = {
  normal: { cols: 15, rows: 13 },
  large: { cols: 19, rows: 15 },
} as const;
export type BoardSizeName = keyof typeof BOARD_SIZES;
export interface BoardSize {
  readonly cols: number;
  readonly rows: number;
}
export const BOARD_SIZE_NAMES = Object.keys(BOARD_SIZES) as BoardSizeName[];

export const TILE = {
  WALL: '#', // indestructible
  CRATE: '+', // destroyed by explosions, may drop a power-up
  FLOOR: '.',
  BOMB_UP: 'B', // +1 bomb you can have on the board at once
  RANGE_UP: 'R', // +1 explosion range
  SPEED_UP: 'S', // faster movement
  KICK: 'K', // walk into a bomb to send it sliding
  SHOVE: 'H', // walk into a robot to knock it back a tile
} as const;

export type Tile = (typeof TILE)[keyof typeof TILE];
export type PowerUpTile =
  typeof TILE.BOMB_UP | typeof TILE.RANGE_UP | typeof TILE.SPEED_UP | typeof TILE.KICK | typeof TILE.SHOVE;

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

/** Most Seats in a Room. */
export const MAX_PLAYERS = 8;
/** Most Seats in a game on one device (solo or two on one keyboard). */
export const MAX_LOCAL_PLAYERS = 4;
/** Fewest Seats a Round can start with. */
export const MIN_PLAYERS = 2;

/** Where each Seat starts: the four corners, then the middle of each edge. */
export const spawnPoints = ({ cols, rows }: BoardSize): readonly (readonly [number, number])[] => {
  const midX = (cols - 1) / 2;
  const midY = (rows - 1) / 2;
  return [
    [1, 1],
    [cols - 2, rows - 2],
    [cols - 2, 1],
    [1, rows - 2],
    [midX, 1],
    [midX, rows - 2],
    [1, midY],
    [cols - 2, midY],
  ];
};
export const PLAYER_COLORS = [
  '#4dd4ff',
  '#ff5d73',
  '#7ee36b',
  '#ffb02e',
  '#b48cff',
  '#ff7ad9',
  '#f4f4f4',
  '#c97a3d',
] as const;
export const PLAYER_COLOR_NAMES = [
  'Blue',
  'Red',
  'Green',
  'Gold',
  'Purple',
  'Pink',
  'White',
  'Bronze',
] as const;
export const MAX_NAME_LENGTH = 10;

/* ---------- tuning ---------- */

export const RULES = {
  countdownSeconds: 2,

  crateChance: 0.68, // chance that an open, non-spawn tile starts as a crate
  spawnClearDistance: 3, // tiles within this Manhattan distance of a spawn stay empty

  // Chance that a destroyed crate leaves a power-up, for each drop rate option,
  // and how that chance splits between the power-up types switched on.
  powerUpDropChance: { off: 0, few: 0.2, normal: 0.38, many: 0.6 },
  powerUpShares: { bomb: 0.14, range: 0.14, speed: 0.1, kick: 0.02, shove: 0.02 }, // Kick and Shove are scarce: about one each a Normal round

  bombFuseSeconds: 2.3,
  flameSeconds: 0.5,

  startBombs: 1,
  maxBombs: 5,
  startRange: 2,
  maxRange: 7,
  startSpeed: 3.6, // tiles per second
  maxSpeed: 6,
  speedStep: 0.6,
  kickSpeed: 10, // tiles per second: a kicked Bomb, or a shoved robot, slides this fast

  suddenDeathStart: 90, // seconds into the round when walls start closing in
  suddenDeathSeconds: 51, // how long the walls take to fill the board, whatever its size
  suddenDeathWarning: 85, // seconds when the HUD starts warning
  botSuddenDeathLookahead: { fromTime: 88, seconds: 3.5 }, // bots avoid tiles walled within this time

  eliminationMarkSeconds: 0.5, // an eliminated robot stays marked where it was caught this long
  eliminationPauseSeconds: 1, // a won round holds still on the final Elimination this long before the Celebration
  celebrationPickSeconds: 2, // the winner's time to pick a Celebration before the default plays
  botCelebrationPickSeconds: 0.7, // a winning Bot "thinks" this long before picking
  celebrationSeconds: 3, // Next round waits this long after a Celebration starts
} as const;

/* ---------- celebrations ---------- */

/** What a Round's winner can perform once it is over. The wire sends the position in this list. */
export const CELEBRATIONS = ['shush', 'kneeSlide', 'calmDown', 'robotDance'] as const;
export type CelebrationName = (typeof CELEBRATIONS)[number];

export const CELEBRATION_LABELS: Record<CelebrationName, string> = {
  shush: 'Shush',
  kneeSlide: 'Knee slide',
  calmDown: 'Calm down',
  robotDance: 'Robot dance',
};

/** The direction the winner presses to pick each Celebration. */
export const CELEBRATION_BY_DIRECTION: Readonly<Record<MovingDirection, CelebrationName>> = {
  [DIRECTION.UP]: 'shush',
  [DIRECTION.RIGHT]: 'kneeSlide',
  [DIRECTION.DOWN]: 'calmDown',
  [DIRECTION.LEFT]: 'robotDance',
};

/** Plays when a human winner picks nothing in time: the friendly one. */
export const DEFAULT_CELEBRATION: CelebrationName = 'robotDance';

/* ---------- game options ---------- */

export type PowerUpKind = keyof typeof RULES.powerUpShares;
export type DropRate = keyof typeof RULES.powerUpDropChance;
export const POWER_UP_KINDS = Object.keys(RULES.powerUpShares) as PowerUpKind[];
export const DROP_RATES = Object.keys(RULES.powerUpDropChance) as DropRate[];

/**
 * How many Bots to seat: 'fill' tops the Round up to MAX_LOCAL_PLAYERS Seats;
 * a number is that many, as long as Seats are left after the humans.
 */
export type BotCount = 'fill' | number;

/** Chosen before play (online: when the Room is created) and fixed from then on. */
export interface GameOptions {
  board: BoardSizeName;
  bots: BotCount;
  powerUps: Readonly<Record<PowerUpKind, boolean>>;
  dropRate: DropRate;
}

export const DEFAULT_OPTIONS: GameOptions = {
  board: 'normal',
  bots: 'fill',
  powerUps: { bomb: true, range: true, speed: true, kick: true, shove: true },
  dropRate: 'normal',
};

/** Bots to seat beside `humans` humans, at most `maxSeats` Seats in all. Humans always get theirs. */
export function botsToSeat(bots: BotCount, humans: number, maxSeats: number): number {
  const wanted = bots === 'fill' ? MAX_LOCAL_PLAYERS - humans : bots;
  return Math.max(0, Math.min(wanted, maxSeats - humans));
}

const isBotCount = (value: unknown): value is BotCount =>
  value === 'fill' || (Number.isInteger(value) && (value as number) >= 0 && (value as number) < MAX_PLAYERS);

/** Options read back from storage, checked field by field; anything invalid falls back to the default. */
export function sanitizeOptions(value: unknown): GameOptions {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<
    Record<keyof GameOptions, unknown>
  >;
  const powerUps = (raw.powerUps && typeof raw.powerUps === 'object' ? raw.powerUps : {}) as Record<
    string,
    unknown
  >;
  return {
    board: BOARD_SIZE_NAMES.includes(raw.board as BoardSizeName)
      ? (raw.board as BoardSizeName)
      : DEFAULT_OPTIONS.board,
    bots: isBotCount(raw.bots) ? raw.bots : DEFAULT_OPTIONS.bots,
    powerUps: Object.fromEntries(
      POWER_UP_KINDS.map(kind => [kind, typeof powerUps[kind] === 'boolean' ? powerUps[kind] : true]),
    ) as Record<PowerUpKind, boolean>,
    dropRate: DROP_RATES.includes(raw.dropRate as DropRate)
      ? (raw.dropRate as DropRate)
      : DEFAULT_OPTIONS.dropRate,
  };
}

/**
 * Game options as four numbers, for the snapshot: board size index, bot count
 * (-1 for 'fill'), power-ups switched on as bits (bomb 1, range 2, speed 4, kick 8, shove 16), drop rate index.
 */
export function encodeOptions(options: GameOptions): [number, number, number, number] {
  return [
    BOARD_SIZE_NAMES.indexOf(options.board),
    options.bots === 'fill' ? -1 : options.bots,
    POWER_UP_KINDS.reduce((bits, kind, bit) => bits | (options.powerUps[kind] ? 1 << bit : 0), 0),
    DROP_RATES.indexOf(options.dropRate),
  ];
}

/** The reverse of encodeOptions, for data from the network: throws on anything out of range. */
export function decodeOptions(wire: unknown): GameOptions {
  if (!Array.isArray(wire) || wire.length !== 4) throw new TypeError('bad options');
  const [boardIndex, bots, bits, rateIndex] = wire.map(Number) as [number, number, number, number];
  const board = BOARD_SIZE_NAMES[boardIndex];
  const dropRate = DROP_RATES[rateIndex];
  const botCount = bots === -1 ? 'fill' : bots;
  const bitsValid = Number.isInteger(bits) && bits >= 0 && bits < 1 << POWER_UP_KINDS.length;
  if (!board || !dropRate || !isBotCount(botCount) || !bitsValid) throw new TypeError('bad options');
  return {
    board,
    bots: botCount,
    powerUps: Object.fromEntries(POWER_UP_KINDS.map((kind, bit) => [kind, !!(bits & (1 << bit))])) as Record<
      PowerUpKind,
      boolean
    >,
    dropRate,
  };
}

/**
 * One line for the HUD, such as "Large board · 3 bots · power-ups: Few (no Speed)".
 * Pass seatedBots during a round, to show how many Bots actually play rather than the setting.
 */
export function describeOptions(options: GameOptions, seatedBots?: number): string {
  if (seatedBots !== undefined) options = { ...options, bots: seatedBots };
  const bots =
    options.bots === 'fill'
      ? `bots fill to ${MAX_LOCAL_PLAYERS}`
      : `${options.bots} bot${options.bots === 1 ? '' : 's'}`;
  const off = POWER_UP_KINDS.filter(kind => !options.powerUps[kind]);
  const rate = off.length === POWER_UP_KINDS.length ? 'off' : options.dropRate;
  const exceptions = rate === 'off' || off.length === 0 ? '' : ` (no ${off.map(capitalize).join(', ')})`;
  return `${capitalize(options.board)} board · ${bots} · power-ups: ${capitalize(rate)}${exceptions}`;
}

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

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
  protocolVersion: 3,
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

export const tileIndex = (board: BoardSize, x: number, y: number): number => y * board.cols + x;
export const tileX = (board: BoardSize, index: number): number => index % board.cols;
export const tileY = (board: BoardSize, index: number): number => Math.floor(index / board.cols);

export const isPowerUp = (tile: string | undefined): tile is PowerUpTile =>
  tile === TILE.BOMB_UP ||
  tile === TILE.RANGE_UP ||
  tile === TILE.SPEED_UP ||
  tile === TILE.KICK ||
  tile === TILE.SHOVE;

/** The outer border and every even/even tile are permanent walls. */
export const isFixedWall = ({ cols, rows }: BoardSize, x: number, y: number): boolean =>
  x === 0 || y === 0 || x === cols - 1 || y === rows - 1 || (x % 2 === 0 && y % 2 === 0);

export const sanitizeName = (name: unknown): string => String(name || 'Player').slice(0, MAX_NAME_LENGTH);
