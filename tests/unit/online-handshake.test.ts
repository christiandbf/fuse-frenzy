import { afterEach, describe, expect, it } from 'vitest';
import { countCandidates, formatDiagnostics } from '../../src/net/diagnostics';
import { createRoom, leaveRoom, MAX_SDP_LENGTH, roomSecrets, seal, unseal } from '../../src/net/online';
import { MAX_MESSAGE_LENGTH } from '../../src/net/peer';
import type { RelayFactory, RelayHandlers } from '../../src/net/relays';

const SDP = [
  'v=0',
  'a=candidate:1 1 udp 2122260223 192.168.1.20 54321 typ host generation 0',
  'a=candidate:2 1 udp 2122194687 abcd.local 54322 typ host',
  'a=candidate:3 1 udp 1686052607 203.0.113.7 61000 typ srflx raddr 192.168.1.20 rport 54321',
  'a=candidate:4 1 udp 41885439 198.51.100.9 3478 typ relay raddr 203.0.113.7 rport 61000',
  'a=candidate:5 1 tcp 1518280447 192.168.1.20 9 typ host tcptype active',
  'a=ice-ufrag:typ host', // not a candidate line
].join('\r\n');

describe('countCandidates', () => {
  it('counts local, public and relay candidates', () => {
    expect(countCandidates(SDP)).toEqual({ local: 3, public: 1, relay: 1 });
  });

  it('counts peer-reflexive as public, and nothing in an empty description', () => {
    expect(countCandidates('a=candidate:9 1 udp 1 1.2.3.4 5 typ prflx')).toEqual({
      local: 0,
      public: 1,
      relay: 0,
    });
    expect(countCandidates('')).toEqual({ local: 0, public: 0, relay: 0 });
  });
});

describe('formatDiagnostics', () => {
  it('reads as one line for both sides', () => {
    const line = formatDiagnostics({
      reason: 'ice-failed',
      iceState: 'failed',
      attempt: 2,
      you: { local: 2, public: 0, relay: 0 },
      host: { local: 1, public: 1, relay: 0 },
    });
    expect(line).toBe(
      'you: local 2 · public 0 · relay 0 / host: local 1 · public 1 · relay 0 · ICE failed (failed)',
    );
  });

  it('says when no answer came', () => {
    const line = formatDiagnostics({
      reason: 'timeout',
      iceState: 'new',
      attempt: 1,
      you: { local: 1, public: 0, relay: 0 },
      host: null,
    });
    expect(line).toContain('host: no answer · timed out');
  });
});

describe('join request size', () => {
  it('fits the longest accepted offer, even barely compressible, in one sealed message', async () => {
    const { key } = await roomSecrets('ABCD');
    let sdp = '';
    while (sdp.length < MAX_SDP_LENGTH) sdp += String.fromCharCode(33 + Math.floor(Math.random() * 94));
    const sealed = await seal(key, { k: 'join', id: 'a'.repeat(16), n: 'x'.repeat(16), sdp });
    expect(sealed.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
    expect((await unseal(key, sealed))?.sdp).toBe(sdp);
  });
});

describe('Host', () => {
  afterEach(() => {
    leaveRoom();
    delete (globalThis as { window?: unknown }).window;
  });

  it('replies "rejected" to an offer that is too long', async () => {
    let host: RelayHandlers | undefined;
    const relay: RelayFactory = (_room, handlers) => {
      host = handlers;
      return { isOpen: () => true, request: () => {}, close: () => {} };
    };
    (globalThis as { window?: unknown }).window = { fuseFrenzyNet: { relays: [relay], iceServers: [] } };

    const code = await createRoom();
    const { key } = await roomSecrets(code);
    const join = await seal(key, {
      k: 'join',
      id: 'b'.repeat(16),
      n: 'Luis',
      sdp: 'x'.repeat(MAX_SDP_LENGTH + 1),
    });
    const reply = await new Promise<string>(resolve => host?.onRequest?.('r'.repeat(16), join, resolve));
    expect(await unseal(key, reply)).toEqual({ k: 'rejected' });
  });
});
