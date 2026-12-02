# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Dropped support for Node.js 20, which reached end of life on 2026-04-30. `engines.node` and the CI matrix now cover Node.js 22, 24 and 26, and coverage is measured on Node.js 22. Installations still on Node.js 20 must move to Node.js 22 or newer before updating this plugin.
- Internal: upgraded `vitest` and `@vitest/coverage-v8` to 5 (no runtime impact).

## [1.2.0] - 2026-12-02

### Added

- Support for Node.js 26 in `engines.node`, the CI matrix and `mise.toml`.

## [1.1.0] - 2026-12-02

Adds an optional Hold switch per sensor. Existing configs keep working
unchanged; Hold is off unless `enableHold` is set.

### Added

- Optional `enableHold` switch accessory that pins the reported Discomfort Index
  to the value it had when the switch was turned on, so HomeKit automations do
  not react while the room is deliberately heated (e.g. an air conditioner's
  sterilisation cycle). Polling continues while Hold is engaged, so the sensor
  never looks unresponsive and an offline sensor still reports a communication
  failure.
- `holdTimeoutMinutes` (default 60, min 1, max 240) releases Hold by itself as a
  failsafe against a Hold nobody turns off. Hold is not persisted across
  restarts.
- `holdAccessoryType` (`switch` | `outlet`, default `switch`) selects the HomeKit
  service the Hold accessory exposes. Both behave identically; only the Home
  app's presentation differs. Changing it removes the previous service, so
  automations referencing the old Hold control must be re-created.

### Changed

- Internal: dependency updates now come from Dependabot instead of Renovate,
  and development dependencies and CI actions were updated (no runtime impact)

## [1.0.0] - 2026-07-11

First stable release. No functional changes since 0.2.2 — the plugin has been
running without issues since 0.1.0, and this release commits to the current
configuration contract.

### Changed

- Declared the configuration surface defined in `config.schema.json` stable.
  From now on the project follows Semantic Versioning against that contract: a
  breaking config change (removing or renaming a field, or changing a default in
  a way that alters behaviour) requires a major version bump, an opt-in field or
  feature a minor bump, and bugfixes, dependency updates and documentation a
  patch bump. See the "Versioning" section of the README
- Documentation: trimmed content from `CLAUDE.md` that is derivable from the
  code itself (no runtime impact)

## [0.2.2] - 2026-06-27

### Changed

- Documentation: scaled-accessory examples now use a scale of 3 instead of 10,
  a more realistic value for typical DI bands (#16)
- Internal: updated development dependencies and CI actions (no runtime impact)

## [0.2.1] - 2026-06-23

### Fixed

- Scaled accessory name no longer ends with `)`; the suffix is now ` Scaled`
  instead of ` (scaled)`, which HomeKit rejected on rename because a name must
  begin and end with a letter or number (#13)

## [0.2.0] - 2026-06-23

### Added

- Opt-in scaled Discomfort Index accessory: when `enableScale` is set, an additional accessory exposes `(DI - offset) * scale`, enabling finer-grained HomeKit automation triggers. The device status is fetched once per interval and shared between the base and scaled accessories, so scaling adds no extra API calls (`scale`, `offset` config fields)

### Fixed

- Stale readings: once the last successful reading is older than `STALE_INTERVAL_FACTOR` update intervals (3 by default), the getters now throw `SERVICE_COMMUNICATION_FAILURE` so HomeKit stops acting on stale data; a fresh success clears the staleness (closes #8)
- Exclude the `.serena/` tooling directory from the published npm package

### Refactored

- Hardened the scaled DI configuration types (closes #9)

## [0.1.0] - 2026-05-10

### Added

- Initial Homebridge platform plugin implementation — calculates the Discomfort Index from SwitchBot temperature/humidity data and exposes it to HomeKit
- HMAC-SHA256 auth header generation for SwitchBot OpenAPI v1.1 (`buildSwitchBotAuthHeaders`)
- Discomfort Index formula `DI = 0.81×T + 0.01×H×(0.99×T − 14.3) + 46.3` (`calculateDiscomfortIndex`)
- Multi-sensor support
- Configurable polling interval via `updateInterval` (default 60 s, minimum 30 s)
- 12-digit hex `deviceId` validation (`isValidDeviceId`)
- GitHub Actions CI (Node 20 / 22 / 24 matrix)
- Dependabot automatic dependency update config
- ESLint + Prettier code quality tooling
- Unit tests and coverage measurement with vitest (threshold 80%)
- Homebridge UI form schema via `config.schema.json`
- `CLAUDE.md` developer guide for AI agents

### Fixed

- Timer leak: `stop()` now reliably clears the interval
- `deviceId` validation: invalid IDs are skipped with a log message
- Fetch timeout added to SwitchBot API calls (10 s)
- `handler.start()` rejection is now caught and logged via `.catch()`
- `handleGet()` returning 0°C before the first successful refresh — `start()` now awaits the first fetch before starting `setInterval`

### Refactored

- `start()` separated from constructor (constructor is side-effect-free; I/O and timers live in `start()`)
- UUID prefix `'switchbot-di-'` extracted to constant `UUID_PREFIX`
- `AccessoryInformation` Manufacturer / Model / FirmwareRevision now read from `package.json`
- Input validation strengthened for `token`, `secret`, and `updateInterval` (type guards `isValidToken` / `isValidUpdateInterval`)
- API spike prevention: 200 ms offset between sensor startups when multiple sensors are configured

### Security

- Documented policy: never log HMAC auth header values (`sign` / `Authorization`)

[Unreleased]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v0.2.2...v1.0.0
[0.2.2]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kamine81/homebridge-switchbot-discomfort-index/releases/tag/v0.1.0
