/*
 * Why a Guest's direct connection to the Host failed, in a form a player can
 * paste into a bug report. Read from the two session descriptions the Guest
 * already holds (its offer and the Host's answer), so it needs nothing extra
 * on the wire.
 *
 * Candidate kinds: "local" addresses on the device's own network, "public"
 * addresses a STUN server saw (srflx/prflx), and "relay" addresses on a TURN
 * server. Two peers on different networks need at least one public or relay
 * address to meet.
 */

export interface CandidateCounts {
  local: number;
  public: number;
  relay: number;
}

export type FailureReason =
  | 'ice-failed' // the browser tried every address pair and none worked
  | 'timeout' // still trying when the connect timeout ran out
  | 'bad-answer'; // the Host's answer could not be applied

export interface ConnectionDiagnostics {
  reason: FailureReason;
  /** The Guest's ICE connection state when it gave up. */
  iceState: string;
  /** Which attempt failed, counted from 1. */
  attempt: number;
  you: CandidateCounts;
  /** Null if no answer arrived. */
  host: CandidateCounts | null;
}

const CANDIDATE_TYPE = /^a=candidate:.* typ (host|srflx|prflx|relay)(?: |$)/;

/** Counts the candidates in a session description, by kind. */
export function countCandidates(sdp: string): CandidateCounts {
  const counts: CandidateCounts = { local: 0, public: 0, relay: 0 };
  for (const line of sdp.split(/\r?\n/)) {
    const type = CANDIDATE_TYPE.exec(line)?.[1];
    if (type === 'host') counts.local++;
    else if (type === 'srflx' || type === 'prflx') counts.public++;
    else if (type === 'relay') counts.relay++;
  }
  return counts;
}

const counts = ({ local, public: open, relay }: CandidateCounts) =>
  `local ${local} · public ${open} · relay ${relay}`;

const REASON_TEXT: Record<FailureReason, string> = {
  'ice-failed': 'ICE failed',
  timeout: 'timed out',
  'bad-answer': 'bad answer',
};

/** One line, e.g. "you: local 2 · public 0 · relay 0 / host: local 1 · public 1 · relay 0 · ICE failed". */
export function formatDiagnostics(diagnostics: ConnectionDiagnostics): string {
  const host = diagnostics.host ? counts(diagnostics.host) : 'no answer';
  return `you: ${counts(diagnostics.you)} / host: ${host} · ${REASON_TEXT[diagnostics.reason]} (${diagnostics.iceState})`;
}
