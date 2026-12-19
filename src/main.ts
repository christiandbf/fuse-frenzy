/*
 * Entry point: menus, session state, the HUD and the two loops.
 *   - Simulation loop: fixed 60 Hz timer, runs simulateStep on the
 *     authoritative machine and, when hosting, shares snapshots.
 *   - Render loop: requestAnimationFrame, draws whatever snapshot is current.
 */

import './styles.css';
import {
  botsToSeat,
  DEFAULT_OPTIONS,
  decodeOptions,
  describeOptions,
  encodeOptions,
  type GameOptions,
  MAX_LOCAL_PLAYERS,
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MIN_PLAYERS,
  MODE,
  type Mode,
  ONLINE,
  PLAYER_COLOR_NAMES,
  PLAYER_COLORS,
  sanitizeName,
} from './config';
import {
  type ConnectionDiagnostics,
  createRoom,
  currentRoomCode,
  formatDiagnostics,
  guestDiagnostics,
  guestStatus,
  hostLobbyOptions,
  hostSnapshot,
  isInRoom,
  isValidRoomCode,
  joinRoom,
  leaveRoom,
  myPeerId,
  OnlineError,
  onlineGuests,
  onlineSupported,
  publishInput,
  publishSnapshot,
  readGuestIntent,
  relaysReachable,
} from './net/online';
import { createRound, encodeSnapshot, nextRoundReady, simulateStep } from './sim/simulation';
import type { Player, Round, Seat, SnapshotView, WireSnapshot } from './types';
import { playSoundEvents } from './ui/audio';
import {
  bindInputHandlers,
  currentDirection,
  type LocalSlot,
  localBombPresses,
  readLocalIntent,
  resetLocalBombPresses,
  setLocalInputListener,
} from './ui/input';
import { bindInstall, enableOfflineStart } from './ui/install';
import { bindMenuSounds } from './ui/menu-sounds';
import { bindOptionsForm, readOptions } from './ui/options-form';
import { decodeSnapshot, drawFrame, initRenderer, resetDisplayPositions } from './ui/render';
import { type SoundEventKind, soundEvents } from './ui/sound-events';

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id} in index.html`);
  return element as T;
}

let mode: Mode | null = null; // null while the menu is shown
let round: Round | null = null; // the round in progress (host and local modes only)
let options: GameOptions = DEFAULT_OPTIONS; // read from the menu when a session starts, fixed until it ends
let wins = newWins(); // rounds won per seat this session
let lastView: SnapshotView | null = null; // the snapshot drawn last frame, to hear what changed
const recentSounds: SoundEventKind[] = []; // for end-to-end tests
const MAX_RECENT_SOUNDS = 100;
/** A longer gap between frames means the tab was hidden or the menu was shown: what happened meanwhile isn't replayed. */
const MAX_SOUND_GAP_MS = 250;
let lastSoundsAt = 0;

/* ---------- sessions ---------- */

function newWins(): number[] {
  return Array.from({ length: MAX_PLAYERS }, () => 0);
}

function showGameScreen(): void {
  $('menu').hidden = true;
  $('game').hidden = false;
  $('pad').classList.add('on');
}

function showMenu(): void {
  leaveRoom();
  mode = null;
  round = null;
  lastView = null;
  resetDisplayPositions();
  $('menu').hidden = false;
  $('game').hidden = true;
}

function beginLocalSession(localMode: typeof MODE.SOLO | typeof MODE.DUO): void {
  mode = localMode;
  options = localOptions(readOptions(), localMode === MODE.SOLO ? 1 : 2);
  wins = newWins();
  showGameScreen();
  startRound();
}

async function beginOnlineSession(asHost: boolean): Promise<void> {
  const code = $<HTMLInputElement>('code').value.trim().toUpperCase();
  if (!asHost && !isValidRoomCode(code)) {
    $('net').textContent = `Type the ${ONLINE.codeLength}-character room code.`;
    return;
  }

  setOnlineButtonsEnabled(false);
  $('net').textContent = asHost ? 'Creating a room…' : 'Joining…';
  try {
    if (asHost) await createRoom();
    else await joinRoom(code, playerName());
    mode = asHost ? MODE.HOST : MODE.GUEST;
    if (asHost) options = readOptions(); // a Guest gets the Host's options from the snapshots
    round = null;
    wins = newWins();
    resetLocalBombPresses(0);
    resetDisplayPositions();
    showGameScreen();
    $('net').textContent = ONLINE_READY;
  } catch (error) {
    if (!(error instanceof OnlineError)) {
      console.error(error);
      $('net').textContent = 'Something went wrong starting online play. Reload the page and try again.';
    } else {
      $('net').textContent =
        error.reason === 'no-free-code' ? 'Could not find a free room code. Try again.' : NO_RELAYS;
    }
    leaveRoom();
  }
  setOnlineButtonsEnabled(true);
}

/**
 * Options for a game on this device: the bot count becomes the number that
 * will play, at most MAX_LOCAL_PLAYERS Seats in all and always one opponent.
 */
function localOptions(chosen: GameOptions, humans: number): GameOptions {
  const bots = Math.max(MIN_PLAYERS - humans, botsToSeat(chosen.bots, humans, MAX_LOCAL_PLAYERS));
  return { ...chosen, bots };
}

const ONLINE_READY = 'Create a room and share its code, or type a code to join one.';
const NO_RELAYS = "Couldn't reach the online relays. Check your internet connection and try again.";

const playerName = (): string =>
  $<HTMLInputElement>('name').value.trim().slice(0, MAX_NAME_LENGTH) || 'Player';

function setOnlineButtonsEnabled(enabled: boolean): void {
  $<HTMLButtonElement>('host').disabled = !enabled;
  $<HTMLButtonElement>('join').disabled = !enabled;
}

/** Start a round, if the current mode has enough Seats for one and the last round's Celebration has played. */
function startRound(): void {
  if (round && !nextRoundReady(round)) return;
  const seats = seatsForRound();
  if (seats.length < MIN_PLAYERS) return;
  round = createRound(seats, { endWhenNoHumans: mode === MODE.SOLO, options });
}

/** The Seats for the next round: humans first, then as many Bots as the options and free Seats allow. */
function seatsForRound(): Seat[] {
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
          id: guest.id,
          name: sanitizeName(guest.name),
          bombPresses: guest.bombPresses,
        }),
      ),
    ];
  } else {
    return []; // guests never start rounds
  }

  const maxSeats = mode === MODE.HOST ? MAX_PLAYERS : MAX_LOCAL_PLAYERS;
  const bots = botsToSeat(options.bots, seats.length, maxSeats);
  for (let bot = 0; bot < bots; bot++) {
    seats.push({ name: `Bot ${PLAYER_COLOR_NAMES[seats.length]}`, kind: 'bot' });
  }
  return seats;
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
    publishSnapshot(round ? encodeSnapshot(round, wins) : null, encodeOptions(options));
  }
}

/* ---------- HUD ---------- */

function updateHud(view: SnapshotView | null): void {
  let message = statusMessage(view);
  if (view?.suddenDeath && !view.over) message += ' ⚠ Sudden death!';
  $('status').textContent = message;

  const enoughSeats = mode === MODE.HOST ? seatsForRound().length >= MIN_PLAYERS : true;
  const canStart =
    mode === MODE.HOST
      ? (!round || nextRoundReady(round)) && enoughSeats
      : mode === MODE.GUEST
        ? false
        : !!round && nextRoundReady(round);
  const startButton = $<HTMLButtonElement>('start');
  startButton.hidden = mode === MODE.GUEST;
  startButton.disabled = !canStart;
  // Only when it changes: swapping the label's text node between mousedown and mouseup cancels the click.
  const label = round ? 'Next round' : 'Start round';
  if (startButton.textContent !== label) startButton.textContent = label;

  $('options').textContent = optionsSummary(view);

  updateScoreboard(view);
}

/** The options line: the Room's or this game's options, with the Bots actually seated once a round is on. */
function optionsSummary(view: SnapshotView | null): string {
  if (mode !== MODE.GUEST) {
    return describeOptions(options, round?.players.filter(player => player.kind === 'bot').length);
  }
  if (view) {
    // Only the Host (Seat 0) and Bots have no peer id.
    const seatedBots = view.players.slice(1).filter(player => !player.peerId).length;
    return describeOptions(view.options, seatedBots);
  }
  try {
    const lobby = hostLobbyOptions();
    return lobby ? describeOptions(decodeOptions(lobby)) : '';
  } catch {
    return ''; // bad options from the Host: show nothing rather than guess
  }
}

/** A guest's own seat in the view, or -1 while they are a Spectator. */
const guestSeat = (view: SnapshotView): number =>
  view.players.findIndex(player => player.peerId === myPeerId());

function statusMessage(view: SnapshotView | null): string {
  const roomCode = currentRoomCode();
  if (mode === MODE.HOST) {
    const playerCount = onlineGuests().length + 1;
    const reachable = relaysReachable() ? '' : 'Reconnecting to the relays: new guests must wait. ';
    const prefix = `Room code: ${roomCode} · ${playerCount}/${MAX_PLAYERS} players. ${reachable}`;
    if (!round) {
      if (seatsForRound().length < MIN_PLAYERS)
        return `${prefix}Waiting for someone to join (no bots in this room).`;
      return `${prefix}Press Start when everyone is in.`;
    }
    return prefix + (round.over ? round.message : '');
  }

  if (mode === MODE.GUEST) {
    switch (guestStatus()) {
      case 'searching':
        return `Looking for the host of room ${roomCode}…`;
      case 'connecting':
        return 'Found the host. Connecting…';
      case 'retrying':
        return "Couldn't connect to the host yet. Connecting again…";
      case 'no-relays':
        return NO_RELAYS;
      case 'no-host':
        return `No host found for ${roomCode}. Check the code. If it's right, both of you close and reopen the game to get its latest version.`;
      case 'unreachable': {
        const diagnostics = guestDiagnostics();
        const detail = diagnostics ? ` (${formatDiagnostics(diagnostics)})` : '';
        return `Couldn't connect to the host directly: one of your networks blocks peer-to-peer connections. Try another network (a phone hotspot often works).${detail}`;
      }
      case 'rejected':
        return "The host couldn't use your connection details. Try turning off a VPN, or another network.";
      case 'full':
        return `Room ${roomCode} is full. Waiting for a free seat…`;
      case 'host-left':
        return 'The host left the room.';
      case 'lost':
        return `Lost the connection to the host. Join ${roomCode} again to play from the next round.`;
      default:
        break;
    }
    if (!view) return `In room ${roomCode}. Waiting for the host to start…`;
    if (view.message) return view.message;
    const seat = guestSeat(view);
    return seat >= 0 ? `You are ${PLAYER_COLOR_NAMES[seat]}` : 'Watching: you join next round';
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

/** Seats played on this device: their steps are heard, their bombs and collected power-ups are louder. */
function ownSeats(view: SnapshotView): number[] {
  if (mode !== MODE.GUEST) return mode === MODE.DUO ? [0, 1] : [0]; // local players are seated first
  const seat = guestSeat(view);
  return seat >= 0 ? [seat] : [];
}

function playSounds(view: SnapshotView | null, now: number): void {
  const afterGap = now - lastSoundsAt > MAX_SOUND_GAP_MS;
  lastSoundsAt = now;
  const allEvents = soundEvents(lastView, view, view ? ownSeats(view) : []);
  // After a gap only the countdown can sound, and only for a number not yet heard.
  const events = afterGap ? allEvents.filter(event => event.kind === 'countdown') : allEvents;
  lastView = view;
  playSoundEvents(events);
  for (const event of events) recentSounds.push(event.kind);
  recentSounds.splice(0, recentSounds.length - MAX_RECENT_SOUNDS);
}

/** The snapshot to show this frame: our own round, or the host's latest. */
function currentWireSnapshot(): WireSnapshot | null {
  if (mode === MODE.GUEST) return hostSnapshot();
  return round ? encodeSnapshot(round, wins) : null;
}

function frame(now: number): void {
  if (mode) {
    let view: SnapshotView | null = null;
    try {
      view = decodeSnapshot(currentWireSnapshot());
      updateHud(view);
      drawFrame(view, now / 1000, { smoothing: mode === MODE.GUEST ? 0.3 : 1 });
    } catch {
      $('status').textContent = 'Received bad data from the room.';
    }
    try {
      playSounds(view, now);
    } catch (error) {
      console.error(error); // a sound problem must not stop the game or blame the room
    }
  }
  requestAnimationFrame(frame);
}

/* ---------- startup ---------- */

initRenderer($<HTMLCanvasElement>('c'));
bindOptionsForm();
bindInstall($<HTMLButtonElement>('install'), $('install-apple'));
enableOfflineStart();
const toggleMute = bindMenuSounds($<HTMLButtonElement>('mute'));

$('solo').onclick = () => beginLocalSession(MODE.SOLO);
$('duo').onclick = () => beginLocalSession(MODE.DUO);
$('host').onclick = () => beginOnlineSession(true);
$('join').onclick = () => beginOnlineSession(false);
$('start').onclick = event => {
  (event.currentTarget as HTMLElement).blur(); // so Space drops a bomb instead of clicking the button again
  startRound();
};
$('back').onclick = showMenu;
// Say goodbye when the tab closes, so the others know at once instead of after the heartbeat timeout.
window.addEventListener('pagehide', () => leaveRoom());

setLocalInputListener(() => {
  if (mode === MODE.GUEST) publishInput(currentDirection(0), localBombPresses(0));
});
bindInputHandlers(() => mode, toggleMute);

if (onlineSupported()) {
  setOnlineButtonsEnabled(true);
  $('net').textContent = ONLINE_READY;
} else {
  $('net').textContent = 'Online play needs a browser with WebRTC. Local modes work.';
}

setInterval(tick, 1000 / 60);
requestAnimationFrame(frame);

/** Read-only view of live state, for end-to-end tests and the browser console. */
declare global {
  interface Window {
    fuseFrenzy?: {
      readonly round: Round | null;
      readonly wins: readonly number[];
      readonly roomCode: string;
      /** The latest sound events, oldest first, whether or not sound is on. */
      readonly sounds: readonly SoundEventKind[];
      /** Why this Guest's last direct connection attempt failed, or null. */
      readonly diagnostics: ConnectionDiagnostics | null;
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
  get sounds() {
    return recentSounds;
  },
  get diagnostics() {
    return guestDiagnostics();
  },
};
