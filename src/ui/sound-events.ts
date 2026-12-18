/*
 * What should be heard between two frames, worked out by comparing two
 * decoded snapshots. Every mode (solo, duo, host, guest) draws from
 * snapshots, so sounds come from the same place as pictures and the snapshot
 * format needs nothing extra. Pure: no DOM, no audio, so it is unit-tested.
 */

import {
  type BoardSize,
  type CelebrationName,
  isPowerUp,
  type PowerUpTile,
  TILE,
  tileIndex,
  tileX,
  tileY,
} from '../config';
import type { SnapshotView } from '../types';

export type SoundEvent =
  /** A player on this device walked onto a new tile. */
  | { kind: 'step' }
  /** A bomb was dropped; own when a player on this device dropped it. */
  | { kind: 'bomb'; own: boolean }
  /** One or more bombs went off in the same frame. */
  | { kind: 'explosion'; count: number }
  /** A power-up was collected; own when a player on this device collected it. */
  | { kind: 'collect'; powerUp: PowerUpTile; own: boolean }
  /** A player was eliminated; own when it was a player on this device. */
  | { kind: 'elimination'; own: boolean }
  /** The countdown shows a new number of seconds; 0 means the round just started. */
  | { kind: 'countdown'; secondsLeft: number }
  /** The winner's Celebration just started. */
  | { kind: 'celebration'; name: CelebrationName };

export type SoundEventKind = SoundEvent['kind'];

type ViewPlayer = SnapshotView['players'][number];

const tileOf = (board: BoardSize, player: ViewPlayer): number =>
  tileIndex(board, Math.round(player.x), Math.round(player.y));

/** A fresh round: its countdown started again, or the last one was over and this one isn't. */
const isNewRound = (prev: SnapshotView, next: SnapshotView): boolean =>
  next.countdown > prev.countdown || (prev.over && !next.over);

/**
 * The living player who most likely acted on a tile between the two frames
 * (dropped a bomb there, or collected a power-up from it): the one that came
 * closest to it in either frame, if within a tile. Snapshots don't say who
 * dropped a bomb, so this is a guess, but a player always stands on the tile
 * they act on. A tie goes to another player rather than one of ours, so a
 * doubtful sound plays quietly.
 */
function actorOn(
  prev: SnapshotView,
  next: SnapshotView,
  tile: number,
  isOwn: (seat: number | null) => boolean,
): number | null {
  const [x, y] = [tileX(next.board, tile), tileY(next.board, tile)];
  const distance = (player: ViewPlayer | undefined) =>
    player?.alive ? Math.abs(player.x - x) + Math.abs(player.y - y) : Number.POSITIVE_INFINITY;
  let nearest: number | null = null;
  let nearestDistance = 1;
  next.players.forEach((player, seat) => {
    if (!player.alive) return;
    const closest = Math.min(distance(player), distance(prev.players[seat]));
    const wins = closest < nearestDistance || (closest === nearestDistance && isOwn(nearest) && !isOwn(seat));
    if (wins) [nearest, nearestDistance] = [seat, closest];
  });
  return nearest;
}

/**
 * The sounds that belong between two frames.
 * @param prev The snapshot shown last frame, or null if there was none.
 * @param next The snapshot to show this frame, or null.
 * @param ownSeats Seats played on this device: their steps are heard, their bombs and collected power-ups are louder.
 */
export function soundEvents(
  prev: SnapshotView | null,
  next: SnapshotView | null,
  ownSeats: readonly number[],
): SoundEvent[] {
  if (!next) return [];
  const events: SoundEvent[] = [];

  const countdownChanged = prev ? next.countdown !== prev.countdown : next.countdown > 0;
  if (countdownChanged && !next.over) events.push({ kind: 'countdown', secondsLeft: next.countdown });

  // Nothing else compares across rounds: the board, bombs and players all start over.
  if (!prev || isNewRound(prev, next) || prev.players.length !== next.players.length) return events;
  if (prev.grid.length !== next.grid.length) return events;

  const celebration = next.celebration?.name;
  if (celebration && !prev.celebration?.name) events.push({ kind: 'celebration', name: celebration });

  const isOwn = (seat: number | null) => seat !== null && ownSeats.includes(seat);

  // Eliminations: a player alive last frame isn't now.
  next.players.forEach((player, seat) => {
    if (prev.players[seat]?.alive && !player.alive) events.push({ kind: 'elimination', own: isOwn(seat) });
  });

  // Steps: a living player of this device is now on a neighbouring tile.
  for (const seat of ownSeats) {
    const before = prev.players[seat];
    const after = next.players[seat];
    if (!before?.alive || !after?.alive) continue;
    const [from, to] = [tileOf(next.board, before), tileOf(next.board, after)];
    const { board } = next;
    const tilesMoved =
      Math.abs(tileX(board, to) - tileX(board, from)) + Math.abs(tileY(board, to) - tileY(board, from));
    if (tilesMoved === 1) events.push({ kind: 'step' });
  }

  // Bombs dropped: one that wasn't there last frame, nor the tile a kicked one slid on to.
  const bombTile = (bomb: { x: number; y: number }) => tileIndex(next.board, bomb.x, bomb.y);
  /** Where a Bomb of the last frame may be now: its tile, and the next one if it was sliding. */
  const reach = ({ x, y, slide }: SnapshotView['bombs'][number]): number[] =>
    slide ? [bombTile({ x, y }), bombTile({ x: x + slide.dx, y: y + slide.dy })] : [bombTile({ x, y })];
  const bombsBefore = new Set(prev.bombs.flatMap(reach));
  const bombsAfter = new Set(next.bombs.map(bombTile));
  for (const tile of bombsAfter) {
    if (!bombsBefore.has(tile)) events.push({ kind: 'bomb', own: isOwn(actorOn(prev, next, tile, isOwn)) });
  }

  // Explosions: bombs that vanished into flame (where they stood, or slid on to).
  const flames = new Set(next.flames);
  const exploded = prev.bombs.filter(bomb =>
    reach(bomb).some(tile => !bombsAfter.has(tile) && flames.has(tile)),
  ).length;
  if (exploded > 0) events.push({ kind: 'explosion', count: exploded });

  // Power-ups collected: one turned to floor without flames on it (with flames, it burned).
  for (let tile = 0; tile < next.grid.length; tile++) {
    const powerUp = prev.grid[tile];
    if (!isPowerUp(powerUp) || next.grid[tile] !== TILE.FLOOR || flames.has(tile)) continue;
    const collector = actorOn(prev, next, tile, isOwn);
    if (collector !== null) events.push({ kind: 'collect', powerUp, own: isOwn(collector) });
  }

  return events;
}
