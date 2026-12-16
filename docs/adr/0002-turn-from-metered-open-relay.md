# TURN fallback from Metered Open Relay's free plan, set at build time

Online play has no game server (ADR 0001), so some pairs can't connect at all. In real reports both phones found public addresses through STUN and swapped them through the relays, but the direct connection never opened. One was on mobile data, whose carrier-grade NAT defeats hole punching. Only a TURN server, which forwards the traffic, gets those pairs through. We now use Metered Open Relay's free plan (20 GB a month). Its credentials go into the page when it's built: they come from the `TURN_URLS`, `TURN_USERNAME` and `TURN_CREDENTIAL` repo secrets, which CI passes to the build. The browser still tries direct connections first, so only pairs that can't connect use TURN. A relayed Guest uses about 35 MB an hour, so the free quota covers roughly 500 relayed hours a month.

## Considered Options

- **No TURN, fail with a clear message** (ADR 0001's choice): dropped because diagnostics showed failures that nothing else can fix, and on mobile data they're common.
- **Cloudflare Realtime TURN** (1,000 GB a month free, then $0.05/GB): rejected for now. Its credentials are short-lived and need a secret key, so we'd have to run a Worker that hands them out, the server ADR 0001 avoids. Since anyone could call that Worker, it would also need a spending cap. This is the next step if we outgrow 20 GB.
- **Our own coturn server**: rejected because it adds a server to maintain, for credentials that would be just as public.

## Consequences

- The credentials can be read by anyone who opens the page, so others can use the quota. The free plan can't bill us: when the quota runs out, TURN stops until the next month. Guests then see the usual failure message with `relay 0` in its summary.
- Builds without the secrets, such as forks or local builds, have no TURN and behave as before. E2E tests replace the ICE servers, so they never use it.
- Players who need TURN send their game traffic through Metered. WebRTC encrypts it end to end, so Metered can't read it.
