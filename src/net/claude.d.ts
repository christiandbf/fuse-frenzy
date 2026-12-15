/*
 * The parts of the claude.ai artifact runtime this game uses: the `room`
 * capability, reached through window.claude.use('room'). Absent elsewhere.
 */

/** A peer's presence: whatever that peer published. Other peers wrote it, so it is untrusted. */
export interface Presence {
  role?: 'host' | 'guest' | null;
  /** Player name. */
  n?: unknown;
  /** Direction 0-4 (guests). */
  d?: unknown;
  /** Bomb press counter (guests). */
  b?: unknown;
  /** Join time in ms (guests). */
  at?: number;
  /** Latest snapshot (host). */
  s?: unknown;
}

export interface RoomPeer {
  peer: string;
  sameTab: boolean;
  presence: Presence;
}

export interface Room {
  presence(update: Partial<Presence>): Promise<void>;
  peers(): RoomPeer[];
  leave(): Promise<void>;
}

export interface RoomApi {
  join(name: string): Promise<Room>;
}

declare global {
  interface Window {
    claude?: { use(capability: 'room'): Promise<RoomApi> };
  }
}
