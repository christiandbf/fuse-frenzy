# Fuse Frenzy

Grid bomb-arena game, 1-4 players, TypeScript + Canvas. `README.md` holds the file map, architecture and online protocol: read it before changing anything beyond one module.

## Done means green

- Every change: `npm run check` (typecheck, lint, unit tests).
- Touching `src/main.ts`, `src/ui/`, `src/net/`, `index.html` or the build: also `npm run test:e2e`.
- Touching rules or bots (`src/sim/`, `RULES` in `src/config.ts`): also `npm run test:soak`.
- `npm run format` fixes Biome lint and import-order complaints; run it before `check`.

## Invariants

These hold the design together; the checks catch only some of them.

- **Headless sim.** `src/sim/` is pure logic on a plain `Round` passed as the first argument. `tsconfig.sim.json` fails the typecheck if it reaches for the DOM.
- **Seeded randomness.** Every random draw in the sim comes from `round.rng`, so tests replay exactly.
- **One network seam.** `src/net/online.ts` is the only module that talks to the network; keep its exports stable so the transport stays swappable.
- **One render path.** Every mode draws via `encodeSnapshot` → `decodeSnapshot` → `drawFrame`. A new piece of visible state goes into the snapshot, and the snapshot stays well under the 4 KiB presence limit (~400 bytes today).
- **Untrusted guests.** Guest presence is validated in `readGuestIntent` and `decodeSnapshot`; player names reach the page only as text (`textContent`, canvas `fillText`).
- **Single self-contained file.** The build is one `dist/index.html` that runs from `file://`: zero runtime dependencies, no fetched assets or fonts.
- **Test hook.** E2E tests read `window.fuseFrenzy` (`round`, `wins`, `roomCode`); keep that shape when refactoring `main.ts`.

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
