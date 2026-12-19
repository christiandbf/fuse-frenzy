# Fuse Frenzy

Bomberman-style arena: up to 4 players on one device, up to 8 online. TypeScript + Canvas, built with Vite. No runtime dependencies.

## Quick start

Requires Node (version in `.nvmrc`; `nvm use`).

```sh
npm install
npm run dev        # dev server with hot reload
npm run build      # typecheck, then build dist/index.html
npm run preview    # serve the build
```

The build is **one self-contained page**, `dist/index.html`, with all JS and CSS inlined (`vite-plugin-singlefile`) the tab icon inlined as a `data:` URL, and the title logo inlined as markup (the `inlineIcon` plugin in `vite.config.ts`).
Open it straight from disk (`file://`) or host it anywhere static. CI publishes it to GitHub Pages on every push to `main` (one-time setup: repo Settings → Pages → Source: "GitHub Actions"). Solo and same-keyboard modes work offline.

### Install it as an app

The hosted game can be installed: use **Install the game** on the menu (Chrome, Edge), or Share → Add to Home Screen on iPhone and iPad. After one online visit, Solo and two-player games start with no connection. Online it always loads the newest version, unless the network takes over 3 seconds. This comes from the files in `public/`, published beside `index.html`; the page works without them. Why: `docs/adr/0003-installable-hosted-game.md`.

## Scripts

| Script                            | What it does                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------ |
| `npm run dev`                     | Vite dev server with hot module reload                                         |
| `npm run build`                   | Typecheck, then build `dist/index.html`                                        |
| `npm run typecheck`               | `tsc` on the whole project, plus `tsconfig.sim.json` (see Architecture)        |
| `npm run lint` / `npm run format` | Biome: check / fix formatting, lint and import order                           |
| `npm test`                        | Vitest unit tests for the simulation and bots (headless, ~7 s)                 |
| `npm run test:soak`               | Adds all-bot soak tests: 200 four-bot rounds, 100 eight-bot (~2.5 min)         |
| `npm run test:e2e`                | Playwright: builds, serves, plays online rooms (local relay stand-in) and solo |
| `npm run test:e2e:live`           | Playwright: a host and guest connect via the real relays, and TURN if set      |
| `npm run check`                   | typecheck + lint + unit tests                                                  |

CI (`.github/workflows/ci.yml`) runs typecheck, lint, unit and E2E tests on every push and PR, uploads `dist/index.html`, and deploys it to GitHub Pages from `main`.

## Files

| File                          | What it does                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.html`                  | Markup: menu (with Advanced options), canvas, touch pad, mute button. Loads `src/main.ts`.                                                                                                        |
| `src/icon.svg`                | Tab icon and title logo: a lit bomb on grass. The build embeds it as a `data:` URL for the tab and as markup for the title, so CSS can animate its `bomb`, `spark` and `glow` (`vite.config.ts`). |
| `src/styles.css`              | Layout, menu card and title, touch pad, mute button, and the menu animations (off under reduced motion).                                                                                          |
| `src/config.ts`               | Constants and their types: board sizes, tiles, directions, colours, tuning (`RULES`), game options, modes.                                                                                        |
| `src/wire.ts`                 | Compact snapshot pieces shared by encoder and decoder: open tiles, packed bombs, flame bitmap, Elimination marks. No DOM.                                                                         |
| `src/types.ts`                | Shared shapes: `Round`, `Player`, `Bomb`, `Intent`, `WireSnapshot`, `SnapshotView`.                                                                                                               |
| `src/sim/board.ts`            | Board queries (`blastTiles`, `isWalkable`…), `placeBomb`, sudden-death order. No DOM.                                                                                                             |
| `src/sim/simulation.ts`       | Game rules: `createRound`, `simulateStep`, `encodeSnapshot`. No DOM.                                                                                                                              |
| `src/sim/bot.ts`              | Bot AI (`chooseBotMove`). No DOM.                                                                                                                                                                 |
| `src/net/online.ts`           | Rooms: create, join, leave, handshake encryption. The only `src/net/` module `main.ts` imports.                                                                                                   |
| `src/net/peer.ts`             | One WebRTC connection: state and control data channels, heartbeat.                                                                                                                                |
| `src/net/diagnostics.ts`      | Why a Guest's direct connection failed: candidate counts from both descriptions, as one line for the status bar.                                                                                  |
| `src/net/relays.ts`           | Handshake relays: minimal MQTT and WebTorrent-tracker clients over WebSocket.                                                                                                                     |
| `src/ui/input.ts`             | Keyboard and touch controls for the two local players, and `M` to mute during play.                                                                                                               |
| `src/ui/render.ts`            | Canvas drawing from a decoded snapshot.                                                                                                                                                           |
| `src/ui/sound-events.ts`      | Which sounds play: compares the last two decoded snapshots (steps, bombs, explosions, power-ups collected…).                                                                                      |
| `src/ui/audio.ts`             | Sound effects synthesised with Web Audio, and the mute setting.                                                                                                                                   |
| `src/ui/options-form.ts`      | The menu's Advanced options form (board, bots, power-ups), saved in `localStorage`.                                                                                                               |
| `src/ui/install.ts`           | The menu's Install button, the Add to Home Screen hint on iPhone and iPad, and registering the service worker.                                                                                    |
| `src/ui/menu-sounds.ts`       | Button hover/Tab and click sounds, the 🔊 mute button, and unlocking audio on the first gesture.                                                                                                  |
| `src/main.ts`                 | Menus, HUD, sessions, the simulation loop and the render loop.                                                                                                                                    |
| `public/sw.js`                | Service worker: newest version first, the saved copy when the network fails or is slow.                                                                                                           |
| `public/manifest.webmanifest` | The installed app's name, colours and icons.                                                                                                                                                      |
| `public/icons/`               | PNG exports of `src/icon.svg`; export them again if it changes. The maskable and Apple ones have square corners, with the bomb at 80% and 90% size so cropping never cuts it.                     |
| `tests/unit/`                 | Vitest tests.                                                                                                                                                                                     |
| `tests/e2e/`                  | Playwright tests (real WebRTC, with a BroadcastChannel stand-in for the relays).                                                                                                                  |
| `GLOSSARY.md`                 | Domain terms: Room, Room code, Host, Guest, Spectator, Round, Celebration, Elimination, Seat, Bot, Idle robot, Board, Bomb, Flame, Power-up, Kick, Shove, Sudden death.                           |
| `docs/adr/`                   | Architecture decisions.                                                                                                                                                                           |

To tweak gameplay (fuse time, power-up odds, sudden death timing…), edit `RULES` in `src/config.ts`.

Players pick per-game options under **Advanced options** on the menu: board size (Normal 15×13 or Large 19×15), how many bots (fill to 4 Seats, or 0-7), which power-ups drop and how often. Solo and two-on-one-keyboard games seat at most 4 and always have an opponent; a Room seats up to 8, keeps the options it was created with, and seats every human before bots.

## Architecture

- **Headless rules.** `src/sim/` never touches the DOM. `tsconfig.sim.json` compiles it without DOM types, so `npm run typecheck` fails if it ever does.
- **Explicit state.** A round is a plain `Round` object from `createRound(seats, { endWhenNoHumans, options, rng })`; every sim function takes it as its first argument. Randomness comes from `round.rng`, so tests pass a seeded generator.
- **Host-authoritative.** Only the host (or the local machine in solo/duo) runs `simulateStep(round, dt, readIntent)` at 60 Hz. Guests send inputs and render snapshots.
- **One render path.** Every mode draws through `encodeSnapshot` → `decodeSnapshot` → `drawFrame`, so what the host sees is what guests see.
- **Intents.** The simulation asks `readIntent(player)` for each human's `{direction, bombPresses}`. Local players come from `ui/input.ts`, guests from `net/online.ts`. A bomb drops when the press counter changes.
- **Grid model.** Tiles: `#` wall, `+` crate, `.` floor, `B/R/S/K/H` power-ups (bomb count, range, speed, Kick, Shove). Players move from tile to tile with interpolation (`movePlayer`).
- **Bots.** `chooseBotMove` uses breadth-first search to escape danger, collect power-ups, or reach a bomb spot with a safe retreat.
- **Sudden death.** After 90 s walls close in along `round.suddenDeathTiles`, ring by ring, taking the same time (`RULES.suddenDeathSeconds`) on either board.
- **Eliminations.** A robot caught by a Flame or a sudden-death wall is drawn grey with ✕ eyes where it was caught for `RULES.eliminationMarkSeconds` (`player.eliminatedAt`, sent as the snapshot's `e`), and each Elimination has its own sound. If the Round goes on, the Power-ups the robot gained scatter onto random free floor (`scatterPowerUps`), drawn from `round.rng`.
- **Celebrations.** When a Round has a winner, the board first holds still on the final Elimination for `RULES.eliminationPauseSeconds` (`round.overSeconds`), so everyone sees how it ended. Then every Flame and Bomb is cleared, the board dims, and the winner has `RULES.celebrationPickSeconds` to pick a Celebration with a fresh press of their own direction keys (↑ Shush, → Knee slide, ↓ Calm down, ← Robot dance); a key still held from play doesn't count, and Robot dance plays if nothing is picked. A winning Bot picks at random. The pick is sim state (`round.celebration`), so it reaches Guests in the snapshot (`ce`) and a Guest picks with the input they already send; the animation is drawn from it in `render.ts`. Next round unlocks `RULES.celebrationSeconds` after the Celebration starts (`nextRoundReady`).
- **Sound.** Game sounds come from comparing consecutive decoded snapshots (`soundEvents`), so every mode hears the same events with nothing added to the snapshot. Sounds are synthesised in code (no audio files) and unlock on the first click or key press; the mute choice is saved in `localStorage`.
- **Test hooks.** `window.fuseFrenzy` exposes the live `round`, `wins`, `roomCode` and the latest `sounds` events (read-only) for E2E tests and the console. E2E tests set `window.fuseFrenzyNet` before the page loads to swap the public relays and ICE servers for a local stand-in (see `src/net/online.ts`).

## Online protocol

No game server. The Host and each Guest connect directly over WebRTC; free public relays carry only the handshake, and a TURN server forwards game traffic only for pairs that can't connect directly. Why: `docs/adr/0001-serverless-webrtc-online-play.md` and `docs/adr/0002-turn-from-metered-open-relay.md`. Details are in the header comments of `src/net/`.

- **Finding each other.** From the Room code, both sides derive a relay room name (SHA-256) and an AES-GCM key (PBKDF2). The Guest broadcasts an encrypted `{k:'join', id, n:name, sdp}` on every relay in `ONLINE.relays` (2 MQTT brokers and 2 WebTorrent trackers) until the Host answers `{k:'answer', sdp}`; while it answers `{k:'full'}`, the Guest keeps asking. An offer the Host can't use (over 12000 characters, or malformed) gets `{k:'rejected'}`. A new Host first checks with `{k:'probe'}` that no other Host has its code.
- **Connecting.** STUN servers in `ONLINE.iceServers` find public addresses. Each side gathers its addresses until done, 500 ms after the first public one, or 6 s at most, then sends one description (no trickle). If the direct connection fails, the Guest tries once more with a fresh offer, then shows why: how many local, public and relay addresses each side offered, and how ICE ended (`src/net/diagnostics.ts`; also logged to the console on both sides and exposed as `window.fuseFrenzy.diagnostics`).
- **TURN.** For networks that block direct connections, the published build relays through Metered Open Relay's free plan (`docs/adr/0002-turn-from-metered-open-relay.md`). It's set when building, with `TURN_URLS` (comma-separated), `TURN_USERNAME` and `TURN_CREDENTIAL`; CI passes them from repo secrets of the same names. A build without them has no TURN. The credentials are readable by anyone who opens the page; once the monthly quota is used up, relayed pairs fail again until the next month.
- **Playing.** Two data channels per Guest. _State_ (unordered, never resent): the Host's `{q:seq, s:snapshot}` about every 60 ms (~400 bytes with four players, under 1 KiB at worst with eight on a Large board; keys documented on `encodeSnapshot`, packing in `src/wire.ts`). The snapshot carries the Room's options too, so Guests learn the board size from it; before the first round the Host sends `{q:seq, s:null, o:options}` instead, so waiting Guests can see the options. The Guest sends `{q:seq, d:direction 0-4, b:bomb counter}`, resent every 100 ms. _Control_ (reliable): `{t:'bye'}` when leaving. A heartbeat drops a silent peer after 4 s.
- **Rooms.** Up to 7 Guests, seated in the order they connected; an 8th is told the room is full and keeps asking until another Guest leaves. A Guest who joins mid-round is a Spectator until the next round. A Guest who drops mid-round leaves an Idle robot (it stands still, doesn't count toward the last one standing, can't win) until the round ends, and is told to join again. When the Host leaves, the Room ends.
- **Untrusted input.** Handshakes are checked in `online.ts`, Guest input in `readGuestIntent`, snapshots in `decodeSnapshot`; names are only ever rendered as text.
- **Swapping the transport.** Reimplement `src/net/` behind the exports of `online.ts`. Relay URLs and ICE servers are plain config in `ONLINE`.

## Known limitations

- Host tab must stay in the foreground (timers are throttled in background tabs).
- No client-side prediction, so guests see about one network round trip of input lag.
- Snapshot state is sent in full each tick, with no delta compression.
- About 15-25% of all-bot rounds end in a draw during sudden death.
- Some network pairs (symmetric NAT, carrier-grade NAT on mobile data, strict corporate Wi-Fi) only connect through TURN, which is limited to the free plan's monthly quota and is absent from builds without the `TURN_*` settings. The failure message shows the address counts for both sides: "public 0" on a side means its STUN lookup failed; "relay 0" on a side means it got no TURN address (no TURN configured, quota used up, or TURN blocked), and pairs with no relay address can only connect directly.
- The public relays are best-effort services. If all four are down, nobody can join (games in progress continue). `npm run test:e2e:live` checks them.
- The Room code is short, so handshake encryption only deters casual snooping; game traffic itself is always encrypted by WebRTC.
