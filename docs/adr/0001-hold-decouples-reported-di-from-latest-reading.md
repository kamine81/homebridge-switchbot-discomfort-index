# Hold decouples the reported DI from the latest reading

Hold pins the DI reported to HomeKit so that an automation cannot fire while the room is
deliberately being heated (e.g. an air conditioner's sterilisation cycle). Polling continues
throughout, `lastSuccessAt` keeps its existing meaning, and only the assignment to the reported
value and the `updateCharacteristic` push are skipped. The alternatives both fail: stopping the
timer makes `ensureFresh()` report `SERVICE_COMMUNICATION_FAILURE` after three intervals, so the
accessory looks broken rather than held; and continuing to publish readings holds nothing.

## Consequences

Two notions of freshness now exist and must be kept apart. `lastSuccessAt` tracks _communication_
freshness — when the SwitchBot API last answered — and the staleness check keeps working unchanged,
so a sensor that goes offline mid-Hold still surfaces a communication failure. It does **not** track
the freshness of the number HomeKit sees, which during Hold is deliberately old. A reader who
assumes the two are the same will misread `ensureFresh()`.

The handler therefore holds the live value and the reported value separately, rather than the single
`currentDI` field it had before.

## Considered options

Disabling the staleness check while Hold is engaged was rejected: it would widen Hold from
"suppress automations" to "hide all faults", and would leave an offline sensor invisible at exactly
the moment the operator needs to know they cannot safely release Hold.
