/*
 * Entry point: menus, session state, the HUD and the two loops.
 *   - Simulation loop: fixed 60 Hz timer, runs simulateStep on the
 *     authoritative machine and, when hosting, shares snapshots.
 *   - Render loop: requestAnimationFrame, draws whatever snapshot is current.
 */

import './styles.css';
import {
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MODE,
  type Mode,
  ONLINE,
  PLAYER_COLOR_NAMES,
  PLAYER_COLORS,
  sanitizeName,
} from './config';
import {
  currentRoomCode,
  detectOnlineSupport,
  findHost,
  hostLastSeen,
  hostSnapshot,
  isInRoom,
  isValidRoomCode,
  joinedRoomAt,
  joinRoom,
  leaveRoom,
  myPeerId,
  onlineGuests,
  publishInput,
  publishSnapshot,
  randomRoomCode,
  readGuestIntent,
} from './net/online';
import { createRound, encodeSnapshot, simulateStep } from './sim/simulation';
import type { Player, Round, Seat, SnapshotView, WireSnapshot } from './types';
import {
  bindInputHandlers,
  currentDirection,
  type LocalSlot,
  localBombPresses,
  readLocalIntent,
  resetLocalBombPresses,
  setLocalInputListener,
} from './ui/input';
import { decodeSnapshot, drawFrame, initRenderer, resetDisplayPositions } from './ui/render';

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id} in index.html`);
  return element as T;
}

let mode: Mode | null = null; // null while the menu is shown
let round: Round | null = null; // the round in progress (host and local modes only)
let wins = [0, 0, 0, 0]; // rounds won per seat this session

/* ---------- sessions ---------- */

function showGameScreen(): void {
  $('menu').hidden = true;
  $('game').hidden = false;
  $('pad').classList.add('on');
}

function showMenu(): void {
  leaveRoom();
  mode = null;
  round = null;
  resetDisplayPositions();
  $('menu').hidden = false;
  $('game').hidden = true;
}

function beginLocalSession(localMode: typeof MODE.SOLO | typeof MODE.DUO): void {
  mode = localMode;
  wins = [0, 0, 0, 0];
  showGameScreen();
  startRound();
}

async function beginOnlineSession(asHost: boolean): Promise<void> {
  const code = asHost ? randomRoomCode() : $<HTMLInputElement>('code').value.trim().toUpperCase();
  if (!isValidRoomCode(code)) {
    $('net').textContent = `Type the ${ONLINE.codeLength}-character room code.`;
    return;
  }

  setOnlineButtonsEnabled(false);
  try {
    const role = asHost ? MODE.HOST : MODE.GUEST;
    await joinRoom(code, role, playerName());
    mode = role;
    round = null;
    wins = [0, 0, 0, 0];
    resetLocalBombPresses(0);
    resetDisplayPositions();
    showGameScreen();
  } catch (error) {
    const reason = (error as { code?: string } | null)?.code ?? 'error';
    $('net').textContent = `Could not join the room (${reason}). Try again.`;
    leaveRoom();
  }
  setOnlineButtonsEnabled(true);
}

const playerName = (): string =>
  $<HTMLInputElement>('name').value.trim().slice(0, MAX_NAME_LENGTH) || 'Player';

function setOnlineButtonsEnabled(enabled: boolean): void {
  $<HTMLButtonElement>('host').disabled = !enabled;
  $<HTMLButtonElement>('join').disabled = !enabled;
}

/** Fill the seats for the current mode (humans first, then bots) and start a round. */
function startRound(): void {
  const local = (slot: LocalSlot) =>
    ({ kind: 'local', id: slot, bombPresses: localBombPresses(slot) }) as const;
  let seats: Seat[];
  if (mode === MODE.SOLO) {
    seats = [{ ...local(0), name: 'You' }];
  } else if (mode === MODE.DUO) {
    seats = ([0, 1] as const).map(slot => ({ ...local(slot), name: PLAYER_COLOR_NAMES[slot] }));
  } else if (mode === MODE.HOST) {
    seats = [
      { ...local(0), name: playerName() },
      ...onlineGuests().map(
        (guest): Seat => ({
          kind: 'net',
          id: guest.peer,
          name: sanitizeName(guest.presence.n),
          bombPresses: Number(guest.presence.b) || 0,
        }),
      ),
    ];
  } else {
    return; // guests never start rounds
  }

  while (seats.length < MAX_PLAYERS) {
    seats.push({ name: `Bot ${PLAYER_COLOR_NAMES[seats.length]}`, kind: 'bot' });
  }
  round = createRound(seats, { endWhenNoHumans: mode === MODE.SOLO });
}

/* ---------- simulation loop ---------- */

function readIntent(player: Player) {
  return player.kind === 'local'
    ? readLocalIntent(player.id as LocalSlot)
    : readGuestIntent(String(player.id));
}

let lastTickAt = performance.now();
let lastSnapshotAt = 0;

function tick(): void {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastTickAt) / 1000); // clamp so a stall can't skip through walls
  lastTickAt = now;

  if (round && mode !== MODE.GUEST) {
    const roundEnded = simulateStep(round, dt, readIntent);
    if (roundEnded && round.winner >= 0) wins[round.winner] = (wins[round.winner] ?? 0) + 1;
  }

  if (mode === MODE.HOST && isInRoom() && now - lastSnapshotAt > ONLINE.snapshotIntervalMs) {
    lastSnapshotAt = now;
    publishSnapshot(round ? encodeSnapshot(round, wins) : null);
  }
}

/* ---------- HUD ---------- */

function updateHud(view: SnapshotView | null): void {
  let message = statusMessage(view);
  if (view?.suddenDeath && !view.over) message += ' ⚠ Sudden death!';
  $('status').textContent = message;

  const canStart = mode === MODE.HOST ? !round || round.over : mode === MODE.GUEST ? false : !!round?.over;
  const startButton = $<HTMLButtonElement>('start');
  startButton.hidden = mode === MODE.GUEST;
  startButton.disabled = !canStart;
  startButton.textContent = round ? 'Next round' : 'Start round';

  updateScoreboard(view);
}

function statusMessage(view: SnapshotView | null): string {
  const roomCode = currentRoomCode();
  if (mode === MODE.HOST) {
    const playerCount = onlineGuests().length + 1;
    const prefix = `Room code: ${roomCode} · ${playerCount}/${MAX_PLAYERS} players. `;
    if (!round) return `${prefix}Press Start when everyone is in (bots fill empty seats).`;
    return prefix + (round.over ? round.message : '');
  }

  if (mode === MODE.GUEST) {
    if (!findHost()) {
      if (hostLastSeen()) return 'The host left the room.';
      if (Date.now() - joinedRoomAt() > ONLINE.hostSearchTimeoutMs) {
        return `No host found for ${roomCode}. Check the code.`;
      }
      return 'Looking for the host…';
    }
    if (!view) return `In room ${roomCode}. Waiting for the host to start…`;
    if (view.message) return view.message;
    const mySeat = view.players.findIndex(player => player.peerId === myPeerId());
    return mySeat >= 0 ? `You are ${PLAYER_COLOR_NAMES[mySeat]}` : 'Watching: you join next round';
  }

  if (round?.over) return round.message;
  return mode === MODE.SOLO ? 'You are Blue' : 'Blue: WASD + Space · Red: arrows + Enter';
}

let lastScoreboardKey = '';

/** Rebuilds the score line, but only when names, lives or wins change. */
function updateScoreboard(view: SnapshotView | null): void {
  const key = view ? JSON.stringify([view.players.map(p => [p.name, p.alive]), view.wins]) : '';
  if (key === lastScoreboardKey) return;
  lastScoreboardKey = key;

  const entries = view
    ? view.players.map((player, seat) => {
        const entry = document.createElement('span');
        entry.style.color = PLAYER_COLORS[seat] ?? '#fff';
        entry.style.opacity = player.alive ? '1' : '0.4';
        entry.textContent = `${player.name}: ${view.wins[seat]}`; // textContent: names come from other players
        return entry;
      })
    : [];
  $('score').replaceChildren(...entries);
}

/* ---------- render loop ---------- */

/** The snapshot to show this frame: our own round, or the host's latest. */
function currentWireSnapshot(): WireSnapshot | null {
  if (mode === MODE.GUEST) return hostSnapshot();
  return round ? encodeSnapshot(round, wins) : null;
}

function frame(now: number): void {
  if (mode) {
    try {
      const view = decodeSnapshot(currentWireSnapshot());
      updateHud(view);
      const isGuest = mode === MODE.GUEST;
      drawFrame(view, now / 1000, {
        smoothing: isGuest ? 0.3 : 1,
        highlightPeerId: isGuest ? myPeerId() : null,
      });
    } catch {
      $('status').textContent = 'Received bad data from the room.';
    }
  }
  requestAnimationFrame(frame);
}

/* ---------- startup ---------- */

initRenderer($<HTMLCanvasElement>('c'));

$('solo').onclick = () => beginLocalSession(MODE.SOLO);
$('duo').onclick = () => beginLocalSession(MODE.DUO);
$('host').onclick = () => beginOnlineSession(true);
$('join').onclick = () => beginOnlineSession(false);
$('start').onclick = event => {
  (event.currentTarget as HTMLElement).blur(); // so Space drops a bomb instead of clicking the button again
  startRound();
};
$('back').onclick = showMenu;

setLocalInputListener(() => {
  if (mode === MODE.GUEST) publishInput(currentDirection(0), localBombPresses(0));
});
bindInputHandlers(() => mode);

detectOnlineSupport().then(available => {
  if (available) {
    setOnlineButtonsEnabled(true);
    $('net').textContent = 'Online play ready. Friends need access to this page: share it with them first.';
  } else {
    $('net').textContent =
      'Online play is unavailable in this view. Open the published page while signed in. Local modes work.';
  }
});

setInterval(tick, 1000 / 60);
requestAnimationFrame(frame);

/** Read-only view of live state, for end-to-end tests and the browser console. */
declare global {
  interface Window {
    fuseFrenzy?: {
      readonly round: Round | null;
      readonly wins: readonly number[];
      readonly roomCode: string;
    };
  }
}
window.fuseFrenzy = {
  get round() {
    return round;
  },
  get wins() {
    return wins;
  },
  get roomCode() {
    return currentRoomCode();
  },
};
