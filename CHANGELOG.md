# Changelog

## 0.2.0 - 2026-11-19

Identify needs a Ravensight server with `POST /identify` and
`identify.salt` on the session answer; until then identify sends nothing.
Identify and `setCampaignLink` are the JavaScript SDK's own calls on the
client this package hands out, so they need `ravensight` 0.12.0 or newer in
the project; everything else still runs on 0.7.0 or newer.

### Added

- Identify players who sign in: `client.identify(accountId)`,
  `client.resetIdentity()` and `client.isIdentified`. Only a salted hash of
  the id is sent, once per session, and it is kept beside the device id, in
  `sys.localStorage` on native and mini game builds. Tested through the
  glue with the contract's vectors (`test/fixtures/identify-vectors.json`).
- Campaign links: a web build sends the page's `rs_link` as `campaignLink`
  with its first session (`ravensight` 0.8.0 or newer); native and mini
  game builds pass the id from their own deep link handler to
  `client.setCampaignLink(id)`.

### Changed

- The README is marked preview and installs from this repository; there is
  no store package. CI runs nightly on weekdays and on demand instead of on
  every push, and a pre-push hook in `.githooks` runs the tests first.
- `package-lock.json` is committed; CI and the pre-push hook install with
  `npm ci`, so a run is reproducible from the commit.
- The README's privacy notes now say a default opt-out is not saved by the
  SDK, and that sessions read as the JavaScript SDK.

## 0.1.0 - 2026-11-06

### Added

- First release, version 0.1.0: Cocos Creator 3.x glue over the Ravensight
  JavaScript SDK (0.7.0 or later).
- A fetch over the engine's `XMLHttpRequest` for native and mini game builds.
- `sys.localStorage` as the SDK's storage on native and mini game builds, so
  the queue, origins and device id survive a restart.
- Platform names from `sys.platform` and the OS version from `sys.osVersion`.
- `game_started` at start, a flush on `Game.EVENT_HIDE` and `game_exited`
  on `Game.EVENT_CLOSE` on native builds.
- `RavensightComponent` for the first scene.
