import { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import { randomUUID } from 'crypto';

import pkg from '../package.json';
import {
  HOLD_NAME_SUFFIX,
  SCALED_NAME_SUFFIX,
  SWITCHBOT_API_BASE,
  SWITCHBOT_API_TIMEOUT_MS,
} from './settings';
import { SwitchBotDiscomfortIndexPlatform } from './platform';
import {
  buildSwitchBotAuthHeaders,
  calculateDiscomfortIndex,
  isSensorConfig,
  isValidDeviceId,
  resolveHoldAccessoryType,
  resolveHoldTimeoutMinutes,
  resolveOffset,
  resolveScale,
  resolveUpdateInterval,
  type SensorConfig,
} from './utils';

export type { SensorConfig } from './utils';

// Empirically, the Home app's automation threshold picker for a temperature sensor (confirmed on
// iOS 26.5) only accepts values up to 750; values beyond that cannot be selected as a trigger.
// The exposed (scaled) value must stay within this range or it is useless as a trigger. This is not
// part of any documented HAP spec, so revisit if Apple changes the picker behaviour.
const DI_MIN_VALUE = -50;
const DI_MAX_VALUE = 750;

// A getter answers with the last reading until it goes stale, i.e. older than this many update
// intervals. Three is a deliberate, conservative default: long enough to ride out a couple of slow or
// failed polls, short enough that HomeKit surfaces SERVICE_COMMUNICATION_FAILURE before automations act
// on hours-old data.
const STALE_INTERVAL_FACTOR = 3;

function clampToRange(value: number): number {
  return Math.min(DI_MAX_VALUE, Math.max(DI_MIN_VALUE, value));
}

interface SwitchBotStatusResponse {
  statusCode: number;
  message: string;
  body: {
    temperature?: number;
    humidity?: number;
    [key: string]: unknown;
  };
}

// One handler per device. It owns the base accessory (raw DI) and, when configured, an additional
// scaled accessory exposing (DI - offset) * scale. The device status is fetched once per interval
// and used to update both accessories, so enabling scaling does not add extra API calls.
export class DiscomfortIndexAccessory {
  private readonly sensor: SensorConfig;
  private readonly baseService: Service;
  private readonly scaledService?: Service;
  private readonly scale: number;
  private readonly offset: number;
  // The values reported to HomeKit. Normally they track the live readings below; while Hold is
  // engaged they stay pinned at the value they had when Hold was engaged.
  private currentDI = 0; // raw DI exposed by the base accessory
  private currentScaled = 0; // (DI - offset) * scale exposed by the scaled accessory
  // The latest readings, updated on every successful refresh regardless of Hold.
  private liveDI = 0;
  private liveScaled = 0;
  private holdService?: Service;
  private held = false;
  private holdTimeoutMs = 0;
  private holdTimer?: NodeJS.Timeout;
  // Timestamp (ms) of the last successful refresh, or undefined before the first success. Getters serve
  // the last reading until it is older than staleThresholdMs, then report a communication failure.
  private lastSuccessAt?: number;
  private staleThresholdMs = 0;
  // Warn once when reads begin failing the freshness check; re-armed on the next successful refresh.
  private staleWarned = false;
  private timer?: NodeJS.Timeout;
  // Track whether each value is currently being clamped, so the warning is logged once per clamping
  // episode instead of every interval. Reset when the value falls back within range.
  private baseClampWarned = false;
  private scaledClampWarned = false;

  constructor(
    private readonly platform: SwitchBotDiscomfortIndexPlatform,
    accessory: PlatformAccessory,
    private readonly token: string,
    private readonly secret: string,
    scaledAccessory?: PlatformAccessory,
    holdAccessory?: PlatformAccessory,
  ) {
    const raw: unknown = accessory.context.sensor;
    if (!isSensorConfig(raw)) {
      throw new Error('Invalid or missing sensor config in accessory context');
    }
    this.sensor = raw;

    if (!isValidDeviceId(this.sensor.deviceId)) {
      throw new Error(`Invalid deviceId format: ${this.sensor.deviceId}`);
    }

    // The base accessory always exposes the raw DI.
    this.baseService = this.setupService(
      accessory,
      this.sensor.name,
      this.sensor.deviceId,
      this.handleGetBase.bind(this),
    );

    // The scaled accessory exposes (DI - offset) * scale so HomeKit automation thresholds (which step
    // in increments of 0.5) can target a finer DI granularity.
    if (scaledAccessory) {
      const { value: scale, warning: scaleWarning } = resolveScale(this.sensor.scale);
      const { value: offset, warning: offsetWarning } = resolveOffset(this.sensor.offset);
      const scaledName = this.sensor.name + SCALED_NAME_SUFFIX;
      if (scaleWarning) {
        this.platform.log.warn(`[${scaledName}] ${scaleWarning}`);
      }
      if (offsetWarning) {
        this.platform.log.warn(`[${scaledName}] ${offsetWarning}`);
      }
      this.scale = scale;
      this.offset = offset;
      this.scaledService = this.setupService(
        scaledAccessory,
        scaledName,
        `${this.sensor.deviceId}-scaled`,
        this.handleGetScaled.bind(this),
      );
    } else {
      this.scale = 1;
      this.offset = 0;
    }

    if (holdAccessory) {
      this.setupHoldService(holdAccessory);
    }
  }

  // Configures the Hold accessory: a Switch or an Outlet that, while on, pins the reported DI. Both
  // service types carry only an `On` characteristic, so the choice changes nothing but how the Home app
  // presents and groups the accessory.
  private setupHoldService(accessory: PlatformAccessory): void {
    const displayName = this.sensor.name + HOLD_NAME_SUFFIX;

    this.setupAccessoryInformation(accessory, `${this.sensor.deviceId}-hold`);

    const { value: accessoryType, warning: typeWarning } = resolveHoldAccessoryType(
      this.sensor.holdAccessoryType,
    );
    if (typeWarning) {
      this.platform.log.warn(`[${displayName}] ${typeWarning}`);
    }
    const wanted =
      accessoryType === 'outlet' ? this.platform.Service.Outlet : this.platform.Service.Switch;
    const other =
      accessoryType === 'outlet' ? this.platform.Service.Switch : this.platform.Service.Outlet;

    // The Hold accessory keeps its UUID when the type changes, so a cached accessory still carries the
    // service of the previous type. Left in place it would surface as a second button on the same tile.
    const staleService = accessory.getService(other);
    if (staleService) {
      this.platform.log.info(
        `[${displayName}] Switching the Hold accessory to a ${accessoryType}.`,
      );
      accessory.removeService(staleService);
    }

    const service = accessory.getService(wanted) || accessory.addService(wanted);

    const { value: timeoutMinutes, warning } = resolveHoldTimeoutMinutes(
      this.sensor.holdTimeoutMinutes,
    );
    if (warning) {
      this.platform.log.warn(`[${displayName}] ${warning}`);
    }
    this.holdTimeoutMs = timeoutMinutes * 60 * 1000;

    service.setCharacteristic(this.platform.Characteristic.Name, displayName);
    service
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(() => this.held)
      .onSet((value) => this.setHold(Boolean(value)));

    // Homebridge restores cached characteristic values on startup, so a Hold left on before a restart
    // would come back on while this freshly constructed handler has Hold disengaged. Pushing off here
    // keeps the visible switch in step with the handler that actually owns the state. The same applies
    // without a restart: a config reload builds a new handler but reuses the cached accessory.
    service.updateCharacteristic(this.platform.Characteristic.On, false);

    accessory.on('identify', () => {
      this.platform.log.info(`[${displayName}] identify`);
    });

    this.holdService = service;
  }

  private setHold(on: boolean): void {
    if (on === this.held) {
      return;
    }
    this.held = on;

    this.clearHoldTimer();

    if (on) {
      // The timeout is a failsafe against a Hold nobody turns off: the DI would stay pinned while the
      // sensor still looks healthy, so nothing would ever surface the mistake.
      this.holdTimer = setTimeout(() => this.releaseHoldOnTimeout(), this.holdTimeoutMs);
      this.platform.log.info(
        `[${this.sensor.name}] Hold engaged; reporting ${this.describeReported()} until released.`,
      );
      return;
    }

    // Releasing republishes the live readings straight away. Waiting for the next tick would leave the
    // pinned value in place for up to a full update interval after the operator released Hold.
    this.publishLive();
    this.platform.log.info(
      `[${this.sensor.name}] Hold released; now reporting ${this.describeReported()}.`,
    );
  }

  // Names what HomeKit is being told, for logs. Before the first successful poll `currentDI` is still
  // its initial 0, which was never measured; naming it would invite chasing a reading that never was.
  // Once the reading is stale HomeKit gets a communication failure, not the last DI, so say that.
  private describeReported(): string {
    if (this.lastSuccessAt === undefined) {
      return 'no reading yet';
    }
    return this.isFresh() ? `DI ${this.currentDI}` : 'a communication failure (reading is stale)';
  }

  private clearHoldTimer(): void {
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = undefined;
    }
  }

  // Releases Hold when the timeout expires. The switch is pushed back to off as well, otherwise the
  // Home app would keep showing Hold as engaged and a tap would read as "turn off" on an already
  // released Hold, leaving the operator unable to re-engage it in one tap.
  private releaseHoldOnTimeout(): void {
    this.holdTimer = undefined;
    this.held = false;
    this.publishLive();
    this.holdService?.updateCharacteristic(this.platform.Characteristic.On, false);
    this.platform.log.info(
      `[${this.sensor.name}] Hold timed out after ${this.holdTimeoutMs / 60000} minutes; ` +
        `now reporting ${this.describeReported()}.`,
    );
  }

  // Copies the latest readings into the reported values and pushes them to HomeKit. Does nothing unless
  // the last reading is fresh: before the first successful poll there is no reading (pushing the initial
  // 0 would hand HomeKit a DI that was never measured), and once the reading is stale pushing it would
  // announce outdated data as a change. The getters keep reporting a communication failure instead, and
  // the next successful refresh publishes because Hold is no longer engaged.
  private publishLive(): void {
    if (!this.isFresh()) {
      return;
    }
    this.currentDI = this.liveDI;
    this.baseService.updateCharacteristic(
      this.platform.Characteristic.CurrentTemperature,
      this.currentDI,
    );
    if (this.scaledService) {
      this.currentScaled = this.liveScaled;
      this.scaledService.updateCharacteristic(
        this.platform.Characteristic.CurrentTemperature,
        this.currentScaled,
      );
    }
  }

  // Every accessory this handler owns reports the same manufacturer/model, distinguished by serial.
  private setupAccessoryInformation(accessory: PlatformAccessory, serialNumber: string): void {
    accessory
      .getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'SwitchBot')
      .setCharacteristic(this.platform.Characteristic.Model, pkg.displayName)
      .setCharacteristic(this.platform.Characteristic.FirmwareRevision, pkg.version)
      .setCharacteristic(this.platform.Characteristic.SerialNumber, serialNumber);
  }

  // Configures the AccessoryInformation and TemperatureSensor services on an accessory.
  private setupService(
    accessory: PlatformAccessory,
    displayName: string,
    serialNumber: string,
    onGet: () => CharacteristicValue,
  ): Service {
    this.setupAccessoryInformation(accessory, serialNumber);

    const service =
      accessory.getService(this.platform.Service.TemperatureSensor) ||
      accessory.addService(this.platform.Service.TemperatureSensor);

    service.setCharacteristic(this.platform.Characteristic.Name, displayName);

    // The HomeKit CurrentTemperature standard range is -270–100 °C. Both the base and scaled services
    // share these props for simplicity; maxValue is widened to 750 for the scaled service's sake (see
    // DI_MAX_VALUE above). The base raw DI never approaches the bounds, but its value is clamped in
    // refresh() defensively all the same.
    service
      .getCharacteristic(this.platform.Characteristic.CurrentTemperature)
      .onGet(onGet)
      .setProps({ minValue: DI_MIN_VALUE, maxValue: DI_MAX_VALUE, minStep: 0.1 });

    accessory.on('identify', () => {
      this.platform.log.info(`[${displayName}] identify`);
    });

    return service;
  }

  async start(): Promise<void> {
    const { value: intervalSec, warning } = resolveUpdateInterval(this.sensor.updateInterval);
    if (warning) {
      this.platform.log.warn(`[${this.sensor.name}] ${warning}`);
    }
    // Set before the first refresh so a successful refresh is never measured against a 0 threshold.
    this.staleThresholdMs = intervalSec * 1000 * STALE_INTERVAL_FACTOR;
    await this.refresh();
    this.timer = setInterval(() => this.refresh(), intervalSec * 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.clearHoldTimer();
  }

  private handleGetBase(): CharacteristicValue {
    this.ensureFresh();
    return this.currentDI;
  }

  private handleGetScaled(): CharacteristicValue {
    this.ensureFresh();
    return this.currentScaled;
  }

  // True when there has been a successful refresh no older than the staleness threshold.
  private isFresh(): boolean {
    return (
      this.lastSuccessAt !== undefined && Date.now() - this.lastSuccessAt <= this.staleThresholdMs
    );
  }

  // Throws SERVICE_COMMUNICATION_FAILURE when there has been no successful refresh, or the last one is
  // older than the staleness threshold. Without the staleness check a sensor that went offline after one
  // success would keep answering reads with a frozen value, so automations would act on outdated data.
  private ensureFresh(): void {
    if (this.isFresh()) {
      return;
    }

    // Warn once per stale episode, but only after a prior success; the pre-first-refresh case throws
    // silently (HomeKit polls during startup and that is expected, not worth logging).
    if (this.lastSuccessAt !== undefined && !this.staleWarned) {
      const ageSec = Math.round((Date.now() - this.lastSuccessAt) / 1000);
      this.platform.log.warn(
        `[${this.sensor.name}] No successful update for ${ageSec}s; reporting communication failure to HomeKit.`,
      );
      this.staleWarned = true;
    }

    throw new this.platform.api.hap.HapStatusError(
      this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    );
  }

  // Clamps a value to the HomeKit range and, if it actually clamped, logs a warning once per clamping
  // episode (tracked by the caller's getWarned/setWarned). The flag resets when the value is back in
  // range, so a new episode after recovery warns again. `hint` adds caller-specific guidance.
  private clampWithWarning(
    label: string,
    raw: number,
    getWarned: () => boolean,
    setWarned: (v: boolean) => void,
    hint = '',
  ): number {
    const clamped = clampToRange(raw);
    if (clamped === raw) {
      setWarned(false);
      return clamped;
    }
    if (!getWarned()) {
      this.platform.log.warn(
        `[${label}] value ${raw} clamped to ${clamped} (allowed ${DI_MIN_VALUE}..${DI_MAX_VALUE})${hint}.`,
      );
      setWarned(true);
    }
    return clamped;
  }

  private async refresh(): Promise<void> {
    const sensor = this.sensor;
    try {
      const body = await this.fetchStatus(sensor.deviceId);
      const t = Number(body.temperature);
      const h = Number(body.humidity);

      if (!Number.isFinite(t) || !Number.isFinite(h)) {
        this.platform.log.warn(`[${sensor.name}] Failed to read temperature/humidity:`, body);
        return;
      }

      const di = calculateDiscomfortIndex(t, h);
      const rawDI = Math.round(di * 10) / 10;
      // Hold normally suppresses the update, but there is nothing to hold before the first reading
      // arrives: Hold can be engaged while the sensor is still unreachable, and pinning a value that
      // was never measured would leave the accessory reporting 0 forever.
      const publish = !this.held || this.lastSuccessAt === undefined;
      // The raw DI normally stays well within range; clamp defensively but warn if it ever fires, as
      // that signals an upstream problem (e.g. an absurd-but-finite reading) rather than mere scaling.
      this.liveDI = this.clampWithWarning(
        sensor.name,
        rawDI,
        () => this.baseClampWarned,
        (v) => {
          this.baseClampWarned = v;
        },
      );
      if (publish) {
        this.currentDI = this.liveDI;
        this.baseService.updateCharacteristic(
          this.platform.Characteristic.CurrentTemperature,
          this.currentDI,
        );
      }

      let scaledDebug = '';
      if (this.scaledService) {
        const scaledValue = Math.round((di - this.offset) * this.scale * 10) / 10;
        // Clamping here means scale/offset push the value past HomeKit's usable range, so the
        // accessory pegs at a boundary and automations stop tracking the DI.
        this.liveScaled = this.clampWithWarning(
          `${sensor.name}${SCALED_NAME_SUFFIX}`,
          scaledValue,
          () => this.scaledClampWarned,
          (v) => {
            this.scaledClampWarned = v;
          },
          `; check scale=${this.scale}/offset=${this.offset}`,
        );
        if (publish) {
          this.currentScaled = this.liveScaled;
          this.scaledService.updateCharacteristic(
            this.platform.Characteristic.CurrentTemperature,
            this.currentScaled,
          );
        }
        scaledDebug =
          ` [scaled (DI-${this.offset})×${this.scale} = ${scaledValue}` +
          (this.liveScaled !== scaledValue ? ` → clamped ${this.liveScaled}]` : ']');
      }

      this.lastSuccessAt = Date.now();
      this.staleWarned = false;

      // While Hold is engaged the live DI logged here is deliberately not the number HomeKit sees, so
      // say what is actually being reported.
      const holdDebug = this.held ? ` [held at ${this.currentDI}]` : '';
      this.platform.log.debug(
        `[${sensor.name}] T=${t}℃ H=${h}% → DI=${rawDI}${scaledDebug}${holdDebug}`,
      );
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        this.platform.log.error(
          `[${sensor.name}] SwitchBot API timed out (${SWITCHBOT_API_TIMEOUT_MS}ms)`,
        );
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.platform.log.error(`[${sensor.name}] SwitchBot API request failed: ${message}`);
      if (err instanceof Error && err.stack) {
        this.platform.log.debug(`[${sensor.name}] ${err.stack}`);
      }
    }
  }

  private async fetchStatus(deviceId: string) {
    // Never log the sign or Authorization header values.
    const headers = buildSwitchBotAuthHeaders(
      this.token,
      this.secret,
      Date.now().toString(),
      randomUUID(),
    );

    const res = await fetch(`${SWITCHBOT_API_BASE}/v1.1/devices/${deviceId}/status`, {
      method: 'GET',
      headers: {
        Authorization: this.token,
        sign: headers.sign,
        t: headers.t,
        nonce: headers.nonce,
        'Content-Type': 'application/json; charset=utf-8',
      },
      signal: AbortSignal.timeout(SWITCHBOT_API_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    let json: SwitchBotStatusResponse;
    try {
      json = (await res.json()) as SwitchBotStatusResponse;
    } catch {
      throw new Error('Failed to parse SwitchBot API response as JSON');
    }

    if (json.statusCode !== 100) {
      throw new Error(`SwitchBot API error: ${json.message} (statusCode=${json.statusCode})`);
    }

    return json.body;
  }
}
