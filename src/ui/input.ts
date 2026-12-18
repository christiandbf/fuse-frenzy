/*
 * Keyboard and touch input for the (up to two) players on this machine.
 *
 * Each local player keeps the directions they are holding, most recent last,
 * so releasing one key falls back to the one still held. Bomb presses are a
 * running counter rather than a flag, so a quick tap is never missed between
 * ticks (and the same counter works over the network).
 */

import { DIRECTION, type Direction, MODE, type Mode, type MovingDirection } from '../config';
import type { Intent } from '../types';

export type LocalSlot = 0 | 1;

interface LocalInput {
  heldDirections: MovingDirection[];
  bombPresses: number;
}

const localInputs: [LocalInput, LocalInput] = [
  { heldDirections: [], bombPresses: 0 },
  { heldDirections: [], bombPresses: 0 },
];

const KEYS_WASD: Record<string, MovingDirection> = {
  KeyW: DIRECTION.UP,
  KeyS: DIRECTION.DOWN,
  KeyA: DIRECTION.LEFT,
  KeyD: DIRECTION.RIGHT,
};
const KEYS_ARROWS: Record<string, MovingDirection> = {
  ArrowUp: DIRECTION.UP,
  ArrowDown: DIRECTION.DOWN,
  ArrowLeft: DIRECTION.LEFT,
  ArrowRight: DIRECTION.RIGHT,
};

let onLocalInputChanged: () => void = () => {};

/** Called after any local input change. main.ts forwards it to the host when we are a guest. */
export function setLocalInputListener(listener: () => void): void {
  onLocalInputChanged = listener;
}

export function currentDirection(slot: LocalSlot): Direction {
  return localInputs[slot].heldDirections.at(-1) ?? DIRECTION.NONE;
}

export const localBombPresses = (slot: LocalSlot): number => localInputs[slot].bombPresses;

export function resetLocalBombPresses(slot: LocalSlot): void {
  localInputs[slot].bombPresses = 0;
}

/** Same shape as readGuestIntent, for the simulation. */
export function readLocalIntent(slot: LocalSlot): Intent {
  return { direction: currentDirection(slot), bombPresses: localInputs[slot].bombPresses };
}

function setDirectionHeld(slot: LocalSlot, direction: MovingDirection, held: boolean): void {
  const input = localInputs[slot];
  input.heldDirections = input.heldDirections.filter(d => d !== direction);
  if (held) input.heldDirections.push(direction);
  onLocalInputChanged();
}

function pressBomb(slot: LocalSlot): void {
  localInputs[slot].bombPresses++;
  onLocalInputChanged();
}

function releaseAllDirections(): void {
  for (const input of localInputs) input.heldDirections = [];
  onLocalInputChanged();
}

/**
 * Wire up keyboard and touch controls.
 * @param getMode Returns the current mode; keys are ignored while it is null (menu).
 * @param onToggleMute Called when M is pressed during play.
 */
export function bindInputHandlers(getMode: () => Mode | null, onToggleMute: () => void): void {
  function handleKey(event: KeyboardEvent, isDown: boolean): void {
    const mode = getMode();
    if (!mode || (event.target instanceof HTMLElement && event.target.tagName === 'INPUT')) return;

    // Same keyboard: arrows and Enter belong to player 2. Otherwise both sets drive player 1.
    const arrowsSlot: LocalSlot = mode === MODE.DUO ? 1 : 0;
    const isFreshPress = isDown && !event.repeat;
    // Space and Enter on a focused button press the button: only keyboard focus leaves one
    // focused during play, since clicked buttons blur themselves.
    const pressesButton =
      event.target instanceof HTMLButtonElement && ['Space', 'Enter', 'NumpadEnter'].includes(event.code);
    if (pressesButton) return;
    const wasd = KEYS_WASD[event.code];
    const arrow = KEYS_ARROWS[event.code];

    if (wasd) setDirectionHeld(0, wasd, isDown);
    else if (arrow) setDirectionHeld(arrowsSlot, arrow, isDown);
    else if (event.code === 'Space') {
      if (isFreshPress) pressBomb(0);
    } else if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      if (isFreshPress) pressBomb(arrowsSlot);
    } else if (event.code === 'KeyM' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (isFreshPress) onToggleMute(); // with a modifier it's a browser or system shortcut: leave it alone
    } else return;

    event.preventDefault();
  }

  addEventListener('keydown', event => handleKey(event, true));
  addEventListener('keyup', event => handleKey(event, false));
  // Keys released while the window is unfocused never send keyup.
  addEventListener('blur', releaseAllDirections);

  // On-screen touch pad, always controls player 1.
  for (const button of document.querySelectorAll<HTMLElement>('[data-d]')) {
    const direction = Number(button.dataset.d) as MovingDirection;
    button.onpointerdown = event => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      setDirectionHeld(0, direction, true);
    };
    button.onpointerup = button.onpointercancel = () => setDirectionHeld(0, direction, false);
  }
  const bombButton = document.getElementById('boom');
  if (bombButton) {
    bombButton.onpointerdown = event => {
      event.preventDefault();
      pressBomb(0);
    };
  }
}
