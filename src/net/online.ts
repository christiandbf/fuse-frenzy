/*
 * Online play: a Room with one Host and up to three Guests, found by its Room code.
 * src/net/ is the only code that talks to the network, and this file is its
 * single entry point: main.ts imports nothing else from src/net/.
 *
 * Joining (see docs/adr/0001-serverless-webrtc-online-play.md):
 *   1. Both sides derive, from the Room code, a relay room name (a hash) and an
 *      AES-GCM key. Everything sent through the public relays is encrypted.
 *   2. The Guest broadcasts {k:'join', id, n:name, sdp:offer} on every relay,
 *      repeating it until the Host replies {k:'answer', sdp}. While the Host
 *      replies {k:'full'}, the Guest keeps asking (with a fresh request id, as
 *      the Host caches replies by id) until another Guest leaves.
 *   3. Host and Guest then talk directly over WebRTC (peer.ts) and the Guest
 *      leaves the relays. The Host stays on them so others can still join.
 *   A new Host first broadcasts {k:'probe'}; a Host already using that code
 *   replies {k:'taken'} and the new Host picks another code.
 *
 * Direct messages (JSON):
 *   state channel    Host -> Guest {q:seq, s:snapshot or null} (see encodeSnapshot)
 *                    Guest -> Host {q:seq, d:direction 0-4, b:bomb press counter}
 *   control channel  either way {t:'bye'} when leaving
 * Everything received is untrusted: readGuestIntent and decodeSnapshot validate it.
 */

import { DIRECTION, type IceServer, isDirection, MAX_NAME_LENGTH, MAX_PLAYERS, ONLINE } from '../config';
import type { Intent, WireSnapshot } from '../types';
import { answerLink, MAX_MESSAGE_LENGTH, offerLink, type PeerLink } from './peer';
import { REQUEST_ID_LENGTH, type Relay, type RelayFactory, randomId, relayFor } from './relays';

declare global {
  interface Window {
    /** Test hook: replaces the public relays and ICE servers. Set before the page loads. */
    fuseFrenzyNet?: { relays: RelayFactory[]; iceServers: IceServer[] };
  }
}

/** Where a Guest's connection to the Host stands. */
export type GuestStatus =
  | 'searching' // asking the relays for the Host
  | 'connecting' // the Host answered; opening the direct connection
  | 'connected'
  | 'no-relays' // no relay could be reached
  | 'no-host' // nobody answered for this code
  | 'unreachable' // the Host answered, but no direct connection could be made
  | 'full' // the Room is full: still asking, in case another Guest leaves
  | 'host-left' // the Host said goodbye, or stopped answering while we waited for room
  | 'lost'; // the direct connection died without a goodbye

/** Still asking the relays for the Host. */
const isAsking = (status: GuestStatus): boolean => status === 'searching' || status === 'full';
/** Not ended yet: asking, connecting or connected. */
const isLive = (status: GuestStatus): boolean =>
  isAsking(status) || status === 'connecting' || status === 'connected';

/** Why creating a Room failed. */
export class OnlineError extends Error {
  constructor(readonly reason: 'no-relays' | 'no-free-code') {
    super(reason);
  }
}

export interface OnlineGuest {
  id: string;
  /** As the Guest sent it: untrusted, sanitize before use. */
  name: string;
  bombPresses: number;
}

interface ConnectedGuest {
  id: string;
  name: string;
  link: PeerLink | null; // null while the answer is being prepared
  connectedAt: number; // 0 until the direct connection opens
  inputSeq: number;
  direction: number;
  bombPresses: number;
}

interface HostRoom {
  role: 'host';
  code: string;
  key: CryptoKey;
  relays: Relay[];
  /** False while checking that no other Host uses this code. */
  claimed: boolean;
  probeId: string;
  onProbeReply: (() => void) | null;
  guests: Map<string, ConnectedGuest>;
  /** Reply per request id, since one request arrives through several relays and repeats. */
  replies: Map<string, Promise<string | null>>;
  snapshotSeq: number;
}

interface GuestRoom {
  role: 'guest';
  code: string;
  key: CryptoKey;
  relays: Relay[];
  id: string;
  status: GuestStatus;
  requestId: string;
  link: PeerLink | null;
  accept: ((answer: string) => Promise<void>) | null;
  answered: boolean;
  /** When the search timeout started: the first relay opening, then each "full" reply. 0 before that. */
  searchingSince: number;
  timers: ReturnType<typeof setInterval>[];
  snapshot: WireSnapshot | null;
  snapshotSeq: number;
  inputSeq: number;
  input: { d: number; b: number };
}

let room: HostRoom | GuestRoom | null = null;

const network = () =>
  window.fuseFrenzyNet ?? { relays: ONLINE.relays.map(relayFor), iceServers: ONLINE.iceServers };

export const onlineSupported = (): boolean =>
  typeof RTCPeerConnection === 'function' &&
  typeof WebSocket === 'function' &&
  !!globalThis.crypto?.subtle &&
  typeof CompressionStream === 'function';

export const isInRoom = (): boolean => room !== null;
export const currentRoomCode = (): string => room?.code ?? '';

export function randomRoomCode(): string {
  const { codeAlphabet, codeLength } = ONLINE;
  const bytes = crypto.getRandomValues(new Uint8Array(codeLength));
  return Array.from(bytes, byte => codeAlphabet[byte % codeAlphabet.length]).join('');
}

const ROOM_CODE_PATTERN = new RegExp(`^[${ONLINE.codeAlphabet}]{${ONLINE.codeLength}}$`);
export const isValidRoomCode = (code: string): boolean => ROOM_CODE_PATTERN.test(code);

/* ---------- handshake encryption ---------- */

const utf8 = new TextEncoder();
const GUEST_ID = /^[a-z0-9]{16}$/;
const MAX_SDP_LENGTH = 8000;

async function roomSecrets(code: string): Promise<{ relayRoom: string; key: CryptoKey }> {
  const base = `fuse-frenzy/v${ONLINE.protocolVersion}/${code}`;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(`${base}/room`)));
  const relayRoom = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  const material = await crypto.subtle.importKey('raw', utf8.encode(base), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: utf8.encode('fuse-frenzy/key'), iterations: 100_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return { relayRoom, key };
}

async function transform(
  bytes: Uint8Array<ArrayBuffer>,
  stream: TransformStream,
): Promise<Uint8Array<ArrayBuffer>> {
  const output = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

/** JSON -> deflate -> AES-GCM -> base64 (iv first). */
async function seal(key: CryptoKey, message: object): Promise<string> {
  const plain = await transform(utf8.encode(JSON.stringify(message)), new CompressionStream('deflate-raw'));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  let binary = '';
  for (const byte of [...iv, ...cipher]) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The message, or null if it isn't for this Room (wrong code, tampered or garbage). */
async function unseal(key: CryptoKey, text: string): Promise<Record<string, unknown> | null> {
  try {
    if (text.length > MAX_MESSAGE_LENGTH) return null;
    const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12) },
      key,
      bytes.slice(12),
    );
    const json = await transform(new Uint8Array(plain), new DecompressionStream('deflate-raw'));
    if (json.length > MAX_MESSAGE_LENGTH) return null;
    const message: unknown = JSON.parse(new TextDecoder().decode(json));
    return message && typeof message === 'object' ? (message as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const parse = (data: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(data);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForRelay(relays: Relay[]): Promise<boolean> {
  const deadline = Date.now() + ONLINE.relayTimeoutMs;
  while (Date.now() < deadline) {
    if (relays.some(relay => relay.isOpen())) return true;
    await sleep(100);
  }
  return false;
}

/* ---------- Host ---------- */

/** Creates a Room with a fresh, unused code and returns that code. Throws OnlineError. */
export async function createRoom(): Promise<string> {
  leaveRoom();
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = randomRoomCode();
    const { relayRoom, key } = await roomSecrets(code);
    const host: HostRoom = {
      role: 'host',
      code,
      key,
      relays: [],
      claimed: false,
      probeId: randomId(REQUEST_ID_LENGTH),
      onProbeReply: null,
      guests: new Map(),
      replies: new Map(),
      snapshotSeq: 0,
    };
    room = host;
    host.relays = network().relays.map(open =>
      open(relayRoom, {
        onRequest: (rid, data, reply) => onHostRequest(host, rid, data, reply),
        onReply: (rid, data) => {
          if (rid !== host.probeId) return;
          unseal(key, data).then(message => {
            if (message?.k === 'taken') host.onProbeReply?.();
          });
        },
      }),
    );

    if (!(await waitForRelay(host.relays))) {
      leaveRoom();
      throw new OnlineError('no-relays');
    }
    if (room !== host) throw new OnlineError('no-relays'); // left while waiting

    const probe = await seal(key, { k: 'probe' });
    const taken = await new Promise<boolean>(resolve => {
      const send = () => {
        for (const relay of host.relays) relay.request(host.probeId, probe);
      };
      const repeat = setInterval(send, ONLINE.codeCheckMs / 3);
      const finish = (result: boolean) => {
        clearInterval(repeat);
        clearTimeout(deadline);
        host.onProbeReply = null;
        resolve(result);
      };
      const deadline = setTimeout(() => finish(false), ONLINE.codeCheckMs);
      host.onProbeReply = () => finish(true);
      send();
    });
    if (room !== host) throw new OnlineError('no-relays');
    if (!taken) {
      host.claimed = true;
      return code;
    }
    leaveRoom();
  }
  throw new OnlineError('no-free-code');
}

function onHostRequest(host: HostRoom, rid: string, data: string, reply: (data: string) => void): void {
  if (!host.claimed || room !== host || rid.length !== REQUEST_ID_LENGTH) return;
  let answer = host.replies.get(rid);
  if (!answer) {
    answer = answerRequest(host, data);
    host.replies.set(rid, answer);
    if (host.replies.size > 64) host.replies.delete(host.replies.keys().next().value as string);
  }
  answer.then(text => {
    if (text && room === host) reply(text);
  });
}

async function answerRequest(host: HostRoom, data: string): Promise<string | null> {
  const message = await unseal(host.key, data);
  if (!message || room !== host) return null;
  if (message.k === 'probe') return seal(host.key, { k: 'taken' });
  if (message.k !== 'join') return null;

  const { id, n: name, sdp } = message;
  if (typeof id !== 'string' || !GUEST_ID.test(id) || host.guests.has(id)) return null;
  if (typeof sdp !== 'string' || sdp.length > MAX_SDP_LENGTH) return null;
  if (host.guests.size >= MAX_PLAYERS - 1) return seal(host.key, { k: 'full' });

  const guest: ConnectedGuest = {
    id,
    name: String(name ?? '').slice(0, MAX_NAME_LENGTH),
    link: null,
    connectedAt: 0,
    inputSeq: -1,
    direction: DIRECTION.NONE,
    bombPresses: 0,
  };
  host.guests.set(id, guest); // reserve the seat now, so two joins can't both take the last one
  const forget = () => {
    if (host.guests.get(id) === guest) host.guests.delete(id);
  };

  try {
    const { link, answer } = await answerLink(network().iceServers, sdp, {
      onOpen: () => {
        guest.connectedAt = Date.now();
      },
      onState: text => {
        const input = parse(text);
        if (!input || typeof input.q !== 'number' || input.q <= guest.inputSeq) return;
        guest.inputSeq = input.q;
        guest.direction = Number(input.d) | 0;
        guest.bombPresses = Number(input.b) || 0;
      },
      onControl: text => {
        if (parse(text)?.t === 'bye') guest.link?.close();
      },
      onClose: forget,
    });
    guest.link = link;
    if (room !== host) {
      link.close();
      return null;
    }
    setTimeout(() => {
      if (!link.isOpen()) link.close(); // the Guest never connected
    }, ONLINE.connectTimeoutMs);
    return seal(host.key, { k: 'answer', sdp: answer });
  } catch {
    forget();
    return null;
  }
}

/** Connected Guests in the order they connected, at most three: these get Seats 2-4. */
export function onlineGuests(): OnlineGuest[] {
  if (room?.role !== 'host') return [];
  return [...room.guests.values()]
    .filter(guest => guest.connectedAt > 0)
    .sort((a, b) => a.connectedAt - b.connectedAt)
    .slice(0, MAX_PLAYERS - 1)
    .map(({ id, name, bombPresses }) => ({ id, name, bombPresses }));
}

/** Host side: whether new Guests can currently reach this Room through at least one relay. */
export const relaysReachable = (): boolean => !!room?.relays.some(relay => relay.isOpen());

/**
 * Host side: what an online Guest wants to do this tick, validated, since it
 * comes from the network. Returns null if the Guest has disconnected.
 */
export function readGuestIntent(guestId: string): Intent | null {
  const guest = room?.role === 'host' ? room.guests.get(guestId) : undefined;
  if (!guest?.link?.isOpen()) return null;
  return {
    direction: isDirection(guest.direction) ? guest.direction : DIRECTION.NONE,
    bombPresses: Number.isFinite(guest.bombPresses) ? guest.bombPresses : 0,
  };
}

export function publishSnapshot(snapshot: WireSnapshot | null): void {
  if (room?.role !== 'host') return;
  const message = JSON.stringify({ q: ++room.snapshotSeq, s: snapshot });
  for (const guest of room.guests.values()) guest.link?.sendState(message);
}

/* ---------- Guest ---------- */

/**
 * Starts joining the Room with this code. Resolves once the search has begun;
 * follow progress with guestStatus().
 */
export async function joinRoom(code: string, playerName: string): Promise<void> {
  leaveRoom();
  const { relayRoom, key } = await roomSecrets(code);
  const guest: GuestRoom = {
    role: 'guest',
    code,
    key,
    relays: [],
    id: randomId(16),
    status: 'searching',
    requestId: randomId(REQUEST_ID_LENGTH),
    link: null,
    accept: null,
    answered: false,
    searchingSince: 0,
    timers: [],
    snapshot: null,
    snapshotSeq: -1,
    inputSeq: 0,
    input: { d: DIRECTION.NONE, b: 0 },
  };
  room = guest;
  const { relays, iceServers } = network();
  guest.relays = relays.map(open =>
    open(relayRoom, { onReply: (rid, data) => onGuestReply(guest, rid, data) }),
  );

  const { link, offer, accept } = await offerLink(iceServers, {
    onOpen: () => {
      if (room !== guest) return;
      guest.status = 'connected';
      for (const relay of guest.relays) relay.close();
      guest.relays = [];
      sendInput(guest);
    },
    onState: text => {
      const message = parse(text);
      if (!message || typeof message.q !== 'number' || message.q <= guest.snapshotSeq) return;
      guest.snapshotSeq = message.q;
      guest.snapshot = (message.s ?? null) as WireSnapshot | null; // decodeSnapshot validates it
    },
    onControl: text => {
      if (parse(text)?.t === 'bye') endGuest(guest, 'host-left');
    },
    onClose: () => endGuest(guest, guest.status === 'connected' ? 'lost' : 'unreachable'),
  });
  guest.link = link;
  guest.accept = accept;
  if (room !== guest) {
    link.close();
    return;
  }

  const request = await seal(key, { k: 'join', id: guest.id, n: playerName, sdp: offer });
  const startedAt = Date.now(); // after gathering candidates, so that doesn't eat into relayTimeoutMs
  const ask = () => {
    if (room !== guest || !isAsking(guest.status)) return;
    const now = Date.now();
    if (!guest.searchingSince && guest.relays.some(relay => relay.isOpen())) guest.searchingSince = now;
    if (!guest.searchingSince && now - startedAt > ONLINE.relayTimeoutMs) endGuest(guest, 'no-relays');
    else if (guest.searchingSince && now - guest.searchingSince > ONLINE.hostSearchTimeoutMs) {
      // A Host that answered "full" and then went quiet has left.
      endGuest(guest, guest.status === 'full' ? 'host-left' : 'no-host');
    } else {
      for (const relay of guest.relays) relay.request(guest.requestId, request);
    }
  };
  ask();
  guest.timers.push(
    setInterval(ask, ONLINE.joinRetryMs),
    setInterval(() => sendInput(guest), ONLINE.inputResendMs),
  );
}

async function onGuestReply(guest: GuestRoom, rid: string, data: string): Promise<void> {
  if (rid !== guest.requestId || guest.answered) return;
  const message = await unseal(guest.key, data);
  if (!message || guest.answered || room !== guest) return;
  if (!isAsking(guest.status)) return;
  if (message.k === 'full') {
    guest.status = 'full';
    guest.searchingSince = Date.now(); // the Host is there, so keep waiting
    guest.requestId = randomId(REQUEST_ID_LENGTH);
  } else if (
    message.k === 'answer' &&
    typeof message.sdp === 'string' &&
    message.sdp.length <= MAX_SDP_LENGTH &&
    guest.accept
  ) {
    guest.answered = true;
    guest.status = 'connecting';
    setTimeout(() => {
      if (room === guest && guest.status === 'connecting') endGuest(guest, 'unreachable');
    }, ONLINE.connectTimeoutMs);
    try {
      await guest.accept(message.sdp);
    } catch {
      endGuest(guest, 'unreachable');
    }
  }
}

/** Stops a Guest's connection attempt or connection, keeping the reason for the status line. */
function endGuest(guest: GuestRoom, status: GuestStatus): void {
  if (room !== guest || guest.status === status) return;
  if (!isLive(guest.status)) return;
  guest.status = status;
  for (const timer of guest.timers) clearInterval(timer);
  for (const relay of guest.relays) relay.close();
  guest.relays = [];
  guest.link?.close();
}

export const guestStatus = (): GuestStatus | null => (room?.role === 'guest' ? room.status : null);

/** The Host's latest snapshot, unvalidated (decodeSnapshot checks it). */
export const hostSnapshot = (): WireSnapshot | null => (room?.role === 'guest' ? room.snapshot : null);

/** This Guest's id, as the Host's snapshots name it. */
export const myPeerId = (): string | null => (room?.role === 'guest' ? room.id : null);

function sendInput(guest: GuestRoom): void {
  if (guest.status !== 'connected') return;
  guest.link?.sendState(JSON.stringify({ q: ++guest.inputSeq, ...guest.input }));
}

export function publishInput(direction: number, bombPresses: number): void {
  if (room?.role !== 'guest') return;
  room.input = { d: direction, b: bombPresses };
  sendInput(room);
}

/* ---------- leaving ---------- */

export function leaveRoom(): void {
  const current = room;
  room = null;
  if (!current) return;
  const links =
    current.role === 'host' ? [...current.guests.values()].map(guest => guest.link) : [current.link];
  if (current.role === 'guest') for (const timer of current.timers) clearInterval(timer);
  for (const relay of current.relays) relay.close();
  for (const link of links) link?.sendControl(JSON.stringify({ t: 'bye' }));
  // Give the goodbye a moment to leave before closing.
  setTimeout(() => {
    for (const link of links) link?.close();
  }, 100);
}
