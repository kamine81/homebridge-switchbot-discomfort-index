import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HapStatusError, HAPStatus } from '@homebridge/hap-nodejs';
import type { Logger } from 'homebridge';

import { DiscomfortIndexAccessory } from './platformAccessory';
import type { SensorConfig } from './platformAccessory';

interface FakeService {
  setCharacteristic: (...args: unknown[]) => FakeService;
  getCharacteristic: (...args: unknown[]) => FakeCharacteristic;
  updateCharacteristic: ReturnType<typeof vi.fn>;
}

interface FakeCharacteristic {
  onGet: (cb: () => unknown) => FakeCharacteristic;
  onSet: (cb: (value: unknown) => unknown) => FakeCharacteristic;
  setProps: (props: unknown) => FakeCharacteristic;
  _getHandler?: () => unknown;
  _setHandler?: (value: unknown) => unknown;
}

function createFakeService(): FakeService & { characteristic: FakeCharacteristic } {
  const characteristic: FakeCharacteristic = {
    onGet: vi.fn().mockImplementation(function (this: FakeCharacteristic, cb: () => unknown) {
      this._getHandler = cb;
      return this;
    }),
    onSet: vi.fn().mockImplementation(function (
      this: FakeCharacteristic,
      cb: (value: unknown) => unknown,
    ) {
      this._setHandler = cb;
      return this;
    }),
    setProps: vi.fn().mockReturnThis(),
  };
  const service: FakeService & { characteristic: FakeCharacteristic } = {
    characteristic,
    setCharacteristic: vi.fn(() => service),
    getCharacteristic: vi.fn(() => characteristic),
    updateCharacteristic: vi.fn(() => service),
  };
  return service;
}

const VALID_SENSOR: SensorConfig = {
  name: 'Living Room',
  deviceId: 'AABBCCDDEEFF',
};

function createPlatformMock(log: Logger) {
  const Service = {
    AccessoryInformation: 'AccessoryInformation',
    TemperatureSensor: 'TemperatureSensor',
    Switch: 'Switch',
    Outlet: 'Outlet',
  };
  const Characteristic = {
    Manufacturer: 'Manufacturer',
    Model: 'Model',
    FirmwareRevision: 'FirmwareRevision',
    SerialNumber: 'SerialNumber',
    Name: 'Name',
    CurrentTemperature: 'CurrentTemperature',
    On: 'On',
  };
  return {
    log,
    Service,
    Characteristic,
    api: {
      hap: {
        HapStatusError,
        HAPStatus,
      },
    },
  };
}

// Models an accessory as the set of services it currently carries, so code that has to add or remove
// one (the Hold service, whose type is configurable) is exercised against real presence/absence rather
// than a fake that hands back every service unconditionally. `existing` seeds the services a cached
// accessory would come back with.
function createAccessoryMock(
  sensor: SensorConfig,
  uuidPrefix = 'switchbot-di-',
  existing: string[] = [],
) {
  const accessoryInfoService = createFakeService();
  const tempSensorService = createFakeService();
  const switchService = createFakeService();
  const outletService = createFakeService();
  const byKey: Record<string, ReturnType<typeof createFakeService>> = {
    AccessoryInformation: accessoryInfoService,
    TemperatureSensor: tempSensorService,
    Switch: switchService,
    Outlet: outletService,
  };

  const services = new Map<string, ReturnType<typeof createFakeService>>([
    ['AccessoryInformation', accessoryInfoService],
    ...existing.map((key) => [key, byKey[key]] as const),
  ]);

  return {
    displayName: sensor.name,
    UUID: `uuid:${uuidPrefix}${sensor.deviceId}`,
    context: { sensor },
    getService: vi.fn((key: unknown) => services.get(String(key))),
    addService: vi.fn((key: unknown) => {
      const service = byKey[String(key)];
      services.set(String(key), service);
      return service;
    }),
    removeService: vi.fn((service: unknown) => {
      for (const [key, value] of services) {
        if (value === service) services.delete(key);
      }
    }),
    on: vi.fn(),
    _tempSensorService: tempSensorService,
    _switchService: switchService,
    _outletService: outletService,
  };
}

describe('DiscomfortIndexAccessory constructor', () => {
  it('throws when context.sensor fails isSensorConfig validation', () => {
    const log: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      log: vi.fn(),
      success: vi.fn(),
    } as unknown as Logger;
    const platform = createPlatformMock(log) as unknown as Parameters<
      typeof DiscomfortIndexAccessory
    >[0];

    const invalidAccessory = {
      displayName: 'Test',
      UUID: 'test-uuid',
      context: { sensor: { deviceId: 'AABBCCDDEEFF' } }, // missing name
      getService: vi.fn(() => createFakeService()),
      addService: vi.fn(() => createFakeService()),
      on: vi.fn(),
    };

    expect(
      () =>
        new DiscomfortIndexAccessory(
          platform,
          invalidAccessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[1],
          'token',
          'secret',
        ),
    ).toThrow('Invalid or missing sensor config in accessory context');
  });
});

describe('DiscomfortIndexAccessory.handleGet', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('test - fetch suppressed')));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function buildAccessory(sensor = VALID_SENSOR, withScaled = false) {
    const log: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      log: vi.fn(),
      success: vi.fn(),
    } as unknown as Logger;

    const platform = createPlatformMock(log) as unknown as Parameters<
      typeof DiscomfortIndexAccessory
    >[0];
    const accessory = createAccessoryMock(sensor);
    const scaledAccessory = withScaled
      ? createAccessoryMock(sensor, 'switchbot-di-scaled-')
      : undefined;

    const handler = new DiscomfortIndexAccessory(
      platform,
      accessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[1],
      'token',
      'secret',
      scaledAccessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[4],
    );

    // getHandler returns the base accessory's value; scaledGet returns the scaled accessory's value.
    const getHandler = accessory._tempSensorService.characteristic._getHandler;
    const scaledGet = scaledAccessory?._tempSensorService.characteristic._getHandler;

    return { handler, getHandler, scaledGet, log };
  }

  it('throws HapStatusError (SERVICE_COMMUNICATION_FAILURE) before first successful refresh', () => {
    const { getHandler } = buildAccessory();
    expect(getHandler).toBeDefined();
    expect(() => getHandler!()).toThrow(HapStatusError);
    expect(() => getHandler!()).toThrow(
      expect.objectContaining({ hapStatus: HAPStatus.SERVICE_COMMUNICATION_FAILURE }),
    );
  });

  it('returns a DI value after the first refresh succeeds', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            statusCode: 100,
            message: 'success',
            body: { temperature: 25, humidity: 60 },
          }),
      }),
    );

    const { handler, getHandler } = buildAccessory();

    await handler.start();

    const result = getHandler!();
    expect(typeof result).toBe('number');
    expect(result as number).toBeGreaterThan(0);

    handler.stop();
  });

  it('exposes raw DI on the base and (DI - offset) * scale on the scaled accessory from one fetch', async () => {
    vi.unstubAllGlobals();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    // 25°C / 60% → DI 72.82; base = 72.8, scaled (72.82 - 0) × 2 → 145.6 (rounded to 0.1)
    const scaledSensor: SensorConfig = { name: 'Scaled', deviceId: 'AABBCCDDEEFF', scale: 2 };
    const { handler, getHandler, scaledGet } = buildAccessory(scaledSensor, true);

    await handler.start();

    expect(getHandler!() as number).toBeCloseTo(72.8, 1);
    expect(scaledGet!() as number).toBeCloseTo(145.6, 1);
    // A single device poll feeds both accessories.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    handler.stop();
  });

  it('applies the offset before scaling on the scaled accessory', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            statusCode: 100,
            message: 'success',
            body: { temperature: 25, humidity: 60 },
          }),
      }),
    );

    // 25°C / 60% → DI 72.82; (72.82 - 70) × 10 → 28.2 (rounded to 0.1)
    const scaledSensor: SensorConfig = {
      name: 'Scaled',
      deviceId: 'AABBCCDDEEFF',
      scale: 10,
      offset: 70,
    };
    const { handler, scaledGet } = buildAccessory(scaledSensor, true);

    await handler.start();

    expect(scaledGet!() as number).toBeCloseTo(28.2, 1);

    handler.stop();
  });

  it("clamps the scaled value to HomeKit's 750 maximum", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            statusCode: 100,
            message: 'success',
            body: { temperature: 40, humidity: 100 },
          }),
      }),
    );

    // 40°C / 100% → DI ≈ 104; × 10 = 1040, which is clamped down to the 750 cap
    const sensor: SensorConfig = { name: 'Clamped', deviceId: 'AABBCCDDEEFF', scale: 10 };
    const { handler, scaledGet, log } = buildAccessory(sensor, true);

    await handler.start();

    expect(scaledGet!() as number).toBe(750);
    // The clamp is surfaced as a warning so a misconfiguration is not silently swallowed.
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('clamped to 750'));
    // The debug line shows the pre-clamp value (1040), not the clamped 750, so the raw computation
    // stays visible for diagnosis.
    expect(log.debug).toHaveBeenCalledWith(expect.stringContaining('= 1040 → clamped 750'));

    handler.stop();
  });

  it('warns once per clamping episode and re-arms after the value returns in range', async () => {
    vi.unstubAllGlobals();
    const clamped = {
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 40, humidity: 100 },
        }),
    };
    const inRange = {
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 22, humidity: 50 },
        }),
    };
    // start() → clamped, tick → still clamped, tick → in range, tick → clamped again.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(clamped)
      .mockResolvedValueOnce(clamped)
      .mockResolvedValueOnce(inRange)
      .mockResolvedValueOnce(clamped);
    vi.stubGlobal('fetch', fetchMock);

    const sensor: SensorConfig = { name: 'Episode', deviceId: 'AABBCCDDEEFF', scale: 10 };
    const { handler, log } = buildAccessory(sensor, true);

    await handler.start(); // 1st clamp → 1 warn
    expect(log.warn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000); // still clamped → suppressed
    expect(log.warn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000); // back in range → reset, no warn
    expect(log.warn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000); // clamped again → new episode → 2nd warn
    expect(log.warn).toHaveBeenCalledTimes(2);

    handler.stop();
  });

  it("clamps the scaled value to HomeKit's -50 minimum", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            statusCode: 100,
            message: 'success',
            body: { temperature: 20, humidity: 50 },
          }),
      }),
    );

    // 20°C / 50% → DI ≈ 65.25; (65.25 - 150) × 1 ≈ -84.75, which is clamped up to the -50 floor
    const sensor: SensorConfig = {
      name: 'Floored',
      deviceId: 'AABBCCDDEEFF',
      scale: 1,
      offset: 150,
    };
    const { handler, scaledGet, log } = buildAccessory(sensor, true);

    await handler.start();

    expect(scaledGet!() as number).toBe(-50);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('clamped to -50'));

    handler.stop();
  });

  it('exposes the raw DI on the base variant regardless of scale/offset (backward compatible)', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            statusCode: 100,
            message: 'success',
            body: { temperature: 25, humidity: 60 },
          }),
      }),
    );

    // scale/offset are ignored because this is the base (non-scaled) accessory
    const sensor: SensorConfig = {
      name: 'Unscaled',
      deviceId: 'AABBCCDDEEFF',
      scale: 2,
      offset: 70,
    };
    const { handler, getHandler } = buildAccessory(sensor);

    await handler.start();

    expect(getHandler!() as number).toBeCloseTo(72.8, 1);

    handler.stop();
  });

  it('forwards out-of-range scale/offset warnings to log.warn when building the scaled accessory', () => {
    // Construction alone resolves scale/offset; no fetch/start needed to surface the warnings.
    const sensor: SensorConfig = { name: 'Bad', deviceId: 'AABBCCDDEEFF', scale: 20, offset: 200 };
    const { log } = buildAccessory(sensor, true);

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('maximum'));
    // Both resolvers report independently (scale clamped to 10, offset clamped to 150).
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it('logs a warn and starts with 60s default when updateInterval is NaN', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            statusCode: 100,
            message: 'success',
            body: { temperature: 25, humidity: 60 },
          }),
      }),
    );

    const nanSensor: SensorConfig = { name: 'Test', deviceId: 'AABBCCDDEEFF', updateInterval: NaN };
    const { handler, log } = buildAccessory(nanSensor);

    await handler.start();

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Invalid updateInterval value'));

    handler.stop();
  });

  it('continues to throw HapStatusError after a failed fetch (does not return 0)', async () => {
    const { handler, getHandler } = buildAccessory();

    await handler.start();

    expect(() => getHandler!()).toThrow(HapStatusError);
    expect(() => getHandler!()).toThrow(
      expect.objectContaining({ hapStatus: HAPStatus.SERVICE_COMMUNICATION_FAILURE }),
    );

    handler.stop();
  });

  it('serves the last reading until it goes stale, then reports communication failure', async () => {
    vi.unstubAllGlobals();
    const ok = {
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    };
    // The first poll succeeds; every later poll rejects (the sensor goes offline).
    const fetchMock = vi.fn().mockResolvedValueOnce(ok).mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);

    // Default 60s interval → 180s (3 missed polls) staleness threshold.
    const { handler, getHandler, log } = buildAccessory();

    await handler.start();
    expect(typeof getHandler!()).toBe('number');

    // Two missed polls (120s): still inside the 180s freshness window, so the last value is served.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(typeof getHandler!()).toBe('number');

    // Past the threshold (240s > 180s): the reading is stale and a communication failure is reported.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(() => getHandler!()).toThrow(
      expect.objectContaining({ hapStatus: HAPStatus.SERVICE_COMMUNICATION_FAILURE }),
    );
    // A second stale read still throws, but the staleness is logged only once per episode.
    expect(() => getHandler!()).toThrow(HapStatusError);
    const staleWarns = (log.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
      (c) => String(c[0]).includes('No successful update'),
    );
    expect(staleWarns).toHaveLength(1);

    handler.stop();
  });

  it('recovers and serves fresh readings again after a successful poll', async () => {
    vi.unstubAllGlobals();
    const ok = {
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    };
    // Success, then four failures (goes stale by 240s), then success again from 300s onward.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(ok);
    vi.stubGlobal('fetch', fetchMock);

    const { handler, getHandler } = buildAccessory();

    await handler.start();
    await vi.advanceTimersByTimeAsync(240_000);
    expect(() => getHandler!()).toThrow(
      expect.objectContaining({ hapStatus: HAPStatus.SERVICE_COMMUNICATION_FAILURE }),
    );

    // A later successful poll restores freshness, so reads return a value again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(typeof getHandler!()).toBe('number');

    handler.stop();
  });

  it('throws HapStatusError when temperature/humidity is non-finite after refresh', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ statusCode: 100, message: 'success', body: {} }),
      }),
    );

    const { handler, getHandler } = buildAccessory();

    await handler.start();

    expect(() => getHandler!()).toThrow(HapStatusError);

    handler.stop();
  });

  it('logs an error and leaves ready=false when the API returns malformed JSON', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')),
      }),
    );

    const { handler, getHandler, log } = buildAccessory();

    await handler.start();

    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse SwitchBot API response as JSON'),
    );
    expect(() => getHandler!()).toThrow(HapStatusError);

    handler.stop();
  });
});

describe('DiscomfortIndexAccessory Hold', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Returns a fetch stub that answers each call with the next reading, repeating the last one.
  function stubReadings(...readings: Array<{ temperature: number; humidity: number }>) {
    let i = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() => {
        const body = readings[Math.min(i++, readings.length - 1)];
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ statusCode: 100, message: 'success', body }),
        });
      }),
    );
  }

  function buildWithHold(
    sensor: SensorConfig = VALID_SENSOR,
    withScaled = false,
    holdExisting: string[] = [],
  ) {
    const log: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      log: vi.fn(),
      success: vi.fn(),
    } as unknown as Logger;

    const platform = createPlatformMock(log) as unknown as Parameters<
      typeof DiscomfortIndexAccessory
    >[0];
    const accessory = createAccessoryMock(sensor);
    const scaledAccessory = withScaled
      ? createAccessoryMock(sensor, 'switchbot-di-scaled-')
      : undefined;
    const holdAccessory = createAccessoryMock(sensor, 'switchbot-di-hold-', holdExisting);

    const handler = new DiscomfortIndexAccessory(
      platform,
      accessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[1],
      'token',
      'secret',
      scaledAccessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[4],
      holdAccessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[5],
    );

    return {
      handler,
      log,
      getBase: accessory._tempSensorService.characteristic._getHandler,
      getScaled: scaledAccessory?._tempSensorService.characteristic._getHandler,
      baseService: accessory._tempSensorService,
      switchService: holdAccessory._switchService,
      outletService: holdAccessory._outletService,
      holdAccessory,
      setHold: holdAccessory._switchService.characteristic._setHandler,
      getHold: holdAccessory._switchService.characteristic._getHandler,
    };
  }

  it('keeps reporting the DI from the moment Hold was engaged', async () => {
    stubReadings({ temperature: 25, humidity: 60 }, { temperature: 35, humidity: 60 });
    const { handler, getBase, setHold } = buildWithHold();

    await handler.start();
    const pinned = getBase!() as number;

    setHold!(true);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(getBase!()).toBe(pinned);
    handler.stop();
  });

  it('pins the scaled value too, so automations targeting it stop tracking the DI', async () => {
    stubReadings({ temperature: 25, humidity: 60 }, { temperature: 35, humidity: 60 });
    const { handler, getScaled, setHold } = buildWithHold(
      { ...VALID_SENSOR, enableScale: true },
      true,
    );

    await handler.start();
    const pinned = getScaled!() as number;

    setHold!(true);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(getScaled!()).toBe(pinned);
    handler.stop();
  });

  it('keeps polling while Hold is engaged, so the reading never goes stale', async () => {
    stubReadings({ temperature: 25, humidity: 60 });
    const { handler, getBase, setHold } = buildWithHold();

    await handler.start();
    setHold!(true);

    // Three intervals is the staleness threshold; without continued polling the getter would throw.
    await vi.advanceTimersByTimeAsync(60_000 * 4);

    expect(fetch).toHaveBeenCalledTimes(5);
    expect(() => getBase!()).not.toThrow();
    handler.stop();
  });

  it('forces the switch off during setup, so a cached ON cannot outlive the handler that owned it', () => {
    stubReadings({ temperature: 25, humidity: 60 });
    const { switchService, handler } = buildWithHold();

    expect(switchService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  it('releases Hold by itself once the timeout elapses, and turns the switch off', async () => {
    stubReadings({ temperature: 25, humidity: 60 }, { temperature: 35, humidity: 60 });
    const sensor = { ...VALID_SENSOR, enableHold: true, holdTimeoutMinutes: 30 };
    const { handler, getBase, switchService, setHold } = buildWithHold(sensor);

    await handler.start();
    const pinned = getBase!() as number;

    setHold!(true);
    await vi.advanceTimersByTimeAsync(30 * 60_000);

    expect(getBase!() as number).toBeGreaterThan(pinned);
    expect(switchService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  it('pushes the latest reading immediately when Hold is released', async () => {
    stubReadings({ temperature: 25, humidity: 60 }, { temperature: 35, humidity: 60 });
    const { handler, getBase, baseService, setHold } = buildWithHold();

    await handler.start();
    const pinned = getBase!() as number;

    setHold!(true);
    await vi.advanceTimersByTimeAsync(60_000);
    baseService.updateCharacteristic.mockClear();

    setHold!(false);

    const live = getBase!() as number;
    expect(live).toBeGreaterThan(pinned);
    expect(baseService.updateCharacteristic).toHaveBeenCalledWith('CurrentTemperature', live);
    handler.stop();
  });

  it('pins the first successful reading when Hold is engaged before any reading exists', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue({
          ok: true,
          json: () =>
            Promise.resolve({
              statusCode: 100,
              message: 'success',
              body: { temperature: 25, humidity: 60 },
            }),
        }),
    );
    const { handler, getBase, setHold } = buildWithHold();

    setHold!(true);
    await handler.start(); // first poll fails, nothing to pin yet
    await vi.advanceTimersByTimeAsync(60_000); // second poll succeeds

    const pinned = getBase!() as number;
    expect(pinned).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getBase!()).toBe(pinned);
    handler.stop();
  });

  it('reports a communication failure when the sensor goes offline during Hold', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { handler, getBase, setHold } = buildWithHold();

    await handler.start();
    setHold!(true);
    fetchMock.mockRejectedValue(new Error('offline'));

    await vi.advanceTimersByTimeAsync(60_000 * 4);

    expect(() => getBase!()).toThrow(HapStatusError);
    handler.stop();
  });

  it('does not extend the timeout when Hold is set on again while already engaged', async () => {
    stubReadings({ temperature: 25, humidity: 60 }, { temperature: 35, humidity: 60 });
    const sensor = { ...VALID_SENSOR, enableHold: true, holdTimeoutMinutes: 30 };
    const { handler, switchService, setHold } = buildWithHold(sensor);

    await handler.start();
    setHold!(true);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    setHold!(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(switchService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  it('re-arms the timeout after Hold is turned off and on again', async () => {
    stubReadings({ temperature: 25, humidity: 60 }, { temperature: 35, humidity: 60 });
    const sensor = { ...VALID_SENSOR, enableHold: true, holdTimeoutMinutes: 30 };
    const { handler, getBase, switchService, setHold } = buildWithHold(sensor);

    await handler.start();
    setHold!(true);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    setHold!(false);
    setHold!(true);
    switchService.updateCharacteristic.mockClear();
    const pinned = getBase!() as number;

    await vi.advanceTimersByTimeAsync(20 * 60_000); // 40 min since the first engage, 20 since the second
    expect(getBase!()).toBe(pinned);
    expect(switchService.updateCharacteristic).not.toHaveBeenCalledWith('On', false);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(switchService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  it('clears the Hold timeout on stop, so a stopped handler leaves no timer behind', async () => {
    stubReadings({ temperature: 25, humidity: 60 });
    const sensor = { ...VALID_SENSOR, enableHold: true, holdTimeoutMinutes: 30 };
    const { handler, switchService, setHold } = buildWithHold(sensor);

    await handler.start();
    setHold!(true);
    switchService.updateCharacteristic.mockClear();
    handler.stop();

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(switchService.updateCharacteristic).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers the switch getter with the current Hold state', async () => {
    stubReadings({ temperature: 25, humidity: 60 });
    const { handler, getHold, setHold } = buildWithHold();

    await handler.start();
    expect(getHold!()).toBe(false);
    setHold!(true);
    expect(getHold!()).toBe(true);
    setHold!(false);
    expect(getHold!()).toBe(false);
    handler.stop();
  });

  it('pushes nothing when Hold is released before any reading has arrived', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const { handler, baseService, setHold } = buildWithHold();

    setHold!(true);
    await handler.start(); // the only poll fails, so there is no DI yet
    baseService.updateCharacteristic.mockClear();

    setHold!(false);

    // Publishing here would hand HomeKit the initial 0 as if it were a measured DI.
    expect(baseService.updateCharacteristic).not.toHaveBeenCalled();
    handler.stop();
  });

  it('pushes nothing when the Hold timeout fires before any reading has arrived', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const sensor = { ...VALID_SENSOR, enableHold: true, holdTimeoutMinutes: 1 };
    const { handler, baseService, switchService, setHold } = buildWithHold(sensor);

    setHold!(true);
    await handler.start();
    baseService.updateCharacteristic.mockClear();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(baseService.updateCharacteristic).not.toHaveBeenCalled();
    // The switch itself must still go off, otherwise the tile stays on with nothing held.
    expect(switchService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  // Once the reading is stale the getters report a communication failure; releasing Hold must not
  // push that outdated value to HomeKit as if it were a fresh change.
  it('pushes nothing when Hold is released after the reading has gone stale', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { handler, getBase, getScaled, baseService, setHold } = buildWithHold(
      { ...VALID_SENSOR, enableScale: true },
      true,
    );

    await handler.start();
    setHold!(true);
    fetchMock.mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(60_000 * 4);
    expect(() => getBase!()).toThrow(HapStatusError);
    baseService.updateCharacteristic.mockClear();

    setHold!(false);

    expect(baseService.updateCharacteristic).not.toHaveBeenCalled();
    expect(() => getBase!()).toThrow(HapStatusError);
    expect(() => getScaled!()).toThrow(HapStatusError);
    handler.stop();
  });

  it('does not name the stale DI in the log when Hold is released after the reading has gone stale', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { handler, log, setHold } = buildWithHold();

    await handler.start();
    setHold!(true);
    fetchMock.mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(60_000 * 4);
    setHold!(false);

    const releaseLog = (log.info as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((args) => String(args[0]))
      .find((line) => line.includes('Hold released'));
    expect(releaseLog).toContain('communication failure');
    expect(releaseLog).not.toMatch(/DI \d/);
    handler.stop();
  });

  it('pushes nothing when the Hold timeout fires after the reading has gone stale', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature: 25, humidity: 60 },
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const sensor = { ...VALID_SENSOR, enableHold: true, holdTimeoutMinutes: 5 };
    const { handler, baseService, switchService, setHold } = buildWithHold(sensor);

    await handler.start();
    setHold!(true);
    fetchMock.mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(60_000 * 4); // stale, Hold still engaged
    baseService.updateCharacteristic.mockClear();

    await vi.advanceTimersByTimeAsync(60_000); // the timeout fires

    expect(baseService.updateCharacteristic).not.toHaveBeenCalled();
    expect(switchService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  it('resumes publishing on the first fresh reading after Hold was released while stale', async () => {
    const reading = (temperature: number) => ({
      ok: true,
      json: () =>
        Promise.resolve({
          statusCode: 100,
          message: 'success',
          body: { temperature, humidity: 60 },
        }),
    });
    const fetchMock = vi.fn().mockResolvedValue(reading(25));
    vi.stubGlobal('fetch', fetchMock);
    const { handler, getBase, baseService, setHold } = buildWithHold();

    await handler.start();
    const pinned = getBase!() as number;
    setHold!(true);
    fetchMock.mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(60_000 * 4);
    setHold!(false);
    baseService.updateCharacteristic.mockClear();

    fetchMock.mockResolvedValue(reading(35));
    await vi.advanceTimersByTimeAsync(60_000);

    const live = getBase!() as number;
    expect(live).toBeGreaterThan(pinned);
    expect(baseService.updateCharacteristic).toHaveBeenCalledWith('CurrentTemperature', live);
    handler.stop();
  });

  it('never names a DI in Hold logs before the first reading has arrived', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const { handler, log, setHold } = buildWithHold();

    setHold!(true);
    await handler.start();
    setHold!(false);

    // The initial 0 is not a measured DI; naming it in a log invites chasing a reading that never was.
    const holdLogs = (log.info as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((args) => String(args[0]))
      .filter((line) => line.includes('Hold'));
    expect(holdLogs).toHaveLength(2);
    for (const line of holdLogs) {
      expect(line).not.toMatch(/DI 0\b/);
      expect(line).toContain('no reading yet');
    }
    handler.stop();
  });
});

describe('DiscomfortIndexAccessory Hold accessory type', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('test - fetch suppressed')));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function build(sensor: SensorConfig, existing: string[] = []) {
    const log: Logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      log: vi.fn(),
      success: vi.fn(),
    } as unknown as Logger;
    const platform = createPlatformMock(log) as unknown as Parameters<
      typeof DiscomfortIndexAccessory
    >[0];
    const accessory = createAccessoryMock(sensor);
    const holdAccessory = createAccessoryMock(sensor, 'switchbot-di-hold-', existing);

    const handler = new DiscomfortIndexAccessory(
      platform,
      accessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[1],
      'token',
      'secret',
      undefined,
      holdAccessory as unknown as Parameters<typeof DiscomfortIndexAccessory>[5],
    );
    return { handler, log, holdAccessory };
  }

  it('exposes Hold as a Switch by default, so an existing install keeps the accessory it was set up with', () => {
    const { handler, holdAccessory } = build({ ...VALID_SENSOR, enableHold: true });

    expect(holdAccessory.addService).toHaveBeenCalledWith('Switch');
    expect(holdAccessory.addService).not.toHaveBeenCalledWith('Outlet');
    handler.stop();
  });

  it('exposes Hold as an Outlet when configured', () => {
    const { handler, holdAccessory } = build({
      ...VALID_SENSOR,
      enableHold: true,
      holdAccessoryType: 'outlet',
    });

    expect(holdAccessory.addService).toHaveBeenCalledWith('Outlet');
    expect(holdAccessory.addService).not.toHaveBeenCalledWith('Switch');
    handler.stop();
  });

  it('drives Hold through the Outlet On characteristic', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              statusCode: 100,
              message: 'success',
              body: { temperature: 25, humidity: 60 },
            }),
        }),
      ),
    );
    const { handler, holdAccessory } = build({
      ...VALID_SENSOR,
      enableHold: true,
      holdAccessoryType: 'outlet',
    });
    const outlet = holdAccessory._outletService;

    await handler.start();
    outlet.characteristic._setHandler!(true);

    expect(outlet.characteristic._getHandler!()).toBe(true);
    handler.stop();
  });

  it('forces the Outlet off during setup, the same as the Switch', () => {
    const { handler, holdAccessory } = build({
      ...VALID_SENSOR,
      enableHold: true,
      holdAccessoryType: 'outlet',
    });

    expect(holdAccessory._outletService.updateCharacteristic).toHaveBeenCalledWith('On', false);
    handler.stop();
  });

  // The Hold accessory keeps its UUID across a type change, so the cached accessory still carries the
  // service of the old type. Left in place it would show up as a second button on the same accessory.
  it('removes a cached Switch when the type is changed to Outlet', () => {
    const { handler, holdAccessory } = build(
      { ...VALID_SENSOR, enableHold: true, holdAccessoryType: 'outlet' },
      ['Switch'],
    );

    expect(holdAccessory.removeService).toHaveBeenCalledWith(holdAccessory._switchService);
    expect(holdAccessory.addService).toHaveBeenCalledWith('Outlet');
    handler.stop();
  });

  it('removes a cached Outlet when the type is changed back to Switch', () => {
    const { handler, holdAccessory } = build(
      { ...VALID_SENSOR, enableHold: true, holdAccessoryType: 'switch' },
      ['Outlet'],
    );

    expect(holdAccessory.removeService).toHaveBeenCalledWith(holdAccessory._outletService);
    expect(holdAccessory.addService).toHaveBeenCalledWith('Switch');
    handler.stop();
  });

  it('leaves the service alone when the type is unchanged', () => {
    const { handler, holdAccessory } = build(
      { ...VALID_SENSOR, enableHold: true, holdAccessoryType: 'outlet' },
      ['Outlet'],
    );

    expect(holdAccessory.removeService).not.toHaveBeenCalled();
    expect(holdAccessory.addService).not.toHaveBeenCalled();
    handler.stop();
  });

  it('falls back to a Switch and warns when the configured type is not recognised', () => {
    const { handler, log, holdAccessory } = build({
      ...VALID_SENSOR,
      enableHold: true,
      holdAccessoryType: 'lightbulb',
    });

    expect(holdAccessory.addService).toHaveBeenCalledWith('Switch');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('holdAccessoryType'));
    handler.stop();
  });
});
