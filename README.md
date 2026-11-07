# Ravensight for Cocos Creator

Player analytics for Cocos Creator 3.x games: sessions, events, retention,
levels, purchases, errors, ads and attribution, remote config and
experiments, sent to [Ravensight](https://ravensight.io).

Version 0.1.0. Beta: the glue is tested under Node against the Ravensight
JavaScript SDK and a fake server, but has not yet run inside a Cocos build.
See [docs/FEASIBILITY.md](docs/FEASIBILITY.md).

This package is the Ravensight JavaScript SDK (`ravensight` on npm) with a
small glue file for Cocos builds. The client you call is the JavaScript
SDK's, so its documentation applies in full.

## Install

1. In your Cocos project's root: `npm install ravensight` (0.7.0 or later).
2. Copy this repository's `assets/ravensight` folder into your project's
   `assets` folder (or import the Asset Store package).
3. Add **RavensightComponent** to a node in your first scene and fill in
   your ingest key in the Inspector. The node is kept across scene loads.

Mini game builds (WeChat, ByteDance and the rest): add `api.ravensight.io`
to the host's allowed request domains in its developer console.

## Use

```ts
import { RavensightComponent } from './ravensight/RavensightComponent';

const rs = RavensightComponent.client;
rs?.track('level_complete', { rs_kind: 'level_complete', level: 'forest_1' });
rs?.trackError({ severity: 'warning', message: 'shop failed to load' });
```

Without an ingest key the client is inert: no storage, no requests.

You can also start it without the component:

```ts
import { sys, game, Game } from 'cc';
import { createRavensight } from './ravensight/ravensight-cocos';

const { client } = createRavensight({ ingestKey: 'gt_live_...', gameVersion: '1.2.0' }, { sys, game, Game });
```

`createRavensight` takes every option of the JavaScript SDK.

## What each build does

- **Web.** The JavaScript SDK runs as in any page: the browser's storage,
  page hide, `game_started` and `game_exited`, gzip.
- **Native and mini games.** The glue supplies a fetch over the engine's
  `XMLHttpRequest` where there is no `fetch`, keeps the queue and the device
  id in `sys.localStorage`, sends `game_started` at start, flushes when the
  game goes to the background (`Game.EVENT_HIDE`) and sends `game_exited`
  on `Game.EVENT_CLOSE`. Events not sent before the app is closed go on the
  next launch, under the session they happened in.

## Privacy

What is sent:

- A random device id made on first launch and kept in storage. It is not
  derived from hardware or an account.
- On each session: that id, your game version, the platform (`android`,
  `ios`, `web`, `wechat` and so on), the SDK name and version, your
  `distribution` label if set, and the OS version on native builds (on the
  web, the GPU name where the browser gives it without a prompt).
- The events your code tracks, with their time and an `rs_event_id`.
- Automatic error captures (on by default), scrubbed on the device first:
  emails, tokens, keys, addresses, home folders and URL queries are removed.
- On the web, `utm_*` from the landing URL once per device, nothing else
  from the URL.

Saved on the device: the device id, unsent events (with the session they
belong to), the player's opt-in choice and whether attribution was sent.

The player's choice: `client.setEnabled(false)` stops sending, drops the
queue and is saved. `consent: 'opt_in'` sends nothing, and makes no device
id, until `setEnabled(true)`. `client.resetDeviceId()` starts over with a
new id.

## Running the tests

```
npm install --no-save ravensight
npm test
```

## License

MIT. See [LICENSE](LICENSE).
