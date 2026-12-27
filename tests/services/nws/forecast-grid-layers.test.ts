/**
 * @fileoverview Per-period values from the forecast grid through the real service and tool:
 * feels-like and wet-bulb globe temperatures, and a layer NWS holds no values for.
 * @module tests/services/nws/forecast-grid-layers
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cysDailyResponse,
  miamiDailyResponse,
  miamiGridResponse,
  minneapolisDailyResponse,
  minneapolisGridResponse,
} from '../../fixtures/forecast-captures.js';

const GRID = 'https://api.weather.gov/gridpoints/MFL/75,60';
const DAILY = `${GRID}/forecast`;
const HOURLY = `${GRID}/forecast/hourly`;
const POINT = { latitude: 25.7617, longitude: -80.1918 };
const POINTS = 'https://api.weather.gov/points/25.7617,-80.1918';

const pointsBody = {
  properties: {
    gridId: 'MFL',
    gridX: 75,
    gridY: 60,
    timeZone: 'America/New_York',
    forecast: DAILY,
    forecastHourly: HOURLY,
    forecastGridData: GRID,
    observationStations: `${GRID}/stations`,
    forecastZone: 'https://api.weather.gov/zones/forecast/FLZ173',
    county: 'https://api.weather.gov/zones/county/FLC086',
    relativeLocation: { properties: { city: 'Miami', state: 'FL' } },
  },
};

type Period = Record<string, unknown>;
type Layer = { uom?: string | null; values: { validTime: string; value: number | null }[] };

const { apparentTemperature, wetBulbGlobeTemperature } = miamiGridResponse.properties;
/** Gusts and sky cover over both Miami periods, so one grid can serve every flag. */
const windGust: Layer = {
  uom: 'wmoUnit:km_h-1',
  values: [{ validTime: '2026-12-27T22:00:00+00:00/P2D', value: 20.4 }],
};
const skyCover: Layer = {
  uom: 'wmoUnit:percent',
  values: [{ validTime: '2026-12-27T22:00:00+00:00/P2D', value: 30 }],
};
const gridOf = (layers: Record<string, unknown>) => ({ properties: layers });

/** Every per-period layer, with the flag that asks for it and the notice's name for it. */
const LAYERS = [
  { flag: 'include_gusts', key: 'windGust', label: 'Wind gusts', unit: 'wmoUnit:km_h-1' },
  { flag: 'include_sky_cover', key: 'skyCover', label: 'Sky cover', unit: 'wmoUnit:percent' },
  {
    flag: 'include_feels_like',
    key: 'apparentTemperature',
    label: 'Feels-like temperature',
    unit: 'wmoUnit:degC',
  },
  {
    flag: 'include_feels_like',
    key: 'wetBulbGlobeTemperature',
    label: 'Wet-bulb globe temperature',
    unit: 'wmoUnit:degC',
  },
];
const FIELDS: Record<string, string[]> = {
  windGust: ['windGustKmh'],
  skyCover: ['skyCoverPct'],
  apparentTemperature: ['feelsLikeLowC', 'feelsLikeHighC'],
  wetBulbGlobeTemperature: ['wetBulbGlobeHighC'],
};
const NIGHT = '2026-12-27T23:00:00+00:00/PT12H';

describe('per-period values from the forecast grid', () => {
  let service: typeof import('@/services/nws/nws-service.js');
  let tool: typeof import('@/mcp-server/tools/definitions/get-forecast.tool.js')['getForecastTool'];
  let http: FetchMockHarness;

  beforeEach(async () => {
    vi.resetModules();
    service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    ({ getForecastTool: tool } = await import(
      '@/mcp-server/tools/definitions/get-forecast.tool.js'
    ));
    http = createFetchMock();
    http.install();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-27T18:00:00Z'));
  });

  afterEach(() => {
    http.restore();
    vi.useRealTimers();
  });

  type Bodies = { daily?: unknown; hourly?: unknown; grid?: unknown; points?: unknown };
  function route({
    daily = miamiDailyResponse,
    hourly = miamiDailyResponse,
    grid = miamiGridResponse,
    points = pointsBody,
  }: Bodies = {}) {
    http.route(
      { match: POINTS, respond: () => Response.json(points) },
      { match: DAILY, respond: () => Response.json(daily) },
      { match: HOURLY, respond: () => Response.json(hourly) },
      { match: GRID, respond: () => Response.json(grid) },
    );
  }

  async function call(args: Record<string, unknown> = {}) {
    const run = await runToolContract(tool, { ...POINT, ...args });
    const text = run.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(run.isError, text).toBeFalsy();
    return {
      data: run.structuredContent as {
        nextCursor?: string;
        notice?: string;
        periods: Period[];
        precipitationAmounts?: unknown[];
      },
      text,
    };
  }

  const urls = () => http.calls.map((c) => c.request.url);
  const feelsLike = (periods: Period[]) =>
    periods.map((p) => [p.name, p.feelsLikeLowC, p.feelsLikeHighC, p.wetBulbGlobeHighC]);
  /** The conditions line of each period, in order: the line under its time range. */
  const conditionLines = (text: string) =>
    text.split('\n').flatMap((line, i, all) => (all[i - 1]?.startsWith('_') ? [line] : []));

  describe('include_feels_like', () => {
    it('gives each 12-hour period its lowest and highest feels-like and highest wet-bulb globe value', async () => {
      route();

      const { data, text } = await call({ include_feels_like: true });

      /**
       * Tonight is 23Z–11Z: 22.8 (23Z) down to 15.6 (10Z), wet-bulb globe 21.7 (23Z). The
       * warmer 22Z hour and the cooler 11Z one only touch it. Monday is 11Z–23Z: 14.4
       * (12Z/PT2H) to 21.7, wet-bulb globe 20.6 (18Z).
       */
      expect(feelsLike(data.periods)).toEqual([
        ['Tonight', 15.6, 22.8, 21.7],
        ['Monday', 14.4, 21.7, 20.6],
      ]);
      expect(conditionLines(text)).toEqual([
        '**58°F (14°C)** | **Feels Like:** 60°F (15.6°C) to 73°F (22.8°C) | **Wet-Bulb Globe High:** 71°F (21.7°C) | **Wind:** 6 mph NW | **Precip:** 18%',
        '**71°F (22°C)** | **Feels Like:** 58°F (14.4°C) to 71°F (21.7°C) | **Wet-Bulb Globe High:** 69°F (20.6°C) | **Wind:** 3 to 7 mph N | **Precip:** 0%',
      ]);
      expect(data.notice).toBeUndefined();
      expect(urls()).toEqual([POINTS, DAILY, GRID]);
    });

    it('gives an hourly period one value as both its low and its high', async () => {
      const hour = {
        ...miamiDailyResponse.properties.periods[0],
        name: '',
        startTime: '2026-12-28T00:00:00-05:00',
        endTime: '2026-12-28T01:00:00-05:00',
      };
      route({ hourly: { properties: { ...miamiDailyResponse.properties, periods: [hour] } } });

      const { data, text } = await call({ hourly: true, include_feels_like: true });

      // 05Z sits inside the 04Z/PT2H feels-like interval.
      expect(feelsLike(data.periods)).toEqual([['Mon 12:00 AM', 18.9, 18.9, 18.3]]);
      expect(text).toContain(
        '**Feels Like:** 66°F (18.9°C) | **Wet-Bulb Globe High:** 65°F (18.3°C) | **Wind:**',
      );
    });

    it('covers the hours the grid has when a layer ends inside the last period', async () => {
      route({ daily: minneapolisDailyResponse, grid: minneapolisGridResponse });

      const { data, text } = await call({ include_feels_like: true });

      // wetBulbGlobeTemperature ends one hour into Saturday Night, at 1.7.
      expect(feelsLike(data.periods)).toEqual([
        ['Saturday', -5.6, -1.1, 2.8],
        ['Saturday Night', -3.3, -2.2, 1.7],
      ]);
      const notice =
        'Some values cover only part of their period, the hours the NWS grid has: wetBulbGlobeHighC for Saturday Night (1 of 12 hours).';
      expect(data.notice).toBe(notice);
      expect(text).toContain(`> ${notice}`);
    });

    it('names a partly covered period only on the page that holds it', async () => {
      route({ daily: minneapolisDailyResponse, grid: minneapolisGridResponse });

      const first = await call({ include_feels_like: true, limit: 1 });
      expect(first.data.notice).not.toContain('part of their period');

      const second = await call({ include_feels_like: true, cursor: first.data.nextCursor });
      expect(second.data.periods.map((p) => p.name)).toEqual(['Saturday Night']);
      expect(second.data.notice).toContain('wetBulbGlobeHighC for Saturday Night (1 of 12 hours)');
    });

    it('names every value of every partly covered period, null hours counted as not covered', async () => {
      route({
        grid: gridOf({
          windGust: {
            ...windGust,
            // Tonight's first 7 hours, then nothing until the last 2 of Monday.
            values: [
              { validTime: '2026-12-27T23:00:00+00:00/PT7H', value: 20 },
              { validTime: '2026-12-28T06:00:00+00:00/PT15H', value: null },
              { validTime: '2026-12-28T21:00:00+00:00/PT2H', value: 30 },
            ],
          },
          skyCover: {
            ...skyCover,
            values: [{ validTime: '2026-12-27T22:00:00+00:00/PT16H', value: 0 }],
          },
          apparentTemperature,
          wetBulbGlobeTemperature,
        }),
      });

      const { data } = await call({
        include_gusts: true,
        include_sky_cover: true,
        include_feels_like: true,
      });

      expect(data.periods.map((p) => [p.windGustKmh, p.skyCoverPct])).toEqual([
        [20, 0],
        [30, 0],
      ]);
      expect(data.notice).toBe(
        'Some values cover only part of their period, the hours the NWS grid has: windGustKmh for Tonight (7 of 12 hours), windGustKmh for Monday (2 of 12 hours), skyCoverPct for Monday (3 of 12 hours).',
      );
    });

    it('gives null, never 0 or the air temperature, where no interval with a value overlaps', async () => {
      route({
        grid: gridOf({
          apparentTemperature: {
            ...apparentTemperature,
            // Tonight is null throughout; Monday has one hour with a value.
            values: [
              { validTime: NIGHT, value: null },
              { validTime: '2026-12-28T11:00:00+00:00/PT1H', value: null },
              { validTime: '2026-12-28T12:00:00+00:00/PT1H', value: -0.04 },
            ],
          },
          wetBulbGlobeTemperature: {
            ...wetBulbGlobeTemperature,
            values: [{ validTime: NIGHT, value: 0 }],
          },
        }),
      });

      const { data, text } = await call({ include_feels_like: true });

      expect(feelsLike(data.periods)).toEqual([
        ['Tonight', null, null, 0],
        // -0.04 rounds to 0, not -0 (toEqual tells them apart).
        ['Monday', 0, 0, null],
      ]);
      expect(conditionLines(text)).toEqual([
        '**58°F (14°C)** | **Feels Like:** not reported | **Wet-Bulb Globe High:** 32°F (0°C) | **Wind:** 6 mph NW | **Precip:** 18%',
        '**71°F (22°C)** | **Feels Like:** 32°F (0°C) | **Wet-Bulb Globe High:** not reported | **Wind:** 3 to 7 mph N | **Precip:** 0%',
      ]);
      expect(data.notice).toBe(
        'Some values cover only part of their period, the hours the NWS grid has: feelsLikeLowC and feelsLikeHighC for Monday (1 of 12 hours).',
      );
    });

    it('answers a period with neither wind nor grid values, past the end of the grid', async () => {
      route({
        daily: cysDailyResponse,
        grid: gridOf({
          apparentTemperature: {
            uom: 'wmoUnit:degC',
            values: [{ validTime: '2027-01-02T13:00:00+00:00/PT12H', value: -4 }],
          },
          wetBulbGlobeTemperature: { values: [] },
        }),
      });

      const { data, text } = await call({ include_feels_like: true });

      expect(data.periods.map((p) => [p.feelsLikeLowC, p.windSpeed])).toEqual([
        [-4, '5 to 10 mph'],
        [null, null],
      ]);
      expect(conditionLines(text)[1]).toBe(
        '**24°F (-4°C)** | **Feels Like:** not reported | **Wind:** not reported | **Precip:** 53%',
      );
    });

    it('leaves the fields off and makes no grid request when it is omitted or false', async () => {
      route();

      const omitted = await call();
      const off = await call({ include_feels_like: false });

      expect(off).toEqual(omitted);
      for (const period of omitted.data.periods) {
        for (const field of Object.values(FIELDS).flat()) expect(period).not.toHaveProperty(field);
      }
      expect(omitted.text).not.toMatch(/Feels Like|Wet-Bulb/);
      expect(urls()).toEqual([POINTS, DAILY, DAILY]);
    });

    it('applies per call on a cursor page, by each period’s own time', async () => {
      route();

      const first = await call({ limit: 1, include_feels_like: true });
      const second = await call({ cursor: first.data.nextCursor, include_feels_like: true });
      const without = await call({ cursor: first.data.nextCursor });

      expect(feelsLike(first.data.periods)).toEqual([['Tonight', 15.6, 22.8, 21.7]]);
      expect(feelsLike(second.data.periods)).toEqual([['Monday', 14.4, 21.7, 20.6]]);
      expect(without.data.periods[0]).not.toHaveProperty('feelsLikeLowC');
    });

    it('serves all four include flags from one grid request', async () => {
      route({
        grid: gridOf({
          ...miamiGridResponse.properties,
          windGust,
          skyCover,
          quantitativePrecipitation: { uom: 'wmoUnit:mm', values: [] },
          snowfallAmount: { values: [] },
          iceAccumulation: { values: [] },
        }),
      });

      const { data, text } = await call({
        include_amounts: true,
        include_gusts: true,
        include_sky_cover: true,
        include_feels_like: true,
      });

      expect(data.precipitationAmounts).toHaveLength(3);
      expect(data.periods.map((p) => [p.windGustKmh, p.skyCoverPct, p.feelsLikeLowC])).toEqual([
        [20, 30, 15.6],
        [20, 30, 14.4],
      ]);
      expect(conditionLines(text)[0]).toBe(
        '**58°F (14°C)** | **Feels Like:** 60°F (15.6°C) to 73°F (22.8°C) | **Wet-Bulb Globe High:** 71°F (21.7°C) | **Wind:** 6 mph NW, gusts 12 mph (20 km/h) | **Precip:** 18% | **Sky Cover:** 30%',
      );
      expect(data.notice).toBeUndefined();
      expect(urls()).toEqual([POINTS, DAILY, GRID]);
    });

    it('sends one notice for both values when the grid itself cannot be read', async () => {
      route();
      http.restore();
      http = createFetchMock([
        { match: POINTS, respond: () => Response.json(pointsBody) },
        { match: DAILY, respond: () => Response.json(miamiDailyResponse) },
        { match: GRID, respond: () => Response.json({}, { status: 404 }) },
      ]);
      http.install();

      const { data, text } = await call({ include_feels_like: true });

      const notice =
        'Feels-like and wet-bulb globe temperatures unavailable from NWS; the main forecast is still available. Retry include_feels_like on a later call.';
      expect(data.notice).toBe(notice);
      expect(text).toContain(notice);
      expect(data.periods.map((p) => p.temperature)).toEqual([58, 71]);
      for (const period of data.periods) expect(period).not.toHaveProperty('feelsLikeLowC');
    });

    it('sends one notice for both values when NWS names no grid URL, and requests none', async () => {
      const { forecastGridData: _url, ...properties } = pointsBody.properties;
      route({ points: { properties } });

      const { data } = await call({ include_feels_like: true });

      expect(data.notice).toBe(
        'Feels-like and wet-bulb globe temperatures unavailable: NWS supplied no forecastGridData URL.',
      );
      expect(urls()).toEqual([POINTS, DAILY]);
    });

    it('propagates the caller’s cancellation of the grid read instead of degrading', async () => {
      const controller = new AbortController();
      http.route(
        { match: POINTS, respond: () => Response.json(pointsBody) },
        { match: DAILY, respond: () => Response.json(miamiDailyResponse) },
        {
          match: GRID,
          respond: () => {
            controller.abort();
            throw controller.signal.reason;
          },
        },
      );

      await expect(
        service
          .getNwsService()
          .getForecast(
            POINT.latitude,
            POINT.longitude,
            false,
            createMockContext({ signal: controller.signal }),
            { feelsLike: true },
          ),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    });

    it('rejects a value that is not a boolean before any request', async () => {
      const run = await runToolContract(tool, {
        ...POINT,
        include_feels_like: {} as unknown as boolean,
      });

      expect(run.isError).toBe(true);
      expect(http.calls).toHaveLength(0);
    });
  });

  describe.each(LAYERS)('a $key layer', ({ flag, key, label, unit }) => {
    const every = { windGust, skyCover, apparentTemperature, wetBulbGlobeTemperature };
    const siblings = LAYERS.filter((layer) => layer.key !== key).flatMap(
      ({ key: k }) => FIELDS[k]!,
    );

    /** The four-flag call over a grid whose `key` layer is `layer`. */
    async function callWith(layer: unknown) {
      route({ grid: gridOf({ ...every, [key]: layer }) });
      return await call({ include_gusts: true, include_sky_cover: true, include_feels_like: true });
    }

    it.each([
      ['with no unit and no intervals, as NWS sends one it has no values for', { values: [] }],
      ['with a null unit and no intervals', { uom: null, values: [] }],
      ['with its unit and no intervals', { uom: unit, values: [] }],
      [
        'whose every value is null',
        {
          uom: unit,
          values: [
            { validTime: NIGHT, value: null },
            { validTime: '2026-12-28T11:00:00+00:00/P7D', value: null },
          ],
        },
      ],
    ])('%s is reported as having no values for this grid', async (_label, layer) => {
      const { data, text } = await callWith(layer);

      const notice = `${label} unavailable: NWS has no ${key} values for this grid.`;
      expect(data.notice).toBe(notice);
      expect(text).toContain(notice);
      for (const period of data.periods) {
        for (const field of FIELDS[key]!) expect(period).not.toHaveProperty(field);
        for (const field of siblings) expect(period[field]).toEqual(expect.any(Number));
      }
    });

    it.each([
      ['with no unit', undefined],
      ['with a null unit', null],
      ['in another unit', 'wmoUnit:K'],
    ])('that has intervals %s is refused for its unit', async (_label, uom) => {
      const { data } = await callWith({ uom, values: [{ validTime: NIGHT, value: 20 }] });

      expect(data.notice).toMatch(
        new RegExp(`^${label} unavailable: the NWS ${key} layer is not in `),
      );
      for (const field of FIELDS[key]!) expect(data.periods[0]).not.toHaveProperty(field);
      for (const field of siblings) expect(data.periods[0]).toHaveProperty(field);
    });

    it('in another unit with no intervals is refused for its unit', async () => {
      const { data } = await callWith({ uom: 'wmoUnit:K', values: [] });
      expect(data.notice).toContain(`the NWS ${key} layer is not in `);
    });

    it('with values, none of them over the forecast, gives null without a notice', async () => {
      const { data } = await callWith({
        uom: unit,
        values: [{ validTime: '2026-12-27T10:00:00+00:00/PT1H', value: 20 }],
      });

      expect(data.notice).toBeUndefined();
      for (const period of data.periods) {
        for (const field of FIELDS[key]!) expect(period[field]).toBeNull();
      }
    });

    it.each([
      ['is missing', undefined, `the NWS forecast grid has no ${key} layer.`],
      ['is unreadable', { uom: unit, values: {} }, `the NWS ${key} layer is unreadable.`],
      [
        'holds an interval in minutes',
        { uom: unit, values: [{ validTime: '2026-12-28T00:00:00+00:00/PT30M', value: 20 }] },
        `the NWS ${key} layer holds an interval that is not a start time with a duration in days and hours.`,
      ],
    ])('that %s leaves every other layer’s fields in place', async (_label, layer, reason) => {
      const { data } = await callWith(layer);

      expect(data.notice).toBe(`${label} unavailable: ${reason}`);
      for (const period of data.periods) {
        for (const field of FIELDS[key]!) expect(period).not.toHaveProperty(field);
        for (const field of siblings) expect(period[field]).toEqual(expect.any(Number));
      }
    });

    it(`is asked for by ${flag} alone`, async () => {
      route({ grid: gridOf(every) });
      const { data } = await call({ [flag]: true });
      const own = LAYERS.filter((layer) => layer.flag === flag).flatMap(({ key: k }) => FIELDS[k]!);
      const present = Object.values(FIELDS)
        .flat()
        .filter((field) => field in data.periods[0]!);
      expect(present).toEqual(own);
    });
  });
});
