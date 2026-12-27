/**
 * @fileoverview Forecast periods NWS sends without some of their fields, through the real
 * service and tool: what is served as missing, what the text says, and what is still refused.
 * @module tests/services/nws/forecast-periods
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cysDailyResponse, cysHourlyResponse } from '../../fixtures/forecast-captures.js';

const GRID = 'https://api.weather.gov/gridpoints/CYS/29,50';
const POINT = { latitude: 41.791, longitude: -107.239 };
/** One hour after the captured hourly response was generated. */
const NOW = new Date('2026-12-27T17:45:03Z');

const pointsBody = {
  properties: {
    gridId: 'CYS',
    gridX: 29,
    gridY: 50,
    timeZone: 'America/Denver',
    forecast: `${GRID}/forecast`,
    forecastHourly: `${GRID}/forecast/hourly`,
    forecastGridData: GRID,
    observationStations: `${GRID}/stations`,
    forecastZone: 'https://api.weather.gov/zones/forecast/WYZ104',
    county: 'https://api.weather.gov/zones/county/WYC007',
    relativeLocation: { properties: { city: 'Rawlins', state: 'WY' } },
  },
};

type Period = Record<string, unknown>;
const saturday: Period = cysDailyResponse.properties.periods[0]!;
const saturdayNight: Period = cysDailyResponse.properties.periods[1]!;
const lastCompleteHour: Period = cysHourlyResponse.properties.periods[0]!;

/** A 7-day body holding `periods`. */
const dailyWith = (...periods: Period[]) => ({
  properties: { ...cysDailyResponse.properties, periods },
});

describe('incomplete forecast periods', () => {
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
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    http.restore();
    vi.useRealTimers();
  });

  function route({ daily = cysDailyResponse, hourly = cysHourlyResponse, grid = {} }: Bodies = {}) {
    http.route(
      { match: /\/points\//, respond: () => Response.json(pointsBody) },
      { match: `${GRID}/forecast`, respond: () => Response.json(daily) },
      { match: `${GRID}/forecast/hourly`, respond: () => Response.json(hourly) },
      { match: GRID, respond: () => Response.json(grid) },
    );
  }
  type Bodies = { daily?: unknown; hourly?: unknown; grid?: unknown };

  async function call(args: Record<string, unknown> = {}) {
    const run = await runToolContract(tool, { ...POINT, ...args });
    const text = run.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(run.isError, text).toBeFalsy();
    return { data: run.structuredContent as { periods: Period[]; notice?: string }, text };
  }

  /** The conditions line of each period, in order: the line under its time range. */
  const conditionLines = (text: string) =>
    text.split('\n').flatMap((line, i, all) => (all[i - 1]?.startsWith('_') ? [line] : []));

  it('returns a 7-day period with no wind, beside the unchanged complete one', async () => {
    route();

    const { data, text } = await call();

    expect(data.periods.map((p) => [p.name, p.temperature, p.windSpeed, p.windDirection])).toEqual([
      ['Saturday', 39, '5 to 10 mph', 'WSW'],
      ['Saturday Night', 24, null, ''],
    ]);
    expect(conditionLines(text)).toEqual([
      '**39°F (4°C)** | **Wind:** 5 to 10 mph WSW | **Precip:** 53%',
      '**24°F (-4°C)** | **Wind:** not reported | **Precip:** 53%',
    ]);
    expect(text).toContain('Mostly cloudy, with a low around 24.');
    expect(data.notice).toBeUndefined();
  });

  it('returns hourly periods with neither temperature nor wind, and says each is not reported', async () => {
    route();

    const { data, text } = await call({ hourly: true });

    expect(data.periods.map((p) => [p.startTime, p.temperature, p.windSpeed])).toEqual([
      ['2027-01-02T17:00:00-07:00', 33, '10 mph'],
      ['2027-01-02T18:00:00-07:00', null, null],
      ['2027-01-02T19:00:00-07:00', null, null],
      ['2027-01-02T20:00:00-07:00', null, null],
    ]);
    expect(data.periods[1]).toMatchObject({
      temperatureUnit: 'F',
      windDirection: '',
      precipChancePct: 53,
      dewpointC: null,
      relativeHumidityPct: null,
      shortForecast: 'Mostly Cloudy',
    });
    const missing = '**Temperature:** not reported | **Wind:** not reported | **Precip:** 53%';
    expect(conditionLines(text)).toEqual([
      '**33°F (1°C)** | **Wind:** 10 mph W | **Precip:** 53% | **Humidity:** 69% | **Dewpoint:** 24°F (-4.4°C)',
      missing,
      missing,
      missing,
    ]);
  });

  it('serves an hourly page of complete hours when a later page holds the incomplete ones', async () => {
    route();

    const { data } = await call({ hourly: true, limit: 1 });

    expect(data.periods.map((p) => p.temperature)).toEqual([33]);
    expect(data).toMatchObject({ totalCount: 4, shown: 1 });
  });

  it('passes an empty wind direction through without calling anything missing', async () => {
    route({ daily: dailyWith({ ...saturday, windSpeed: '0 mph', windDirection: '' }) });

    const { data, text } = await call();

    expect(data.periods[0]).toMatchObject({ windSpeed: '0 mph', windDirection: '' });
    expect(text).toContain('**Wind:** 0 mph');
    expect(text).not.toContain('not reported');
  });

  describe.each([
    ['null', null],
    ['absent', undefined],
  ])('a field NWS sends %s', (_label, missing) => {
    it.each([
      ['temperature', null],
      ['windSpeed', null],
      ['temperatureUnit', null],
      ['windDirection', ''],
      ['shortForecast', ''],
      ['detailedForecast', ''],
      // Named from the start time, as an hourly period is.
      ['name', 'Sat 6:00 PM'],
    ])('serves %s as %j and keeps every other period and field', async (field, served) => {
      const complete = { ...saturdayNight, windSpeed: '5 mph', windDirection: 'W' };
      route({ daily: dailyWith(saturday, { ...complete, [field]: missing }) });

      const { data } = await call();

      expect(data.periods).toHaveLength(2);
      expect(data.periods[0]).toMatchObject({ name: 'Saturday', temperature: 39 });
      expect(data.periods[1]).toMatchObject({
        name: 'Saturday Night',
        temperature: 24,
        temperatureUnit: 'F',
        windSpeed: '5 mph',
        windDirection: 'W',
        shortForecast: 'Mostly Cloudy',
        detailedForecast: 'Mostly cloudy, with a low around 24.',
        [field]: served,
      });
    });

    it.each(['number', 'isDaytime'])('ignores %s, which no output carries', async (field) => {
      route({ daily: dailyWith(saturday, { ...saturdayNight, [field]: missing }) });
      expect((await call()).data.periods.map((p) => p.name)).toEqual([
        'Saturday',
        'Saturday Night',
      ]);
    });
  });

  it('prints a temperature with no unit as given, converting nothing', async () => {
    route({ daily: dailyWith({ ...saturday, temperatureUnit: null }) });

    const { text } = await call();

    expect(conditionLines(text)).toEqual([
      '**39° (unit not reported)** | **Wind:** 5 to 10 mph WSW | **Precip:** 53%',
    ]);
  });

  it('converts a temperature NWS gives in Celsius', async () => {
    route({ daily: dailyWith({ ...saturday, temperature: 4, temperatureUnit: 'C' }) });

    expect(conditionLines((await call()).text)[0]).toMatch(/^\*\*39°F \(4°C\)\*\* \|/);
  });

  it('heads a period that has no short forecast with its name alone', async () => {
    route({ daily: dailyWith({ ...saturday, shortForecast: null }) });

    expect((await call()).text.split('\n')).toContain('### Saturday');
  });

  it.each([
    ['a direction', { windDirection: 'NW' }, undefined, 'NW, speed not reported'],
    ['a gust', {}, 41, 'speed not reported, gusts 25 mph (41 km/h)'],
    ['both', { windDirection: 'NW' }, 41, 'NW, speed not reported, gusts 25 mph (41 km/h)'],
  ])('names the speed alone as missing when the wind has %s', async (_label, wind, gust, line) => {
    route({
      daily: dailyWith({ ...saturdayNight, ...wind }),
      grid: {
        properties: {
          windGust: {
            uom: 'wmoUnit:km_h-1',
            values: [
              { validTime: '2027-01-03T01:00:00+00:00/PT3H', value: gust ?? null },
              { validTime: '2027-01-04T00:00:00+00:00/PT1H', value: 90 },
            ],
          },
        },
      },
    });

    expect((await call({ include_gusts: true })).text).toContain(`**Wind:** ${line} | **Precip:**`);
  });

  describe.each(['startTime', 'endTime'])('a period whose %s cannot be read', (field) => {
    it.each([
      ['null', null],
      ['absent', undefined],
      ['empty', ''],
      ['not a time', 'Saturday evening'],
    ])('fails the whole forecast when it is %s, naming the field in the cause', async (_l, bad) => {
      route({ daily: dailyWith(saturday, { ...saturdayNight, [field]: bad }) });
      const { getNwsService } = service;

      const error = await getNwsService()
        .getForecast(POINT.latitude, POINT.longitude, false, createMockContext())
        .then(
          () => undefined,
          (reason: unknown) => reason,
        );

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.SerializationError,
        message: 'NWS forecast response is unusable.',
        cause: { issues: [{ path: ['properties', 'periods', 1, field] }] },
      });
      const run = await runToolContract(tool, POINT);
      expect(run.isError).toBe(true);
      expect(run.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.SerializationError,
          message: 'NWS forecast response is unusable.',
        },
      });
    });
  });

  it.each([
    ['temperature', { value: 39, unitCode: 'wmoUnit:degF' }],
    ['windSpeed', 10],
    ['shortForecast', ['Mostly Cloudy']],
  ])('still refuses a %s of another type', async (field, value) => {
    route({
      hourly: {
        properties: {
          ...cysHourlyResponse.properties,
          periods: [lastCompleteHour, { ...lastCompleteHour, [field]: value }],
        },
      },
    });

    const run = await runToolContract(tool, { ...POINT, hourly: true });

    expect(run.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.SerializationError },
    });
  });
});
