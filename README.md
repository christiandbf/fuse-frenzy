# Fuse Frenzy

Bomberman-style arena, 1-4 players. TypeScript + Canvas, built with Vite. No runtime dependencies.

## Quick start

Requires Node (version in `.nvmrc`; `nvm use`).

```sh
npm install
npm run dev        # dev server with hot reload
npm run build      # typecheck, then build dist/index.html
npm run preview    # serve the build
```

The build is **one self-contained file**, `dist/index.html`, with all JS and CSS inlined (`vite-plugin-singlefile`).
Open it straight from disk (`file://`) or publish it as a single artifact page. Solo and same-keyboard modes work offline.

## Scripts

| Script                            | What it does                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `npm run dev`                     | Vite dev server with hot module reload                                           |
| `npm run build`                   | Typecheck, then build `dist/index.html`                                          |
| `npm run typecheck`               | `tsc` on the whole project, plus `tsconfig.sim.json` (see Architecture)          |
| `npm run lint` / `npm run format` | Biome: check / fix formatting, lint and import order                             |
| `npm test`                        | Vitest unit tests for the simulation and bots (headless, ~7 s)                   |
| `npm run test:soak`               | Adds a 200-round all-bot soak test (~1 min)                                      |
| `npm run test:e2e`                | Playwright: builds, serves, plays an online host/guest exchange and a solo round |
| `npm run check`                   | typecheck + lint + unit tests                                                    |

CI (`.github/workflows/ci.yml`) runs typecheck, lint, unit and E2E tests on every push and PR, and uploads `dist/index.html`.

## Files

| File                    | What it does                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `index.html`            | Markup: menu, canvas, touch pad. Loads `src/main.ts`.                                            |
| `src/styles.css`        | Layout and touch pad.                                                                            |
| `src/config.ts`         | Constants and their types: board size, tiles, directions, colours, game tuning (`RULES`), modes. |
| `src/types.ts`          | Shared shapes: `Round`, `Player`, `Bomb`, `Intent`, `WireSnapshot`, `SnapshotView`.              |
| `src/sim/board.ts`      | Board queries (`blastTiles`, `isWalkable`…), `placeBomb`, sudden-death order. No DOM.            |
| `src/sim/simulation.ts` | Game rules: `createRound`, `simulateStep`, `encodeSnapshot`. No DOM.                             |
| `src/sim/bot.ts`        | Bot AI (`chooseBotMove`). No DOM.                                                                |
| `src/net/online.ts`     | Room join/leave and presence: the only module that talks to the network.                         |
| `src/net/claude.d.ts`   | Types for the claude.ai `room` capability (`window.claude`).                                     |
| `src/ui/input.ts`       | Keyboard and touch controls for the two local players.                                           |
| `src/ui/render.ts`      | Canvas drawing from a decoded snapshot.                                                          |
| `src/main.ts`           | Menus, HUD, sessions, the simulation loop and the render loop.                                   |
| `tests/unit/`           | Vitest tests.                                                                                    |
| `tests/e2e/`            | Playwright tests (with a BroadcastChannel stand-in for the room).                                |

To tweak gameplay (fuse time, power-up odds, sudden death timing…), edit `RULES` in `src/config.ts`.

## Architecture

- **Headless rules.** `src/sim/` never touches the DOM. `tsconfig.sim.json` compiles it without DOM types, so `npm run typecheck` fails if it ever does.
- **Explicit state.** A round is a plain `Round` object from `createRound(seats, { endWhenNoHumans, rng })`; every sim function takes it as its first argument. Randomness comes from `round.rng`, so tests pass a seeded generator.
- **Host-authoritative.** Only the host (or the local machine in solo/duo) runs `simulateStep(round, dt, readIntent)` at 60 Hz. Guests send inputs and render snapshots.
- **One render path.** Every mode draws through `encodeSnapshot` → `decodeSnapshot` → `drawFrame`, so what the host sees is what guests see.
- **Intents.** The simulation asks `readIntent(player)` for each human's `{direction, bombPresses}`. Local players come from `ui/input.ts`, guests from `net/online.ts`. A bomb drops when the press counter changes.
- **Grid model.** Tiles: `#` wall, `+` crate, `.` floor, `B/R/S` power-ups (bomb count, range, speed). Players move from tile to tile with interpolation (`movePlayer`).
- **Bots.** `chooseBotMove` uses breadth-first search to escape danger, collect power-ups, or reach a bomb spot with a safe retreat.
- **Sudden death.** After 90 s walls close in along `SUDDEN_DEATH_TILES`.
- **Debug hook.** `window.fuseFrenzy` exposes the live `round`, `wins` and `roomCode` (read-only) for E2E tests and the console.

## Online protocol

Uses the claude.ai artifact `room` capability (`claude.use("room")`), via `room.join('ff-<code>')`.

- Guest presence: `{role:'guest', n:name, d:direction 0-4, b:bomb counter, at:joinTime}`.
- Host presence: `{role:'host', s:snapshot}` published about every 60 ms (~400 bytes; presence limit is 4 KiB). Snapshot keys are documented on `encodeSnapshot`.
- Guest data is validated in `readGuestIntent` and `decodeSnapshot`; names are only ever rendered as text.
- To port to another transport (WebSocket, WebRTC), reimplement `src/net/online.ts` and keep its exports.

The published artifact must declare `capabilities: {room: {}}`. Outside claude.ai, `window.claude` is absent and online buttons stay disabled.

## Known limitations

- Host tab must stay in the foreground (timers are throttled in background tabs).
- No client-side prediction, so guests see about one network round trip of input lag.
- Snapshot state is sent in full each tick, with no delta compression.
- About 15-25% of all-bot rounds end in a draw during sudden death.
- The innermost sudden-death row lists two tiles twice (harmless: they just become walls again).
- Not tested over a real network.
