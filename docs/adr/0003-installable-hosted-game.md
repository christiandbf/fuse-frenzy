# The hosted game is installable, with optional files beside the single page

Players can install the hosted game as an app and start Solo and two-player games with no connection. That needs files that can't be inlined: a service worker must be its own script, and home-screen icons must be PNG or manifest files. So the build is still one complete `dist/index.html` that runs from `file://`, but the hosted site adds a manifest, icons and a service worker beside it. The page never depends on them.

The service worker loads the newest version first, and uses the saved copy only if the network fails or takes over 3 seconds. Host and Guest must run the same `ONLINE.protocolVersion` to find each other, so being up to date matters more than starting instantly.

## Considered Options

- **Stay strictly one file**: rejected because the game could be installed at best, never started offline.
- **Saved copy first, update in the background**: the usual choice for offline apps, and faster to start. Rejected because players would run one version behind, and after a protocol change couldn't join their friends' Rooms.

## Consequences

- An installed game left open in the background keeps its old version until it's closed and reopened. The "No host found" message says so; there's no update banner.
- On a slow connection the game can take 3 seconds to start.
- Once published, the service worker stays on players' devices. To retire it, publish a `sw.js` that deletes its caches and unregisters itself; deleting the file isn't a dependable way to remove it.
- GitHub Pages serves all of an account's projects from one origin, so the service worker only touches caches whose names start with `fuse-frenzy-`.
