/*
 * Online play over the claude.ai artifact `room` capability.
 * The only module that talks to the network.
 *
 * Every peer publishes a small "presence" object that all others can read:
 *   guest: {role:'guest', n:name, d:direction 0-4, b:bomb press counter, at:join time}
 *   host:  {role:'host',  n:name, s:snapshot (see encodeSnapshot)}
 *
 * To port to another transport (WebSocket, WebRTC), reimplement this module
 * and keep its exports.
 */

import { DIRECTION, isDirection, MAX_PLAYERS, ONLINE } from '../config';
import type { Intent, WireSnapshot } from '../types';
import type { Room, RoomApi, RoomPeer } from './claude';

let roomApi: RoomApi | null = null; // stays null outside claude.ai
let room: Room | null = null; // the joined room, or null
let roomCode = '';
let joinedAt = 0;
let hostLastSeenAt = 0;

export const isInRoom = (): boolean => room !== null;
export const currentRoomCode = (): string => roomCode;
export const joinedRoomAt = (): number => joinedAt;
/** When the host was last seen, or 0 if never. */
export const hostLastSeen = (): number => hostLastSeenAt;

/** Resolves to true if online play is available in this page. */
export async function detectOnlineSupport(): Promise<boolean> {
  try {
    roomApi = (await window.claude?.use('room')) ?? null;
  } catch {
    roomApi = null;
  }
  return roomApi !== null;
}

export function randomRoomCode(): string {
  const { codeAlphabet, codeLength } = ONLINE;
  return Array.from(
    { length: codeLength },
    () => codeAlphabet[Math.floor(Math.random() * codeAlphabet.length)],
  ).join('');
}

const ROOM_CODE_PATTERN = new RegExp(`^[A-Z0-9]{${ONLINE.codeLength}}$`);
export const isValidRoomCode = (code: string): boolean => ROOM_CODE_PATTERN.test(code);

/** Join (or, as host, create) a room. Throws if the room service refuses. */
export async function joinRoom(code: string, role: 'host' | 'guest', playerName: string): Promise<void> {
  if (!roomApi) throw new Error('Online play is unavailable');
  room = await roomApi.join(ONLINE.roomPrefix + code.toLowerCase());
  roomCode = code;
  joinedAt = Date.now();
  hostLastSeenAt = 0;
  await room.presence({ role, n: playerName, d: 0, b: 0, s: null, at: Date.now() });
}

export function leaveRoom(): void {
  if (room) {
    room.presence({ role: null, s: null }).catch(() => {});
    room.leave().catch(() => {});
  }
  room = null;
}

/* ---------- reading other peers ---------- */

/** Up to three guests, in the order they joined; these get seats 2-4. */
export function onlineGuests(): RoomPeer[] {
  if (!room) return [];
  return room
    .peers()
    .filter(peer => peer.presence.role === 'guest')
    .sort((a, b) => (a.presence.at ?? 0) - (b.presence.at ?? 0) || (a.peer < b.peer ? -1 : 1))
    .slice(0, MAX_PLAYERS - 1);
}

export function findHost(): RoomPeer | null {
  const host = room?.peers().find(peer => peer.presence.role === 'host');
  if (host) hostLastSeenAt = Date.now();
  return host ?? null;
}

/** The host's latest snapshot, unvalidated (decodeSnapshot checks it). */
export function hostSnapshot(): WireSnapshot | null {
  return (findHost()?.presence.s as WireSnapshot | undefined) ?? null;
}

export function myPeerId(): string | null {
  return room?.peers().find(peer => peer.sameTab)?.peer ?? null;
}

/**
 * Host side: what an online guest wants to do this tick, validated, since it
 * comes from the network. Returns null if the guest has left the room.
 */
export function readGuestIntent(peerId: string): Intent | null {
  const guest = room?.peers().find(peer => peer.peer === peerId);
  if (!guest) return null;
  const direction = Number(guest.presence.d) | 0;
  return {
    direction: isDirection(direction) ? direction : DIRECTION.NONE,
    bombPresses: Number(guest.presence.b) || 0,
  };
}

/* ---------- publishing ---------- */

export function publishInput(direction: number, bombPresses: number): void {
  room?.presence({ d: direction, b: bombPresses }).catch(() => {});
}

export function publishSnapshot(snapshot: WireSnapshot | null): void {
  room?.presence({ s: snapshot }).catch(() => {});
}
