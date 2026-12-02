# Hold does not survive a restart

Hold is deliberately not persisted: a Homebridge restart, or a config reload that re-runs
`discoverDevices()`, leaves Hold disengaged and the sensor reporting live values again. A restart is
an anomalous event, and the safe direction to fail in is "the sensor works", not "the value is stuck".
Persisting it would also mean storing the pinned DI and the engagement time, and then reporting a
number from before the restart to HomeKit as if it were current.

## Consequences

Not persisting Hold is not achieved by writing no persistence code. HAP-NodeJS serialises
characteristic values into Homebridge's cached accessories (`Characteristic.serialize` writes
`value`; `deserialize` restores it), so a cached `Switch.On = true` comes back on the next launch
while the freshly constructed handler has Hold disengaged. The Home app would then show Hold ON with
nothing held, and the user would need two taps to re-engage it.

The Hold service setup therefore pushes `On = false` unconditionally, so the visible switch state
always matches the state of the handler that owns it. The same applies without a restart: a config
reload builds a new handler and discards in-memory Hold state while the cached characteristic value
survives.

## Considered options

Persisting Hold across restarts was rejected. The recovery cost is one tap, and the failure it would
introduce — a stale pinned value presented as current, with a timeout whose remaining time has to be
reconstructed from disk — is worse than the failure it would prevent.
