# Serverless online play: WebRTC with handshakes over public relays

Online play used to run on the claude.ai artifact `room` capability, which tied it to one host platform. We replaced it with direct WebRTC data channels between the Host and each Guest. The handshake travels over free, anonymous public relays (MQTT brokers and WebTorrent trackers, both families at once), found by the Room code, with public STUN servers for address discovery. This keeps the 4-character Room code, needs no server we run and no account anywhere, and keeps the build a single self-contained file.

## Considered Options

- **Copy-paste handshake blobs** (truly no signaling server): rejected because each Guest needs two ~200-character pastes, so there is no typeable Room code.
- **Hosted backend** (Firebase, Supabase, PeerJS cloud): rejected for the account, keys and vendor lock-in.
- **Nostr relays for signaling**: rejected because they need secp256k1 Schnorr signatures, which WebCrypto lacks; with zero runtime dependencies we would have to hand-write that cryptography.

## Consequences

- Some network pairs (symmetric NAT, carrier-grade NAT, strict corporate networks) cannot connect directly. ADR 0002 adds a TURN fallback for them.
- The public relays are best-effort services with no uptime guarantee. Using several at once, with their addresses in `ONLINE` config, is the mitigation; `npm run test:e2e:live` checks that they still work.
- Handshake messages on public relays are encrypted with a key derived from the Room code. This only deters casual snooping, because there are about 923k codes. Game traffic is always encrypted by WebRTC itself.
- The claude.ai artifact page no longer offers online play; GitHub Pages is the main way to share the game.
