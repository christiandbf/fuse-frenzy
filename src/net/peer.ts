/*
 * A direct WebRTC connection between the Host and one Guest, with two data channels:
 *   - state:   unordered, never resent. Snapshots and inputs: each one
 *              replaces the last, so a lost packet is simply superseded.
 *   - control: reliable and ordered, for messages that must arrive.
 * The handshake is not trickled: each side waits for its network candidates and
 * sends one complete description, so a join takes one request and one reply.
 * Waiting ends when gathering completes, shortly after the first public
 * address arrives, or at a cap: a slow STUN server must not cost us the
 * public address, which is what lets two different networks meet.
 */

import { type IceServer, ONLINE } from '../config';

export interface LinkEvents {
  /** Both channels are open. */
  onOpen(): void;
  onState(data: string): void;
  onControl(data: string): void;
  /** Fires once, whichever side closed it or if the peer went silent. */
  onClose(): void;
}

export interface PeerLink {
  isOpen(): boolean;
  /** The ICE connection state, kept as it was when the link closed. For diagnostics. */
  iceState(): RTCIceConnectionState;
  sendState(data: string): void;
  sendControl(data: string): void;
  close(): void;
}

const PING = '~';
/** Skip state sends while this much is still queued, so a slow link can't build up lag. */
const MAX_BUFFERED_BYTES = 64 * 1024;
/** Longer messages are dropped: everything legitimate is far smaller. */
export const MAX_MESSAGE_LENGTH = 16 * 1024;

function createLink(pc: RTCPeerConnection, events: LinkEvents): PeerLink {
  // negotiated: both sides create the same channels, so no extra round trip.
  const state = pc.createDataChannel('state', { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
  const control = pc.createDataChannel('control', { negotiated: true, id: 1 });
  let open = false;
  let closed = false;
  let lastHeardAt = 0;
  let iceState = pc.iceConnectionState;
  let heartbeat: ReturnType<typeof setInterval> | undefined;

  const send = (channel: RTCDataChannel, data: string) => {
    if (!open || channel.readyState !== 'open') return;
    if (channel === state && channel.bufferedAmount > MAX_BUFFERED_BYTES) return;
    try {
      channel.send(data);
    } catch {
      // The channel closed in between; onclose handles it.
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    open = false;
    clearInterval(heartbeat);
    pc.close();
    events.onClose();
  };

  const onOpen = () => {
    if (open || closed || state.readyState !== 'open' || control.readyState !== 'open') return;
    open = true;
    lastHeardAt = performance.now();
    heartbeat = setInterval(() => {
      if (performance.now() - lastHeardAt > ONLINE.heartbeatTimeoutMs) close();
      else send(control, PING);
    }, ONLINE.heartbeatMs);
    events.onOpen();
  };

  const receive = (handler: (data: string) => void) => (event: MessageEvent) => {
    lastHeardAt = performance.now();
    if (typeof event.data === 'string' && event.data !== PING && event.data.length <= MAX_MESSAGE_LENGTH) {
      handler(event.data);
    }
  };

  state.onopen = onOpen;
  control.onopen = onOpen;
  state.onclose = close;
  control.onclose = close;
  state.onmessage = receive(data => events.onState(data));
  control.onmessage = receive(data => events.onControl(data));
  pc.oniceconnectionstatechange = () => {
    if (!closed) iceState = pc.iceConnectionState;
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') close();
  };

  return {
    isOpen: () => open,
    iceState: () => iceState,
    sendState: data => send(state, data),
    sendControl: data => send(control, data),
    close,
  };
}

/**
 * Resolves to the local description once candidate gathering finishes, a little
 * after the first public address arrives, or at the cap, whichever comes first.
 */
async function gatheredDescription(pc: RTCPeerConnection): Promise<string> {
  if (pc.iceGatheringState !== 'complete') {
    await new Promise<void>(resolve => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      const done = () => {
        for (const timer of timers) clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onGathering);
        pc.removeEventListener('icecandidate', onCandidate);
        resolve();
      };
      const onGathering = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      let sawPublic = false;
      const onCandidate = (event: RTCPeerConnectionIceEvent) => {
        if (sawPublic || event.candidate?.type !== 'srflx') return;
        sawPublic = true;
        timers.push(setTimeout(done, ONLINE.iceGatherAfterPublicMs));
      };
      timers.push(setTimeout(done, ONLINE.iceGatherTimeoutMs));
      pc.addEventListener('icegatheringstatechange', onGathering);
      pc.addEventListener('icecandidate', onCandidate);
    });
  }
  return pc.localDescription?.sdp ?? '';
}

/** Guest side: start a connection. Send `offer` to the Host, then pass its answer to accept(). */
export async function offerLink(
  iceServers: IceServer[],
  events: LinkEvents,
): Promise<{ link: PeerLink; offer: string; accept(answer: string): Promise<void> }> {
  const pc = new RTCPeerConnection({ iceServers });
  const link = createLink(pc, events);
  await pc.setLocalDescription(await pc.createOffer());
  const offer = await gatheredDescription(pc);
  return {
    link,
    offer,
    accept: async answer => {
      await pc.setRemoteDescription({ type: 'answer', sdp: answer });
    },
  };
}

/** Host side: answer a Guest's offer. Throws if the offer is malformed. */
export async function answerLink(
  iceServers: IceServer[],
  offer: string,
  events: LinkEvents,
): Promise<{ link: PeerLink; answer: string }> {
  const pc = new RTCPeerConnection({ iceServers });
  const link = createLink(pc, events);
  try {
    await pc.setRemoteDescription({ type: 'offer', sdp: offer });
    await pc.setLocalDescription(await pc.createAnswer());
  } catch (error) {
    link.close();
    throw error;
  }
  return { link, answer: await gatheredDescription(pc) };
}
