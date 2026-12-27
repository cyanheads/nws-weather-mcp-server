/**
 * @fileoverview Tests for nws_get_forecast tool.
 * @module tests/tools/get-forecast
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  type FetchMockHarness,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { decodeCursor, encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForecastResult } from '@/services/nws/nws-service.js';
import {
  pointsResponse,
  rainierDailyForecastResponse,
  rainierGridResponse,
  rainierHourlyForecastResponse,
  rainierPointsResponse,
  seattleInsideCityPointsResponse,
  seattleSkyCoverDailyResponse,
  seattleSkyCoverGridResponse,
  seattleSkyCoverHourlyResponse,
} from '../fixtures/nws-responses.js';
import { recordCounters } from '../helpers/counter-recorder.js';

const mockGetForecast = vi.fn<() => Promise<ForecastResult>>();

vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => ({ getForecast: mockGetForecast }),
}));

const { getForecastTool } = await import('@/mcp-server/tools/definitions/get-forecast.tool.js');

const forecastResult: ForecastResult = {
  location: {
    city: 'Seattle',
    state: 'WA',
    office: 'SEW',
    timeZone: 'America/Los_Angeles',
    forecastZone: 'WAZ558',
    county: 'WAC033',
    fireWeatherZone: null,
    distanceFromCityKm: null,
    bearingFromCity: null,
    gridElevationM: null,
  },
  forecast: {
    generatedAt: '2026-04-03T12:00:00Z',
    updateTime: '2026-04-03T12:00:00Z',
    periods: [
      {
        name: 'Today',
        startTime: '2026-04-03T06:00:00-07:00',
        endTime: '2026-04-03T18:00:00-07:00',
        temperature: 62,
        temperatureUnit: 'F',
        windSpeed: '10 mph',
        windDirection: 'NW',
        shortForecast: 'Mostly Sunny',
        detailedForecast: 'Mostly sunny, with a high near 62.',
        probabilityOfPrecipitation: { value: 10, unitCode: 'wmoUnit:percent' },
        dewpoint: { value: 8.5, unitCode: 'wmoUnit:degC' },
        relativeHumidity: { value: 55, unitCode: 'wmoUnit:percent' },
      },
    ],
  },
};

describe('opt-in native amounts', () => {
  it('fails loudly when an amount result lacks its required timestamp-or-null field', async () => {
    mockGetForecast.mockResolvedValueOnce({ ...forecastResult, precipitationAmounts: [] });
    const input = getForecastTool.input.parse({
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    const result = await getForecastTool.handler(
      input,
      createMockContext({ errors: getForecastTool.errors }),
    );
    expect(() => getForecastTool.format!(result)).toThrow(
      'Precipitation amounts require amountsUpdateTime',
    );
  });
  it('renders every native interval and null metadata even with no forecast periods', async () => {
    mockGetForecast.mockResolvedValueOnce({
      ...forecastResult,
      forecast: { ...forecastResult.forecast, periods: [] },
      precipitationAmounts: [
        {
          layer: 'quantitativePrecipitation',
          uom: null,
          values: [
            { validTime: 'P1M/NOW', value: null },
            { validTime: '2026-04-03T00:00:00Z/P1D', value: 0 },
          ],
        },
        { layer: 'snowfallAmount', uom: 'wmoUnit:mm', values: [] },
      ],
      amountsUpdateTime: null,
    });
    const result = await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    expect(result.structuredContent).toMatchObject({
      amountsUpdateTime: null,
      precipitationAmounts: [
        {
          layer: 'quantitativePrecipitation',
          uom: null,
          values: [
            { validTime: 'P1M/NOW', value: null },
            { validTime: '2026-04-03T00:00:00Z/P1D', value: 0 },
          ],
        },
        { layer: 'snowfallAmount', uom: 'wmoUnit:mm', values: [] },
      ],
    });
    const text = contentText(result);
    expect(text).toContain('P1M/NOW');
    expect(text).toContain('2026-04-03T00:00:00Z/P1D');
    expect(text).toContain('snowfallAmount');
    expect(text).toContain('null');
    expect(mockGetForecast).toHaveBeenLastCalledWith(47.6, -122.3, false, expect.anything(), {
      amounts: true,
      gusts: false,
      skyCover: false,
      feelsLike: false,
    });
  });
});

describe('opt-in wind gusts', () => {
  beforeEach(() => mockGetForecast.mockReset());

  it('asks the service for the gust layer alone when only include_gusts is set', async () => {
    mockGetForecast.mockResolvedValueOnce(forecastResult);
    await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_gusts: true,
    });
    expect(mockGetForecast).toHaveBeenLastCalledWith(47.6, -122.3, false, expect.anything(), {
      amounts: false,
      gusts: true,
      skyCover: false,
      feelsLike: false,
    });
  });

  it('passes a period gust and a null gust through to both surfaces', async () => {
    const [today] = forecastResult.forecast.periods;
    mockGetForecast.mockResolvedValueOnce({
      ...forecastResult,
      forecast: {
        ...forecastResult.forecast,
        periods: [
          { ...today!, windGustKmh: 41 },
          { ...today!, name: 'Tonight', windGustKmh: null },
        ],
      },
    });
    const result = await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_gusts: true,
    });
    const periods = (result.structuredContent as { periods: { windGustKmh?: number | null }[] })
      .periods;
    expect(periods.map((p) => p.windGustKmh)).toEqual([41, null]);
    const text = contentText(result);
    expect(text).toContain('**Wind:** 10 mph NW, gusts 25 mph (41 km/h) | **Precip:** 10%');
    expect(text.match(/gusts/g)).toHaveLength(1);
  });

  it('renders a 0 km/h period gust on both surfaces, apart from a null one', async () => {
    const [today] = forecastResult.forecast.periods;
    mockGetForecast.mockResolvedValueOnce({
      ...forecastResult,
      forecast: { ...forecastResult.forecast, periods: [{ ...today!, windGustKmh: 0 }] },
    });
    const result = await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_gusts: true,
    });
    const periods = (result.structuredContent as { periods: { windGustKmh?: number | null }[] })
      .periods;
    expect(periods.map((p) => p.windGustKmh)).toEqual([0]);
    expect(contentText(result)).toContain('**Wind:** 10 mph NW, gusts 0 mph (0 km/h) |');
  });

  it('describes include_gusts and windGustKmh as a per-call, per-period peak', () => {
    const gusts = getForecastTool.input.shape.include_gusts;
    expect(gusts.parse(undefined)).toBe(false);
    expect(gusts.description).toMatch(/one grid request/i);
    const period = getForecastTool.output.shape.periods.element.shape;
    expect(period.windGustKmh.description).toMatch(/highest/i);
  });
});

describe('opt-in sky cover', () => {
  beforeEach(() => mockGetForecast.mockReset());

  it('asks the service for the skyCover layer alone when only include_sky_cover is set', async () => {
    mockGetForecast.mockResolvedValueOnce(forecastResult);
    await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_sky_cover: true,
    });
    expect(mockGetForecast).toHaveBeenLastCalledWith(47.6, -122.3, false, expect.anything(), {
      amounts: false,
      gusts: false,
      skyCover: true,
      feelsLike: false,
    });
  });

  it('passes a period sky cover and a null sky cover through to both surfaces in exact order', async () => {
    const [today] = forecastResult.forecast.periods;
    mockGetForecast.mockResolvedValueOnce({
      ...forecastResult,
      forecast: {
        ...forecastResult.forecast,
        periods: [
          { ...today!, skyCoverPct: 65 },
          { ...today!, name: 'Tonight', skyCoverPct: null },
        ],
      },
    });
    const result = await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_sky_cover: true,
    });
    const periods = (result.structuredContent as { periods: { skyCoverPct?: number | null }[] })
      .periods;
    expect(periods.map((p) => p.skyCoverPct)).toEqual([65, null]);
    const text = contentText(result);
    expect(text).toContain(
      '**Wind:** 10 mph NW | **Precip:** 10% | **Sky Cover:** 65% | **Humidity:** 55% | **Dewpoint:** 47°F (8.5°C)',
    );
    expect(text.match(/\*\*Sky Cover:\*\*/g)).toHaveLength(1);
  });

  it('renders a 0% sky cover on both surfaces, apart from a null one', async () => {
    const [today] = forecastResult.forecast.periods;
    mockGetForecast.mockResolvedValueOnce({
      ...forecastResult,
      forecast: { ...forecastResult.forecast, periods: [{ ...today!, skyCoverPct: 0 }] },
    });
    const result = await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_sky_cover: true,
    });
    const periods = (result.structuredContent as { periods: { skyCoverPct?: number | null }[] })
      .periods;
    expect(periods.map((p) => p.skyCoverPct)).toEqual([0]);
    expect(contentText(result)).toContain('**Precip:** 10% | **Sky Cover:** 0% | **Humidity:**');
  });

  it('describes include_sky_cover and skyCoverPct as a per-call duration-weighted mean', () => {
    const sky = getForecastTool.input.shape.include_sky_cover;
    expect(sky.parse(undefined)).toBe(false);
    expect(sky.description).toMatch(/one grid request/i);
    const period = getForecastTool.output.shape.periods.element.shape;
    expect(period.skyCoverPct.description).toMatch(/duration-weighted mean/i);
    expect(getForecastTool.enrichment?.notice.description).toMatch(/sky cover/i);
  });
});

describe('opt-in feels-like values', () => {
  beforeEach(() => mockGetForecast.mockReset());

  it('asks the service for the feels-like layers alone when only include_feels_like is set', async () => {
    mockGetForecast.mockResolvedValueOnce(forecastResult);
    await runToolContract(getForecastTool, {
      latitude: 47.6,
      longitude: -122.3,
      include_feels_like: true,
    });
    expect(mockGetForecast).toHaveBeenLastCalledWith(47.6, -122.3, false, expect.anything(), {
      amounts: false,
      gusts: false,
      skyCover: false,
      feelsLike: true,
    });
  });

  it('describes the flag, its three fields, and the notice', () => {
    const flag = getForecastTool.input.shape.include_feels_like;
    expect(flag.parse(undefined)).toBe(false);
    expect(flag.description).toMatch(/one grid request/i);
    const period = getForecastTool.output.shape.periods.element.shape;
    expect(period.feelsLikeLowC.description).toMatch(
      /lowest.*covers only part of the period.*notice says how many/i,
    );
    expect(period.feelsLikeHighC.description).toMatch(/highest/i);
    expect(period.wetBulbGlobeHighC.description).toMatch(
      /highest.*covers only part of the period.*notice says how many/i,
    );
    expect(getForecastTool.enrichment?.notice.description).toMatch(/feels-like/i);
  });
});

/** Build a forecast result whose period array carries `count` distinguishable hourly periods. */
function hourlyForecast(count: number): ForecastResult {
  return {
    ...forecastResult,
    forecast: {
      ...forecastResult.forecast,
      periods: Array.from({ length: count }, (_, index) => ({
        ...forecastResult.forecast.periods[0]!,
        name: '',
        shortForecast: `Hour ${index + 1} conditions`,
        detailedForecast: '',
      })),
    },
  };
}

type ForecastPeriodFixture = ForecastResult['forecast']['periods'][number];

/** One upstream hourly period: empty `name`, metric dewpoint and humidity as NWS ships them. */
function hourlyPeriod(
  startTime: string,
  temperature: number,
  dewpointC: number | null,
  shortForecast: string,
): ForecastPeriodFixture {
  const start = new Date(startTime);
  return {
    name: '',
    startTime,
    endTime: new Date(start.getTime() + 3_600_000).toISOString(),
    temperature,
    temperatureUnit: 'F',
    windSpeed: '2 mph',
    windDirection: 'S',
    shortForecast,
    detailedForecast: '',
    probabilityOfPrecipitation: { value: 0, unitCode: 'wmoUnit:percent' },
    dewpoint: { value: dewpointC, unitCode: 'wmoUnit:degC' },
    relativeHumidity: { value: 69, unitCode: 'wmoUnit:percent' },
  };
}

/**
 * Seattle hourly periods as `/gridpoints/SEW/.../forecast/hourly` returned them on
 * 2026-10-16: NWS ships each dewpoint as the Celsius conversion of a whole °F value.
 */
const seattleHourly: ForecastResult = {
  location: forecastResult.location,
  forecast: {
    generatedAt: '2026-10-16T13:50:39+00:00',
    updateTime: '2026-10-16T06:26:45+00:00',
    periods: [
      hourlyPeriod('2026-10-16T06:00:00-07:00', 53, 6.111111111111111, 'Mostly Sunny'),
      hourlyPeriod('2026-10-16T07:00:00-07:00', 53, 6.111111111111111, 'Partly Sunny'),
      hourlyPeriod('2026-10-16T09:00:00-07:00', 55, 6.666666666666667, 'Partly Sunny'),
      hourlyPeriod('2026-10-16T16:00:00-07:00', 73, 9.444444444444445, 'Mostly Sunny'),
    ],
  },
};

/** Text of every content block of a contract-run success result. */
function contentText(result: Awaited<ReturnType<typeof runToolContract>>): string {
  expect(result.isError).toBeFalsy();
  return result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n');
}

type StructuredPeriod = { name: string; shortForecast: string; dewpointC: number | null };

/** Run the tool through its contract boundary and return both surfaces. */
async function runForecast(result: ForecastResult, hourly: boolean) {
  mockGetForecast.mockResolvedValue(result);
  const run = await runToolContract(getForecastTool, {
    latitude: 47.6062,
    longitude: -122.3321,
    hourly,
  });
  const periods = (run.structuredContent as { periods: StructuredPeriod[] }).periods;
  return { periods, text: contentText(run) };
}

/** Escape a literal for use inside a RegExp. */
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The clock the mocked-service cases run at: one hour after `forecastResult`'s
 * `updateTime`, so a grid-age notice appears only where a case sets one up.
 */
const FIXTURE_NOW = '2026-04-03T13:00:00Z';

describe('nws_get_forecast', () => {
  beforeEach(() => {
    mockGetForecast.mockReset();
    // Only Date is faked: promise scheduling and setTimeout stay real.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(FIXTURE_NOW));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('surface parity (issue #52)', () => {
    it('derives each hourly name into structuredContent, equal to its content[] header', async () => {
      const { periods, text } = await runForecast(seattleHourly, true);

      expect(periods.map((p) => p.name)).toEqual([
        'Fri 6:00 AM',
        'Fri 7:00 AM',
        'Fri 9:00 AM',
        'Fri 4:00 PM',
      ]);
      for (const p of periods) {
        expect(text).toMatch(
          new RegExp(`^### ${escapeRegExp(p.name)} — ${escapeRegExp(p.shortForecast)}$`, 'm'),
        );
      }
    });

    it('renders each dewpoint Celsius at the structured precision, °F derived from it', async () => {
      const { periods, text } = await runForecast(seattleHourly, true);

      // structuredContent keeps tenths of a degree.
      expect(periods.map((p) => p.dewpointC)).toEqual([6.1, 6.1, 6.7, 9.4]);
      // content[] renders one dewpoint per period, ending its line, at that precision.
      const dewpoints = text
        .split('\n')
        .filter((line) => line.includes('**Dewpoint:**'))
        .map((line) => line.slice(line.indexOf('**Dewpoint:**')));
      expect(dewpoints).toEqual([
        '**Dewpoint:** 43°F (6.1°C)',
        '**Dewpoint:** 43°F (6.1°C)',
        '**Dewpoint:** 44°F (6.7°C)',
        '**Dewpoint:** 49°F (9.4°C)',
      ]);
    });

    it('labels hourly periods identically whatever the host TZ', async () => {
      const originalTz = process.env.TZ;
      const labels: string[][] = [];
      try {
        for (const tz of ['UTC', 'Asia/Tokyo', 'America/New_York']) {
          process.env.TZ = tz;
          const { periods } = await runForecast(seattleHourly, true);
          labels.push(periods.map((p) => p.name));
        }
      } finally {
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
      }

      expect(labels).toEqual(
        Array(3).fill(['Fri 6:00 AM', 'Fri 7:00 AM', 'Fri 9:00 AM', 'Fri 4:00 PM']),
      );
    });

    it('keeps upstream names on the 7-day forecast and renders no dewpoint when it is null', async () => {
      const sevenDay: ForecastResult = {
        ...forecastResult,
        forecast: {
          ...forecastResult.forecast,
          periods: [
            {
              ...forecastResult.forecast.periods[0]!,
              dewpoint: { value: null, unitCode: 'wmoUnit:degC' },
            },
            {
              ...forecastResult.forecast.periods[0]!,
              name: 'Tonight',
              startTime: '2026-04-03T18:00:00-07:00',
              endTime: '2026-04-04T06:00:00-07:00',
              shortForecast: 'Mostly Clear',
              dewpoint: { value: null, unitCode: 'wmoUnit:degC' },
            },
          ],
        },
      };

      const { periods, text } = await runForecast(sevenDay, false);

      expect(periods.map((p) => p.name)).toEqual(['Today', 'Tonight']);
      expect(periods.map((p) => p.dewpointC)).toEqual([null, null]);
      expect(text).toMatch(/^### Today — Mostly Sunny$/m);
      expect(text).toMatch(/^### Tonight — Mostly Clear$/m);
      expect(text).not.toContain('Dewpoint');
    });

    it('labels hours in the forecast location TZ, not UTC (regression: issue #6)', async () => {
      // 15:00 UTC = 8:00 AM PDT.
      const { periods, text } = await runForecast(
        {
          ...seattleHourly,
          forecast: {
            ...seattleHourly.forecast,
            periods: [hourlyPeriod('2026-04-19T15:00:00Z', 51, 8.5, 'Cloudy')],
          },
        },
        true,
      );

      expect(periods[0]!.name).toBe('Sun 8:00 AM');
      expect(text).toMatch(/^### Sun 8:00 AM — Cloudy$/m);
      expect(text).not.toMatch(/^### Sun 3:00 PM/m);
    });

    it('labels hours consistently with the time range rendered below them', async () => {
      // 18:00 UTC = 2:00 PM EDT.
      const { periods, text } = await runForecast(
        {
          location: {
            ...forecastResult.location,
            city: 'Boston',
            state: 'MA',
            timeZone: 'America/New_York',
          },
          forecast: {
            ...seattleHourly.forecast,
            periods: [hourlyPeriod('2026-07-04T18:00:00Z', 78, null, 'Sunny')],
          },
        },
        true,
      );

      expect(periods[0]!.name).toBe('Sat 2:00 PM');
      // The header and the range line directly below it name the same hour.
      expect(text).toMatch(
        /^### Sat 2:00 PM — Sunny\n_[^\n]*\b2:00 PM EDT \(2026-07-04T18:00:00Z\) → [^\n]*\b3:00 PM EDT \([^)]+\)_$/m,
      );
    });
  });

  it('parses valid input', () => {
    const input = getForecastTool.input.parse({
      latitude: 47.6062,
      longitude: -122.3321,
    });
    expect(input.latitude).toBe(47.6062);
    expect(input.hourly).toBe(false);
    expect(input.limit).toBe(48);
  });

  it('returns forecast periods', async () => {
    mockGetForecast.mockResolvedValueOnce(forecastResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
    const input = getForecastTool.input.parse({ latitude: 47.6, longitude: -122.3 });
    const result = await getForecastTool.handler(input, ctx);

    expect(result.location.city).toBe('Seattle');
    expect(result.location.forecastZone).toBe('WAZ558');
    expect(result.location.county).toBe('WAC033');
    expect(result.generatedAt).toBe('2026-04-03T12:00:00Z');
    expect(result.periods).toHaveLength(1);
    expect(result.periods[0]!.name).toBe('Today');
    expect(result.periods[0]!.precipChancePct).toBe(10);
    expect(result.periods[0]!.dewpointC).toBe(8.5);
  });

  it('passes hourly flag to service', async () => {
    mockGetForecast.mockResolvedValueOnce(forecastResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
    const input = getForecastTool.input.parse({ latitude: 47.6, longitude: -122.3, hourly: true });
    await getForecastTool.handler(input, ctx);

    expect(mockGetForecast).toHaveBeenCalledWith(47.6, -122.3, true, ctx);
  });

  it('rejects latitude out of range', () => {
    expect(() => getForecastTool.input.parse({ latitude: 100, longitude: 0 })).toThrow();
  });

  describe('enrichment', () => {
    it('populates the period counts and mode on success (7-day)', async () => {
      mockGetForecast.mockResolvedValueOnce(forecastResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({ latitude: 47.6, longitude: -122.3 });
      await getForecastTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment).toMatchObject({ shown: 1, totalCount: 1, mode: '7-day' });
      expect(enrichment.notice).toBeUndefined();
    });

    it('populates mode as "hourly" when hourly=true', async () => {
      mockGetForecast.mockResolvedValueOnce(forecastResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({
        latitude: 47.6,
        longitude: -122.3,
        hourly: true,
      });
      await getForecastTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment).toMatchObject({ mode: 'hourly' });
    });
  });

  describe('period window (regression: issue #23)', () => {
    it('windows hourly periods to the default 48-period page in the handler so structuredContent matches format()', async () => {
      const hourlyResult: ForecastResult = {
        ...forecastResult,
        forecast: {
          ...forecastResult.forecast,
          periods: Array.from({ length: 156 }, (_, index) => ({
            ...forecastResult.forecast.periods[0]!,
            number: index + 1,
            name: '',
            shortForecast: `Hour ${index + 1} conditions`,
            detailedForecast: '',
          })),
        },
      };
      mockGetForecast.mockResolvedValueOnce(hourlyResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({
        latitude: 47.6,
        longitude: -122.3,
        hourly: true,
      });
      const result = await getForecastTool.handler(input, ctx);

      // The handler's returned periods populate structuredContent — the default page of 48.
      expect(result.periods).toHaveLength(48);
      expect(result.periods[47]!.shortForecast).toBe('Hour 48 conditions');

      const enrichment = getEnrichment(ctx);
      expect(enrichment).toMatchObject({
        shown: 48,
        totalCount: 156,
        mode: 'hourly',
      });
      expect(enrichment.notice).toContain('first 48 of 156');
      // The 108 periods past the window are reachable, not merely disclosed.
      expect(enrichment.nextCursor).toEqual(expect.any(String));

      // format() consumes the same windowed result — both surfaces share one projection.
      const blocks = getForecastTool.format!(result);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Hour 48 conditions');
      expect(text).not.toContain('Hour 49 conditions');
    });

    it('does not window or notice when upstream returns 48 or fewer periods', async () => {
      const smallResult: ForecastResult = {
        ...forecastResult,
        forecast: {
          ...forecastResult.forecast,
          periods: Array.from({ length: 14 }, (_, index) => ({
            ...forecastResult.forecast.periods[0]!,
            number: index + 1,
            name: `Period ${index + 1}`,
          })),
        },
      };
      mockGetForecast.mockResolvedValueOnce(smallResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({ latitude: 47.6, longitude: -122.3 });
      const result = await getForecastTool.handler(input, ctx);

      expect(result.periods).toHaveLength(14);

      const enrichment = getEnrichment(ctx);
      expect(enrichment).toMatchObject({ shown: 14, totalCount: 14 });
      expect(enrichment.notice).toBeUndefined();
    });
  });

  describe('cursor pagination (issue #27)', () => {
    /** Run one page against the currently mocked forecast and return output + enrichment. */
    async function page(cursor?: string) {
      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({
        latitude: 47.6,
        longitude: -122.3,
        hourly: true,
        ...(cursor === undefined ? {} : { cursor }),
      });
      const result = await getForecastTool.handler(input, ctx);
      return { result, enrichment: getEnrichment(ctx) };
    }

    it('offers a nextCursor when periods remain beyond the first window', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const { result, enrichment } = await page();

      expect(result.periods).toHaveLength(48);
      expect(enrichment.nextCursor).toEqual(expect.any(String));
      expect(enrichment.notice).toContain('cursor');
    });

    it('walks consecutive pages over one fetched array with no overlap and no gaps', async () => {
      // The mock returns the same period array on every call, so this proves the
      // windowing is contiguous over a single fetched collection. It does NOT
      // claim anything about two separate live fetches.
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const seen: string[] = [];
      const pageSizes: number[] = [];
      let cursor: string | undefined;
      do {
        const { result, enrichment } = await page(cursor);
        seen.push(...result.periods.map((p) => p.shortForecast));
        pageSizes.push(result.periods.length);
        cursor = enrichment.nextCursor as string | undefined;
      } while (cursor);

      expect(pageSizes).toEqual([48, 48, 48, 12]);
      expect(seen).toEqual(
        Array.from({ length: 156 }, (_, index) => `Hour ${index + 1} conditions`),
      );
      expect(new Set(seen).size).toBe(156);
    });

    it('omits nextCursor entirely when every period fits one page', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(14));

      const { result, enrichment } = await page();

      expect(result.periods).toHaveLength(14);
      expect(enrichment).not.toHaveProperty('nextCursor');
    });

    it('omits nextCursor when the final page ends exactly on the array length', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(96));

      const first = await page();
      expect(first.enrichment.nextCursor).toEqual(expect.any(String));

      const second = await page(first.enrichment.nextCursor as string);
      expect(second.result.periods).toHaveLength(48);
      expect(second.result.periods[47]!.shortForecast).toBe('Hour 96 conditions');
      expect(second.enrichment).not.toHaveProperty('nextCursor');
    });

    it('returns an empty page for a cursor whose offset equals the array length', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(96));

      const { result, enrichment } = await page(encodeCursor({ offset: 96, limit: 48 }));

      expect(result.periods).toHaveLength(0);
      expect(enrichment.shown).toBe(0);
      expect(enrichment.totalCount).toBe(96);
      expect(enrichment).not.toHaveProperty('nextCursor');
      expect(enrichment.notice).toContain('past the end');
    });

    it('returns an empty page for a cursor past the end of the array', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(96));

      const { result, enrichment } = await page(encodeCursor({ offset: 500, limit: 48 }));

      expect(result.periods).toHaveLength(0);
      expect(enrichment).not.toHaveProperty('nextCursor');
      expect(enrichment.notice).toContain('past the end');
    });

    it('holds an oversized cursor page size to the 156-period cap (contracts: issues #23, #88)', async () => {
      // The cursor is opaque but forgeable. A larger encoded limit must not widen
      // the projection structuredContent and format() share past the cap.
      mockGetForecast.mockResolvedValue(hourlyForecast(200));

      const { result, enrichment } = await page(encodeCursor({ offset: 0, limit: 1000 }));

      expect(result.periods).toHaveLength(156);
      expect(enrichment.shown).toBe(156);
      expect(getForecastTool.format!(result)[0]).toMatchObject({
        text: expect.not.stringContaining('Hour 157 conditions'),
      });
    });

    it('rejects a malformed cursor with InvalidParams (-32602), per the MCP pagination spec', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({
        latitude: 47.6,
        longitude: -122.3,
        hourly: true,
        cursor: 'not-a-real-cursor',
      });

      await expect(getForecastTool.handler(input, ctx)).rejects.toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
      });
    });

    it.each([
      ['an empty-string', ''],
      ['a whitespace-only', '  \t'],
    ])('treats %s cursor as the first page (form-based clients)', async (_label, cursor) => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const { result, enrichment } = await page(cursor);

      expect(result.periods[0]!.shortForecast).toBe('Hour 1 conditions');
      expect(enrichment.shown).toBe(48);
    });

    it('renders the cursor-selected window in format(), not the first window', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const first = await page();
      const second = await page(first.enrichment.nextCursor as string);

      const blocks = getForecastTool.format!(second.result);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Hour 49 conditions');
      expect(text).toContain('Hour 96 conditions');
      expect(text).not.toContain('Hour 48 conditions');
      expect(text).not.toContain('Hour 97 conditions');
    });

    it('words the first-page and continued-page paging notices exactly', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const first = await page();
      const second = await page(first.enrichment.nextCursor as string);
      const third = await page(second.enrichment.nextCursor as string);
      const last = await page(third.enrichment.nextCursor as string);

      expect(first.enrichment.notice).toBe(
        'Returning the first 48 of 156 forecast periods to bound response size. Pass nextCursor back as cursor for the next window. Periods are contiguous within one response; NWS reissues forecasts through the day, so a later call can window a regenerated array.',
      );
      expect(second.enrichment.notice).toBe(
        'Returning 48 more of 156 forecast periods. Pass nextCursor back as cursor for the next window. Periods are contiguous within one response; NWS reissues forecasts through the day, so a later call can window a regenerated array.',
      );
      expect(last.result.periods).toHaveLength(12);
      expect(last.enrichment.notice).toBeUndefined();
    });
  });

  describe('grid updateTime and stale-forecast notice (issue #68)', () => {
    const HOUR_MS = 3_600_000;
    const PAGING_FIRST =
      'Returning the first 48 of 156 forecast periods to bound response size. Pass nextCursor back as cursor for the next window. Periods are contiguous within one response; NWS reissues forecasts through the day, so a later call can window a regenerated array.';

    /** Set the clock `hours` after `forecastResult`'s updateTime. */
    function hoursAfterUpdate(hours: number) {
      vi.setSystemTime(new Date(Date.parse(forecastResult.forecast.updateTime!) + hours * HOUR_MS));
    }

    async function run(result: ForecastResult, args: Record<string, unknown> = {}) {
      mockGetForecast.mockResolvedValue(result);
      const contract = await runToolContract(getForecastTool, {
        latitude: 47.6062,
        longitude: -122.3321,
        ...args,
      });
      return {
        data: contract.structuredContent as {
          updateTime: string | null;
          generatedAt: string;
          notice?: string;
        },
        text: contentText(contract),
      };
    }

    it('returns updateTime beside generatedAt on both surfaces', async () => {
      const { data, text } = await run({
        ...forecastResult,
        forecast: { ...forecastResult.forecast, updateTime: '2026-04-03T11:15:00Z' },
      });

      expect(data.updateTime).toBe('2026-04-03T11:15:00Z');
      expect(data.generatedAt).toBe('2026-04-03T12:00:00Z');
      // Both instants in Seattle time. ICU joins date and time with ", " on Node and
      // " at " on Bun, so the pattern takes either.
      expect(text).toMatch(
        /^\*\*Generated:\*\* Fri, Apr 3(?:,| at) 5:00\sAM PDT \(2026-04-03T12:00:00Z\) \| \*\*Updated:\*\* Fri, Apr 3(?:,| at) 4:15\sAM PDT \(2026-04-03T11:15:00Z\)$/m,
      );
    });

    it('renders a time that holds markup as literal text, and one that does not parse as sent (issue #99)', async () => {
      // `Date` ignores parenthesized text, so this parses as an ordinary date.
      const hostile = '2026-04-03 (x [a](b) <i>)';
      const literal = '(2026-04-03 (x \\[a\\](b) \\<i>))';
      const [period] = forecastResult.forecast.periods;

      const { text } = await run({
        ...forecastResult,
        forecast: {
          generatedAt: hostile,
          updateTime: hostile,
          periods: [{ ...period!, startTime: hostile, endTime: '[a](b)' }],
        },
      });

      expect(text).toMatch(/^\*\*Generated:\*\* \w{3}, Apr [23](?:,| at) /m);
      expect(text.split(literal)).toHaveLength(4);
      expect(text).toContain(`${literal} → \\[a\\](b)_`);
    });

    it('gives no stale notice 23.9 hours after the update', async () => {
      hoursAfterUpdate(23.9);

      const { data, text } = await run(forecastResult);

      expect(data.notice).toBeUndefined();
      expect(text).not.toContain('last updated');
    });

    it('flags a grid not updated for 24.1 hours, with its age, on both surfaces', async () => {
      hoursAfterUpdate(24.1);

      const { data, text } = await run(forecastResult);

      const stale =
        'Forecast data was last updated 24.1h ago — NWS may have stopped updating this grid, so these periods may be out of date.';
      expect(data.notice).toBe(stale);
      expect(text).toContain(stale);
    });

    it('serves a grid NWS sent without updateTime, with updateTime null and no stale notice', async () => {
      hoursAfterUpdate(48);

      const { data, text } = await run({
        ...forecastResult,
        forecast: { ...forecastResult.forecast, updateTime: null },
      });

      expect(data.updateTime).toBeNull();
      expect(data.notice).toBeUndefined();
      expect(text).toContain('| **Updated:** not reported');
    });

    it('composes the stale sentence with the paging sentence on an hourly page with nextCursor', async () => {
      hoursAfterUpdate(30);

      const { data } = await run(hourlyForecast(156), { hourly: true });

      expect(data.notice).toBe(
        `Forecast data was last updated 30h ago — NWS may have stopped updating this grid, so these periods may be out of date. ${PAGING_FIRST}`,
      );
    });

    it('composes the stale sentence with the past-end sentence', async () => {
      hoursAfterUpdate(48.25);

      const { data } = await run(hourlyForecast(156), {
        cursor: encodeCursor({ offset: 156, limit: 48, hourly: true }),
      });

      expect(data.notice).toBe(
        "Forecast data was last updated 48.3h ago — NWS may have stopped updating this grid, so these periods may be out of date. The cursor points past the end of this hourly forecast's 156 periods. Call again with hourly: true and no cursor to restart from the first hourly period.",
      );
    });

    it('describes generatedAt, updateTime, and notice by what NWS defines them as', () => {
      const output = getForecastTool.output.shape;
      expect(output.generatedAt.description).toMatch(/when NWS generated this response/i);
      expect(output.updateTime.description).toMatch(
        /when the data this forecast was generated from was last updated/i,
      );
      expect(getForecastTool.enrichment?.notice?.description).toMatch(/more than 24 hours ago/);
    });
  });

  describe('cursor mode (issue #70)', () => {
    /** One page with `hourly` sent as given (omitted when undefined). */
    async function pageIn(hourly: boolean | undefined, cursor: string) {
      const ctx = createMockContext({ tenantId: 'test', errors: getForecastTool.errors });
      const input = getForecastTool.input.parse({
        latitude: 47.6,
        longitude: -122.3,
        cursor,
        ...(hourly === undefined ? {} : { hourly }),
      });
      const result = await getForecastTool.handler(input, ctx);
      return { result, enrichment: getEnrichment(ctx) };
    }

    it('continues a 0.11.0 token ({offset, limit}) in the mode the hourly input names', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const { result, enrichment } = await pageIn(true, encodeCursor({ offset: 48, limit: 48 }));

      expect(mockGetForecast).toHaveBeenCalledWith(47.6, -122.3, true, expect.anything());
      expect(result.periods.map((p) => p.shortForecast)).toEqual(
        Array.from({ length: 48 }, (_, index) => `Hour ${index + 49} conditions`),
      );
      expect(enrichment).toMatchObject({ mode: 'hourly', shown: 48, totalCount: 156 });
      // The re-minted token names the mode the page was served in, so the next page
      // stays hourly even if the caller drops hourly.
      expect(decodeCursor(enrichment.nextCursor as string, createMockContext())).toEqual({
        offset: 96,
        limit: 48,
        hourly: true,
      });
    });

    it('reads a 0.11.0 token sent without hourly against the 7-day forecast, as 0.11.0 did', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(14));

      const { result, enrichment } = await pageIn(
        undefined,
        encodeCursor({ offset: 2, limit: 48 }),
      );

      expect(mockGetForecast).toHaveBeenCalledWith(47.6, -122.3, false, expect.anything());
      expect(result.periods.map((p) => p.shortForecast)[0]).toBe('Hour 3 conditions');
      expect(enrichment).toMatchObject({ mode: '7-day', shown: 12, totalCount: 14 });
    });

    it('holds a page past the end of an hourly forecast to an hourly restart', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(156));

      const { result, enrichment } = await pageIn(
        undefined,
        encodeCursor({ offset: 156, limit: 48, hourly: true }),
      );

      expect(mockGetForecast).toHaveBeenCalledWith(47.6, -122.3, true, expect.anything());
      expect(result.periods).toHaveLength(0);
      expect(enrichment).toMatchObject({ mode: 'hourly', shown: 0, totalCount: 156 });
      expect(enrichment).not.toHaveProperty('nextCursor');
      expect(enrichment.notice).toBe(
        "The cursor points past the end of this hourly forecast's 156 periods. Call again with hourly: true and no cursor to restart from the first hourly period.",
      );
    });

    it('holds a page past the end of a 7-day forecast to a 7-day restart', async () => {
      mockGetForecast.mockResolvedValue(hourlyForecast(14));

      const { enrichment } = await pageIn(
        true,
        encodeCursor({ offset: 14, limit: 48, hourly: false }),
      );

      expect(mockGetForecast).toHaveBeenCalledWith(47.6, -122.3, false, expect.anything());
      expect(enrichment).toMatchObject({ mode: '7-day', shown: 0, totalCount: 14 });
      expect(enrichment.notice).toBe(
        "The cursor points past the end of this 7-day forecast's 14 periods. Call again with no cursor and hourly omitted or false to restart from the first 7-day period.",
      );
    });

    it('describes the cursor as carrying its mode', () => {
      const shape = getForecastTool.input.shape;
      expect(shape.cursor.description).toMatch(/carries the mode/i);
      expect(shape.hourly.description).toMatch(/cursor/i);
    });
  });

  describe('limit (issue #88)', () => {
    const CLAMP = 'Requested limit 157 exceeds the per-page cap of 156; this page holds up to 156.';

    type Page = {
      data: {
        periods: { shortForecast: string }[];
        shown: number;
        totalCount: number;
        nextCursor?: string;
        notice?: string;
        requestedLimit?: number;
        effectiveLimit?: number;
      };
      text: string;
    };

    async function call(result: ForecastResult, args: Record<string, unknown>): Promise<Page> {
      mockGetForecast.mockResolvedValue(result);
      const run = await runToolContract(getForecastTool, {
        latitude: 47.6062,
        longitude: -122.3321,
        ...args,
      });
      return { data: run.structuredContent as Page['data'], text: contentText(run) };
    }

    it('returns all 156 hourly periods at limit 156, with no cursor and no clamp fields', async () => {
      const { data, text } = await call(hourlyForecast(156), { hourly: true, limit: 156 });

      expect(data.periods).toHaveLength(156);
      expect(data).toMatchObject({ shown: 156, totalCount: 156 });
      for (const key of ['nextCursor', 'notice', 'requestedLimit', 'effectiveLimit'])
        expect(data).not.toHaveProperty(key);
      expect(text).toContain('Hour 156 conditions');
      expect(text).not.toContain('**Requested Limit:**');
    });

    it('serves limit 157 as 156 and discloses the clamp on both surfaces', async () => {
      const { data, text } = await call(hourlyForecast(156), { hourly: true, limit: 157 });

      expect(data.periods).toHaveLength(156);
      expect(data).toMatchObject({ requestedLimit: 157, effectiveLimit: 156 });
      expect(data).not.toHaveProperty('nextCursor');
      expect(data.notice).toBe(CLAMP);
      expect(text).toContain(CLAMP);
      expect(text).toContain('**Requested Limit:** 157');
      expect(text).toContain('**Applied Limit:** 156');
    });

    it('opens one notice with the clamp, then the stale and paging sentences, when all three fire', async () => {
      vi.setSystemTime(new Date(Date.parse(forecastResult.forecast.updateTime!) + 30 * 3_600_000));

      const { data, text } = await call(hourlyForecast(200), { hourly: true, limit: 157 });

      const notice = `${CLAMP} Forecast data was last updated 30h ago — NWS may have stopped updating this grid, so these periods may be out of date. Returning the first 156 of 200 forecast periods to bound response size. Pass nextCursor back as cursor for the next window. Periods are contiguous within one response; NWS reissues forecasts through the day, so a later call can window a regenerated array.`;
      expect(data.notice).toBe(notice);
      expect(text).toContain(notice);
    });

    it('carries a limit within the cap in the cursor, over a limit sent with it, disclosing nothing', async () => {
      const first = await call(hourlyForecast(156), { hourly: true, limit: 20 });

      expect(first.data.periods).toHaveLength(20);
      expect(decodeCursor(first.data.nextCursor!, createMockContext())).toEqual({
        offset: 20,
        limit: 20,
        hourly: true,
      });

      const second = await call(hourlyForecast(156), { cursor: first.data.nextCursor, limit: 157 });

      expect(second.data.periods.map((p) => p.shortForecast)).toEqual(
        Array.from({ length: 20 }, (_, index) => `Hour ${index + 21} conditions`),
      );
      expect(second.data).not.toHaveProperty('requestedLimit');
      expect(second.data).not.toHaveProperty('effectiveLimit');
    });

    it('holds a cursor carrying limit 200 to 156', async () => {
      const { data } = await call(hourlyForecast(400), {
        cursor: encodeCursor({ offset: 0, limit: 200, hourly: true }),
      });

      expect(data.periods).toHaveLength(156);
      expect(decodeCursor(data.nextCursor!, createMockContext())).toEqual({
        offset: 156,
        limit: 156,
        hourly: true,
      });
    });

    it('continues a 0.12.1 cursor at the 48 periods it carries', async () => {
      const { data } = await call(hourlyForecast(156), {
        cursor: encodeCursor({ offset: 48, limit: 48, hourly: true }),
      });

      expect(data.periods.map((p) => p.shortForecast)).toEqual(
        Array.from({ length: 48 }, (_, index) => `Hour ${index + 49} conditions`),
      );
      expect(decodeCursor(data.nextCursor!, createMockContext())).toEqual({
        offset: 96,
        limit: 48,
        hourly: true,
      });
    });

    it('returns every 7-day period at the default limit', async () => {
      const { data } = await call(hourlyForecast(14), {});

      expect(data.periods).toHaveLength(14);
      expect(data).not.toHaveProperty('nextCursor');
    });

    it.each([
      ['zero', 0],
      ['fractional', 2.5],
      ['past the safe-integer range', 2 ** 53],
    ])('rejects a limit %s as invalid_arguments', async (_label, limit) => {
      const run = await runToolContract(getForecastTool, {
        latitude: 47.6062,
        longitude: -122.3321,
        limit,
      });

      expect(run.isError).toBe(true);
      expect(run.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      });
      expect(mockGetForecast).not.toHaveBeenCalled();
    });

    it('counts the clamp under this tool’s name', async () => {
      const recorded = recordCounters();

      await call(hourlyForecast(10), { hourly: true, limit: 157 });

      expect(recorded).toEqual([
        {
          name: 'nws.limit.clamped',
          value: 1,
          attributes: { 'mcp.tool.name': 'nws_get_forecast' },
        },
      ]);
    });

    describe('with NWS_CLAMP_LIMITS=false', () => {
      let strictTool: typeof getForecastTool;

      beforeEach(async () => {
        vi.resetModules();
        vi.stubEnv('NWS_CLAMP_LIMITS', 'false');
        ({ getForecastTool: strictTool } = await import(
          '@/mcp-server/tools/definitions/get-forecast.tool.js'
        ));
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it('rejects limit 157 as invalid_arguments before any request', async () => {
        const run = await runToolContract(strictTool, {
          latitude: 47.6062,
          longitude: -122.3321,
          hourly: true,
          limit: 157,
        });

        expect(run.isError).toBe(true);
        expect(run.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
        });
        expect(mockGetForecast).not.toHaveBeenCalled();
      });

      it('serves limit 156 with no clamp fields', async () => {
        mockGetForecast.mockResolvedValue(hourlyForecast(156));

        const run = await runToolContract(strictTool, {
          latitude: 47.6062,
          longitude: -122.3321,
          hourly: true,
          limit: 156,
        });

        expect(run.structuredContent).toMatchObject({ shown: 156 });
        expect(run.structuredContent).not.toHaveProperty('requestedLimit');
      });
    });
  });

  describe('format', () => {
    it('renders forecast markdown', () => {
      mockGetForecast.mockResolvedValueOnce(forecastResult);

      const output = {
        location: {
          city: 'Seattle',
          state: 'WA',
          office: 'SEW',
          timeZone: 'America/Los_Angeles',
          forecastZone: 'WAZ558',
          county: 'WAC033',
          fireWeatherZone: null,
          distanceFromCityKm: null,
          bearingFromCity: null,
          gridElevationM: null,
        },
        generatedAt: '2026-04-03T12:00:00Z',
        updateTime: '2026-04-03T11:15:00Z',
        periods: [
          {
            name: 'Today',
            startTime: '2026-04-03T06:00:00-07:00',
            endTime: '2026-04-03T18:00:00-07:00',
            temperature: 62,
            temperatureUnit: 'F',
            windSpeed: '10 mph',
            windDirection: 'NW',
            shortForecast: 'Mostly Sunny',
            detailedForecast: 'Mostly sunny, high near 62.',
            precipChancePct: 10,
            dewpointC: 8.5,
            relativeHumidityPct: 55,
          },
        ],
      };

      const blocks = getForecastTool.format!(output);
      expect(blocks[0]!.type).toBe('text');
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Seattle, WA');
      expect(text).toContain('Forecast Zone:** WAZ558');
      expect(text).toContain('County Zone:** WAC033');
      expect(text).toContain('Today');
      expect(text).toContain('62°F');
      expect(text).toContain('Precip');
    });

    it('renders a helpful message when no forecast periods are available', () => {
      const output = {
        location: {
          city: 'Seattle',
          state: 'WA',
          office: 'SEW',
          timeZone: 'America/Los_Angeles',
          forecastZone: 'WAZ558',
          county: 'WAC033',
          fireWeatherZone: null,
          distanceFromCityKm: null,
          bearingFromCity: null,
          gridElevationM: null,
        },
        generatedAt: '2026-04-03T12:00:00Z',
        updateTime: '2026-04-03T11:15:00Z',
        periods: [],
      };

      const blocks = getForecastTool.format!(output);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('No forecast periods available for this location.');
    });

    it('preserves NWS-supplied named periods on the standard 12-hour forecast', () => {
      // Sanity: when name is non-empty (standard forecast), we use it verbatim
      // and the time-zone fix does not apply. Verifies the bug fix didn't
      // regress the default forecast path.
      const output = {
        location: {
          city: 'Seattle',
          state: 'WA',
          office: 'SEW',
          timeZone: 'America/Los_Angeles',
          forecastZone: 'WAZ558',
          county: 'WAC033',
          fireWeatherZone: null,
          distanceFromCityKm: null,
          bearingFromCity: null,
          gridElevationM: null,
        },
        generatedAt: '2026-04-03T12:00:00Z',
        updateTime: '2026-04-03T11:15:00Z',
        periods: [
          {
            name: 'Tonight',
            startTime: '2026-04-03T18:00:00-07:00',
            endTime: '2026-04-04T06:00:00-07:00',
            temperature: 48,
            temperatureUnit: 'F',
            windSpeed: '5 mph',
            windDirection: 'S',
            shortForecast: 'Mostly Clear',
            detailedForecast: 'Mostly clear with a low near 48.',
            precipChancePct: null,
            dewpointC: null,
            relativeHumidityPct: null,
          },
        ],
      };

      const blocks = getForecastTool.format!(output);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('### Tonight');
    });

    it('renders every period it receives — truncation happens in the handler', () => {
      const output = {
        location: {
          city: 'Seattle',
          state: 'WA',
          office: 'SEW',
          timeZone: 'America/Los_Angeles',
          forecastZone: 'WAZ558',
          county: 'WAC033',
          fireWeatherZone: null,
          distanceFromCityKm: null,
          bearingFromCity: null,
          gridElevationM: null,
        },
        generatedAt: '2026-04-03T12:00:00Z',
        updateTime: '2026-04-03T11:15:00Z',
        periods: Array.from({ length: 49 }, (_, index) => ({
          name: `Period ${index + 1}`,
          startTime: '2026-04-03T06:00:00-07:00',
          endTime: '2026-04-03T07:00:00-07:00',
          temperature: 62,
          temperatureUnit: 'F',
          windSpeed: '10 mph',
          windDirection: 'NW',
          shortForecast: `Short forecast ${index + 1}`,
          detailedForecast: index === 0 ? '' : `Detailed forecast ${index + 1}`,
          precipChancePct: null,
          dewpointC: null,
          relativeHumidityPct: null,
        })),
      };

      const blocks = getForecastTool.format!(output);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Short forecast 1');
      expect(text).toContain('Short forecast 49');
      expect(text).not.toContain('more periods');
    });

    it('places the forecast "from" the named place when NWS gives a distance but no bearing', () => {
      const blocks = getForecastTool.format!({
        location: {
          ...forecastResult.location,
          city: 'Ashford',
          distanceFromCityKm: 3.2,
          bearingFromCity: null,
          gridElevationM: -86,
        },
        generatedAt: '2026-04-03T12:00:00Z',
        updateTime: null,
        periods: [],
      });
      const [heading, metadata] = (blocks[0] as { text: string }).text.split('\n');
      expect(heading).toBe('## Forecast 3.2 km (2 mi) from Ashford, WA');
      expect(metadata).toMatch(/ \| \*\*Grid Elevation:\*\* -86 m \(-282 ft\)$/);
    });

    it('renders a 0 m grid elevation in the metadata line', () => {
      const blocks = getForecastTool.format!({
        location: { ...forecastResult.location, gridElevationM: 0 },
        generatedAt: '2026-04-03T12:00:00Z',
        updateTime: null,
        periods: [],
      });
      const metadata = (blocks[0] as { text: string }).text.split('\n')[1];
      expect(metadata).toMatch(/ \| \*\*Grid Elevation:\*\* 0 m \(0 ft\)$/);
    });
  });

  describe('location descriptions', () => {
    const location = getForecastTool.output.shape.location.shape;

    it('describes city as the nearest named place and state as its two-letter code', () => {
      expect(location.city.description).toMatch(/nearest named place/i);
      expect(location.state.description).toBe(
        'State or territory code of the named place (e.g., WA)',
      );
    });

    it('describes the distance and bearing as running from the named place to the point', () => {
      expect(location.distanceFromCityKm.description).toMatch(/to the requested point/i);
      expect(location.bearingFromCity.description).toMatch(/from the named place/i);
      expect(location.gridElevationM.description).toMatch(/grid cell/i);
    });
  });
});

// ---------------------------------------------------------------------------
// Real NWS service over a strict fetch fake: which grid URL a page requests,
// and whether a cursor fails before any request.
// ---------------------------------------------------------------------------

const API = 'https://api.weather.gov';
const POINTS_URL = `${API}/points/47.6062,-122.3321`;
const DAILY_URL = pointsResponse.properties.forecast;
const HOURLY_URL = pointsResponse.properties.forecastHourly;
/** Seattle's grid, for the cases whose `/points` names one (`pointsResponse` does not). */
const SEATTLE_GRID_URL = `${API}/gridpoints/SEW/125,68`;

const RAINIER = { latitude: 46.8529, longitude: -121.7604 };
const RAINIER_POINTS_URL = `${API}/points/46.8529,-121.7604`;
const RAINIER_DAILY_URL = rainierPointsResponse.properties.forecast;
const RAINIER_HOURLY_URL = rainierPointsResponse.properties.forecastHourly;
const RAINIER_GRID_URL = rainierPointsResponse.properties.forecastGridData;

/** Seattle's grid timestamps as `/gridpoints/SEW/125,68/forecast{,/hourly}` sent them on 2026-10-23. */
const SEATTLE_UPDATE_TIME = '2026-10-23T07:28:59+00:00';

/**
 * The hourly feed for that grid: 156 periods shaped like the first one captured
 * (2026-10-23T00:00-07:00, 49°F, NE 3 mph), each an hour after the last.
 */
const seattleHourlyResponse = {
  properties: {
    generatedAt: '2026-10-23T07:45:06+00:00',
    updateTime: SEATTLE_UPDATE_TIME,
    periods: Array.from({ length: 156 }, (_, index) => {
      const startMs = Date.parse('2026-10-23T07:00:00Z') + index * 3_600_000;
      return {
        number: index + 1,
        name: '',
        startTime: new Date(startMs).toISOString(),
        endTime: new Date(startMs + 3_600_000).toISOString(),
        isDaytime: false,
        temperature: 49,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 0 },
        dewpoint: { unitCode: 'wmoUnit:degC', value: 7.222222222222222 },
        relativeHumidity: { unitCode: 'wmoUnit:percent', value: 86 },
        windSpeed: '3 mph',
        windDirection: 'NE',
        shortForecast: 'Mostly Clear',
        detailedForecast: '',
      };
    }),
  },
};

/** The same grid's 7-day feed, trimmed to its first three captured periods. */
const seattleDailyResponse = {
  properties: {
    generatedAt: '2026-10-23T07:38:44+00:00',
    updateTime: SEATTLE_UPDATE_TIME,
    periods: [
      {
        number: 1,
        name: 'Overnight',
        startTime: '2026-10-23T00:00:00-07:00',
        endTime: '2026-10-23T06:00:00-07:00',
        isDaytime: false,
        temperature: 46,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 6 },
        windSpeed: '0 to 3 mph',
        windDirection: 'NE',
        shortForecast: 'Mostly Clear',
        detailedForecast: 'Mostly clear, with a low around 46. Northeast wind 0 to 3 mph.',
      },
      {
        number: 2,
        name: 'Friday',
        startTime: '2026-10-23T06:00:00-07:00',
        endTime: '2026-10-23T18:00:00-07:00',
        isDaytime: true,
        temperature: 56,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 2 },
        windSpeed: '5 mph',
        windDirection: 'NW',
        shortForecast: 'Mostly Sunny',
        detailedForecast: 'Mostly sunny, with a high near 56. Northwest wind around 5 mph.',
      },
      {
        number: 3,
        name: 'Friday Night',
        startTime: '2026-10-23T18:00:00-07:00',
        endTime: '2026-10-24T06:00:00-07:00',
        isDaytime: false,
        temperature: 42,
        temperatureUnit: 'F',
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 2 },
        windSpeed: '3 mph',
        windDirection: 'E',
        shortForecast: 'Mostly Clear',
        detailedForecast:
          'Mostly clear. Low around 42, with temperatures rising to around 44 overnight. East wind around 3 mph.',
      },
    ],
  },
};

function geoJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/geo+json' },
  });
}

type ForecastSuccess = {
  mode: string;
  shown: number;
  totalCount: number;
  generatedAt: string;
  updateTime: string;
  periods: { startTime: string; endTime: string; name: string }[];
  nextCursor?: string;
  notice?: string;
};

describe('nws_get_forecast over the real NWS service', () => {
  let tool: typeof import('@/mcp-server/tools/definitions/get-forecast.tool.js')['getForecastTool'];
  let http: FetchMockHarness;

  beforeEach(async () => {
    vi.doUnmock('@/services/nws/nws-service.js');
    // Fresh module graph per test: the service's /points cache is module state.
    vi.resetModules();
    const service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    ({ getForecastTool: tool } = await import(
      '@/mcp-server/tools/definitions/get-forecast.tool.js'
    ));
    // Strict: an unrouted URL rejects, so no test can reach live NWS.
    http = createFetchMock();
    http.install();
    vi.useFakeTimers({ toFake: ['Date'] });
    // One hour after the captured updateTime.
    vi.setSystemTime(new Date('2026-10-23T08:28:59Z'));
  });

  afterEach(() => {
    http.restore();
    vi.useRealTimers();
  });

  function routeSeattle() {
    http.route(
      { match: POINTS_URL, respond: () => geoJson(pointsResponse) },
      { match: HOURLY_URL, respond: () => geoJson(seattleHourlyResponse) },
      { match: DAILY_URL, respond: () => geoJson(seattleDailyResponse) },
    );
  }

  async function call(args: Record<string, unknown>) {
    const run = await runToolContract(tool, { latitude: 47.6062, longitude: -122.3321, ...args });
    return { data: run.structuredContent as ForecastSuccess, text: contentText(run) };
  }

  const gridUrls = () => http.calls.map((c) => c.request.url).filter((url) => url !== POINTS_URL);

  it('returns the grid updateTime on every hourly page and on the 7-day forecast (issue #68)', async () => {
    routeSeattle();
    // 07:28:59Z in Seattle time; ICU joins date and time with ", " on Node, " at " on Bun.
    const updated =
      /\| \*\*Updated:\*\* Fri, Oct 23(?:,| at) 12:28\sAM PDT \(2026-10-23T07:28:59\+00:00\)$/m;
    const pages: { data: ForecastSuccess; text: string }[] = [];
    let cursor: string | undefined;
    do {
      const page = await call(cursor ? { cursor } : { hourly: true });
      pages.push(page);
      cursor = page.data.nextCursor;
    } while (cursor);
    const daily = await call({});

    expect(pages).toHaveLength(4);
    for (const { data, text } of [...pages, daily]) {
      expect(data.updateTime).toBe(SEATTLE_UPDATE_TIME);
      expect(text).toMatch(updated);
      // Fresh grid (1 h old): no stale sentence on any page.
      expect(data.notice ?? '').not.toContain('last updated');
    }
    expect(pages[0]!.data.generatedAt).toBe(seattleHourlyResponse.properties.generatedAt);
    expect(daily.data.generatedAt).toBe(seattleDailyResponse.properties.generatedAt);
    expect(daily.data.mode).toBe('7-day');
  });

  it.each([
    ['7-day', {}],
    ['hourly', { hourly: true }],
  ])(
    'carries generated, updated, and each period’s start and end exactly in the %s text (issue #99)',
    async (_label, args) => {
      routeSeattle();

      const { data, text } = await call(args);

      const lines = text.split('\n');
      const issued = lines.find((line) => line.startsWith('**Generated:**'));
      expect(issued).toContain(` (${data.generatedAt}) | **Updated:** `);
      expect(issued).toContain(` (${data.updateTime})`);
      const ranges = lines.filter((line) => /^_.* → .*_$/.test(line));
      expect(data.periods.length).toBeGreaterThan(1);
      expect(ranges).toHaveLength(data.periods.length);
      for (const [i, period] of data.periods.entries()) {
        expect(ranges[i]).toMatch(
          new RegExp(
            `^_[^(]+ P[DS]T \\(${escapeRegExp(period.startTime)}\\) → [^(]+ P[DS]T \\(${escapeRegExp(period.endTime)}\\)_$`,
          ),
        );
      }
    },
  );

  describe('continuation cursor carries its mode (issue #70)', () => {
    it.each([
      ['omitted', undefined],
      ['false', false],
      ['true', true],
    ])('resumes an hourly cursor in hourly mode with hourly %s', async (_label, hourly) => {
      routeSeattle();
      const first = await call({ hourly: true });
      expect(first.data.nextCursor).toEqual(expect.any(String));

      const second = await call({
        cursor: first.data.nextCursor,
        ...(hourly === undefined ? {} : { hourly }),
      });

      expect(second.data.mode).toBe('hourly');
      expect(second.data.shown).toBe(48);
      expect(second.data.totalCount).toBe(156);
      expect(second.data.periods[0]!.startTime).toBe(
        seattleHourlyResponse.properties.periods[48]!.startTime,
      );
      expect(second.data.periods[47]!.startTime).toBe(
        seattleHourlyResponse.properties.periods[95]!.startTime,
      );
      expect(gridUrls()).toEqual([HOURLY_URL, HOURLY_URL]);
    });

    it('walks the hourly forecast to its last page with hourly omitted after the first', async () => {
      routeSeattle();
      const sizes: number[] = [];
      const starts: string[] = [];
      let cursor: string | undefined;
      let notices: (string | undefined)[] = [];
      do {
        const { data } = await call(cursor ? { cursor } : { hourly: true });
        sizes.push(data.shown);
        starts.push(...data.periods.map((p) => p.startTime));
        notices = [...notices, data.notice];
        cursor = data.nextCursor;
      } while (cursor);

      expect(sizes).toEqual([48, 48, 48, 12]);
      expect(starts).toEqual(seattleHourlyResponse.properties.periods.map((p) => p.startTime));
      expect(notices[3]).toBeUndefined();
      expect(gridUrls()).toEqual(Array(4).fill(HOURLY_URL));
    });

    it('resumes a 7-day cursor in 7-day mode under hourly: true', async () => {
      routeSeattle();

      const { data } = await call({
        hourly: true,
        cursor: encodeCursor({ offset: 1, limit: 48, hourly: false }),
      });

      expect(data.mode).toBe('7-day');
      expect(data.periods.map((p) => p.name)).toEqual(['Friday', 'Friday Night']);
      expect(gridUrls()).toEqual([DAILY_URL]);
    });

    /** The hint `decodeCursor` sends for a token it cannot read or whose window is not a safe integer. */
    const DECODER_HINT =
      'Omit cursor to start from the first page, or pass the next-page cursor from the previous response unchanged.';
    /** The hint this tool sends for a token that decodes but that it never mints. */
    const TOOL_HINT =
      'Omit cursor to start from the first period, or pass the nextCursor from the previous response unchanged.';

    /** A raw token, for a window `encodeCursor` refuses to mint. */
    const raw = (state: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(state)).toString('base64url');

    it.each([
      ['not base64 JSON', '!!not-a-cursor!!', DECODER_HINT],
      ['a fractional offset', raw({ offset: 1.5, limit: 48 }), DECODER_HINT],
      ['a fractional limit', raw({ offset: 0, limit: 2.5 }), DECODER_HINT],
      ['a zero limit', raw({ offset: 0, limit: 0 }), DECODER_HINT],
      ['an offset past the safe-integer range', raw({ offset: 2 ** 53, limit: 48 }), DECODER_HINT],
      ['a string mode', encodeCursor({ offset: 48, limit: 48, hourly: 'true' }), TOOL_HINT],
      ['a null mode', encodeCursor({ offset: 48, limit: 48, hourly: null }), TOOL_HINT],
    ])(
      'rejects a cursor that is %s as InvalidParams (invalid_cursor) with no request',
      async (_label, cursor, hint) => {
        // Catch-all: an attempted request is recorded rather than rejected unseen.
        http.route({ match: /.*/, respond: () => geoJson({}, 404) });

        const run = await runToolContract(tool, {
          latitude: 47.6062,
          longitude: -122.3321,
          hourly: true,
          cursor,
        });

        expect(run.isError).toBe(true);
        const error = (
          run.structuredContent as {
            error: { code: number; data?: { reason?: string; recovery?: { hint?: string } } };
          }
        ).error;
        expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
        expect(error.data?.reason).toBe('invalid_cursor');
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(http.calls).toHaveLength(0);
      },
    );
  });

  /** The forecast fields issues #87, #89, and #96 add, read off a success result. */
  type PlacedForecast = {
    location: Record<string, unknown>;
    periods: {
      name: string;
      startTime: string;
      windGustKmh?: number | null;
      skyCoverPct?: number | null;
    }[];
    nextCursor?: string;
    notice?: string;
    precipitationAmounts?: unknown[];
  };

  async function callPlaced(args: Record<string, unknown>) {
    const { data, text } = await call(args);
    return { data: data as unknown as PlacedForecast, text };
  }

  const allUrls = () => http.calls.map((c) => c.request.url);

  /** Every period's `**Wind:**` segment, up to the next `|` or the line end. */
  const windSegments = (text: string) =>
    [...text.matchAll(/\*\*Wind:\*\* ([^|\n]*?)(?: \||$)/gm)].map((m) => m[1]);

  describe('fire weather zone of the point (issue #103)', () => {
    const SANTA_CLARITA = { latitude: 34.3917, longitude: -118.5426 };
    const SANTA_CLARITA_POINTS_URL = `${API}/points/34.3917,-118.5426`;

    /** A `/points` answer with Santa Clarita's public and county zones, and `fire` merged in. */
    function routeSantaClarita(fire: Record<string, unknown>) {
      const body = {
        properties: {
          ...pointsResponse.properties,
          forecastZone: `${API}/zones/forecast/CAZ088`,
          county: `${API}/zones/county/CAC037`,
          ...fire,
        },
      };
      http.route(
        { match: SANTA_CLARITA_POINTS_URL, respond: () => geoJson(body) },
        { match: HOURLY_URL, respond: () => geoJson(seattleHourlyResponse) },
        { match: DAILY_URL, respond: () => geoJson(seattleDailyResponse) },
      );
    }

    it('returns the fire zone beside the public and county zones on 7-day, hourly, and cursor pages, with no added request', async () => {
      routeSantaClarita({ fireWeatherZone: `${API}/zones/fire/CAZ288` });

      const daily = await callPlaced(SANTA_CLARITA);
      const hourly = await callPlaced({ ...SANTA_CLARITA, hourly: true });
      const next = await callPlaced({ ...SANTA_CLARITA, cursor: hourly.data.nextCursor });

      for (const { data, text } of [daily, hourly, next]) {
        expect(data.location).toMatchObject({
          forecastZone: 'CAZ088',
          county: 'CAC037',
          fireWeatherZone: 'CAZ288',
        });
        expect(text.split('\n')[1]).toContain(
          ' | **Forecast Zone:** CAZ088 | **County Zone:** CAC037 | **Fire Weather Zone:** CAZ288',
        );
      }
      // `/points` once (cached), then only the forecast each call already made.
      expect(allUrls()).toEqual([SANTA_CLARITA_POINTS_URL, DAILY_URL, HOURLY_URL, HOURLY_URL]);
    });

    it.each([
      ['absent', {}],
      ['null', { fireWeatherZone: null }],
      ['an empty string', { fireWeatherZone: '' }],
      ['whitespace', { fireWeatherZone: '  ' }],
      ['a zone URL with no code', { fireWeatherZone: `${API}/zones/fire/` }],
      ['a number', { fireWeatherZone: 288 }],
      ['the public zone', { fireWeatherZone: `${API}/zones/forecast/CAZ088` }],
    ])(
      'reads %s as null, keeps the other zones, and leaves it out of the text',
      async (_label, fire) => {
        routeSantaClarita(fire);

        const { data, text } = await callPlaced(SANTA_CLARITA);

        expect(data.location).toMatchObject({
          forecastZone: 'CAZ088',
          county: 'CAC037',
          fireWeatherZone: null,
        });
        expect(text).toContain(' | **Forecast Zone:** CAZ088 | **County Zone:** CAC037\n');
        expect(text).not.toContain('Fire Weather Zone');
      },
    );

    it('returns a fire zone whose code matches the public zone', async () => {
      routeSantaClarita({ fireWeatherZone: `${API}/zones/fire/CAZ088` });

      const { data } = await callPlaced(SANTA_CLARITA);

      expect(data.location).toMatchObject({ forecastZone: 'CAZ088', fireWeatherZone: 'CAZ088' });
    });

    it('says what the code is for, and that some offices file no FWF', () => {
      for (const said of [
        tool.description,
        tool.output.shape.location.shape.fireWeatherZone.description,
      ]) {
        expect(said).toContain('nws_get_office_discussion');
        expect(said).toContain('product_type "FWF"');
        expect(said).toContain('some offices file no FWF');
      }
    });
  });

  describe('distance, bearing, and grid elevation from the requested point (issue #87)', () => {
    const rainierLocation = {
      city: 'Ashford',
      state: 'WA',
      office: 'SEW',
      timeZone: 'America/Los_Angeles',
      forecastZone: 'WAZ304',
      county: 'WAC053',
      // The trimmed Rainier `/points` fixture has no fireWeatherZone.
      fireWeatherZone: null,
      distanceFromCityKm: 19.9,
      bearingFromCity: 'ENE',
      gridElevationM: 3890,
    };

    function routeRainier(hourlyBody: unknown = rainierHourlyForecastResponse) {
      http.route(
        { match: RAINIER_POINTS_URL, respond: () => geoJson(rainierPointsResponse) },
        { match: RAINIER_DAILY_URL, respond: () => geoJson(rainierDailyForecastResponse) },
        { match: RAINIER_HOURLY_URL, respond: () => geoJson(hourlyBody) },
      );
    }

    /** The Rainier `/points` body with its relativeLocation properties overridden by `place`. */
    const rainierPointsAt = (place: Record<string, unknown>) => ({
      properties: {
        ...rainierPointsResponse.properties,
        relativeLocation: {
          properties: { ...rainierPointsResponse.properties.relativeLocation.properties, ...place },
        },
      },
    });

    /** Route the Rainier point, its relativeLocation overridden by `place`, and its 7-day forecast. */
    function routeRainierPlace(place: Record<string, unknown>) {
      http.route(
        { match: RAINIER_POINTS_URL, respond: () => geoJson(rainierPointsAt(place)) },
        { match: RAINIER_DAILY_URL, respond: () => geoJson(rainierDailyForecastResponse) },
      );
    }

    it('places the Mount Rainier summit forecast 19.9 km ENE of Ashford at 3890 m on both surfaces', async () => {
      routeRainier();

      const { data, text } = await callPlaced(RAINIER);

      expect(data.location).toEqual(rainierLocation);
      const [heading, metadata] = text.split('\n');
      expect(heading).toBe('## Forecast 19.9 km (12.4 mi) ENE of Ashford, WA');
      expect(metadata).toMatch(
        /^\*\*Office:\*\* SEW \| .* \| \*\*County Zone:\*\* WAC053 \| \*\*Grid Elevation:\*\* 3890 m \(12762 ft\)$/,
      );
    });

    it('carries the same location in hourly mode, on every cursor page, and adds no request', async () => {
      // 156 hourly periods, on the Rainier grid's elevation.
      routeRainier({
        properties: {
          ...seattleHourlyResponse.properties,
          elevation: rainierDailyForecastResponse.properties.elevation,
        },
      });

      const pages: PlacedForecast[] = [];
      let cursor: string | undefined;
      do {
        const { data } = await callPlaced(
          cursor ? { ...RAINIER, cursor } : { ...RAINIER, hourly: true },
        );
        pages.push(data);
        cursor = data.nextCursor;
      } while (cursor);
      const daily = await callPlaced(RAINIER);

      expect(pages).toHaveLength(4);
      for (const { location } of [...pages, daily.data]) expect(location).toEqual(rainierLocation);
      // `/points` once (cached), then only the forecast each call already made.
      expect(allUrls()).toEqual([
        RAINIER_POINTS_URL,
        ...Array(4).fill(RAINIER_HOURLY_URL),
        RAINIER_DAILY_URL,
      ]);
    });

    it('keeps "Forecast for" and a null bearing at a 0 distance (a point inside the place)', async () => {
      http.route(
        { match: POINTS_URL, respond: () => geoJson(seattleInsideCityPointsResponse) },
        { match: DAILY_URL, respond: () => geoJson(seattleDailyResponse) },
      );

      const { data, text } = await callPlaced({});

      expect(data.location).toMatchObject({
        city: 'Seattle',
        distanceFromCityKm: 0,
        bearingFromCity: null,
      });
      expect(text.split('\n')[0]).toBe('## Forecast for Seattle, WA');
    });

    it('reports null distance, bearing, and elevation when NWS omits them, with no Grid Elevation segment', async () => {
      // `pointsResponse` has no relativeLocation distance or bearing; the forecast no elevation.
      routeSeattle();

      const { data, text } = await callPlaced({});

      expect(data.location).toMatchObject({
        distanceFromCityKm: null,
        bearingFromCity: null,
        gridElevationM: null,
      });
      expect(text.split('\n')[0]).toBe('## Forecast for Seattle, WA');
      expect(text).not.toContain('Grid Elevation');
    });

    it.each([
      ['a distance in another unit', { distance: { unitCode: 'wmoUnit:km', value: 19.9 } }],
      ['a null distance', { distance: { unitCode: 'wmoUnit:m', value: null } }],
    ])('reads %s as unknown rather than converting it', async (_label, override) => {
      routeRainierPlace(override);

      const { data, text } = await callPlaced(RAINIER);

      expect(data.location).toMatchObject({ distanceFromCityKm: null, bearingFromCity: null });
      expect(text.split('\n')[0]).toBe('## Forecast for Ashford, WA');
    });

    it.each([
      [
        'an unreadable city',
        { city: null },
        'state',
        'WA',
        '## Forecast 19.9 km (12.4 mi) ENE of WA',
      ],
      [
        'an unreadable state',
        { state: 7 },
        'city',
        'Ashford',
        '## Forecast 19.9 km (12.4 mi) ENE of Ashford',
      ],
    ])(
      'keeps the other place field, the distance, and the bearing past %s, on both surfaces',
      async (_label, override, keptField, kept, heading) => {
        routeRainierPlace(override);

        const { data, text } = await callPlaced(RAINIER);

        expect(data.location).toMatchObject({
          [keptField]: kept,
          distanceFromCityKm: 19.9,
          bearingFromCity: 'ENE',
        });
        expect(text.split('\n')[0]).toBe(heading);
      },
    );

    it('names an unnamed place in the heading when neither place field is readable', async () => {
      routeRainierPlace({ city: null, state: 7 });

      const { data, text } = await callPlaced(RAINIER);

      expect(data.location).toMatchObject({
        city: '',
        state: '',
        distanceFromCityKm: 19.9,
        bearingFromCity: 'ENE',
      });
      expect(text.split('\n')[0]).toBe('## Forecast 19.9 km (12.4 mi) ENE of an unnamed place');
    });

    it('rounds a 19960 m distance to 20 km, not down to 19.9, on both surfaces', async () => {
      routeRainierPlace({ distance: { unitCode: 'wmoUnit:m', value: 19960 } });

      const { data, text } = await callPlaced(RAINIER);

      expect(data.location).toMatchObject({ distanceFromCityKm: 20, bearingFromCity: 'ENE' });
      expect(text.split('\n')[0]).toBe('## Forecast 20 km (12.4 mi) ENE of Ashford, WA');
    });

    it('gives a 30 m distance with a bearing as 0 km, no bearing, and "Forecast for"', async () => {
      // 30 m rounds to 0.0 km, so the point reads as inside the place: no direction from it.
      routeRainierPlace({
        distance: { unitCode: 'wmoUnit:m', value: 30 },
        bearing: { unitCode: 'wmoUnit:degree_(angle)', value: 60 },
      });

      const { data, text } = await callPlaced(RAINIER);

      expect(data.location).toMatchObject({ distanceFromCityKm: 0, bearingFromCity: null });
      expect(text.split('\n')[0]).toBe('## Forecast for Ashford, WA');
    });

    it('re-resolves /points once its 1-hour cache entry expires, and serves the new place', async () => {
      // The second /points answer names another place, so a reused first answer shows.
      http.route(
        { match: RAINIER_POINTS_URL, once: true, respond: () => geoJson(rainierPointsResponse) },
        {
          match: RAINIER_POINTS_URL,
          respond: () =>
            geoJson(
              rainierPointsAt({
                city: 'Paradise',
                distance: { unitCode: 'wmoUnit:m', value: 5000 },
                bearing: { unitCode: 'wmoUnit:degree_(angle)', value: 180 },
              }),
            ),
        },
        { match: RAINIER_DAILY_URL, respond: () => geoJson(rainierDailyForecastResponse) },
      );
      const start = Date.now();

      const first = await callPlaced(RAINIER);
      vi.setSystemTime(start + 59 * 60_000);
      const cached = await callPlaced(RAINIER);

      expect(allUrls()).toEqual([RAINIER_POINTS_URL, RAINIER_DAILY_URL, RAINIER_DAILY_URL]);
      for (const { data, text } of [first, cached]) {
        expect(data.location).toEqual(rainierLocation);
        expect(text.split('\n')[0]).toBe('## Forecast 19.9 km (12.4 mi) ENE of Ashford, WA');
      }

      vi.setSystemTime(start + 61 * 60_000);
      const refreshed = await callPlaced(RAINIER);

      expect(allUrls()).toEqual([
        RAINIER_POINTS_URL,
        RAINIER_DAILY_URL,
        RAINIER_DAILY_URL,
        RAINIER_POINTS_URL,
        RAINIER_DAILY_URL,
      ]);
      expect(refreshed.data.location).toEqual({
        ...rainierLocation,
        city: 'Paradise',
        distanceFromCityKm: 5,
        bearingFromCity: 'S',
      });
      expect(refreshed.text.split('\n')[0]).toBe('## Forecast 5 km (3.1 mi) S of Paradise, WA');
    });

    it('reads a grid elevation in feet as unknown, with no Grid Elevation segment', async () => {
      http.route(
        { match: RAINIER_POINTS_URL, respond: () => geoJson(rainierPointsResponse) },
        {
          match: RAINIER_DAILY_URL,
          respond: () =>
            geoJson({
              properties: {
                ...rainierDailyForecastResponse.properties,
                elevation: { unitCode: 'wmoUnit:ft', value: 12762 },
              },
            }),
        },
      );

      const { data, text } = await callPlaced(RAINIER);

      expect(data.location).toMatchObject({ distanceFromCityKm: 19.9, gridElevationM: null });
      expect(text).not.toContain('Grid Elevation');
    });
  });

  describe('per-period wind gusts from the forecast grid (issue #89)', () => {
    /** The four periods of the Rainier 7-day fixture, by name. */
    const RAINIER_DAY_NAMES = ['This Afternoon', 'Tonight', 'Saturday', 'Saturday Night'];

    function routeRainier(grid: unknown = rainierGridResponse) {
      http.route(
        { match: RAINIER_POINTS_URL, respond: () => geoJson(rainierPointsResponse) },
        { match: RAINIER_DAILY_URL, respond: () => geoJson(rainierDailyForecastResponse) },
        { match: RAINIER_HOURLY_URL, respond: () => geoJson(rainierHourlyForecastResponse) },
        { match: RAINIER_GRID_URL, respond: () => geoJson(grid) },
      );
    }

    it('gives each 7-day period the peak of every gust interval overlapping it, on both surfaces', async () => {
      routeRainier();

      const { data, text } = await callPlaced({ ...RAINIER, include_gusts: true });

      /**
       * This Afternoon (23Z–02Z): 23Z, 00Z, 01Z → 18.52. Tonight (02Z–14Z): up to the
       * 13Z/PT2H interval straddling its end → 29.632. Saturday (14Z–02Z): that same
       * interval straddling its start, and 00Z/PT3H straddling its end → 40.744.
       * An interval ending exactly at a period's start (01Z/PT1H for Tonight) is not in it.
       */
      expect(data.periods.map((p) => [p.name, p.windGustKmh])).toEqual([
        ['This Afternoon', 19],
        ['Tonight', 30],
        ['Saturday', 41],
        ['Saturday Night', 50],
      ]);
      expect(windSegments(text)).toEqual([
        '6 mph WNW, gusts 12 mph (19 km/h)',
        '8 to 15 mph NW, gusts 19 mph (30 km/h)',
        '5 to 16 mph W, gusts 25 mph (41 km/h)',
        '14 to 22 mph SSE, gusts 31 mph (50 km/h)',
      ]);
      // This grid's gusts end at 06Z, four hours into Saturday Night.
      expect(data.notice).toBe(
        'Some values cover only part of their period, the hours the NWS grid has: windGustKmh for Saturday Night (4 of 12 hours).',
      );
      expect(allUrls()).toEqual([RAINIER_POINTS_URL, RAINIER_DAILY_URL, RAINIER_GRID_URL]);
    });

    it('gives each hourly period the value of the interval it falls inside', async () => {
      routeRainier();

      const { data } = await callPlaced({ ...RAINIER, hourly: true, include_gusts: true });

      // 01Z, 02Z, then three hours inside 03Z/PT3H, 06Z, 07Z, and the first hour of 08Z/PT5H.
      expect(data.periods.map((p) => p.windGustKmh)).toEqual([19, 20, 24, 24, 24, 28, 26, 28]);
    });

    it('returns null and renders no gust segment where no overlapping interval has a value', async () => {
      routeRainier({
        properties: {
          windGust: {
            uom: 'wmoUnit:km_h-1',
            values: [
              // Null over This Afternoon; Tonight and later have no interval at all.
              { validTime: '2026-11-27T23:00:00+00:00/PT3H', value: null },
              // Ends where This Afternoon starts: touches it, does not overlap it.
              { validTime: '2026-11-27T20:00:00+00:00/PT3H', value: 90 },
            ],
          },
        },
      });

      const { data, text } = await callPlaced({ ...RAINIER, include_gusts: true });

      expect(data.periods.map((p) => p.windGustKmh)).toEqual([null, null, null, null]);
      // Saturday's NWS prose mentions gusts; the Wind segments carry none.
      expect(windSegments(text)).toEqual([
        '6 mph WNW',
        '8 to 15 mph NW',
        '5 to 16 mph W',
        '14 to 22 mph SSE',
      ]);
      expect(data.notice).toBeUndefined();
    });

    it('omits windGustKmh and makes no grid request without include_gusts or include_amounts', async () => {
      routeRainier();

      const { data } = await callPlaced(RAINIER);

      expect(data.periods.map((p) => p.name)).toEqual(RAINIER_DAY_NAMES);
      for (const period of data.periods) expect(period).not.toHaveProperty('windGustKmh');
      expect(allUrls()).toEqual([RAINIER_POINTS_URL, RAINIER_DAILY_URL]);
    });

    it('serves include_amounts and include_gusts from one grid request', async () => {
      routeRainier();

      const both = await callPlaced({ ...RAINIER, include_amounts: true, include_gusts: true });
      const amountsOnly = await callPlaced({ ...RAINIER, include_amounts: true });

      expect(both.data.precipitationAmounts).toHaveLength(3);
      expect(both.data.periods.map((p) => p.windGustKmh)).toEqual([19, 30, 41, 50]);
      expect(amountsOnly.data.precipitationAmounts).toHaveLength(3);
      expect(amountsOnly.data.periods.map((p) => p.name)).toEqual(RAINIER_DAY_NAMES);
      for (const period of amountsOnly.data.periods)
        expect(period).not.toHaveProperty('windGustKmh');
      expect(allUrls()).toEqual([
        RAINIER_POINTS_URL,
        RAINIER_DAILY_URL,
        RAINIER_GRID_URL,
        RAINIER_DAILY_URL,
        RAINIER_GRID_URL,
      ]);
    });

    it('attaches gusts to a cursor page by each period’s own time, not its position', async () => {
      /**
       * The grid starts six hours before the first hourly period, as NWS grids start
       * before the forecast, with PT1H intervals valued at their hour from the grid
       * start: period k falls inside interval k + 6. Pairing by array position would
       * give period k interval k's value instead.
       */
      const firstStartMs = Date.parse(seattleHourlyResponse.properties.periods[0]!.startTime);
      const gridStartMs = firstStartMs - 6 * 3_600_000;
      http.route(
        {
          match: POINTS_URL,
          respond: () =>
            geoJson({
              properties: { ...pointsResponse.properties, forecastGridData: SEATTLE_GRID_URL },
            }),
        },
        { match: HOURLY_URL, respond: () => geoJson(seattleHourlyResponse) },
        {
          match: SEATTLE_GRID_URL,
          respond: () =>
            geoJson({
              properties: {
                windGust: {
                  uom: 'wmoUnit:km_h-1',
                  values: Array.from({ length: 170 }, (_, hour) => ({
                    validTime: `${new Date(gridStartMs + hour * 3_600_000).toISOString().replace('.000Z', '+00:00')}/PT1H`,
                    value: hour,
                  })),
                },
              },
            }),
        },
      );

      const first = await callPlaced({ hourly: true, include_gusts: true });
      const second = await callPlaced({ cursor: first.data.nextCursor, include_gusts: true });
      const withoutFlag = await callPlaced({ cursor: first.data.nextCursor });

      expect(first.data.periods.map((p) => p.windGustKmh)).toEqual(
        Array.from({ length: 48 }, (_, k) => k + 6),
      );
      expect(second.data.periods.map((p) => p.windGustKmh)).toEqual(
        Array.from({ length: 48 }, (_, k) => 48 + k + 6),
      );
      // include_gusts is per call: the cursor does not carry it.
      expect(withoutFlag.data.periods).toHaveLength(48);
      for (const period of withoutFlag.data.periods)
        expect(period).not.toHaveProperty('windGustKmh');
      expect(allUrls()).toEqual([
        POINTS_URL,
        HOURLY_URL,
        SEATTLE_GRID_URL,
        HOURLY_URL,
        SEATTLE_GRID_URL,
        HOURLY_URL,
      ]);
    });

    it('sends one notice naming both a gust gap and the paging window', async () => {
      // The grid has no windGust layer; the first hourly page holds 48 of 156 periods.
      http.route(
        {
          match: POINTS_URL,
          respond: () =>
            geoJson({
              properties: { ...pointsResponse.properties, forecastGridData: SEATTLE_GRID_URL },
            }),
        },
        { match: HOURLY_URL, respond: () => geoJson(seattleHourlyResponse) },
        { match: SEATTLE_GRID_URL, respond: () => geoJson({ properties: {} }) },
      );

      const run = await runToolContract(tool, {
        latitude: 47.6062,
        longitude: -122.3321,
        hourly: true,
        include_amounts: true,
        include_gusts: true,
      });
      const data = run.structuredContent as unknown as PlacedForecast;

      expect(data.notice).toContain('first 48 of 156 forecast periods');
      expect(data.notice).toContain('quantitativePrecipitation, snowfallAmount, iceAccumulation');
      expect(data.notice).toContain('no windGust layer');
      expect(data.periods).toHaveLength(48);
      for (const period of data.periods) expect(period).not.toHaveProperty('windGustKmh');
      const text = contentText(run);
      expect(text).toContain('first 48 of 156 forecast periods');
      expect(text).toContain('no windGust layer');
    });
  });

  describe('per-period sky cover from the forecast grid (issue #96)', () => {
    function routeSeattleSky(grid: unknown = seattleSkyCoverGridResponse) {
      http.route(
        {
          match: POINTS_URL,
          respond: () =>
            geoJson({
              properties: { ...pointsResponse.properties, forecastGridData: SEATTLE_GRID_URL },
            }),
        },
        { match: DAILY_URL, respond: () => geoJson(seattleSkyCoverDailyResponse) },
        { match: HOURLY_URL, respond: () => geoJson(seattleSkyCoverHourlyResponse) },
        { match: SEATTLE_GRID_URL, respond: () => geoJson(grid) },
      );
    }

    it('gives each 12-hour period the duration-weighted mean sky cover from captured SEW/125,68 data on both surfaces', async () => {
      vi.setSystemTime(new Date('2026-12-13T19:00:00Z'));
      routeSeattleSky();

      const { data, text } = await callPlaced({ include_sky_cover: true });

      expect(data.periods.map((p) => [p.name, p.skyCoverPct])).toEqual([
        ['Monday', 94],
        ['Tuesday', 31],
      ]);
      expect(text).toContain('**Wind:** 14 mph S | **Precip:** 100% | **Sky Cover:** 94%');
      expect(text).toContain('**Wind:** 2 to 7 mph SSW | **Precip:** 10% | **Sky Cover:** 31%');
      expect(data.notice).toBeUndefined();
      expect(allUrls()).toEqual([POINTS_URL, DAILY_URL, SEATTLE_GRID_URL]);
    });

    it('gives each hourly period its sky cover percent before humidity and dewpoint', async () => {
      vi.setSystemTime(new Date('2026-12-13T19:35:00Z'));
      routeSeattleSky();

      const { data, text } = await callPlaced({ hourly: true, include_sky_cover: true });

      expect(data.periods.map((p) => p.skyCoverPct)).toEqual([90, 88, 89]);
      expect(text).toContain(
        '**Wind:** 6 mph S | **Precip:** 56% | **Sky Cover:** 90% | **Humidity:** 94% | **Dewpoint:** 45°F (7.2°C)',
      );
      expect(allUrls()).toEqual([POINTS_URL, HOURLY_URL, SEATTLE_GRID_URL]);
    });

    it('preserves 0% sky cover and omits **Sky Cover:** when no non-null interval overlaps', async () => {
      vi.setSystemTime(new Date('2026-12-13T19:00:00Z'));
      routeSeattleSky({
        properties: {
          skyCover: {
            uom: 'wmoUnit:percent',
            values: [
              // 0% across Monday (14Z–02Z)
              { validTime: '2026-12-14T14:00:00+00:00/PT12H', value: 0 },
              // Null over Tuesday (14Z–02Z)
              { validTime: '2026-12-15T14:00:00+00:00/PT12H', value: null },
            ],
          },
        },
      });

      const { data, text } = await callPlaced({ include_sky_cover: true });

      expect(data.periods.map((p) => [p.name, p.skyCoverPct])).toEqual([
        ['Monday', 0],
        ['Tuesday', null],
      ]);
      expect(text).toContain('**Precip:** 100% | **Sky Cover:** 0%');
      expect(text.match(/\*\*Sky Cover:\*\*/g)).toHaveLength(1);
      expect(data.notice).toBeUndefined();
    });

    it('omits skyCoverPct and makes no grid request when include_sky_cover is omitted', async () => {
      vi.setSystemTime(new Date('2026-12-13T19:00:00Z'));
      routeSeattleSky();

      const { data, text } = await callPlaced({});

      expect(data.periods.map((p) => p.name)).toEqual(['Monday', 'Tuesday']);
      for (const period of data.periods) expect(period).not.toHaveProperty('skyCoverPct');
      expect(text).not.toContain('**Sky Cover:**');
      expect(allUrls()).toEqual([POINTS_URL, DAILY_URL]);
    });

    it('keeps include_sky_cover per call on cursor pages and attaches by period time', async () => {
      const firstStartMs = Date.parse(seattleHourlyResponse.properties.periods[0]!.startTime);
      const gridStartMs = firstStartMs - 6 * 3_600_000;
      http.route(
        {
          match: POINTS_URL,
          respond: () =>
            geoJson({
              properties: { ...pointsResponse.properties, forecastGridData: SEATTLE_GRID_URL },
            }),
        },
        { match: HOURLY_URL, respond: () => geoJson(seattleHourlyResponse) },
        {
          match: SEATTLE_GRID_URL,
          respond: () =>
            geoJson({
              properties: {
                skyCover: {
                  uom: 'wmoUnit:percent',
                  values: Array.from({ length: 170 }, (_, hour) => ({
                    validTime: `${new Date(gridStartMs + hour * 3_600_000).toISOString().replace('.000Z', '+00:00')}/PT1H`,
                    value: hour % 101,
                  })),
                },
              },
            }),
        },
      );

      const first = await callPlaced({ hourly: true, include_sky_cover: true });
      const second = await callPlaced({ cursor: first.data.nextCursor, include_sky_cover: true });
      const withoutFlag = await callPlaced({ cursor: first.data.nextCursor });

      expect(first.data.periods.map((p) => p.skyCoverPct)).toEqual(
        Array.from({ length: 48 }, (_, k) => (k + 6) % 101),
      );
      expect(second.data.periods.map((p) => p.skyCoverPct)).toEqual(
        Array.from({ length: 48 }, (_, k) => (48 + k + 6) % 101),
      );
      expect(withoutFlag.data.periods).toHaveLength(48);
      for (const period of withoutFlag.data.periods)
        expect(period).not.toHaveProperty('skyCoverPct');
      expect(allUrls()).toEqual([
        POINTS_URL,
        HOURLY_URL,
        SEATTLE_GRID_URL,
        HOURLY_URL,
        SEATTLE_GRID_URL,
        HOURLY_URL,
      ]);
    });

    it('surfaces sky cover unavailability on both surfaces alongside paging, amounts, and gusts', async () => {
      http.route(
        {
          match: POINTS_URL,
          respond: () =>
            geoJson({
              properties: { ...pointsResponse.properties, forecastGridData: SEATTLE_GRID_URL },
            }),
        },
        { match: HOURLY_URL, respond: () => geoJson(seattleHourlyResponse) },
        { match: SEATTLE_GRID_URL, respond: () => geoJson({ properties: {} }) },
      );

      const run = await runToolContract(tool, {
        latitude: 47.6062,
        longitude: -122.3321,
        hourly: true,
        include_amounts: true,
        include_gusts: true,
        include_sky_cover: true,
      });
      const data = run.structuredContent as unknown as PlacedForecast;

      expect(data.notice).toContain('first 48 of 156 forecast periods');
      expect(data.notice).toContain('quantitativePrecipitation, snowfallAmount, iceAccumulation');
      expect(data.notice).toContain('no windGust layer');
      expect(data.notice).toContain('no skyCover layer');
      expect(data.periods).toHaveLength(48);
      for (const period of data.periods) {
        expect(period).not.toHaveProperty('windGustKmh');
        expect(period).not.toHaveProperty('skyCoverPct');
      }
      const text = contentText(run);
      expect(text).toContain('first 48 of 156 forecast periods');
      expect(text).toContain('no skyCover layer');
    });
  });
});
