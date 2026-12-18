/*
 * Sound effects, synthesised with the Web Audio API: no audio files, so the
 * build stays one self-contained page. Browsers keep audio locked until the
 * first click or key press; the context is created and resumed then.
 *
 * Game sounds are driven by soundEvents (sound-events.ts); menu-sounds.ts
 * wires the menu sounds, the mute button and the gestures that unlock audio.
 * The mute choice is kept in localStorage.
 */

import type { CelebrationName, PowerUpTile } from '../config';
import type { SoundEvent } from './sound-events';

const MUTE_KEY = 'fuseFrenzy.muted';
const MASTER_VOLUME = 0.6;
/** Chain reactions inside this window play as one explosion. */
const EXPLOSION_GAP_SECONDS = 0.06;

let context: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
let muted = readMuted();
let lastExplosionAt = -1;
/** When a gesture last asked a stopped context to resume (performance.now() ms). */
let resumeAskedAt = Number.NEGATIVE_INFINITY;
/** Sounds made this soon after asking still play once the context resumes; later ones would pile up. */
const RESUME_GRACE_MS = 150;

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false; // storage can be blocked (privacy settings): just start unmuted
  }
}

export const isMuted = (): boolean => muted;

export function setMuted(value: boolean): void {
  muted = value;
  try {
    localStorage.setItem(MUTE_KEY, value ? '1' : '0');
  } catch {
    // not saved, but still applies for this visit
  }
  if (master && context) master.gain.setValueAtTime(value ? 0 : MASTER_VOLUME, context.currentTime);
}

/** Create or resume the audio context. Call from a user gesture. */
export function unlockAudio(): void {
  if (!context) {
    const AudioContextClass =
      window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    context = new AudioContextClass();
    // Limits the peaks when explosions, bombs and power-ups land together, so they never clip.
    const compressor = context.createDynamicsCompressor();
    compressor.connect(context.destination);
    master = context.createGain();
    master.gain.value = muted ? 0 : MASTER_VOLUME;
    master.connect(compressor);

    noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  // 'suspended' before the first gesture; Safari also uses 'interrupted' after the app was in the background.
  // Ask on every gesture (repeating is harmless): an earlier ask may have come from an
  // event the browser didn't accept as a gesture, and is then still pending.
  if (context.state !== 'running' && context.state !== 'closed') {
    resumeAskedAt = performance.now();
    context.resume().catch(() => {}); // refused: the next gesture asks again
  }
}

/**
 * The context, if sound is on and it is running, or a gesture just asked it to
 * resume (its clock is frozen until then, so sounds made in a long wait would all
 * play at once when it comes back).
 */
function playableContext(): AudioContext | null {
  const playable = context?.state === 'running' || performance.now() - resumeAskedAt < RESUME_GRACE_MS;
  return context && master && !muted && playable ? context : null;
}

/* ---------- building blocks ---------- */

/** A gain node that rises fast to peak and decays to silence over duration seconds. */
function envelope(ctx: AudioContext, start: number, peak: number, duration: number): GainNode {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  gain.connect(master as GainNode);
  return gain;
}

/** A tone gliding from one frequency to another. */
function tone(
  type: OscillatorType,
  from: number,
  to: number,
  peak: number,
  duration: number,
  delay = 0,
): void {
  const ctx = playableContext();
  if (!ctx) return;
  const start = ctx.currentTime + delay;
  const oscillator = ctx.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(from, start);
  oscillator.frequency.exponentialRampToValueAtTime(to, start + duration);
  oscillator.connect(envelope(ctx, start, peak, duration));
  oscillator.start(start);
  oscillator.stop(start + duration + 0.02);
}

/** Filtered white noise; the filter frequency glides from one value to another. */
function noiseBurst(
  filterType: BiquadFilterType,
  from: number,
  to: number,
  peak: number,
  duration: number,
  delay = 0,
): void {
  const ctx = playableContext();
  if (!ctx || !noise) return;
  const start = ctx.currentTime + delay;
  const source = ctx.createBufferSource();
  source.buffer = noise;
  source.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(from, start);
  filter.frequency.exponentialRampToValueAtTime(to, start + duration);
  source.connect(filter).connect(envelope(ctx, start, peak, duration));
  source.start(start, Math.random() * 0.5);
  source.stop(start + duration + 0.02);
}

const vary = (value: number, spread: number) => value * (1 + (Math.random() * 2 - 1) * spread);

/* ---------- the sounds ---------- */

/** A button under the mouse, or reached with Tab. */
export const playBlip = () => tone('square', 880, 1100, 0.04, 0.05);

/** A button clicked or tapped. */
export function playConfirm(): void {
  tone('square', 660, 660, 0.07, 0.07);
  tone('square', 990, 990, 0.07, 0.12, 0.07);
}

/** A soft tick, pitched a little differently each time so walking doesn't drone. */
const playStep = () => noiseBurst('bandpass', vary(2200, 0.2), vary(1400, 0.2), 0.12, 0.04);

function playBombDropped(own: boolean): void {
  const volume = own ? 1 : 0.5;
  tone('sine', 220, 80, 0.35 * volume, 0.1); // thunk as it hits the floor
  noiseBurst('highpass', 5000, 3000, 0.06 * volume, 0.25); // the fuse catching
}

/** Bigger chains sound lower, longer and louder, up to four bombs. */
function playExplosion(count: number): void {
  const ctx = playableContext();
  if (!ctx) return;
  if (ctx.currentTime - lastExplosionAt < EXPLOSION_GAP_SECONDS) return;
  lastExplosionAt = ctx.currentTime;
  const size = Math.min(count, 4) - 1; // 0..3
  const duration = 0.55 + size * 0.15;
  noiseBurst('lowpass', 2400 - size * 300, 120, 0.7 + size * 0.1, duration);
  tone('sine', 110 - size * 12, 35, 0.6 + size * 0.1, duration * 0.8); // the thump you feel
  tone('square', 70, 40, 0.08, 0.12); // crack at the front
}

/** Same rising arpeggio for every power-up; the top note says which one it was. */
const COLLECT_TOP_NOTE: Record<PowerUpTile, number> = { B: 1047, R: 1319, S: 1568, K: 1760, H: 2093 };

function playCollect(powerUp: PowerUpTile, own: boolean): void {
  const volume = own ? 0.12 : 0.04;
  [523, 784].forEach((frequency, i) => {
    tone('square', frequency, frequency, volume, 0.08, i * 0.06);
  });
  const top = COLLECT_TOP_NOTE[powerUp];
  tone('triangle', top, top, volume * 1.6, 0.22, 0.12);
}

/** How long after the Bomb's blast an Elimination is heard, so the two read as separate events. */
const ELIMINATION_DELAY_SECONDS = 0.15;

/**
 * A robot shorting out: a bright, falling "bzzt-bzzt" with a high crackle. It sits
 * mostly above the explosion's low rumble and starts just after it, or the blast
 * that caused it would bury it.
 */
function playElimination(own: boolean): void {
  const volume = own ? 0.35 : 0.2;
  const delay = ELIMINATION_DELAY_SECONDS;
  tone('square', 1400, 500, volume, 0.12, delay);
  tone('square', 1100, 300, volume, 0.22, delay + 0.14);
  noiseBurst('bandpass', 3500, 1500, volume * 0.6, 0.2, delay);
}

function playCountdown(secondsLeft: number): void {
  if (secondsLeft > 0) tone('square', 440, 440, 0.08, 0.14);
  else tone('square', 880, 880, 0.1, 0.35);
}

/** One cue for each Celebration as it starts. */
function playCelebration(name: CelebrationName): void {
  switch (name) {
    case 'shush': // a long "shhh": high noise, fading slowly
      noiseBurst('bandpass', 4200, 3000, 0.25, 1.1);
      break;
    case 'kneeSlide': // a swoosh along the grass, then a cheer of two rising notes
      noiseBurst('bandpass', 600, 3500, 0.3, 0.7);
      tone('triangle', 523, 523, 0.12, 0.18, 0.75);
      tone('triangle', 784, 784, 0.14, 0.4, 0.9);
      break;
    case 'calmDown': // two slow, low, descending tones: "calm... down"
      tone('sine', 330, 300, 0.25, 0.45);
      tone('sine', 247, 196, 0.25, 0.7, 0.5);
      break;
    case 'robotDance': // a beepy arpeggio
      [523, 659, 784, 1047, 784, 659].forEach((frequency, i) => {
        tone('square', frequency, frequency, 0.07, 0.1, i * 0.12);
      });
      break;
  }
}

/** Play the sounds for one frame's events. */
export function playSoundEvents(events: readonly SoundEvent[]): void {
  for (const event of events) {
    switch (event.kind) {
      case 'step':
        playStep();
        break;
      case 'bomb':
        playBombDropped(event.own);
        break;
      case 'explosion':
        playExplosion(event.count);
        break;
      case 'collect':
        playCollect(event.powerUp, event.own);
        break;
      case 'elimination':
        playElimination(event.own);
        break;
      case 'countdown':
        playCountdown(event.secondsLeft);
        break;
      case 'celebration':
        playCelebration(event.name);
        break;
    }
  }
}
