# Changelog

## Unreleased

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
