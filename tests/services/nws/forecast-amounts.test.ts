/**
 * @fileoverview Native amount parsing, retry deadlines, and forecast contract integration.
 * @module tests/services/nws/forecast-amounts
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forecastResponse, pointsResponse } from '../../fixtures/nws-responses.js';
import { fakeTimeoutSignals } from '../../helpers/fake-timeout-signals.js';

const gridUrl = 'https://api.weather.gov/gridpoints/SEW/125,68';
const intervals = [
  { validTime: '2026-04-03T00:00:00Z/2026-04-04T00:00:00Z', value: 1.25 },
  { validTime: '2026-04-03T00:00:00Z/P1D', value: 0 },
  { validTime: 'P1M/NOW', value: null },
];
const grid = {
  properties: {
    updateTime: '2026-04-03T11:00:00Z',
    quantitativePrecipitation: { uom: 'wmoUnit:mm', values: intervals },
    snowfallAmount: { values: [] },
    iceAccumulation: { uom: 'native:ice', values: [{ validTime: 'NOW/PT3H', value: null }] },
  },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('forecast amounts through the real service and tool', () => {
  let service: typeof import('@/services/nws/nws-service.js');
  let tool: typeof import('@/mcp-server/tools/definitions/get-forecast.tool.js')['getForecastTool'];
  let gridFetch: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  let fetchFake: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

  beforeEach(async () => {
    vi.resetModules();
    service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    tool = (await import('@/mcp-server/tools/definitions/get-forecast.tool.js')).getForecastTool;
    gridFetch = vi.fn(async () => json(grid));
    fetchFake = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/points/'))
        return json({ properties: { ...pointsResponse.properties, forecastGridData: gridUrl } });
      if (url === gridUrl) return gridFetch(url, init);
      if (
        url === pointsResponse.properties.forecast ||
        url === pointsResponse.properties.forecastHourly
      )
        return json(forecastResponse);
      throw new Error(`Unexpected route: ${url}`);
    });
    vi.stubGlobal('fetch', fetchFake);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('leaves ordinary forecast periods and request count unchanged without opt-in', async () => {
    const result = await service
      .getNwsService()
      .getForecast(47.6, -122.3, false, createMockContext());
    expect(result.forecast.periods.map((p) => [p.name, p.temperature])).toEqual([
      ['Today', 62],
      ['Tonight', 45],
    ]);
    expect(result).not.toHaveProperty('precipitationAmounts');
    expect(result).not.toHaveProperty('amountsUpdateTime');
    expect(fetchFake).toHaveBeenCalledTimes(2);
    expect(gridFetch).not.toHaveBeenCalled();
  });

  it('preserves every interval, layer, unit and null on both contract surfaces', async () => {
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      amountsUpdateTime: '2026-04-03T11:00:00Z',
      precipitationAmounts: [
        { layer: 'quantitativePrecipitation', uom: 'wmoUnit:mm', values: intervals },
        { layer: 'snowfallAmount', uom: null, values: [] },
        {
          layer: 'iceAccumulation',
          uom: 'native:ice',
          values: [{ validTime: 'NOW/PT3H', value: null }],
        },
      ],
    });
    const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
    for (const interval of intervals)
      expect(text).toContain(`${interval.validTime}: ${interval.value}`);
    expect(text).toContain('2026-04-03T11:00:00Z');
    expect(text).toContain('Intervals: []');
    expect(text).toContain('native:ice');
    expect(fetchFake).toHaveBeenCalledTimes(3);
  });

  it('distinguishes missing layers and metadata from present empty layers', async () => {
    gridFetch.mockImplementation(async () =>
      json({ properties: { snowfallAmount: { values: [] } } }),
    );
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    expect(result.structuredContent).toMatchObject({
      amountsUpdateTime: null,
      precipitationAmounts: [{ layer: 'snowfallAmount', uom: null, values: [] }],
      notice: expect.stringContaining('quantitativePrecipitation, iceAccumulation'),
    });
    expect(result.content.map((b) => ('text' in b ? b.text : '')).join('\n')).toContain(
      'quantitativePrecipitation, iceAccumulation',
    );
  });

  it('retains an empty amount collection and names every missing layer', async () => {
    gridFetch.mockResolvedValueOnce(json({ properties: {} }));
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    expect(result.structuredContent).toMatchObject({
      amountsUpdateTime: null,
      precipitationAmounts: [],
      notice: expect.stringContaining('quantitativePrecipitation, snowfallAmount, iceAccumulation'),
    });
    expect(result.content.map((b) => ('text' in b ? b.text : '')).join('\n')).toContain(
      'Layers: []',
    );
  });

  it('does not invent a grid URL when points omit forecastGridData', async () => {
    fetchFake.mockImplementation(async (url) =>
      url.includes('/points/') ? json(pointsResponse) : json(forecastResponse),
    );
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('no forecastGridData URL'),
    });
    expect(result.structuredContent).not.toHaveProperty('precipitationAmounts');
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it('bounds a stalled grid body read with the same optional deadline', async () => {
    vi.useFakeTimers();
    fakeTimeoutSignals();
    gridFetch.mockImplementation(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init!.signal!.addEventListener(
                'abort',
                () => controller.error(init!.signal!.reason),
                { once: true },
              );
            },
          }),
        ),
    );
    let settled = false;
    const pending = service
      .getNwsService()
      .getForecast(47.6, -122.3, false, createMockContext(), { amounts: true })
      .then((result) => {
        settled = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(7999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).amountsNotice).toContain('amounts unavailable');
    expect(gridFetch).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'keeps opt-in per call on a cursor past the end (hourly: %s)',
    async (hourly) => {
      const args = {
        latitude: 47.6,
        longitude: -122.3,
        cursor: encodeCursor({ offset: 48, limit: 48, hourly }),
      };
      const first = await runToolContract(tool, { ...args, include_amounts: true });
      expect(first.structuredContent).toMatchObject({
        shown: 0,
        mode: hourly ? 'hourly' : '7-day',
        precipitationAmounts: expect.any(Array),
        notice: expect.stringContaining('past the end'),
      });
      expect(first.content.map((b) => ('text' in b ? b.text : '')).join('\n')).toContain('P1M/NOW');
      const second = await runToolContract(tool, args);
      expect(second.structuredContent).not.toHaveProperty('precipitationAmounts');
      expect(gridFetch).toHaveBeenCalledTimes(1);
      expect(fetchFake.mock.calls.filter(([url]) => String(url).includes('/points/'))).toHaveLength(
        1,
      );
    },
  );

  it('composes missing amounts, stale data, and paging notices while keeping cursor-owned mode', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-05T12:00:00Z'));
    gridFetch.mockImplementation(async () => json({ properties: {} }));
    const longForecast = {
      properties: {
        ...forecastResponse.properties,
        periods: Array.from({ length: 100 }, (_, index) => ({
          ...forecastResponse.properties.periods[0]!,
          name: `Period ${index}`,
          number: index + 1,
        })),
      },
    };
    fetchFake.mockImplementation(async (url, init) => {
      if (url.includes('/points/'))
        return json({ properties: { ...pointsResponse.properties, forecastGridData: gridUrl } });
      if (url === gridUrl) return gridFetch(url, init);
      return json(longForecast);
    });
    const first = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      hourly: true,
      include_amounts: true,
    });
    const firstData = first.structuredContent as { nextCursor: string; notice: string };
    expect(firstData.notice).toContain('48h ago');
    expect(firstData.notice).toContain('first 48 of 100');
    expect(firstData.notice).toContain(
      'quantitativePrecipitation, snowfallAmount, iceAccumulation',
    );
    const second = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      cursor: firstData.nextCursor,
      hourly: false,
    });
    expect(second.structuredContent).toMatchObject({
      mode: 'hourly',
      shown: 48,
      periods: expect.arrayContaining([expect.objectContaining({ name: 'Period 48' })]),
    });
    expect(second.structuredContent).not.toHaveProperty('precipitationAmounts');
    const last = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      cursor: (second.structuredContent as { nextCursor: string }).nextCursor,
      include_amounts: true,
    });
    expect(last.structuredContent).toMatchObject({
      shown: 4,
      periods: expect.arrayContaining([expect.objectContaining({ name: 'Period 99' })]),
      precipitationAmounts: [],
    });
    expect(last.structuredContent).not.toHaveProperty('nextCursor');
    expect(gridFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid amount input before any request', async () => {
    const args: { latitude: number; longitude: number } & Record<string, unknown> = {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: {},
    };
    const result = await runToolContract(tool, args);
    expect(result.isError).toBe(true);
    expect(fetchFake).not.toHaveBeenCalled();
  });

  // The grid URL comes from /points, never from caller input, so a refused read (400,
  // 403, 422) is an upstream fault that degrades like an outage. A 504 arrives as a
  // Timeout-coded error after its retries, not as the optional deadline's cancellation.
  it.each([400, 403, 404, 422, 503, 504, 'invalid-json', 'invalid-shape'] as const)(
    'retains forecast when the amount read fails: %s',
    async (failure) => {
      vi.useFakeTimers();
      gridFetch.mockImplementation(async () =>
        failure === 'invalid-json'
          ? new Response('broken')
          : failure === 'invalid-shape'
            ? json({ properties: { quantitativePrecipitation: { values: [{ value: 1 }] } } })
            : json({}, failure),
      );
      const pending = runToolContract(tool, {
        latitude: 47.6,
        longitude: -122.3,
        include_amounts: true,
      });
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        periods: expect.arrayContaining([expect.objectContaining({ temperature: 62 })]),
        notice: expect.stringContaining('amounts unavailable'),
      });
      expect(result.structuredContent).not.toHaveProperty('precipitationAmounts');
      expect(result.structuredContent).not.toHaveProperty('amountsUpdateTime');
      expect(gridFetch).toHaveBeenCalledTimes(failure === 503 || failure === 504 ? 3 : 1);
    },
  );

  it('retries a transient amount failure and parses the succeeding response', async () => {
    vi.useFakeTimers();
    gridFetch.mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json(grid));
    const pending = runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
    });
    await vi.runAllTimersAsync();
    expect((await pending).structuredContent).toMatchObject({
      amountsUpdateTime: '2026-04-03T11:00:00Z',
    });
    expect(gridFetch).toHaveBeenCalledTimes(2);
  });

  it.each(['caller', 'programmer'])(
    'propagates %s failures instead of degrading',
    async (failure) => {
      const controller = new AbortController();
      gridFetch.mockImplementation(async () => {
        if (failure === 'caller') {
          controller.abort();
          throw controller.signal.reason;
        }
        throw new Error('programmer failure');
      });
      const pending = service
        .getNwsService()
        .getForecast(47.6, -122.3, false, createMockContext({ signal: controller.signal }), {
          amounts: true,
        });
      if (failure === 'programmer') await expect(pending).rejects.toThrow('programmer failure');
      else await expect(pending).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      expect(gridFetch).toHaveBeenCalledTimes(1);
    },
  );

  it('bounds a hung optional feed including retry backoff to eight seconds', async () => {
    vi.useFakeTimers();
    fakeTimeoutSignals();
    gridFetch.mockResolvedValueOnce(json({}, 503)).mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), {
            once: true,
          });
        }),
    );
    let settled = false;
    const pending = service
      .getNwsService()
      .getForecast(47.6, -122.3, false, createMockContext(), { amounts: true })
      .then((result) => {
        settled = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(7999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.forecast.periods).toHaveLength(2);
    expect(result.amountsNotice).toContain('amounts unavailable');
    expect(gridFetch).toHaveBeenCalledTimes(2);
  });

  it.each(
    (['optional', 'mandatory', 'caller'] as const).flatMap((termination) =>
      (['amounts', 'gusts', 'skyCover'] as const).map((layer) => [termination, layer] as const),
    ),
  )(
    'bounds the complete opted-in operation and distinguishes %s termination (%s)',
    async (termination, layer) => {
      vi.useFakeTimers();
      fakeTimeoutSignals();
      const caller = new AbortController();
      let pointAttempts = 0;
      let forecastAttempts = 0;
      fetchFake.mockImplementation(async (url, init) => {
        const signal = init!.signal!;
        if (url.includes('/points/')) {
          if (++pointAttempts <= 2)
            return new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            );
          await new Promise((resolve) => setTimeout(resolve, 9000));
          return json({ properties: { ...pointsResponse.properties, forecastGridData: gridUrl } });
        }
        if (url === pointsResponse.properties.forecast) {
          if (++forecastAttempts === 1)
            return new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            );
          if (termination === 'mandatory')
            return new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
            );
          await new Promise((resolve) => setTimeout(resolve, 6000));
          return json(forecastResponse);
        }
        if (url === gridUrl)
          return new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
          );
        throw new Error('unexpected route');
      });
      let settled = false;
      const pending = service
        .getNwsService()
        .getForecast(47.6, -122.3, false, createMockContext({ signal: caller.signal }), {
          [layer]: true,
        })
        .then(
          (value) => {
            settled = true;
            return { value };
          },
          (error: unknown) => {
            settled = true;
            return { error };
          },
        );
      await vi.advanceTimersByTimeAsync(54000);
      expect(settled).toBe(false);
      if (termination === 'caller') caller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      const result = await pending;
      expect(settled).toBe(true);
      if (termination === 'optional') {
        expect(result).toMatchObject({
          value: {
            forecast: { periods: expect.any(Array) },
            ...(layer === 'amounts'
              ? { amountsNotice: expect.stringContaining('amounts unavailable') }
              : layer === 'gusts'
                ? { gustsNotice: expect.stringContaining('Wind gusts unavailable from NWS') }
                : { skyCoverNotice: expect.stringContaining('Sky cover unavailable from NWS') }),
          },
        });
      } else
        expect(result).toMatchObject({
          error: {
            code:
              termination === 'caller'
                ? JsonRpcErrorCode.RequestCancelled
                : JsonRpcErrorCode.Timeout,
            ...(termination === 'mandatory'
              ? { data: { timeoutMs: 55_000, url: pointsResponse.properties.forecast } }
              : {}),
          },
        });
    },
  );
});

describe('forecast wind gusts through the real service and tool', () => {
  let service: typeof import('@/services/nws/nws-service.js');
  let tool: typeof import('@/mcp-server/tools/definitions/get-forecast.tool.js')['getForecastTool'];
  let gridFetch: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  let fetchFake: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

  /**
   * Gusts over `forecastResponse`'s Today (13:00Z–01:00Z) and Tonight (01:00Z–13:00Z):
   * 12:00Z/PT2H straddles Today's start, 00:00Z/PT6H straddles the shared boundary.
   */
  const windGust = {
    uom: 'wmoUnit:km_h-1',
    values: [
      { validTime: '2026-04-03T12:00:00+00:00/PT2H', value: 30.1 },
      { validTime: '2026-04-03T14:00:00+00:00/PT10H', value: 25 },
      { validTime: '2026-04-04T00:00:00+00:00/PT6H', value: 18.5 },
      { validTime: '2026-04-04T06:00:00+00:00/P1DT6H', value: null },
    ],
  };
  const gustGrid = { properties: { ...grid.properties, windGust } };

  /** Run the tool with both grid flags and return both surfaces. */
  async function runBoth() {
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
      include_gusts: true,
    });
    expect(result.isError).toBeFalsy();
    return {
      data: result.structuredContent as {
        notice?: string;
        periods: Record<string, unknown>[];
        precipitationAmounts?: unknown[];
      },
      text: result.content.map((b) => ('text' in b ? b.text : '')).join('\n'),
    };
  }

  beforeEach(async () => {
    vi.resetModules();
    service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    tool = (await import('@/mcp-server/tools/definitions/get-forecast.tool.js')).getForecastTool;
    gridFetch = vi.fn(async () => json(gustGrid));
    fetchFake = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/points/'))
        return json({ properties: { ...pointsResponse.properties, forecastGridData: gridUrl } });
      if (url === gridUrl) return gridFetch(url, init);
      if (
        url === pointsResponse.properties.forecast ||
        url === pointsResponse.properties.forecastHourly
      )
        return json(forecastResponse);
      throw new Error(`Unexpected route: ${url}`);
    });
    vi.stubGlobal('fetch', fetchFake);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('reads amounts and gusts from one grid response', async () => {
    const { data } = await runBoth();
    expect(data.periods.map((p) => p.windGustKmh)).toEqual([30, 19]);
    expect(data.precipitationAmounts).toHaveLength(3);
    // The fixture's grid is months old, so only the stale-data sentence may appear.
    expect(data.notice ?? '').not.toMatch(/amounts|gusts/i);
    expect(gridFetch).toHaveBeenCalledTimes(1);
    expect(fetchFake).toHaveBeenCalledTimes(3);
  });

  it('names a missing forecastGridData URL for gusts alone, with no grid request', async () => {
    fetchFake.mockImplementation(async (url) =>
      url.includes('/points/') ? json(pointsResponse) : json(forecastResponse),
    );
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_gusts: true,
    });
    const data = result.structuredContent as {
      notice?: string;
      periods: { temperature: number }[];
    };
    expect(data.notice).toMatch(/ Wind gusts unavailable: NWS supplied no forecastGridData URL\.$/);
    expect(data.periods.map((p) => p.temperature)).toEqual([62, 45]);
    for (const period of data.periods) expect(period).not.toHaveProperty('windGustKmh');
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  const layerProblems: [string, unknown, string][] = [
    ['a missing windGust layer', grid, 'the NWS forecast grid has no windGust layer'],
    [
      'a layer in m/s',
      { ...windGust, uom: 'wmoUnit:m_s-1' },
      'the NWS windGust layer is not in km/h',
    ],
    ['a layer with no unit', { values: windGust.values }, 'the NWS windGust layer is not in km/h'],
    // The interval grammar is tabled in grid-layers.test.ts; one refusal proves the wiring.
    [
      'an interval in minutes',
      {
        ...windGust,
        values: [...windGust.values, { validTime: '2026-04-03T12:00:00+00:00/PT30M', value: 20 }],
      },
      'the NWS windGust layer holds an interval',
    ],
    [
      'values that are not a list',
      { uom: 'wmoUnit:km_h-1', values: {} },
      'the NWS windGust layer is unreadable',
    ],
    [
      'a string value',
      {
        uom: 'wmoUnit:km_h-1',
        values: [{ validTime: windGust.values[0]!.validTime, value: '30' }],
      },
      'the NWS windGust layer is unreadable',
    ],
  ];

  it.each(layerProblems)(
    'keeps periods and amounts and leaves windGustKmh off every period for %s',
    async (_label, layer, reason) => {
      gridFetch.mockImplementation(async () =>
        json({
          properties: {
            ...grid.properties,
            ...(layer === grid ? {} : { windGust: layer }),
          },
        }),
      );
      const { data, text } = await runBoth();
      expect(data.periods.map((p) => p.temperature)).toEqual([62, 45]);
      for (const period of data.periods) expect(period).not.toHaveProperty('windGustKmh');
      expect(data.precipitationAmounts).toHaveLength(3);
      expect(data.notice).toContain(`Wind gusts unavailable: ${reason}`);
      expect(data.notice).not.toContain('amounts');
      expect(text).toContain(reason);
      expect(text).not.toMatch(/gusts \d/);
      expect(gridFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([400, 403, 404, 422, 503, 504, 'invalid-json'] as const)(
    'keeps the forecast and names both gaps when the grid fetch fails: %s',
    async (failure) => {
      vi.useFakeTimers();
      gridFetch.mockImplementation(async () =>
        failure === 'invalid-json' ? new Response('broken') : json({}, failure),
      );
      const pending = runBoth();
      await vi.runAllTimersAsync();
      const { data } = await pending;
      expect(data.periods.map((p) => p.temperature)).toEqual([62, 45]);
      for (const period of data.periods) expect(period).not.toHaveProperty('windGustKmh');
      expect(data).not.toHaveProperty('precipitationAmounts');
      // One notice, the amounts sentence then the gust sentence, after the stale-data one.
      const tail =
        ' Precipitation amounts unavailable from NWS; the main forecast is still available. Retry include_amounts on a later call. Wind gusts unavailable from NWS; the main forecast is still available. Retry include_gusts on a later call.';
      expect(data.notice?.slice(-tail.length)).toBe(tail);
      expect(gridFetch).toHaveBeenCalledTimes(failure === 503 || failure === 504 ? 3 : 1);
    },
  );

  it('answers within the eight-second grid budget when the grid body stalls', async () => {
    vi.useFakeTimers();
    fakeTimeoutSignals();
    gridFetch.mockImplementation(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init!.signal!.addEventListener(
                'abort',
                () => controller.error(init!.signal!.reason),
                { once: true },
              );
            },
          }),
        ),
    );
    let settled = false;
    const pending = service
      .getNwsService()
      .getForecast(47.6, -122.3, false, createMockContext(), { gusts: true })
      .then((result) => {
        settled = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(7999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.forecast.periods.map((p) => p.temperature)).toEqual([62, 45]);
    for (const period of result.forecast.periods) expect(period).not.toHaveProperty('windGustKmh');
    expect(result.gustsNotice).toContain('Wind gusts unavailable from NWS');
    expect(gridFetch).toHaveBeenCalledTimes(1);
  });

  // A 504 is retried, then reaches the grid read as a Timeout-coded error.
  it.each([
    [400, 1],
    [403, 1],
    [422, 1],
    [504, 3],
  ] as const)(
    'keeps the forecast when the gust-only grid read answers %s',
    async (status, attempts) => {
      vi.useFakeTimers();
      gridFetch.mockImplementation(async () => json({ detail: 'Invalid grid request' }, status));
      const pending = service
        .getNwsService()
        .getForecast(47.6, -122.3, false, createMockContext(), { gusts: true });
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(result.forecast.periods.map((p) => p.temperature)).toEqual([62, 45]);
      for (const period of result.forecast.periods)
        expect(period).not.toHaveProperty('windGustKmh');
      expect(result.gustsNotice).toBe(
        'Wind gusts unavailable from NWS; the main forecast is still available. Retry include_gusts on a later call.',
      );
      expect(gridFetch).toHaveBeenCalledTimes(attempts);
    },
  );

  it('propagates a caller cancellation of the gust-only grid read instead of degrading', async () => {
    const controller = new AbortController();
    gridFetch.mockImplementation(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    await expect(
      service
        .getNwsService()
        .getForecast(47.6, -122.3, false, createMockContext({ signal: controller.signal }), {
          gusts: true,
        }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(gridFetch).toHaveBeenCalledTimes(1);
  });
});

describe('forecast sky cover through the real service and tool', () => {
  let service: typeof import('@/services/nws/nws-service.js');
  let tool: typeof import('@/mcp-server/tools/definitions/get-forecast.tool.js')['getForecastTool'];
  let gridFetch: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  let fetchFake: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

  /**
   * Gusts and skyCover over `forecastResponse`'s Today (13:00Z–01:00Z) and Tonight (01:00Z–13:00Z):
   * - Today: 12Z/PT2H (1h in-period @ 20%), 14Z/PT10H (10h @ 50%), 00Z/PT6H (1h @ 80%)
   *   → (1*20 + 10*50 + 1*80) / 12 = 600 / 12 = 50%
   * - Tonight: 00Z/PT6H (5h in-period @ 80%), 06Z/P1DT6H (7h @ null)
   *   → weighted by covered non-null overlap only = 80%
   */
  const windGust = {
    uom: 'wmoUnit:km_h-1',
    values: [
      { validTime: '2026-04-03T12:00:00+00:00/PT2H', value: 30.1 },
      { validTime: '2026-04-03T14:00:00+00:00/PT10H', value: 25 },
      { validTime: '2026-04-04T00:00:00+00:00/PT6H', value: 18.5 },
      { validTime: '2026-04-04T06:00:00+00:00/P1DT6H', value: null },
    ],
  };
  const skyCover = {
    uom: 'wmoUnit:percent',
    values: [
      { validTime: '2026-04-03T12:00:00+00:00/PT2H', value: 20 },
      { validTime: '2026-04-03T14:00:00+00:00/PT10H', value: 50 },
      { validTime: '2026-04-04T00:00:00+00:00/PT6H', value: 80 },
      { validTime: '2026-04-04T06:00:00+00:00/P1DT6H', value: null },
    ],
  };
  const allLayersGrid = { properties: { ...grid.properties, windGust, skyCover } };

  async function runAllThree() {
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_amounts: true,
      include_gusts: true,
      include_sky_cover: true,
    });
    expect(result.isError).toBeFalsy();
    return {
      data: result.structuredContent as {
        notice?: string;
        periods: Record<string, unknown>[];
        precipitationAmounts?: unknown[];
      },
      text: result.content.map((b) => ('text' in b ? b.text : '')).join('\n'),
    };
  }

  beforeEach(async () => {
    vi.resetModules();
    service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    tool = (await import('@/mcp-server/tools/definitions/get-forecast.tool.js')).getForecastTool;
    gridFetch = vi.fn(async () => json(allLayersGrid));
    fetchFake = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/points/'))
        return json({ properties: { ...pointsResponse.properties, forecastGridData: gridUrl } });
      if (url === gridUrl) return gridFetch(url, init);
      if (
        url === pointsResponse.properties.forecast ||
        url === pointsResponse.properties.forecastHourly
      )
        return json(forecastResponse);
      throw new Error(`Unexpected route: ${url}`);
    });
    vi.stubGlobal('fetch', fetchFake);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('serves amounts, gusts, and sky cover from one grid response on both surfaces', async () => {
    const { data, text } = await runAllThree();
    expect(data.periods.map((p) => p.windGustKmh)).toEqual([30, 19]);
    expect(data.periods.map((p) => p.skyCoverPct)).toEqual([50, 80]);
    expect(data.precipitationAmounts).toHaveLength(3);
    expect(data.notice ?? '').not.toMatch(/amounts|gusts|sky cover/i);
    expect(text).toContain('**Precip:** 10% | **Sky Cover:** 50% | **Humidity:** 55%');
    expect(text).toContain('**Precip:** 5% | **Sky Cover:** 80% | **Humidity:** 70%');
    expect(gridFetch).toHaveBeenCalledTimes(1);
    expect(fetchFake).toHaveBeenCalledTimes(3);
  });

  it('populates both windGustKmh and skyCoverPct from one grid request without amounts', async () => {
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_gusts: true,
      include_sky_cover: true,
    });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent as {
      periods: Record<string, unknown>[];
      precipitationAmounts?: unknown[];
    };
    expect(data.periods.map((p) => p.windGustKmh)).toEqual([30, 19]);
    expect(data.periods.map((p) => p.skyCoverPct)).toEqual([50, 80]);
    expect(data).not.toHaveProperty('precipitationAmounts');
    expect(gridFetch).toHaveBeenCalledTimes(1);
    expect(fetchFake).toHaveBeenCalledTimes(3);
  });

  it('names a missing forecastGridData URL for sky cover alone, with no grid request', async () => {
    fetchFake.mockImplementation(async (url) =>
      url.includes('/points/') ? json(pointsResponse) : json(forecastResponse),
    );
    const result = await runToolContract(tool, {
      latitude: 47.6,
      longitude: -122.3,
      include_sky_cover: true,
    });
    const data = result.structuredContent as {
      notice?: string;
      periods: { temperature: number }[];
    };
    expect(data.notice).toMatch(/ Sky cover unavailable: NWS supplied no forecastGridData URL\.$/);
    expect(data.periods.map((p) => p.temperature)).toEqual([62, 45]);
    for (const period of data.periods) expect(period).not.toHaveProperty('skyCoverPct');
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  it('emits all three missing-URL notices together when all grid flags are requested', async () => {
    fetchFake.mockImplementation(async (url) =>
      url.includes('/points/') ? json(pointsResponse) : json(forecastResponse),
    );
    const { data } = await runAllThree();
    const tail =
      ' Precipitation amounts unavailable: NWS supplied no forecastGridData URL. Wind gusts unavailable: NWS supplied no forecastGridData URL. Sky cover unavailable: NWS supplied no forecastGridData URL.';
    expect(data.notice?.slice(-tail.length)).toBe(tail);
    expect(data).not.toHaveProperty('precipitationAmounts');
    for (const period of data.periods) {
      expect(period).not.toHaveProperty('windGustKmh');
      expect(period).not.toHaveProperty('skyCoverPct');
    }
    expect(fetchFake).toHaveBeenCalledTimes(2);
  });

  const skyLayerProblems: [string, unknown, string][] = [
    ['a missing skyCover layer', grid, 'the NWS forecast grid has no skyCover layer'],
    [
      'a layer in km/h',
      { ...skyCover, uom: 'wmoUnit:km_h-1' },
      'the NWS skyCover layer is not in percent',
    ],
    [
      'a layer with no unit',
      { values: skyCover.values },
      'the NWS skyCover layer is not in percent',
    ],
    [
      'an interval in minutes',
      {
        ...skyCover,
        values: [...skyCover.values, { validTime: '2026-04-03T12:00:00+00:00/PT30M', value: 40 }],
      },
      'the NWS skyCover layer holds an interval',
    ],
    [
      'values that are not a list',
      { uom: 'wmoUnit:percent', values: {} },
      'the NWS skyCover layer is unreadable',
    ],
    [
      'a string value',
      {
        uom: 'wmoUnit:percent',
        values: [{ validTime: skyCover.values[0]!.validTime, value: '50' }],
      },
      'the NWS skyCover layer is unreadable',
    ],
  ];

  it.each(skyLayerProblems)(
    'keeps periods, amounts, and gusts and leaves skyCoverPct off every period for %s',
    async (_label, layer, reason) => {
      gridFetch.mockImplementation(async () =>
        json({
          properties: {
            ...grid.properties,
            windGust,
            ...(layer === grid ? {} : { skyCover: layer }),
          },
        }),
      );
      const { data, text } = await runAllThree();
      expect(data.periods.map((p) => p.temperature)).toEqual([62, 45]);
      expect(data.periods.map((p) => p.windGustKmh)).toEqual([30, 19]);
      for (const period of data.periods) expect(period).not.toHaveProperty('skyCoverPct');
      expect(data.precipitationAmounts).toHaveLength(3);
      expect(data.notice).toContain(`Sky cover unavailable: ${reason}`);
      expect(data.notice).not.toMatch(/amounts|gusts/i);
      expect(text).toContain(reason);
      expect(text).not.toContain('**Sky Cover:**');
      expect(gridFetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([400, 403, 404, 422, 503, 504, 'invalid-json'] as const)(
    'keeps the forecast and names all three gaps when the grid fetch fails: %s',
    async (failure) => {
      vi.useFakeTimers();
      gridFetch.mockImplementation(async () =>
        failure === 'invalid-json' ? new Response('broken') : json({}, failure),
      );
      const pending = runAllThree();
      await vi.runAllTimersAsync();
      const { data } = await pending;
      expect(data.periods.map((p) => p.temperature)).toEqual([62, 45]);
      for (const period of data.periods) {
        expect(period).not.toHaveProperty('windGustKmh');
        expect(period).not.toHaveProperty('skyCoverPct');
      }
      expect(data).not.toHaveProperty('precipitationAmounts');
      const tail =
        ' Precipitation amounts unavailable from NWS; the main forecast is still available. Retry include_amounts on a later call. Wind gusts unavailable from NWS; the main forecast is still available. Retry include_gusts on a later call. Sky cover unavailable from NWS; the main forecast is still available. Retry include_sky_cover on a later call.';
      expect(data.notice?.slice(-tail.length)).toBe(tail);
      expect(gridFetch).toHaveBeenCalledTimes(failure === 503 || failure === 504 ? 3 : 1);
    },
  );

  it('answers within the eight-second grid budget when the sky-cover-only grid body stalls', async () => {
    vi.useFakeTimers();
    fakeTimeoutSignals();
    gridFetch.mockImplementation(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init!.signal!.addEventListener(
                'abort',
                () => controller.error(init!.signal!.reason),
                { once: true },
              );
            },
          }),
        ),
    );
    let settled = false;
    const pending = service
      .getNwsService()
      .getForecast(47.6, -122.3, false, createMockContext(), { skyCover: true })
      .then((result) => {
        settled = true;
        return result;
      });
    await vi.advanceTimersByTimeAsync(7999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.forecast.periods.map((p) => p.temperature)).toEqual([62, 45]);
    for (const period of result.forecast.periods) expect(period).not.toHaveProperty('skyCoverPct');
    expect(result.skyCoverNotice).toBe(
      'Sky cover unavailable from NWS; the main forecast is still available. Retry include_sky_cover on a later call.',
    );
    expect(gridFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid include_sky_cover input before any request', async () => {
    const args: { latitude: number; longitude: number } & Record<string, unknown> = {
      latitude: 47.6,
      longitude: -122.3,
      include_sky_cover: {},
    };
    const result = await runToolContract(tool, args);
    expect(result.isError).toBe(true);
    expect(fetchFake).not.toHaveBeenCalled();
  });

  it.each(['caller', 'programmer'])(
    'propagates %s failures on a sky-cover-only grid read instead of degrading',
    async (failure) => {
      const controller = new AbortController();
      gridFetch.mockImplementation(async () => {
        if (failure === 'caller') {
          controller.abort();
          throw controller.signal.reason;
        }
        throw new Error('programmer failure');
      });
      const pending = service
        .getNwsService()
        .getForecast(47.6, -122.3, false, createMockContext({ signal: controller.signal }), {
          skyCover: true,
        });
      if (failure === 'programmer') await expect(pending).rejects.toThrow('programmer failure');
      else await expect(pending).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      expect(gridFetch).toHaveBeenCalledTimes(1);
    },
  );
});
