# Ravensight for Cocos Creator

Player analytics for Cocos Creator 3.x games: sessions, events, retention,
levels, purchases, errors, ads and attribution, remote config and
experiments, sent to [Ravensight](https://ravensight.io).

Preview: not yet verified inside Cocos Creator; tested with the glue under
Node 24 against the Ravensight JavaScript SDK and a fake server.

Version 0.2.0. What each engine feature maps to, and what is degraded, is in
[docs/FEASIBILITY.md](docs/FEASIBILITY.md).

This package is the Ravensight JavaScript SDK (`ravensight` on npm) with a
small glue file for Cocos builds. The client you call is the JavaScript
SDK's, so its documentation applies in full.

## Install

There is no store package and no release download yet. The glue comes from
this repository,
[ravensight-cocos](https://github.com/Reality-Software-Entertainment/ravensight-cocos)
(tag `v0.2.0`), and the JavaScript SDK from npm.

1. In your Cocos project's root: `npm install ravensight` (0.7.0 or later;
   identify and `setCampaignLink` need 0.12.0 or newer).
2. Copy the `assets/ravensight` folder of this repository into your
   project's `assets` folder.
3. Add **RavensightComponent** to a node in your first scene and fill in
   your ingest key in the Inspector. The node is kept across scene loads.

Mini game builds: add `api.ravensight.io` to the host's allowed request
domains in its developer console.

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

## Identify players who sign in

If your game has its own login, call `identify` once the player signs in
and `resetIdentity` when they sign out. One person on two devices, or before
and after signing in, then counts as one player. Both are the JavaScript
SDK's own calls on the client, so they need `ravensight` 0.12.0 or newer in
your project.

```ts
const rs = RavensightComponent.client;

// After your own sign-in: a random id stored with the account.
rs?.identify(account.analyticsId).catch((err) => console.warn('identify refused:', err.code));

// On sign-out.
void rs?.resetIdentity();
```

- **What is sent:** a salted hash of the id (`accountHash`, 64 hex
  characters, keyed with your game's own salt from the session answer) and
  the session token, once per session. The raw account id, an email or a
  name is never sent and never stored; until the first session answer the
  id is held in memory only.
- **Pass a random, high-entropy id**, such as a random UUID or a random
  analytics id you make once for each account and store with it, never a
  sequential database key, an email, a name or a handle. Your game's salt
  reaches every copy of the game, so anyone could hash 1, 2, 3 and onward
  and match a guessable id; a random one cannot be guessed. The hash is
  still a pseudonymous identifier for the player: declare it in your game's
  privacy notice. Pass it as a string; a whole number is accepted and used
  as its decimal digits, but a sequential number is exactly the guessable
  kind.
- **A refusal rejects.** A value that is empty, over 256 bytes of UTF-8 or
  contains `@` is refused: the promise rejects with a `TypeError` whose
  `code` is `not_text`, `empty`, `too_long` or `looks_like_email`, and
  nothing changes. Catch it, as above.
- **One event per identified session** on your usage balance. The same
  account again in the same session sends nothing; a refused or failed
  request is tried once more at the next session, never in a loop.
- **A different account** on the same device first does `resetIdentity()`,
  which deletes the stored hash and switches to a fresh device id (as
  `resetDeviceId()` does), so the next player is not linked to the last
  one. `resetDeviceId()` alone keeps the identity.
- The hash is stored as `ravensight_identity` beside the device id: in
  `sys.localStorage` on native and mini game builds, in the browser's
  `localStorage` on the web. It never enters the event queue and never
  delays an event. Without a key, or before an opt-in yes, it is held in
  memory only; `setEnabled(false)` deletes it. `rs.isIdentified` says
  whether an account is set.

## Campaign links

A Ravensight campaign link that points at a web page adds
`rs_link=<link id>` to the address it redirects to.

- **Web build: nothing to call.** The JavaScript SDK reads `rs_link` from
  the page address (`location.search`) once, when the client starts, and
  sends it as `campaignLink` with the first session it opens (`ravensight`
  0.8.0 or newer). The page address is left as it is.
- **Native and mini game builds: pass it on yourself.** There is no page
  address there. Point the campaign link at your own https page that opens
  the game (a deep link, universal link or App Link), read `rs_link` from
  the address the game was opened with, and pass it to `setCampaignLink`
  (`ravensight` 0.12.0 or newer). A call before the first session is the
  usual case; a later one goes with the next session the client opens.

```ts
// openedUrl: the address your deep link handler passed to the game, such as
// https://example.com/play?rs_link=64b0000000000000000000a1
const match = /[?&]rs_link=([^&#]*)/.exec(openedUrl);
if (match) RavensightComponent.client?.setCampaignLink(match[1]);
```

`setCampaignLink(id)` returns `true` when the id is a link id (24 hex
characters, in any case), which then replaces a link still waiting. For
anything else it returns `false` and nothing changes. The id goes
lowercased, as `campaignLink`, on the session:

- **Sent once.** Only a session answer with a token clears it, so a failed
  attempt keeps it for the next one. Later sessions carry none.
- **Same consent as everything else.** With `consent: 'opt_in'` it goes
  with the first session after the player's yes. An opted out player or a
  client without a key sends nothing, and a playtest run never sends it.
- **Nothing is stored.** The id is one your studio made, not personal data.
- The server keeps it only when it names a link of the same game. The
  player and the session are then counted on the Campaign links page, by
  link, and those players open in Player insights.

## Privacy

What is sent:

- A random device id made on first launch and kept in storage. It is not
  derived from hardware or an account.
- On each session: that id, your game version, the platform (`android`,
  `ios`, `web`, the mini game host and so on), the JavaScript SDK's name
  and version (sessions from Cocos read as the JavaScript SDK), your
  `distribution` label if set, and the OS version on native builds (on the
  web, the GPU name where the browser gives it without a prompt).
- A salted hash of your own account id, only when your game calls
  `identify()`, once per session (see "Identify players who sign in").
- A campaign link id, once, on the first session after the page address
  carried `rs_link` or your game called `setCampaignLink()` (see "Campaign
  links").
- The events your code tracks, with their time and an `rs_event_id`.
- Automatic error captures (on by default), scrubbed on the device first:
  emails, tokens, keys, addresses, home folders and URL queries are removed.
- On the web, `utm_*` from the landing URL once per device and `rs_link`
  once per page load, nothing else from the URL.
- No advertising identifier, no names, no emails: `identify()` refuses any
  value containing `@`.

Saved on the device: the device id, unsent events (with the session they
belong to), the player's opt-in choice, whether attribution was sent, and
the account hash once your game calls `identify()`.

The player's choice: `client.setEnabled(false)` stops sending, drops the
queue and deletes a stored account hash. With the default consent the SDK
does not save that choice: keep it in your own settings and call
`setEnabled(false)` at every start. `consent: 'opt_in'` sends nothing, and
makes no device id, until `setEnabled(true)`, and saves the yes.
`client.resetDeviceId()` starts over with a new id.

## Running the tests

```
npm ci      # the JavaScript SDK the glue runs on, at the version package-lock.json locks
npm test    # Node 24
```

The lockfile pins the `ravensight` version the tests run on (0.11.0 today).
The identify and `setCampaignLink` tests need 0.12.0 or newer, so with the
locked version they are skipped and say why.

Install the local checks once per clone: `git config core.hooksPath .githooks`. The pre-push hook then runs this repository's tests before every push, with a time limit, and refuses the push if they fail. CI runs nightly and on demand, not on pushes or pull requests, so this hook is where a change is checked first. `sh .githooks/test-pre-push.sh` tests the hook's refuse paths.

## License

MIT. See [LICENSE](LICENSE).
