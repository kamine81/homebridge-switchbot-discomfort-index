# The Hold accessory's service type is configurable

Hold was first shipped as a `Switch`. The service is an arbitrary carrier: Hold needs exactly one
`On` characteristic, and both `Switch` and `Outlet` provide it as their only required characteristic
(`OutletInUse` is optional in the HAP-NodeJS build this plugin depends on). Which of the two is
better is a question about the Home app — how the accessory is iconified, where it lands in the
status summary, and how it groups with the room's other tiles — not about behaviour. That makes it
an operator preference, so `holdAccessoryType` (`switch` | `outlet`) selects it per sensor.

**The default is `switch`**, matching what installs predating this option already have. Defaulting to
`outlet` would silently swap the service on an accessory that HomeKit automations may already
reference.

An unrecognised value warns and falls back to `switch` rather than rejecting the sensor, consistent
with how `scale` / `offset` / `holdTimeoutMinutes` are handled: a typo must not make a sensor
disappear.

## Consequences

The field is marked `required` in `config.schema.json` even though the plugin treats it as optional.
The Homebridge UI's form library prepends a `None` option (value `null`) to every select that is not
required — `buildTitleMap` in `@ng-formworks/core` does this unconditionally. There is no such thing
as "no Hold accessory type", so the option is meaningless, and picking it wrote a `null` that
`isSensorConfig` rejected, dropping the entire sensor. `required` removes the option; `null` is
additionally accepted and read as "unset", for configs saved before that. Verified in the Homebridge
UI: the field renders as a two-option dropdown and disappears when `enableHold` is off.

Marking it required means the UI always writes a value, including for operators who never enabled
Hold. The "set but enableHold is not enabled" warning therefore fires on a value's _effect_, not its
presence: a field left at its default is not worth a warning, because nothing the operator could
notice is being ignored.

The Hold accessory's UUID is derived from the deviceId alone, so it is unchanged by the type. A
cached accessory therefore comes back carrying the service of the _previous_ type, and simply adding
the new one would leave two buttons on the same tile. `setupHoldService()` removes the other type's
service before adding the wanted one.

Removing a service from a paired accessory breaks anything that referenced it. **Any automation,
scene, or shortcut pointing at the old Hold button must be re-created after changing the type.**
Since automations are the entire reason Hold exists, this is stated in the README rather than left to
be discovered.

Whether removing a service from an _already paired_ accessory actually takes effect is a HomeKit
question no unit test can answer: the suite can only assert that `removeService` was called with the
right service. It was verified on device (Homebridge on a Raspberry Pi, Home app on iOS) that after
switching a paired Hold accessory from `Switch` to `Outlet`, the tile carries exactly one control.
The removed service leaves no ghost, so the swap does not need an unregister/register cycle.

## Considered options

**A distinct UUID per type**, so a change unregisters one accessory and registers another. Rejected:
it avoids mutating service topology, but the new accessory loses its room and name assignment as
well, which is strictly worse than the single-UUID swap — and it breaks the same automations either
way. This was the fallback had the paired-accessory check above failed; it did not.

**Mirroring `held` into `OutletInUse`.** Not implemented. It is optional in this HAP-NodeJS build, so
`Outlet` is satisfied by `On` alone. If the Home app turns out to render an Outlet poorly without it,
add it then.
