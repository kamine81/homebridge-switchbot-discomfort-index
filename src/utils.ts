import { createHmac } from 'crypto';

// A SwitchBot deviceId is a 12-digit hex string derived from the BLE MAC address (e.g. C271111EC0AB)
// https://github.com/OpenWonderLabs/SwitchBotAPI
const DEVICE_ID_PATTERN = /^[A-F0-9]{12}$/i;

export function isValidDeviceId(deviceId: string): boolean {
  return DEVICE_ID_PATTERN.test(deviceId);
}

export function isValidToken(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

// `scale` / `offset` only take effect when `enableScale` is true. We deliberately do NOT express this
// as a discriminated union (e.g. a `scale?: never` branch when enableScale is falsy): SensorConfig is
// produced from untrusted config.json via the `isSensorConfig` type guard, and a sound guard would then
// have to reject "scale/offset set without enableScale" outright — which would silently drop the field
// instead of warning the operator. We keep the invariant at runtime (see the warning in
// platform.ts discoverDevices) so misconfiguration is surfaced rather than type-erased.
export interface SensorConfig {
  name: string;
  deviceId: string;
  updateInterval?: number;
  enableScale?: boolean;
  scale?: number;
  offset?: number;
  enableHold?: boolean;
  holdTimeoutMinutes?: number;
  // Kept as a plain string rather than HoldAccessoryType for the same reason scale/offset are kept
  // loose: a typo must warn and fall back, not drop the whole sensor. Narrowed by
  // resolveHoldAccessoryType. `null` is admitted because the Homebridge UI writes it for a "None"
  // selection, and a sensor must not disappear over a field that has a perfectly good default.
  holdAccessoryType?: string | null;
}

export function isSensorConfig(v: unknown): v is SensorConfig {
  if (typeof v !== 'object' || v === null) return false;
  const obj = v as Record<string, unknown>;
  return (
    typeof obj.name === 'string' &&
    obj.name.length > 0 &&
    typeof obj.deviceId === 'string' &&
    obj.deviceId.length > 0 &&
    (obj.updateInterval === undefined || typeof obj.updateInterval === 'number') &&
    (obj.enableScale === undefined || typeof obj.enableScale === 'boolean') &&
    (obj.scale === undefined || typeof obj.scale === 'number') &&
    (obj.offset === undefined || typeof obj.offset === 'number') &&
    (obj.enableHold === undefined || typeof obj.enableHold === 'boolean') &&
    (obj.holdTimeoutMinutes === undefined || typeof obj.holdTimeoutMinutes === 'number') &&
    (obj.holdAccessoryType === undefined ||
      obj.holdAccessoryType === null ||
      typeof obj.holdAccessoryType === 'string')
  );
}

// The result of resolving a numeric config field: the value to use, plus an optional operator-facing
// warning when the raw input was invalid, out of range, or otherwise adjusted. Resolvers return it as
// `Readonly<ResolvedValue>` to signal that callers should treat the result as immutable.
export interface ResolvedValue {
  value: number;
  warning?: string;
}

const MIN_INTERVAL = 30;
const MAX_INTERVAL = 3600;
const DEFAULT_INTERVAL = 60;

export function resolveUpdateInterval(raw: unknown): Readonly<ResolvedValue> {
  if (raw === undefined) return { value: DEFAULT_INTERVAL };

  if (!Number.isFinite(raw)) {
    return {
      value: DEFAULT_INTERVAL,
      warning: `Invalid updateInterval value (${String(raw)}). Using default of ${DEFAULT_INTERVAL} seconds.`,
    };
  }

  const num = raw as number;
  const rounded = Number.isInteger(num) ? num : Math.round(num);
  const clamped = Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, rounded));

  if (num === clamped) return { value: clamped };

  const parts: string[] = [];
  if (!Number.isInteger(num)) parts.push(`rounded from ${num} to ${rounded}`);
  if (clamped !== rounded)
    parts.push(`clamped to ${clamped === MIN_INTERVAL ? 'minimum' : 'maximum'} ${clamped}`);

  return { value: clamped, warning: `updateInterval ${parts.join(', ')}.` };
}

// Keep these in sync with the `scale` field in config.schema.json (minimum/maximum/default).
// utils.test.ts asserts they match the schema to catch drift.
const MIN_SCALE = 1;
const MAX_SCALE = 10;
const DEFAULT_SCALE = 2;

// Resolves the scale factor used by the optional scaled accessory, which exposes
// (DI - offset) * scale. Scaling lets HomeKit automation thresholds (which only step in increments
// of 0.5) target a finer DI granularity (e.g. scale=3 makes one 0.5-step equal about 0.17 DI). The scale
// may be fractional, so unlike resolveUpdateInterval it is not rounded to an integer.
export function resolveScale(raw: unknown): Readonly<ResolvedValue> {
  if (raw === undefined) return { value: DEFAULT_SCALE };

  if (!Number.isFinite(raw)) {
    return {
      value: DEFAULT_SCALE,
      warning: `Invalid scale value (${String(raw)}). Using default of ${DEFAULT_SCALE}.`,
    };
  }

  const num = raw as number;
  const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, num));

  if (num === clamped) return { value: clamped };

  return {
    value: clamped,
    warning: `scale clamped to ${clamped === MIN_SCALE ? 'minimum' : 'maximum'} ${clamped} (was ${num}).`,
  };
}

// Keep these in sync with the `offset` field in config.schema.json (minimum/maximum/default).
// utils.test.ts asserts they match the schema to catch drift.
const MIN_OFFSET = 0;
const MAX_OFFSET = 150;
const DEFAULT_OFFSET = 0;

// Resolves the offset subtracted from the Discomfort Index before scaling on the scaled accessory.
// It lets the DI band of interest be shifted toward 0 so the scaled value fits within HomeKit's 750
// trigger cap (e.g. offset=60, scale=3 maps DI 60->0 and DI 75->45). May be fractional.
export function resolveOffset(raw: unknown): Readonly<ResolvedValue> {
  if (raw === undefined) return { value: DEFAULT_OFFSET };

  if (!Number.isFinite(raw)) {
    return {
      value: DEFAULT_OFFSET,
      warning: `Invalid offset value (${String(raw)}). Using default of ${DEFAULT_OFFSET}.`,
    };
  }

  const num = raw as number;
  const clamped = Math.min(MAX_OFFSET, Math.max(MIN_OFFSET, num));

  if (num === clamped) return { value: clamped };

  return {
    value: clamped,
    warning: `offset clamped to ${clamped === MIN_OFFSET ? 'minimum' : 'maximum'} ${clamped} (was ${num}).`,
  };
}

export function calculateDiscomfortIndex(temperature: number, humidity: number): number {
  return 0.81 * temperature + 0.01 * humidity * (0.99 * temperature - 14.3) + 46.3;
}

export interface SwitchBotAuthHeaders {
  sign: string;
  t: string;
  nonce: string;
}

// The returned sign and Authorization values are secrets. Never embed them in logs or error messages.
export function buildSwitchBotAuthHeaders(
  token: string,
  secret: string,
  t: string,
  nonce: string,
): SwitchBotAuthHeaders {
  const sign = createHmac('sha256', secret)
    .update(token + t + nonce)
    .digest('base64');
  return { sign, t, nonce };
}

// Keep these in sync with the `holdTimeoutMinutes` field in config.schema.json
// (minimum/maximum/default). utils.test.ts asserts they match the schema to catch drift.
const MIN_HOLD_TIMEOUT_MINUTES = 1;
const MAX_HOLD_TIMEOUT_MINUTES = 240;
export const DEFAULT_HOLD_TIMEOUT_MINUTES = 60;

// Resolves how long Hold stays engaged before releasing itself. The timeout is a failsafe: a Hold left
// on would pin the reported DI indefinitely while the sensor still looks healthy, so the upper bound is
// deliberately a few hours rather than a day. Unlike scale/offset the unit is whole minutes, hence the
// rounding. The field is named with its unit because the neighbouring `updateInterval` is in seconds and
// an unqualified `holdTimeout` would invite entering 30 and getting 30 seconds.
export function resolveHoldTimeoutMinutes(raw: unknown): Readonly<ResolvedValue> {
  if (raw === undefined) return { value: DEFAULT_HOLD_TIMEOUT_MINUTES };

  if (!Number.isFinite(raw)) {
    return {
      value: DEFAULT_HOLD_TIMEOUT_MINUTES,
      warning: `Invalid holdTimeoutMinutes value (${String(raw)}). Using default of ${DEFAULT_HOLD_TIMEOUT_MINUTES} minutes.`,
    };
  }

  const num = raw as number;
  const rounded = Number.isInteger(num) ? num : Math.round(num);
  const clamped = Math.min(MAX_HOLD_TIMEOUT_MINUTES, Math.max(MIN_HOLD_TIMEOUT_MINUTES, rounded));

  if (num === clamped) return { value: clamped };

  const parts: string[] = [];
  if (!Number.isInteger(num)) parts.push(`rounded from ${num} to ${rounded}`);
  if (clamped !== rounded) {
    parts.push(
      `clamped to ${clamped === MIN_HOLD_TIMEOUT_MINUTES ? 'minimum' : 'maximum'} ${clamped}`,
    );
  }

  return { value: clamped, warning: `holdTimeoutMinutes ${parts.join(', ')}.` };
}

// Which HomeKit service the Hold accessory exposes. Both carry only an `On` characteristic, so the
// choice is purely how the Home app presents and groups the accessory; the Hold behaviour is identical.
export type HoldAccessoryType = 'switch' | 'outlet';

// Keep this list and the default in sync with the `holdAccessoryType` enum in config.schema.json.
// utils.test.ts asserts they match to catch drift.
const HOLD_ACCESSORY_TYPES: readonly HoldAccessoryType[] = ['switch', 'outlet'];
export const DEFAULT_HOLD_ACCESSORY_TYPE: HoldAccessoryType = 'switch';

// Resolves the Hold accessory's service type. The default is 'switch' because that is what installs
// predating this option already have: defaulting to anything else would silently swap the service on an
// accessory HomeKit automations may already reference.
export function resolveHoldAccessoryType(
  raw: unknown,
): Readonly<{ value: HoldAccessoryType; warning?: string }> {
  // null is what the Homebridge UI stores for a "None" selection, which it offers on any select that
  // is not marked required. The schema marks this field required so the option is gone, but a config
  // saved before that can still carry a null; it means "unset", not "invalid".
  if (raw === undefined || raw === null) return { value: DEFAULT_HOLD_ACCESSORY_TYPE };

  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : undefined;
  if (
    normalized !== undefined &&
    (HOLD_ACCESSORY_TYPES as readonly string[]).includes(normalized)
  ) {
    return { value: normalized as HoldAccessoryType };
  }

  return {
    value: DEFAULT_HOLD_ACCESSORY_TYPE,
    warning:
      `Invalid holdAccessoryType value (${String(raw)}). Expected one of ${HOLD_ACCESSORY_TYPES.join(', ')}. ` +
      `Using ${DEFAULT_HOLD_ACCESSORY_TYPE}.`,
  };
}
