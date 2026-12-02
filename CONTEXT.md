# SwitchBot Discomfort Index

A Homebridge plugin that derives a Discomfort Index from a SwitchBot sensor's temperature and
humidity readings and reports it to HomeKit. This glossary fixes the vocabulary used across the
code, the config schema, and the docs.

## Language

**Discomfort Index (DI)**:
A single number combining temperature and relative humidity to express perceived discomfort.
_Avoid_: THI, comfort index, heat index

**Raw DI**:
The Discomfort Index as calculated, before any offset or scaling is applied. This is what the base
accessory reports.
_Avoid_: actual DI, true DI

**Scaled value**:
The Raw DI shifted by an offset and multiplied by a scale factor, reported by a separate accessory
so HomeKit automation thresholds can resolve finer DI differences.
_Avoid_: adjusted DI, scaled DI

**Hold**:
A state in which the _reported_ DI is pinned to the value it had at the moment Hold was engaged. It
is not a stopped sensor and not stopped polling — only the number handed to HomeKit is fixed.
_Avoid_: freeze, lock, pause, maintain

**Hold accessory**:
The accessory carrying the Hold control. Its HomeKit service type is configurable
(`holdAccessoryType`: a `Switch` or an `Outlet`); both carry only an `On` characteristic and behave
identically, so the type is a presentation choice.
_Avoid_: hold button, hold switch (when the type matters)

**Reported DI**:
The number HomeKit actually observes. Normally it tracks the Raw DI; while Hold is engaged it stays
at the pinned value.
_Avoid_: exposed value, current value
