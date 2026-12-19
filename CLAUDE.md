# Fuse Frenzy

Grid bomb-arena game, up to 4 players on one device or 8 online, TypeScript + Canvas. `README.md` holds the file map, architecture and online protocol: read it before changing anything beyond one module.

## Done means green

- Every change: `npm run check` (typecheck, lint, unit tests).
- Touching `src/main.ts`, `src/ui/`, `src/net/`, `public/`, `index.html` or the build: also `npm run test:e2e`.
- Touching `src/net/` or `ONLINE` relays and ICE servers: also `npm run test:e2e:live` (real public relays; needs the internet, not run in CI).
- Touching rules or bots (`src/sim/`, `RULES` in `src/config.ts`): also `npm run test:soak`.
- `npm run format` fixes Biome lint and import-order complaints; run it before `check`.

## Invariants

These hold the design together; the checks catch only some of them.

- **Headless sim.** `src/sim/` is pure logic on a plain `Round` passed as the first argument. `tsconfig.sim.json` fails the typecheck if it reaches for the DOM.
- **Seeded randomness.** Every random draw in the sim comes from `round.rng`, so tests replay exactly.
- **One network seam.** `src/net/` is the only code that talks to the network, and `src/net/online.ts` is its single entry point: `main.ts` imports nothing else from `src/net/`. The one exception is `public/sw.js`, which only fetches the game's own files. There is no game server: Host and Guests connect directly over WebRTC, and public relays carry only the encrypted handshake (`docs/adr/0001-serverless-webrtc-online-play.md`).
- **One render path.** Every mode draws via `encodeSnapshot` → `decodeSnapshot` → `drawFrame`. A new piece of visible state goes into the snapshot, and the snapshot stays under ~1 KiB so it fits one network packet (~400 bytes with four players; a unit test checks the eight-player worst case): it travels on a channel that never resends, so a split message is lost whole if any piece is.
- **Untrusted peers.** Everything from the network is validated: handshakes in `online.ts`, Guest input in `readGuestIntent`, snapshots in `decodeSnapshot`. Player names reach the page only as text (`textContent`, canvas `fillText`).
- **Self-contained page.** `dist/index.html` is the complete game and runs from `file://`: zero runtime dependencies, no fetched assets or fonts. The files from `public/` (manifest, icons, service worker) only make the hosted copy installable and able to start offline: the game must never depend on them (`docs/adr/0003-installable-hosted-game.md`).
- **Test hooks.** E2E tests read `window.fuseFrenzy` (`round`, `wins`, `roomCode`, `sounds`), and swap the public relays for a local stand-in through `window.fuseFrenzyNet`; keep both shapes when refactoring.

## Repo conventions

- Gameplay tuning lives in `RULES` (`src/config.ts`); change numbers there, not inline.
- Skills live in `.agents/skills/`; `.claude/skills/` holds symlinks to them, and `skills-lock.json` pins their versions. Edit the `.agents/` copy.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for christiandbf/fuse-frenzy (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
