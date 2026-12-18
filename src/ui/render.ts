/*
 * Canvas drawing. Everything here draws from a decoded snapshot, so the host,
 * local players and online guests all share one rendering path.
 */

import {
  BOARD_SIZES,
  type BoardSize,
  CELEBRATION_BY_DIRECTION,
  CELEBRATION_LABELS,
  CELEBRATIONS,
  type CelebrationName,
  DIRECTION,
  DIRECTION_VECTORS,
  type Direction,
  decodeOptions,
  isDirection,
  isFixedWall,
  isPowerUp,
  MOVING_DIRECTIONS,
  type MovingDirection,
  PLAYER_COLORS,
  type PowerUpTile,
  RULES,
  sanitizeName,
  TILE,
  TILE_SIZE,
  tileIndex,
  tileX,
  tileY,
} from '../config';
import type { SnapshotView, WireSnapshot } from '../types';
import { openTiles, unpackBombs, unpackMarks, unpackTileSet } from '../wire';

const HALF_TILE = TILE_SIZE / 2;

// src/icon.svg (the tab icon) copies the grass and bomb colours and drawBomb's
// shape at 0.8 scale: update it when restyling the bomb.
const COLORS = {
  grass: '#2f6b52',
  grassAlt: '#347559',
  wall: '#8b93b8',
  wallTop: '#a9b0d1',
  crate: '#b5793b',
  crateTrim: '#7a4c20',
  powerUp: '#fff2c2',
  bomb: '#14141f',
  bombShine: '#777',
  fuseSpark: '#ffd23f',
  flameOuter: '#ff7a1a',
  flameInner: '#ffe66d',
  visor: '#10131f',
  eliminated: '#6b6f80',
  dim: 'rgba(8, 10, 20, 0.6)',
  label: 'rgba(16, 19, 31, 0.85)',
};
const POWER_UP_ICONS: Record<PowerUpTile, string> = {
  [TILE.BOMB_UP]: '💣',
  [TILE.RANGE_UP]: '🔥',
  [TILE.SPEED_UP]: '⚡',
  [TILE.KICK]: '👟',
  [TILE.SHOVE]: '🤚',
};

let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;

/** Attach the renderer to a canvas. Call once before drawFrame. */
export function initRenderer(target: HTMLCanvasElement): void {
  const context = target.getContext('2d');
  if (!context) throw new Error('Canvas 2D is not supported');
  canvas = target;
  ctx = context;
}

/** Smoothed on-screen player positions, by seat. */
let displayPositions: { x: number; y: number }[] = [];
export const resetDisplayPositions = (): void => {
  displayPositions = [];
};

/**
 * Turn the compact network snapshot (see encodeSnapshot) into readable objects.
 * A guest receives this from the network, so treat every field as untrusted:
 * names are only ever drawn as text, never as HTML. Throws on malformed data.
 */
export function decodeSnapshot(wire: WireSnapshot | null): SnapshotView | null {
  if (!wire) return null;
  const options = decodeOptions(wire.op);
  const board = BOARD_SIZES[options.board];
  const open = openTiles(board);
  const sent = String(wire.g);
  if (sent.length !== open.length) throw new TypeError('grid does not match the board size');
  const tiles: string[] = Array.from({ length: board.cols * board.rows }, () => TILE.WALL);
  open.forEach((index, i) => {
    tiles[index] = sent.charAt(i);
  });
  const grid = tiles.join('');
  const players = wire.p.map(([x, y, alive, facing, name, peerId]) => ({
    x: Number(x),
    y: Number(y),
    alive: !!alive,
    facing: Number(facing),
    name: sanitizeName(name),
    peerId: String(peerId),
  }));
  return {
    board,
    options,
    grid,
    players,
    bombs: unpackBombs(board, String(wire.b)),
    flames: unpackTileSet(board, String(wire.f)),
    countdown: Number(wire.c) || 0,
    message: String(wire.m ?? ''),
    over: !!wire.o,
    wins: wire.p.map((_, seat) => Number(wire.w[seat]) || 0),
    suddenDeath: !!wire.sd,
    celebration: decodeCelebration(wire.ce, players),
    eliminations: decodeEliminations(wire.e, players),
  };
}

/** The snapshot's e entry (see encodeSnapshot), keeping marks of eliminated players only. Throws on malformed data. */
function decodeEliminations(e: unknown, players: SnapshotView['players']): SnapshotView['eliminations'] {
  if (e === undefined) return [];
  return unpackMarks(String(e)).filter(({ seat }) => players[seat] && !players[seat].alive);
}

/** The snapshot's ce entry (see encodeSnapshot), or null if absent or not about a living player. */
function decodeCelebration(ce: unknown, players: SnapshotView['players']): SnapshotView['celebration'] {
  if (!Array.isArray(ce) || ce.length !== 3) return null;
  const [seat, id, seconds] = ce.map(Number) as [number, number, number];
  if (!Number.isInteger(seat) || !players[seat]?.alive) return null;
  if (!Number.isInteger(id) || id < 0 || id > CELEBRATIONS.length) return null;
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return { seat, name: id === 0 ? null : (CELEBRATIONS[id - 1] as CelebrationName), seconds };
}

export interface DrawOptions {
  /** 0..1, how far players move towards their new position each frame (1 = no smoothing). */
  smoothing?: number;
  /** Outline this player (the guest's own robot). */
  highlightPeerId?: string | null;
}

/**
 * Draw one frame.
 * @param view Decoded snapshot, or null to draw an empty board.
 * @param seconds Current time, used for animations.
 */
export function drawFrame(
  view: SnapshotView | null,
  seconds: number,
  { smoothing = 1, highlightPeerId = null }: DrawOptions = {},
): void {
  if (view) fitCanvas(view.board);
  drawBoard(view ? view.grid : null);
  if (!view) return;
  for (const bomb of view.bombs) drawBomb(bomb, seconds);
  for (const index of view.flames) drawFlame(index, seconds);
  for (const mark of view.eliminations) drawEliminated(view, mark);
  const { celebration } = view;
  view.players.forEach((player, seat) => {
    if (!player.alive) return;
    const position = smoothPosition(seat, player, smoothing);
    if (seat === celebration?.seat) return; // drawn on top of the dimmed board
    const color = PLAYER_COLORS[seat] ?? '#fff';
    drawRobot(position.x, position.y, player.facing, color, player.peerId === highlightPeerId);
  });
  if (celebration) drawCelebration(view, celebration, seconds);
  if (view.countdown > 0) drawCountdown(view.countdown);
}

function smoothPosition(seat: number, player: { x: number; y: number }, smoothing: number) {
  let position = displayPositions[seat];
  if (!position) {
    position = { x: player.x, y: player.y };
    displayPositions[seat] = position;
  }
  position.x += (player.x - position.x) * smoothing;
  position.y += (player.y - position.y) * smoothing;
  return position;
}

/* ---------- board ---------- */

/** The board drawn last; an empty frame (no snapshot yet) keeps its size. */
let board: BoardSize = BOARD_SIZES.normal;

/** Size the canvas to the board (CSS shrinks it to fit small screens). */
function fitCanvas(next: BoardSize): void {
  board = next;
  const width = board.cols * TILE_SIZE;
  const height = board.rows * TILE_SIZE;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

function drawBoard(grid: string | null): void {
  ctx.fillStyle = COLORS.grass;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < board.rows; y++) {
    for (let x = 0; x < board.cols; x++) {
      const left = x * TILE_SIZE;
      const top = y * TILE_SIZE;
      const tile = grid ? grid[tileIndex(board, x, y)] : isFixedWall(board, x, y) ? TILE.WALL : TILE.FLOOR;
      if ((x + y) % 2) fillRect(left, top, TILE_SIZE, TILE_SIZE, COLORS.grassAlt);
      if (tile === TILE.WALL) drawWall(left, top);
      else if (tile === TILE.CRATE) drawCrate(left, top);
      else if (isPowerUp(tile)) drawPowerUp(left, top, tile);
    }
  }
}

function drawWall(left: number, top: number): void {
  roundedRect(left + 1, top + 1, 38, 38, 6, COLORS.wall);
  roundedRect(left + 5, top + 4, 30, 26, 4, COLORS.wallTop);
}

function drawCrate(left: number, top: number): void {
  roundedRect(left + 2, top + 2, 36, 36, 4, COLORS.crate);
  ctx.strokeStyle = COLORS.crateTrim;
  ctx.lineWidth = 3;
  ctx.strokeRect(left + 7, top + 7, 26, 26);
  line(left + 7, top + 7, left + 33, top + 33);
}

function drawPowerUp(left: number, top: number, tile: PowerUpTile): void {
  roundedRect(left + 6, top + 6, 28, 28, 8, COLORS.powerUp);
  centredText(POWER_UP_ICONS[tile], left + 20, top + 22, '20px sans-serif', '#000');
}

/* ---------- pieces ---------- */

function drawBomb({ x, y, fuse, slide }: SnapshotView['bombs'][number], seconds: number): void {
  const left = (x + (slide ? slide.dx * slide.progress : 0)) * TILE_SIZE;
  const top = (y + (slide ? slide.dy * slide.progress : 0)) * TILE_SIZE;
  const pulseSpeed = fuse < 0.8 ? 24 : 9; // pulses faster just before exploding
  const pulse = 1 + Math.sin(seconds * pulseSpeed) * 0.08;
  circle(left + 20, top + 22, 14 * pulse, COLORS.bomb);
  circle(left + 15, top + 17, 4, COLORS.bombShine);
  circle(left + 30, top + 8, 3 + Math.sin(seconds * 30), COLORS.fuseSpark);
}

function drawFlame(index: number, seconds: number): void {
  const centreX = tileX(board, index) * TILE_SIZE + HALF_TILE;
  const centreY = tileY(board, index) * TILE_SIZE + HALF_TILE;
  roundedRect(centreX - 19, centreY - 19, 38, 38, 12, COLORS.flameOuter);
  circle(centreX, centreY, 12 + Math.sin(seconds * 40 + index) * 3, COLORS.flameInner);
}

function drawRobot(
  tileXPos: number,
  tileYPos: number,
  facing: number,
  color: string,
  highlighted: boolean,
): void {
  const x = tileXPos * TILE_SIZE + HALF_TILE;
  const y = tileYPos * TILE_SIZE + HALF_TILE;
  drawRobotAt(x, y, facing, color);
  if (highlighted) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 18, y - 18, 36, 36);
  }
}

/** A robot centred on pixel (x, y), optionally tilted by `tilt` radians. */
function drawRobotAt(x: number, y: number, facing: number, color: string, antenna = color, tilt = 0): void {
  const [dx, dy] = DIRECTION_VECTORS[isDirection(facing) ? facing : DIRECTION.DOWN];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  // antenna
  ctx.strokeStyle = '#ddd';
  ctx.lineWidth = 2;
  line(0, -14, 0, -21);
  circle(0, -22, 3, antenna);
  // body and visor; the visor and eyes shift towards the facing direction
  roundedRect(-14, -15, 28, 30, 11, color);
  roundedRect(-10 + dx * 3, -9 + dy * 3, 20, 11, 5, COLORS.visor);
  circle(-4 + dx * 4, -4 + dy * 3, 2.5, '#fff');
  circle(4 + dx * 4, -4 + dy * 3, 2.5, '#fff');
  ctx.restore();
}

/** How long an eliminated robot flashes white before it shows grey, in seconds. */
const ELIMINATION_FLASH_SECONDS = 0.15;

/**
 * An eliminated robot, where it was caught: a white flash, then grey with ✕ eyes,
 * fading out during play but held while the round is over.
 */
function drawEliminated(view: SnapshotView, { seat, seconds }: SnapshotView['eliminations'][number]): void {
  const player = view.players[seat];
  if (!player) return;
  const flashing = seconds < ELIMINATION_FLASH_SECONDS;
  const fade = view.over ? 1 : Math.max(0, 1 - seconds / RULES.eliminationMarkSeconds);
  const x = player.x * TILE_SIZE + HALF_TILE;
  const y = player.y * TILE_SIZE + HALF_TILE;
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.translate(x, y);
  ctx.rotate(0.25); // slumped
  ctx.strokeStyle = '#ddd';
  ctx.lineWidth = 2;
  line(0, -14, 0, -20);
  roundedRect(-14, -15, 28, 30, 11, flashing ? '#fff' : COLORS.eliminated);
  roundedRect(-10, -9, 20, 11, 5, COLORS.visor);
  ctx.strokeStyle = '#fff';
  for (const eyeX of [-4, 4]) {
    line(eyeX - 2.5, -6, eyeX + 2.5, -1);
    line(eyeX - 2.5, -1, eyeX + 2.5, -6);
  }
  ctx.restore();
}

function drawCountdown(count: number): void {
  centredText(String(count), canvas.width / 2, canvas.height / 2, 'bold 90px system-ui', '#fff');
}

/* ---------- celebration ---------- */

type ViewCelebration = NonNullable<SnapshotView['celebration']>;

/** How long a knee slide travels before the arms go up, in seconds. */
const KNEE_SLIDE_SECONDS = 0.8;
/** Most tiles a knee slide covers. */
const KNEE_SLIDE_TILES = 3;

/**
 * Celebration seconds, smoothed between snapshots: a Guest gets a new value
 * only every ~60 ms, so it runs on by the local clock until the next one.
 */
let celebrationClock = { name: '' as string | null, sent: -1, at: 0 };
function celebrationSeconds({ name, seconds }: ViewCelebration, now: number): number {
  if (name !== celebrationClock.name || seconds !== celebrationClock.sent) {
    celebrationClock = { name, sent: seconds, at: now };
  }
  return seconds + Math.min(Math.max(0, now - celebrationClock.at), 0.15);
}

/** The board dims, and the winner picks or performs their Celebration on top of it. */
function drawCelebration(view: SnapshotView, celebration: ViewCelebration, now: number): void {
  const player = view.players[celebration.seat];
  const position = displayPositions[celebration.seat];
  if (!player || !position) return;
  fillRect(0, 0, canvas.width, canvas.height, COLORS.dim);

  const x = position.x * TILE_SIZE + HALF_TILE;
  const y = position.y * TILE_SIZE + HALF_TILE;
  const color = PLAYER_COLORS[celebration.seat] ?? '#fff';
  const elapsed = celebrationSeconds(celebration, now);
  switch (celebration.name) {
    case null:
      drawPicker(x, y, player, color, elapsed, now);
      break;
    case 'shush':
      drawShush(x, y, player.facing, color, elapsed, now);
      break;
    case 'kneeSlide':
      drawKneeSlide(view, position, player.facing, color, elapsed, now);
      break;
    case 'calmDown':
      drawCalmDown(x, y, color, now);
      break;
    case 'robotDance':
      drawRobotDance(x, y, color, now);
      break;
  }
}

/** A ring around the winner that empties as the pick window runs out, and the four choices mid-board. */
function drawPicker(
  x: number,
  y: number,
  player: SnapshotView['players'][number],
  color: string,
  elapsed: number,
  now: number,
): void {
  const left = Math.max(0, 1 - elapsed / RULES.celebrationPickSeconds);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(x, y, 26, -Math.PI / 2, -Math.PI / 2 + left * Math.PI * 2);
  ctx.stroke();
  drawRobotAt(x, y + Math.sin(now * 6) * 2, player.facing, color);

  const centreX = canvas.width / 2;
  const centreY = canvas.height / 2;
  roundedRect(centreX - 160, centreY - 78, 320, 156, 16, COLORS.label);
  // fillText: the name comes from another player
  centredText(`${player.name}, pick a celebration!`, centreX, centreY - 54, 'bold 17px system-ui', color);
  for (const direction of MOVING_DIRECTIONS) {
    const [dx, dy] = DIRECTION_VECTORS[direction];
    const name = CELEBRATION_LABELS[CELEBRATION_BY_DIRECTION[direction]];
    const text = dx < 0 ? `${ARROWS[direction]} ${name}` : dx > 0 ? `${name} ${ARROWS[direction]}` : name;
    const labelY = centreY + 12 + dy * 34;
    if (dy) {
      centredText(ARROWS[direction], centreX, labelY, 'bold 16px system-ui', '#fff');
      centredText(name, centreX, labelY + dy * 16, 'bold 15px system-ui', '#fff');
    } else {
      ctx.font = 'bold 15px system-ui';
      ctx.textAlign = dx < 0 ? 'right' : 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fff';
      ctx.fillText(text, centreX + dx * 18, labelY);
    }
  }
}

const ARROWS: Record<MovingDirection, string> = {
  [DIRECTION.UP]: '↑',
  [DIRECTION.DOWN]: '↓',
  [DIRECTION.LEFT]: '←',
  [DIRECTION.RIGHT]: '→',
};

/** Where text floating "above" a robot goes: below it instead when the robot is near the top edge. */
const NEAR_TOP = 70;
const aboveOrBelow = (y: number, offset: number): number => (y < NEAR_TOP ? y + offset : y - offset);

/** Provocative: a finger to the visor, facing where the last opponent fell. */
function drawShush(x: number, y: number, facing: number, color: string, elapsed: number, now: number): void {
  drawRobotAt(x, y, facing, color);
  const [dx, dy] = DIRECTION_VECTORS[isDirection(facing) ? facing : DIRECTION.DOWN];
  const raise = Math.min(1, elapsed / 0.3);
  const fingerX = x + dx * 4;
  const fingerY = y - 4 + dy * 3;
  arm(x + 13, y + 10, fingerX + 2, fingerY + 18 - raise * 12, color);
  roundedRect(fingerX - 3, fingerY + 2 - raise * 12, 6, 17, 3, '#fff');
  const pulse = 1 + Math.sin(now * 5) * 0.12;
  const bubbleY = aboveOrBelow(y, 44);
  centredText('🤫', x, bubbleY, `${Math.round(26 * pulse)}px sans-serif`, '#fff');
  const shh = 'Shhh…'.slice(0, 2 + (Math.floor(now * 3) % 4));
  centredText(shh, x, y < NEAR_TOP ? bubbleY + 28 : y + 34, 'italic bold 16px system-ui', '#fff');
}

/** Slides along open floor on its knees, sparks behind, then both arms go up. */
function drawKneeSlide(
  view: SnapshotView,
  position: { x: number; y: number },
  facing: number,
  color: string,
  elapsed: number,
  now: number,
): void {
  const [direction, tiles] = slideRun(view, position, facing);
  const [dx, dy] = DIRECTION_VECTORS[direction];
  const progress = Math.min(1, elapsed / KNEE_SLIDE_SECONDS);
  const eased = 1 - (1 - progress) ** 3;
  const x = (position.x + dx * tiles * eased) * TILE_SIZE + HALF_TILE;
  const y = (position.y + dy * tiles * eased) * TILE_SIZE + HALF_TILE + 4; // lower: on its knees

  if (progress < 1) {
    for (let i = 1; i <= 6; i++) {
      const back = i * 6;
      const flicker = Math.sin(now * 50 + i) * 3;
      circle(x - dx * back + dy * flicker, y + 12 - dy * back + dx * flicker, 4 - i * 0.5, COLORS.fuseSpark);
    }
  }
  drawRobotAt(x, y, direction, color, color, progress < 1 ? -0.25 * dx : 0);
  if (progress >= 1) {
    const pump = Math.sin(now * 9) * 4;
    arm(x - 12, y - 6, x - 20, y - 30 + pump, color);
    arm(x + 12, y - 6, x + 20, y - 30 + pump, color);
    centredText('🙌', x, aboveOrBelow(y, 46), '22px sans-serif', '#fff');
  }
}

/** The direction to slide (the facing one, unless another has a longer run) and how many open tiles it has. */
function slideRun(
  view: SnapshotView,
  position: { x: number; y: number },
  facing: number,
): [Direction, number] {
  const start = [Math.round(position.x), Math.round(position.y)] as const;
  const open = (direction: MovingDirection) => {
    const [dx, dy] = DIRECTION_VECTORS[direction];
    let tiles = 0;
    while (tiles < KNEE_SLIDE_TILES) {
      const tile = view.grid[tileIndex(view.board, start[0] + dx * (tiles + 1), start[1] + dy * (tiles + 1))];
      if (tile !== TILE.FLOOR && !isPowerUp(tile)) break;
      tiles++;
    }
    return tiles;
  };
  const first = isDirection(facing) && facing !== DIRECTION.NONE ? facing : DIRECTION.RIGHT;
  let best: [Direction, number] = [first, open(first)];
  for (const direction of MOVING_DIRECTIONS) {
    const tiles = open(direction);
    if (tiles > best[1]) best = [direction, tiles];
  }
  return best;
}

/** Provocative: both palms pumping down, "calma…" drifting up. */
function drawCalmDown(x: number, y: number, color: string, now: number): void {
  drawRobotAt(x, y, DIRECTION.DOWN, color);
  const pump = Math.abs(Math.sin(now * 4)) * 8;
  for (const side of [-1, 1]) {
    arm(x + side * 12, y + 2, x + side * 22, y + 4 + pump, color);
    roundedRect(x + side * 22 - 7, y + 4 + pump, 14, 5, 2, color); // flat palm, facing down
  }
  for (let i = 0; i < 3; i++) {
    const phase = (now * 0.6 + i / 3) % 1;
    ctx.globalAlpha = 1 - phase;
    centredText('calma…', x, aboveOrBelow(y, 28 + phase * 44), 'italic bold 15px system-ui', '#fff');
  }
  ctx.globalAlpha = 1;
}

/** Steps side to side, turning on the beat, antenna flashing. */
function drawRobotDance(x: number, y: number, color: string, now: number): void {
  const beat = Math.floor(now * 4);
  const facing = [DIRECTION.DOWN, DIRECTION.LEFT, DIRECTION.DOWN, DIRECTION.RIGHT][beat % 4];
  const antenna = beat % 2 ? '#fff' : color;
  const sway = Math.sin(now * Math.PI * 2) * 7;
  const hop = -Math.abs(Math.sin(now * Math.PI * 4)) * 4;
  drawRobotAt(x + sway, y + hop, facing ?? DIRECTION.DOWN, color, antenna, beat % 2 ? 0.2 : -0.2);
  const notes = ['♪', '♫'];
  for (let i = 0; i < 2; i++) {
    const phase = (now * 0.8 + i / 2) % 1;
    ctx.globalAlpha = 1 - phase;
    const side = i ? 1 : -1;
    centredText(
      notes[i] ?? '♪',
      x + side * (18 + phase * 10),
      aboveOrBelow(y, 24 + phase * 30),
      'bold 18px system-ui',
      '#fff',
    );
  }
  ctx.globalAlpha = 1;
}

/** A robot arm: a thick rounded line in the robot's colour. */
function arm(x1: number, y1: number, x2: number, y2: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  line(x1, y1, x2, y2);
  ctx.lineCap = 'butt';
}

/* ---------- primitives ---------- */

function fillRect(x: number, y: number, w: number, h: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function roundedRect(x: number, y: number, w: number, h: number, radius: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();
}

function circle(x: number, y: number, radius: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function line(x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function centredText(text: string, x: number, y: number, font: string, color: string): void {
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}
