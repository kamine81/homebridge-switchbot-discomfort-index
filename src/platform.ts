import {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge';

import {
  HOLD_NAME_SUFFIX,
  HOLD_UUID_PREFIX,
  PLATFORM_NAME,
  PLUGIN_NAME,
  SCALED_NAME_SUFFIX,
  SCALED_UUID_PREFIX,
  UUID_PREFIX,
} from './settings';
import { DiscomfortIndexAccessory } from './platformAccessory';
import {
  DEFAULT_HOLD_ACCESSORY_TYPE,
  DEFAULT_HOLD_TIMEOUT_MINUTES,
  isValidDeviceId,
  isSensorConfig,
  isValidToken,
  resolveHoldAccessoryType,
  resolveHoldTimeoutMinutes,
  type SensorConfig,
} from './utils';

export class SwitchBotDiscomfortIndexPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  public readonly accessories: PlatformAccessory[] = [];
  private readonly handlers = new Map<string, DiscomfortIndexAccessory>();

  constructor(
    public readonly log: Logger,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = this.api.hap.Service;
    this.Characteristic = this.api.hap.Characteristic;

    this.log.debug('Initializing platform:', this.config.name);

    this.api.on('didFinishLaunching', () => {
      this.discoverDevices();
    });

    this.api.on('shutdown', () => {
      for (const handler of this.handlers.values()) {
        handler.stop();
      }
      this.handlers.clear();
    });
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.log.info('Restoring accessory from cache:', accessory.displayName);
    this.accessories.push(accessory);
  }

  private discoverDevices(): void {
    const token: unknown = this.config.token;
    const secret: unknown = this.config.secret;
    const rawSensors: unknown[] = Array.isArray(this.config.sensors) ? this.config.sensors : [];

    if (!isValidToken(token) || !isValidToken(secret)) {
      this.log.error('SwitchBot token/secret is missing or empty. Please check your config.json.');
      return;
    }

    if (rawSensors.length === 0) {
      this.log.warn('No sensors configured. Please add at least one sensor.');
    }

    const validUuids = new Set<string>();
    let startIndex = 0;

    for (const sensor of rawSensors) {
      if (!isSensorConfig(sensor)) {
        this.log.warn('Skipped a sensor with missing deviceId or name.');
        continue;
      }

      if (!isValidDeviceId(sensor.deviceId)) {
        this.log.warn(`Skipped a sensor with invalid deviceId: ${sensor.deviceId}`);
        continue;
      }

      // The base accessory always exposes the raw DI.
      const baseUuid = this.api.hap.uuid.generate(`${UUID_PREFIX}${sensor.deviceId}`);
      validUuids.add(baseUuid);
      const baseAccessory = this.resolveAccessory(baseUuid, sensor.name, sensor);

      // When enabled, an additional accessory exposes the scaled/offset value for finer triggers.
      let scaledAccessory: PlatformAccessory | undefined;
      if (sensor.enableScale) {
        const scaledUuid = this.api.hap.uuid.generate(`${SCALED_UUID_PREFIX}${sensor.deviceId}`);
        validUuids.add(scaledUuid);
        scaledAccessory = this.resolveAccessory(
          scaledUuid,
          sensor.name + SCALED_NAME_SUFFIX,
          sensor,
        );
      } else if (sensor.scale !== undefined || sensor.offset !== undefined) {
        // scale/offset only take effect on the scaled accessory; without enableScale they are ignored.
        this.log.warn(
          `[${sensor.name}] scale/offset are set but enableScale is not enabled; they will be ignored.`,
        );
      }

      // When enabled, a switch or outlet accessory lets the operator pin the reported DI
      // (see CONTEXT.md: Hold).
      let holdAccessory: PlatformAccessory | undefined;
      if (sensor.enableHold) {
        const holdUuid = this.api.hap.uuid.generate(`${HOLD_UUID_PREFIX}${sensor.deviceId}`);
        validUuids.add(holdUuid);
        holdAccessory = this.resolveAccessory(holdUuid, sensor.name + HOLD_NAME_SUFFIX, sensor);
      } else {
        // These only take effect on the hold accessory; without enableHold they are ignored. Warn only
        // about values that would actually have changed something: the Homebridge UI writes every
        // field's default into config.json, so warning on mere presence would fire for operators who
        // never touched Hold at all. An invalid value resolves to the default but carries a warning, so
        // it counts as set: otherwise a typo would stay silent until Hold is enabled.
        const timeout = resolveHoldTimeoutMinutes(sensor.holdTimeoutMinutes);
        const accessoryType = resolveHoldAccessoryType(sensor.holdAccessoryType);
        const ignored = [
          timeout.value !== DEFAULT_HOLD_TIMEOUT_MINUTES || timeout.warning !== undefined
            ? 'holdTimeoutMinutes'
            : undefined,
          accessoryType.value !== DEFAULT_HOLD_ACCESSORY_TYPE || accessoryType.warning !== undefined
            ? 'holdAccessoryType'
            : undefined,
        ].filter((f): f is string => f !== undefined);
        if (ignored.length > 0) {
          this.log.warn(
            `[${sensor.name}] ${ignored.join('/')} ${ignored.length === 1 ? 'is' : 'are'} set but enableHold ` +
              `is not enabled; ${ignored.length === 1 ? 'it' : 'they'} will be ignored.`,
          );
        }
      }

      // One handler per device drives every accessory from a single API poll. It is keyed by the
      // base UUID; stop any previous handler before replacing it to avoid leaking its timer.
      this.handlers.get(baseUuid)?.stop();
      const handler = new DiscomfortIndexAccessory(
        this,
        baseAccessory,
        token,
        secret,
        scaledAccessory,
        holdAccessory,
      );
      this.handlers.set(baseUuid, handler);
      this.scheduleStart(handler, sensor.name, startIndex * 200);
      startIndex++;
    }

    const stale = this.accessories.filter((a) => !validUuids.has(a.UUID));
    if (stale.length > 0) {
      this.log.info(`Removing ${stale.length} stale accessor${stale.length === 1 ? 'y' : 'ies'}.`);
      // Stale entries are usually only restored from cache (no handler), but stop() is called
      // in case discoverDevices runs again in the same process.
      for (const accessory of stale) {
        this.handlers.get(accessory.UUID)?.stop();
        this.handlers.delete(accessory.UUID);
      }
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    }
  }

  // Returns the accessory for a UUID, reusing a cached/registered one or registering a new one.
  private resolveAccessory(
    uuid: string,
    displayName: string,
    sensor: SensorConfig,
  ): PlatformAccessory {
    const existing = this.accessories.find((a) => a.UUID === uuid);
    if (existing) {
      this.log.info('Reconfiguring existing accessory:', existing.displayName);
      existing.context.sensor = sensor;
      return existing;
    }

    this.log.info('Registering new accessory:', displayName);
    const accessory = new this.api.platformAccessory(displayName, uuid);
    accessory.context.sensor = sensor;
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    this.accessories.push(accessory);
    return accessory;
  }

  private scheduleStart(
    handler: DiscomfortIndexAccessory,
    displayName: string,
    delay: number,
  ): void {
    setTimeout(() => {
      handler.start().catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.log.error(`[${displayName}] Handler failed to start: ${message}`);
      });
    }, delay);
  }
}
