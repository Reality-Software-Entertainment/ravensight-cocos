# Cocos Creator: feasibility against the SDK contract

Checked on 2026-11-06 against the Cocos Creator 3.8 API reference and
manuals (`sys`, `game`, `Game` events, npm package support, native and mini
game platforms); identify and campaign links added on 2026-11-19. Nothing
here has run inside Cocos Creator yet. The glue is
tested under Node 24 and later against the real Ravensight JavaScript SDK
and a fake server; "documented" below means the engine reference says so.

## The shape: the JavaScript SDK, wrapped

Cocos Creator 3.x games are TypeScript, and a project can import npm
packages. So this SDK is the Ravensight JavaScript SDK (`ravensight` on npm)
plus a small glue file (`assets/ravensight/ravensight-cocos.ts`) and a
component. Every delivery rule (queue format 2 with origins, event ids,
the response table, backoff, `Retry-After`, signing, gzip, error capture,
ads, attribution, exposure, identify, campaign links) is the JavaScript
SDK's own code, unchanged.
The glue gives it what each build has.

| Build | Transport | Storage | Lifecycle |
|---|---|---|---|
| Web (`sys.isBrowser`) | The browser's `fetch` | The browser's `localStorage`, as the JavaScript SDK does itself | The JavaScript SDK's page hide, `game_started` and `game_exited` |
| Native (iOS, Android, Windows, macOS, OpenHarmony) | `fetch` where the engine has it, else a fetch over the engine's `XMLHttpRequest` | `sys.localStorage` | The glue: `game_started` at start, a flush on `Game.EVENT_HIDE`, `game_exited` on `Game.EVENT_CLOSE` |
| Mini game hosts (every host Cocos Creator builds a mini game for) | The host adapter's `XMLHttpRequest` | The host adapter's `sys.localStorage` | As native |

## Verdicts

| Contract need | Engine API | Verdict |
|---|---|---|
| HTTP with custom headers and a body | `fetch` on the web; `XMLHttpRequest` on native and mini game builds (documented). | Possible. The XHR fetch carries method, headers, a string or byte body and an abort signal, and resolves any status with `headers.get` and `text()`. Tested against a fake XHR. |
| Persistent storage | `sys.localStorage` (documented on every platform). | Possible. On native the queue, device id, opt-in and attribution flag live there. Writes are whole values; there is no rename, so atomicity is the engine's. |
| gzip | `CompressionStream` in browsers; none on native. | Web: as the JavaScript SDK. Native and mini games: bodies go plain (the contract's SHOULD). |
| HMAC-SHA256 | The JavaScript SDK's own, in plain script (no platform crypto needed). | Possible, tested: batches on a public key session carry `X-Ravensight-Signature`, and identify's account hash matches every accept vector. |
| Random bytes for the device id | `crypto.getRandomValues` on the web. Native builds document no crypto object. | Degraded on native: where `crypto` is missing, the JavaScript SDK falls back to `Math.random`. The id is unique per install, not secret. |
| Quit hook | `Game.EVENT_CLOSE` (recent engines). | Degraded: where the event fires, `game_exited` is queued and flushed; it may not leave before the process ends, and then goes on the next launch from the saved queue. |
| Background hook | `Game.EVENT_HIDE` and `Game.EVENT_SHOW`. | Possible: a flush on hide. Degraded: no 30-minute background session split on native; a session ends when its token expires. |
| Device fields | `sys.os`, `sys.osVersion`. No model or GPU name. | Native: OS version only. Web: as the JavaScript SDK (GPU where the browser allows it). |
| Error capture | The JavaScript SDK's window, fetch and XHR hooks. | Web: as the JavaScript SDK. Native: the hooks install where the engine's adapter provides `window` and `XMLHttpRequest`; not verified on a device. |
| Identify (`identify`, `resetIdentity`, `isIdentified`) | The JavaScript SDK's own calls on the client the glue hands out (`ravensight` 0.12.0 or newer). | Possible, tested through the glue with the contract's vectors: `POST /identify` goes over the XHR fetch as exactly `{ accountHash }`, and the identity is kept in `sys.localStorage` across relaunches. With an older SDK the calls do not exist. |
| Campaign links | Web: the page address. Native and mini games: no page address; the game's own deep link handler. | Web: automatic, the JavaScript SDK reads `rs_link` (0.8.0 or newer), tested. Native and mini games: the game passes the id to `setCampaignLink` (0.12.0 or newer), tested through the glue's fetch. Deep link handling itself is the game's. |
| SDK name on the session | The JavaScript SDK sends `js/<version>`. | Degraded: sessions from Cocos read as the JavaScript SDK until it can carry a wrapper name. |
| Mini game network rules | Hosts allow requests only to domains listed in their console. | An owner step for each game: add `api.ravensight.io` to the host's allowed request domains. |
| Packaging | npm packages in the project; scripts under `assets/`. | Possible: `npm install ravensight` in the project, then copy `assets/ravensight` from this repository. There is no store package. |

## Contract items degraded

1. Native and mini game bodies are never gzip compressed.
2. On native without a `crypto` object, the device id comes from `Math.random`.
3. `game_exited` on native depends on `Game.EVENT_CLOSE`, and may be delivered on the next launch.
4. No background session split on native.
5. No device model or GPU on native.
6. Sessions name the JavaScript SDK, not Cocos.
7. Native error capture is unverified on a device.

## Before release

1. Build the example for web, Android and iOS from Cocos Creator 3.8 and
   run it against a staging key: a session, a batch, a 429 `Retry-After`,
   offline then relaunch with the origin, and opt-out.
2. Build for one mini game host with the domain allowed, and confirm the same.
3. Confirm `import ... from 'ravensight'` resolves the package's ES module
   in each Creator 3.x version the README claims.
4. Against a server that offers identify: sign in on a native build and
   confirm one identify per session and the hash kept across a relaunch;
   open a web build from a campaign link and confirm the link is counted.
