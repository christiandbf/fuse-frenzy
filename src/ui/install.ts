/*
 * Installing the hosted game as an app, and starting it offline (public/sw.js).
 * Optional: opened from disk, or hosted as index.html alone, the page works without any of it.
 */

/** Chrome and Edge fire this when the page can be installed. Not in TypeScript's DOM types. */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

const isHosted = (): boolean => /^https?:$/.test(location.protocol);

/** Running from the home screen or as a desktop app, not in a browser tab. */
const isInstalledApp = (): boolean =>
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true; // older iPhones

/** iPads ask for desktop pages, so they say they are Macs; no Mac has a touch screen. */
const isAppleTouchDevice = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/**
 * Offers to install the game, quietly: a button where the browser lets a page
 * ask, or how to do it by hand on iPhone and iPad, which never let a page ask.
 */
export function bindInstall(button: HTMLButtonElement, appleHint: HTMLElement): void {
  if (!isHosted() || isInstalledApp()) return;
  appleHint.hidden = !isAppleTouchDevice();

  let offer: BeforeInstallPromptEvent | null = null;
  const setOffer = (next: BeforeInstallPromptEvent | null): void => {
    offer = next;
    button.hidden = !next;
  };
  addEventListener('beforeinstallprompt', event => {
    event.preventDefault(); // no browser banner: the button is the offer
    setOffer(event as BeforeInstallPromptEvent);
  });
  addEventListener('appinstalled', () => setOffer(null));
  button.onclick = () => {
    const current = offer;
    setOffer(null); // each offer works once; the browser sends another if it was declined
    current?.prompt().catch(error => console.warn('Install prompt failed', error));
  };
}

/** Saves the hosted game for offline play. Not in development, where it would hide changes. */
export function enableOfflineStart(): void {
  if (!import.meta.env.PROD || !isHosted() || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .register('./sw.js')
    .catch(error => console.info('Offline start is not available here', error));
}
