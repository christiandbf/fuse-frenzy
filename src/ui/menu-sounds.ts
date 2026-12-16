/*
 * Wires sound to the page: unlocks audio on the first gesture, gives buttons
 * a blip on hover or Tab and a confirm on click or tap, and drives the mute
 * button. The sounds themselves live in audio.ts.
 */

import { isMuted, playBlip, playConfirm, setMuted, unlockAudio } from './audio';

/** Long enough for focus to follow a Tab press, short enough to ignore focus that returns with the window. */
const TAB_FOCUS_MS = 300;
/** A button that appears under a still mouse after a click (the next screen) isn't a hover. */
const AFTER_CLICK_QUIET_MS = 300;

/** Buttons that make menu sounds: enabled ones, except the touch pad (it already makes game sounds). */
function soundingButton(target: EventTarget | null): HTMLButtonElement | null {
  const button = target instanceof Element ? target.closest('button') : null;
  return button && !button.disabled && !button.closest('#pad') ? button : null;
}

/**
 * Set up menu sounds and the mute button.
 * @returns A function that toggles mute and updates the button, for the M key.
 */
export function bindMenuSounds(muteButton: HTMLButtonElement): () => void {
  // Browsers accept different events as the gesture that allows sound: pointerdown
  // only for a mouse, pointerup/touchend/click for touch, keydown for keys.
  for (const type of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const) {
    addEventListener(type, unlockAudio, { capture: true });
  }

  let lastClickAt = Number.NEGATIVE_INFINITY;
  document.addEventListener('pointerover', event => {
    if (event.pointerType !== 'mouse') return; // touch has no hover
    if (performance.now() - lastClickAt < AFTER_CLICK_QUIET_MS) return;
    const button = soundingButton(event.target);
    const from = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (button && !button.contains(from)) playBlip();
  });

  // Keyboard focus only: a click already plays confirm, and focus coming back
  // with the window isn't a move.
  let lastTabAt = Number.NEGATIVE_INFINITY;
  addEventListener('keydown', event => {
    if (event.key === 'Tab') lastTabAt = performance.now();
  });
  document.addEventListener('focusin', event => {
    if (performance.now() - lastTabAt < TAB_FOCUS_MS && soundingButton(event.target)) playBlip();
  });

  // Capture phase: decide before the button's own handler runs, since some
  // (Create room, Join) disable their button straight away. The mute button
  // plays its own confirm, after unmuting.
  document.addEventListener(
    'click',
    event => {
      lastClickAt = performance.now();
      const button = soundingButton(event.target);
      if (button && button !== muteButton) playConfirm();
    },
    { capture: true },
  );

  const showMuted = () => {
    const muted = isMuted();
    muteButton.textContent = muted ? '🔇' : '🔊';
    muteButton.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    muteButton.setAttribute('aria-pressed', String(muted));
  };
  const toggleMute = () => {
    setMuted(!isMuted());
    showMuted();
  };
  showMuted();
  muteButton.addEventListener('click', event => {
    toggleMute();
    playConfirm(); // silent when that click muted
    // After a mouse click or tap, let Space drop bombs again; a keyboard user keeps their place.
    if (event.detail > 0) muteButton.blur();
  });
  return toggleMute;
}
