/*
 * Handshake relays: free, anonymous public services that carry the few
 * messages two browsers swap to open a direct WebRTC connection. They never
 * carry game traffic, and online.ts encrypts everything sent through them.
 *
 * Two families, used in parallel so one service going down doesn't stop anyone
 * joining (see docs/adr/0001-serverless-webrtc-online-play.md):
 *   - MQTT brokers (MQTT 3.1.1 over WebSocket, QoS 0)
 *   - WebTorrent trackers (the JSON offer/answer protocol over WebSocket)
 *
 * Both are reduced to the same request/reply shape: a request is broadcast to
 * everyone listening on a room, and its listener can send one reply back to
 * the sender. Anyone can publish to these public services, so everything
 * received is size-capped here and validated by online.ts.
 */

export interface RelayHandlers {
  /** Host side: someone broadcast a request to the room. reply() answers its sender only. */
  onRequest?: (rid: string, data: string, reply: (data: string) => void) => void;
  /** A reply to one of our requests. */
  onReply: (rid: string, data: string) => void;
}

export interface Relay {
  isOpen(): boolean;
  /** Broadcast to the room. Dropped if the relay is not open; callers retry. */
  request(rid: string, data: string): void;
  close(): void;
}

/** Opens a relay for one room. `room` is a hex string at least 32 characters long. */
export type RelayFactory = (room: string, handlers: RelayHandlers) => Relay;

/** Anything longer from a relay (bytes for MQTT, characters for trackers) is dropped: real handshake messages are a few KiB. */
const MAX_RELAY_MESSAGE_LENGTH = 32 * 1024;

/** Request ids: 16 characters from [a-z0-9]. */
export const REQUEST_ID_LENGTH = 16;

export function randomId(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

export function relayFor(url: string): RelayFactory {
  return url.includes('mqtt') ? mqttRelay(url) : trackerRelay(url);
}

/* ---------- a WebSocket that reconnects until closed ---------- */

interface Socket {
  send(data: string | Uint8Array<ArrayBuffer>): void;
  isOpen(): boolean;
  /**
   * The service accepted us: reset the reconnect backoff. Not done on connect,
   * so a service that keeps refusing us is retried less and less often.
   */
  markHealthy(): void;
  /** Drops the current connection; it reconnects after the usual backoff. */
  reconnect(): void;
  close(): void;
}

function reconnectingSocket(
  url: string,
  protocol: string | undefined,
  onOpen: () => void,
  onMessage: (data: ArrayBuffer | string) => void,
  onDown: () => void,
): Socket {
  let ws: WebSocket | null = null;
  let closed = false;
  let delayMs = 1000;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (closed) return;
    try {
      ws = protocol ? new WebSocket(url, protocol) : new WebSocket(url);
    } catch {
      scheduleRetry();
      return;
    }
    ws.binaryType = 'arraybuffer';
    ws.onopen = onOpen;
    ws.onmessage = event => onMessage(event.data as ArrayBuffer | string);
    ws.onclose = () => {
      onDown();
      scheduleRetry();
    };
    ws.onerror = () => ws?.close();
  };
  const scheduleRetry = () => {
    ws = null;
    if (closed) return;
    retry = setTimeout(connect, delayMs);
    delayMs = Math.min(delayMs * 2, 15_000);
  };
  connect();

  return {
    send: data => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(data);
    },
    isOpen: () => ws?.readyState === WebSocket.OPEN,
    markHealthy: () => {
      delayMs = 1000;
    },
    reconnect: () => ws?.close(),
    close: () => {
      closed = true;
      clearTimeout(retry);
      const socket = ws;
      ws = null;
      if (socket) {
        socket.onclose = null;
        socket.close();
      }
    },
  };
}

/* ---------- MQTT ---------- */

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

function mqttString(text: string): number[] {
  const bytes = utf8.encode(text);
  return [bytes.length >> 8, bytes.length & 0xff, ...bytes];
}

function mqttPacket(header: number, body: number[]): Uint8Array<ArrayBuffer> {
  const length: number[] = [];
  let remaining = body.length;
  do {
    let byte = remaining % 128;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    length.push(byte);
  } while (remaining > 0);
  return new Uint8Array([header, ...length, ...body]);
}

const MQTT_KEEPALIVE_S = 30;

/**
 * Requests go to `fuse-frenzy/<room>` as {r, f, d} (request id, sender, data);
 * replies go to `fuse-frenzy/<room>/<sender>` as {r, d}. Only a relay with
 * onRequest subscribes to the room topic, so guests never see each other.
 */
export function mqttRelay(url: string): RelayFactory {
  return (room, handlers) => {
    const me = randomId(16);
    const roomTopic = `fuse-frenzy/${room.slice(0, 32)}`;
    const myTopic = `${roomTopic}/${me}`;
    let subscribed = false;
    let buffer = new Uint8Array(0);
    let ping: ReturnType<typeof setInterval> | undefined;
    let awaitingPong = false;

    const publish = (topic: string, message: object) =>
      socket.send(mqttPacket(0x30, [...mqttString(topic), ...utf8.encode(JSON.stringify(message))]));

    const onPublish = (topic: string, payload: string) => {
      let message: { r?: unknown; f?: unknown; d?: unknown };
      try {
        message = JSON.parse(payload);
      } catch {
        return;
      }
      const { r: rid, f: from, d: data } = message;
      if (typeof rid !== 'string' || typeof data !== 'string') return;
      if (topic === myTopic) {
        handlers.onReply(rid, data);
      } else if (topic === roomTopic && handlers.onRequest && typeof from === 'string' && from !== me) {
        if (!/^[a-z0-9]{1,32}$/.test(from)) return;
        handlers.onRequest(rid, data, reply => publish(`${roomTopic}/${from}`, { r: rid, d: reply }));
      }
    };

    const onPacket = (header: number, body: Uint8Array) => {
      const type = header >> 4;
      if (type === 2 && body[1] === 0) {
        // CONNACK accepted: subscribe (packet id 1) at QoS 0.
        const topics = handlers.onRequest ? [myTopic, roomTopic] : [myTopic];
        socket.send(mqttPacket(0x82, [0, 1, ...topics.flatMap(topic => [...mqttString(topic), 0])]));
      } else if (type === 9) {
        // SUBACK: a return code of 0x80 or more means the broker refused that topic.
        if (body.subarray(2).every(code => code < 0x80)) {
          subscribed = true;
          socket.markHealthy();
        } else {
          socket.reconnect();
        }
      } else if (type === 13) {
        awaitingPong = false; // PINGRESP
      } else if (type === 3) {
        const topicLength = ((body[0] ?? 0) << 8) | (body[1] ?? 0);
        const topic = fromUtf8.decode(body.subarray(2, 2 + topicLength));
        const qos = (header >> 1) & 3;
        const payloadStart = 2 + topicLength + (qos > 0 ? 2 : 0);
        onPublish(topic, fromUtf8.decode(body.subarray(payloadStart)));
      }
    };

    const onMessage = (data: ArrayBuffer | string) => {
      if (typeof data === 'string') return;
      const joined = new Uint8Array(buffer.length + data.byteLength);
      joined.set(buffer);
      joined.set(new Uint8Array(data), buffer.length);
      buffer = joined;
      // A frame may hold several packets, or part of one.
      for (;;) {
        let length = 0;
        let multiplier = 1;
        let index = 1;
        let byte: number;
        do {
          if (index >= buffer.length) return;
          byte = buffer[index++] as number;
          length += (byte & 0x7f) * multiplier;
          multiplier *= 128;
        } while (byte & 0x80 && index < 5);
        if (length > MAX_RELAY_MESSAGE_LENGTH) {
          // Too big to be ours: don't buffer it, start over on a fresh connection.
          buffer = new Uint8Array(0);
          socket.reconnect();
          return;
        }
        if (buffer.length < index + length) return;
        onPacket(buffer[0] as number, buffer.subarray(index, index + length));
        buffer = buffer.slice(index + length);
      }
    };

    const socket = reconnectingSocket(
      url,
      'mqtt',
      () => {
        buffer = new Uint8Array(0);
        // CONNECT: protocol "MQTT" level 4, clean session, keepalive, client id.
        socket.send(
          mqttPacket(0x10, [
            ...mqttString('MQTT'),
            4,
            0x02,
            MQTT_KEEPALIVE_S >> 8,
            MQTT_KEEPALIVE_S & 0xff,
            ...mqttString(me),
          ]),
        );
        clearInterval(ping);
        awaitingPong = false;
        ping = setInterval(
          () => {
            if (awaitingPong) {
              socket.reconnect(); // no answer to the last ping: the connection is dead
              return;
            }
            awaitingPong = true;
            socket.send(new Uint8Array([0xc0, 0])); // PINGREQ
          },
          (MQTT_KEEPALIVE_S * 1000) / 2,
        );
      },
      onMessage,
      () => {
        subscribed = false;
        clearInterval(ping);
      },
    );

    return {
      isOpen: () => subscribed && socket.isOpen(),
      request: (rid, data) => {
        if (subscribed) publish(roomTopic, { r: rid, f: me, d: data });
      },
      close: () => {
        clearInterval(ping);
        socket.send(new Uint8Array([0xe0, 0])); // DISCONNECT
        socket.close();
      },
    };
  };
}

/* ---------- WebTorrent tracker ---------- */

/** Copies of each request, so the tracker can hand one to every other peer in a full room. */
const TRACKER_FANOUT = 6;
const TRACKER_REANNOUNCE_MS = 30_000;

/**
 * The room is a swarm (info_hash = first 20 hex characters of the room).
 * A request is an announce carrying copies of an "offer"; the tracker hands
 * each copy to a different peer. A reply is an "answer" the tracker routes
 * back to the offer's sender. offer_id is the request id plus a copy index.
 */
export function trackerRelay(url: string): RelayFactory {
  return (room, handlers) => {
    const me = randomId(20);
    const infoHash = room.slice(0, 20);
    let announced = false;
    let reannounce: ReturnType<typeof setInterval> | undefined;

    const announce = (extra: object) =>
      socket.send(
        JSON.stringify({
          action: 'announce',
          info_hash: infoHash,
          peer_id: me,
          uploaded: 0,
          downloaded: 0,
          numwant: 0,
          offers: [],
          ...extra,
        }),
      );

    const onMessage = (raw: ArrayBuffer | string) => {
      if (typeof raw !== 'string' || raw.length > MAX_RELAY_MESSAGE_LENGTH) return;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }
      if (message.info_hash !== infoHash) return;
      if (!announced) socket.markHealthy();
      announced = true;
      const offerId = message.offer_id;
      if (typeof offerId !== 'string') return;
      const rid = offerId.slice(0, REQUEST_ID_LENGTH);
      const offer = message.offer as { sdp?: unknown } | undefined;
      const answer = message.answer as { sdp?: unknown } | undefined;
      const from = message.peer_id;
      if (offer && typeof offer.sdp === 'string' && handlers.onRequest && typeof from === 'string') {
        handlers.onRequest(rid, offer.sdp, reply =>
          announce({ to_peer_id: from, offer_id: offerId, answer: { type: 'answer', sdp: reply } }),
        );
      } else if (answer && typeof answer.sdp === 'string') {
        handlers.onReply(rid, answer.sdp);
      }
    };

    const socket = reconnectingSocket(
      url,
      undefined,
      () => {
        announce({ event: 'started' });
        clearInterval(reannounce);
        reannounce = setInterval(() => announce({}), TRACKER_REANNOUNCE_MS);
      },
      onMessage,
      () => {
        announced = false;
        clearInterval(reannounce);
      },
    );

    return {
      isOpen: () => announced && socket.isOpen(),
      request: (rid, data) => {
        if (!socket.isOpen()) return;
        const offers = Array.from({ length: TRACKER_FANOUT }, (_, copy) => ({
          offer_id: rid + String(copy).padStart(20 - rid.length, '0'),
          offer: { type: 'offer', sdp: data },
        }));
        announce({ numwant: TRACKER_FANOUT, offers });
      },
      close: () => {
        clearInterval(reannounce);
        if (socket.isOpen()) announce({ event: 'stopped' });
        socket.close();
      },
    };
  };
}
