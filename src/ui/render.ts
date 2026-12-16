/*
 * Canvas drawing. Everything here draws from a decoded snapshot, so the host,
 * local players and online guests all share one rendering path.
 */

import {
  BOARD_SIZES,
  type BoardSize,
  DIRECTION,
  DIRECTION_VECTORS,
  decodeOptions,
  isDirection,
  isFixedWall,
  isPowerUp,
  PLAYER_COLORS,
  type PowerUpTile,
  sanitizeName,
  TILE,
  TILE_SIZE,
  tileIndex,
  tileX,
  tileY,
} from '../config';
import type { SnapshotView, WireSnapshot } from '../types';
import { openTiles, unpackBombs, unpackTileSet } from '../wire';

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
};
const POWER_UP_ICONS: Record<PowerUpTile, string> = {
  [TILE.BOMB_UP]: '💣',
  [TILE.RANGE_UP]: '🔥',
  [TILE.SPEED_UP]: '⚡',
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
  return {
    board,
    options,
    grid,
    players: wire.p.map(([x, y, alive, facing, name, peerId]) => ({
      x: Number(x),
      y: Number(y),
      alive: !!alive,
      facing: Number(facing),
      name: sanitizeName(name),
      peerId: String(peerId),
    })),
    bombs: unpackBombs(board, String(wire.b)),
    flames: unpackTileSet(board, String(wire.f)),
    countdown: Number(wire.c) || 0,
    message: String(wire.m ?? ''),
    over: !!wire.o,
    wins: wire.p.map((_, seat) => Number(wire.w[seat]) || 0),
    suddenDeath: !!wire.sd,
  };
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
  view.players.forEach((player, seat) => {
    if (!player.alive) return;
    const position = smoothPosition(seat, player, smoothing);
    const color = PLAYER_COLORS[seat] ?? '#fff';
    drawRobot(position.x, position.y, player.facing, color, player.peerId === highlightPeerId);
  });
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

function drawBomb({ x, y, fuse }: { x: number; y: number; fuse: number }, seconds: number): void {
  const left = x * TILE_SIZE;
  const top = y * TILE_SIZE;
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
  const [dx, dy] = DIRECTION_VECTORS[isDirection(facing) ? facing : DIRECTION.DOWN];

  // antenna
  ctx.strokeStyle = '#ddd';
  ctx.lineWidth = 2;
  line(x, y - 14, x, y - 21);
  circle(x, y - 22, 3, color);
  // body and visor; the visor and eyes shift towards the facing direction
  roundedRect(x - 14, y - 15, 28, 30, 11, color);
  roundedRect(x - 10 + dx * 3, y - 9 + dy * 3, 20, 11, 5, COLORS.visor);
  circle(x - 4 + dx * 4, y - 4 + dy * 3, 2.5, '#fff');
  circle(x + 4 + dx * 4, y - 4 + dy * 3, 2.5, '#fff');

  if (highlighted) {
    ctx.strokeStyle = '#fff';
    ctx.strokeRect(x - 18, y - 18, 36, 36);
  }
}

function drawCountdown(count: number): void {
  centredText(String(count), canvas.width / 2, canvas.height / 2, 'bold 90px system-ui', '#fff');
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
