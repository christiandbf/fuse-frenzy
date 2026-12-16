/*
 * The menu's Advanced options: board size, bots and power-ups. Reads the form
 * into GameOptions, and keeps the last choice in localStorage. A game reads
 * the options once, when it starts (online: when the Room is created).
 */

import {
  type BoardSizeName,
  type DropRate,
  type GameOptions,
  POWER_UP_KINDS,
  type PowerUpKind,
  sanitizeOptions,
} from '../config';

const STORAGE_KEY = 'fuse-frenzy-options';

interface OptionsForm {
  board: HTMLSelectElement;
  bots: HTMLSelectElement;
  powerUps: Record<PowerUpKind, HTMLInputElement>;
  dropRate: HTMLSelectElement;
}

let form: OptionsForm;
/** The drop rate chosen last: kept while the control shows "Off" because every power-up is off. */
let chosenDropRate: DropRate = 'normal';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing #${id} in index.html`);
  return found as T;
}

/** Find the form, fill it with the saved options, and save every change. Call once at startup. */
export function bindOptionsForm(): void {
  form = {
    board: element('opt-board'),
    bots: element('opt-bots'),
    powerUps: Object.fromEntries(
      POWER_UP_KINDS.map(kind => [kind, element(`opt-${kind}`)]),
    ) as OptionsForm['powerUps'],
    dropRate: element('opt-rate'),
  };
  writeForm(loadOptions());
  element('advanced').addEventListener('change', () => {
    if (!form.dropRate.disabled) chosenDropRate = form.dropRate.value as DropRate;
    updateDropRateControl();
    saveOptions(readOptions());
  });
}

/** The options the form shows now. */
export function readOptions(): GameOptions {
  return sanitizeOptions({
    board: form.board.value as BoardSizeName,
    bots: form.bots.value === 'fill' ? 'fill' : Number(form.bots.value),
    powerUps: Object.fromEntries(POWER_UP_KINDS.map(kind => [kind, form.powerUps[kind].checked])),
    dropRate: chosenDropRate,
  });
}

function writeForm(options: GameOptions): void {
  form.board.value = options.board;
  form.bots.value = String(options.bots);
  for (const kind of POWER_UP_KINDS) form.powerUps[kind].checked = options.powerUps[kind];
  chosenDropRate = options.dropRate;
  updateDropRateControl();
}

/**
 * With every power-up switched off nothing drops, so the drop rate is greyed
 * out and shows "Off"; switching one back on brings back the rate chosen before.
 */
function updateDropRateControl(): void {
  const allOff = POWER_UP_KINDS.every(kind => !form.powerUps[kind].checked);
  form.dropRate.disabled = allOff;
  form.dropRate.value = allOff ? 'off' : chosenDropRate;
}

function loadOptions(): GameOptions {
  try {
    return sanitizeOptions(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    return sanitizeOptions(null); // storage blocked or unreadable: start from the defaults
  }
}

function saveOptions(options: GameOptions): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch {
    // not saved, but the form still holds the choice for this visit
  }
}
