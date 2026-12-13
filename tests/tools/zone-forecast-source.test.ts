/**
 * @fileoverview nws_get_zone_forecast's source-product expiry check (issue #84), through
 * the real tool and NWS service over a strict fetch fake: the zone record and the newest
 * ZFP or CWF read after the forecast, the request lists, the segment verdict, and the
 * one-deadline degrade on stalled, failing, and cancelled reads.
 * @module tests/tools/zone-forecast-source
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  caz121ZoneForecastResponse,
  caz121ZoneRecordList,
  marineForecastNotSupportedProblem,
  notFoundProblem,
  nwsProblem,
  offshoreZoneRecordResponse,
  pzz135ZoneForecastResponse,
  pzz135ZoneRecordList,
  unexpectedProblem,
  zoneRecordList,
  zoneRecordResponse,
} from '../fixtures/nws-responses.js';
import { fakeTimeoutSignals } from '../helpers/fake-timeout-signals.js';

const API = 'https://api.weather.gov';
const forecastUrl = (zone: string) => `${API}/zones/forecast/${zone}/forecast`;
const probeUrl = (zone: string) => `${API}/zones/forecast/${zone}`;
const recordUrl = (zone: string) => `${API}/zones/forecast?id=${zone}&include_geometry=false`;
const latestUrl = (type: string, location: string) =>
  `${API}/products/types/${type}/locations/${location}/latest`;

const product = (name: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/products/${name}.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
const stoZfp = product('sto-zfp');
const stoZfpEarlier = product('sto-zfp-1833');
const sewCwf = product('sew-cwf');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/geo+json' },
  });

type Responder = (init: RequestInit | undefined) => Response | Promise<Response>;

/** A response whose headers never arrive: it rejects only when its request is aborted. */
const headersNever: Responder = (init) =>
  new Promise((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  });

/** A 200 whose body never completes: the stream errors only when its request is aborted. */
const bodyNever: Responder = (init) =>
  new Response(
    new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
          once: true,
        });
      },
    }),
  );

const unchecked = (why: string) =>
  `Could not check whether the product this forecast comes from has expired: ${why}.`;
const CAZ121_EXPIRED =
  "The newest ZFP on file for STO, issued 2026-11-27T21:02Z, expired for CAZ121 at 2026-11-28T00:00Z; this forecast's first periods may already have elapsed.";

describe('nws_get_zone_forecast source product check (issue #84)', () => {
  let service: typeof import('@/services/nws/nws-service.js');
  let tool: typeof import('@/mcp-server/tools/definitions/get-zone-forecast.tool.js')['getZoneForecastTool'];
  let routes: Map<string, Responder>;
  /** Every request URL, routed or not, in order. */
  let calls: string[];

  /** Route each URL to a responder; a plain body answers 200. */
  const route = (entries: Record<string, Responder | unknown>) => {
    for (const [url, value] of Object.entries(entries)) {
      routes.set(url, typeof value === 'function' ? (value as Responder) : () => json(value));
    }
  };
  /** CAZ121's forecast, record, and STO's newest ZFP (21:02Z). */
  const routeCaz121 = (latest: Responder | unknown = stoZfp) =>
    route({
      [forecastUrl('CAZ121')]: caz121ZoneForecastResponse,
      [recordUrl('CAZ121')]: caz121ZoneRecordList,
      [latestUrl('ZFP', 'STO')]: latest,
    });

  const call = (zone: string, signal?: AbortSignal) =>
    runToolContract(tool, { zone_id: zone }, signal ? { context: { signal } } : undefined);
  const textOf = (result: Awaited<ReturnType<typeof call>>) =>
    result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  const noticeOf = (result: Awaited<ReturnType<typeof call>>) => {
    expect(result.isError).toBeFalsy();
    const notice = (result.structuredContent as { notice?: string }).notice;
    if (notice) expect(textOf(result)).toContain(`> ${notice}`);
    return notice;
  };

  beforeEach(async () => {
    vi.resetModules();
    service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    tool = (await import('@/mcp-server/tools/definitions/get-zone-forecast.tool.js'))
      .getZoneForecastTool;
    routes = new Map();
    calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push(url);
        const respond = routes.get(url);
        if (!respond) throw new Error(`Unrouted request: ${url}`);
        return respond(init);
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('verdicts from captured products (clock pinned)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    it('flags CAZ121 past its STO ZFP segment expiry, periods unchanged, with exactly two added requests', async () => {
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      routeCaz121();

      const result = await call('CAZ121');

      expect(result.structuredContent).toEqual({
        zoneId: 'CAZ121',
        updated: '2026-11-27T13:01:00-08:00',
        periods: caz121ZoneForecastResponse.properties.periods,
        periodCount: 2,
        notice: CAZ121_EXPIRED,
      });
      expect(noticeOf(result)).toBe(CAZ121_EXPIRED);
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')]);
    });

    it('owes no notice for the same fixtures before the expiry', async () => {
      vi.setSystemTime(new Date('2026-11-27T23:00:00Z'));
      routeCaz121();

      const result = await call('CAZ121');

      expect(result.structuredContent).toEqual({
        zoneId: 'CAZ121',
        updated: '2026-11-27T13:01:00-08:00',
        periods: caz121ZoneForecastResponse.properties.periods,
        periodCount: 2,
      });
      expect(textOf(result)).not.toContain('> ');
      expect(calls).toHaveLength(3);
    });

    it.each([
      ['2026-11-28T02:00:00Z', undefined],
      [
        '2026-11-28T12:00:00Z',
        "The newest CWF on file for SEW, issued 2026-11-27T22:30Z, expired for PZZ135 at 2026-11-28T11:30Z; this forecast's first periods may already have elapsed.",
      ],
    ])(
      'checks coastal PZZ135 against SEW’s newest CWF, never a ZFP (at %s)',
      async (now, notice) => {
        vi.setSystemTime(new Date(now));
        route({
          [forecastUrl('PZZ135')]: pzz135ZoneForecastResponse,
          [recordUrl('PZZ135')]: pzz135ZoneRecordList,
          [latestUrl('CWF', 'SEW')]: sewCwf,
          // Routed so a ZFP read would be recorded and answer.
          [latestUrl('ZFP', 'SEW')]: stoZfp,
        });

        expect(noticeOf(await call('PZZ135'))).toBe(notice);
        expect(calls).toEqual([
          forecastUrl('PZZ135'),
          recordUrl('PZZ135'),
          latestUrl('CWF', 'SEW'),
        ]);
      },
    );

    it('gives no verdict when the newest product predates updated (STO’s 18:33Z ZFP)', async () => {
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      routeCaz121(stoZfpEarlier);

      expect(noticeOf(await call('CAZ121'))).toBe(
        unchecked(
          "the newest ZFP on file for STO, issued 2026-11-27T18:33Z, predates this forecast's updated time 2026-11-27T13:01:00-08:00",
        ),
      );
    });

    it('gives no verdict when the newest product carries no segment for the zone', async () => {
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      route({
        [forecastUrl('CAZ900')]: caz121ZoneForecastResponse,
        [recordUrl('CAZ900')]: zoneRecordList({
          id: 'CAZ900',
          type: 'public',
          gridIdentifier: 'STO',
        }),
        [latestUrl('ZFP', 'STO')]: stoZfp,
      });

      expect(noticeOf(await call('CAZ900'))).toBe(
        unchecked(
          'the newest ZFP on file for STO, issued 2026-11-27T21:02Z, carries no expiry time for CAZ900',
        ),
      );
      expect(calls).toHaveLength(3);
    });

    it('reads the expiry from the zone’s own segment when another segment runs later', async () => {
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      // CAZ122's segment now runs to 12:00Z; CAZ121's still ends at 00:00Z.
      const productText = stoZfp.productText as string;
      expect(productText).toContain('\nCAZ122-280000-\n');
      routeCaz121({
        ...stoZfp,
        productText: productText.replace('\nCAZ122-280000-\n', '\nCAZ122-281200-\n'),
      });

      expect(noticeOf(await call('CAZ121'))).toBe(CAZ121_EXPIRED);
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')]);
    });

    it.each([
      ['no gridIdentifier', { type: 'public' }],
      ['an offshore type', { type: 'offshore', gridIdentifier: 'NT4' }],
      ['no type', { gridIdentifier: 'STO' }],
      ['a gridIdentifier that is not a path token', { type: 'public', gridIdentifier: 'ST/O' }],
    ])('reads no product for a record with %s', async (_, properties) => {
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      route({
        [forecastUrl('CAZ121')]: caz121ZoneForecastResponse,
        [recordUrl('CAZ121')]: zoneRecordList({ id: 'CAZ121', ...properties }),
      });

      expect(noticeOf(await call('CAZ121'))).toBe(
        unchecked('the zone record names no ZFP or CWF location to read'),
      );
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121')]);
    });

    it.each<[string, unknown, 'record' | 'product']>([
      ['a record list with no feature', { features: [] }, 'record'],
      ['a record list with no features key', { type: 'FeatureCollection' }, 'record'],
      // A product body missing any of the six text-product fields is unreadable.
      ...(
        [
          'issuanceTime',
          'issuingOffice',
          'productCode',
          'productName',
          'productText',
          'wmoCollectiveId',
        ] as const
      ).map((key): [string, unknown, 'product'] => [
        `a product with no ${key}`,
        { ...stoZfp, [key]: undefined },
        'product',
      ]),
      ['a product with an unreadable issuanceTime', { ...stoZfp, issuanceTime: 'soon' }, 'product'],
    ])('discloses %s as unread, one attempt', async (_, body, stage) => {
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      routeCaz121();
      route({ [stage === 'record' ? recordUrl('CAZ121') : latestUrl('ZFP', 'STO')]: body });

      expect(noticeOf(await call('CAZ121'))).toBe(
        unchecked(
          stage === 'record'
            ? 'NWS did not return the zone record'
            : 'NWS did not return the newest ZFP on file for STO',
        ),
      );
      expect(calls).toEqual(
        stage === 'record'
          ? [forecastUrl('CAZ121'), recordUrl('CAZ121')]
          : [forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')],
      );
    });
  });

  describe('upstream failures degrade within the 8-second deadline', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
      fakeTimeoutSignals();
    });

    /** Run the call to completion on the fake clock; return it with the fake ms it took. */
    const settle = async (zone: string) => {
      const start = Date.now();
      let settledAt: number | undefined;
      const pending = call(zone).then((result) => {
        settledAt = Date.now();
        return result;
      });
      await vi.runAllTimersAsync();
      const result = await pending;
      return { result, elapsedMs: (settledAt as number) - start };
    };

    /** NWS's answer to a query parameter it does not recognize. */
    const unknownParameter = () =>
      json(
        nwsProblem('BadRequest', 400, 'Query parameter "include_geometry" is not recognized'),
        400,
      );
    /** A bot-check or edge refusal: an HTML page, not a problem document. */
    const forbiddenPage = () =>
      new Response('<html><body>Access Denied</body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html' },
      });
    const unprocessable = () => json(nwsProblem('InvalidParameter', 422, 'Invalid zone'), 422);

    it.each([
      /**
       * A refused read (400, 403, 422, 404) and an unusable body are final; 429, 500,
       * and 504 get the one retry the budget allows. These reads run only after the
       * zone's forecast answered, so a refused one is an upstream fault, not the caller's
       * input. A 504 arrives as a Timeout-coded error, not the deadline's cancellation.
       */
      ['record', '400', unknownParameter, 1],
      ['record', '403', forbiddenPage, 1],
      ['record', '422', unprocessable, 1],
      ['record', '404', () => json(notFoundProblem, 404), 1],
      ['record', '429', () => new Response('', { status: 429 }), 2],
      ['record', '500', () => json(unexpectedProblem, 500), 2],
      ['record', '504', () => new Response('', { status: 504 }), 2],
      ['product', '400', unknownParameter, 1],
      ['product', '403', forbiddenPage, 1],
      ['product', '422', unprocessable, 1],
      ['product', '404', () => json(notFoundProblem, 404), 1],
      ['product', '429', () => new Response('', { status: 429 }), 2],
      // /latest answers 500 for a location with no product on file.
      ['product', '500', () => json(unexpectedProblem, 500), 2],
      ['product', '504', () => new Response('', { status: 504 }), 2],
    ] as const)(
      'returns the forecast when the %s read answers %s',
      async (stage, _, respond, attempts) => {
        routeCaz121();
        const failing = stage === 'record' ? recordUrl('CAZ121') : latestUrl('ZFP', 'STO');
        route({ [failing]: respond });

        const { result, elapsedMs } = await settle('CAZ121');

        expect(result.structuredContent).toMatchObject({
          zoneId: 'CAZ121',
          periods: caz121ZoneForecastResponse.properties.periods,
        });
        expect(noticeOf(result)).toBe(
          unchecked(
            stage === 'record'
              ? 'NWS did not return the zone record'
              : 'NWS did not return the newest ZFP on file for STO',
          ),
        );
        expect(calls.filter((url) => url === failing)).toHaveLength(attempts);
        expect(calls[0]).toBe(forecastUrl('CAZ121'));
        expect(elapsedMs).toBeLessThanOrEqual(8000);
      },
    );

    it.each([
      ['record headers never arrive', 'record', headersNever],
      ['record body never completes', 'record', bodyNever],
      ['product headers never arrive', 'product', headersNever],
      ['product body never completes', 'product', bodyNever],
    ] as const)('answers at the 8-second deadline when the %s', async (_, stage, stall) => {
      routeCaz121();
      route({ [stage === 'record' ? recordUrl('CAZ121') : latestUrl('ZFP', 'STO')]: stall });
      let settled = false;
      const pending = call('CAZ121').then((result) => {
        settled = true;
        return result;
      });

      await vi.advanceTimersByTimeAsync(7999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);

      const result = await pending;
      expect(result.structuredContent).toMatchObject({
        periods: caz121ZoneForecastResponse.properties.periods,
      });
      expect(noticeOf(result)).toBe(
        unchecked(
          stage === 'record'
            ? 'NWS did not return the zone record'
            : 'NWS did not return the newest ZFP on file for STO',
        ),
      );
      // The stalled attempt is never retried past the deadline.
      expect(calls).toEqual(
        stage === 'record'
          ? [forecastUrl('CAZ121'), recordUrl('CAZ121')]
          : [forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')],
      );
    });
  });

  describe('caller cancellation', () => {
    it.each(['record', 'product'] as const)(
      'fails as RequestCancelled when the caller cancels during the %s read',
      async (stage) => {
        const stalled = stage === 'record' ? recordUrl('CAZ121') : latestUrl('ZFP', 'STO');
        let started!: () => void;
        const reached = new Promise<void>((resolve) => {
          started = resolve;
        });
        routeCaz121();
        route({
          [stalled]: (init: RequestInit | undefined) => {
            started();
            return headersNever(init);
          },
        });
        const caller = new AbortController();
        const ctx = createMockContext({ signal: caller.signal });

        const pending = service.getNwsService().getZoneForecast('CAZ121', ctx);
        await reached;
        caller.abort();

        const error = await pending.then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(McpError);
        expect((error as McpError).code).toBe(JsonRpcErrorCode.RequestCancelled);
        expect((error as McpError).message).toBe(
          'NWS API request cancelled — the caller disconnected.',
        );
      },
    );

    it('reaches the caller as the service’s cancellation, not a degraded answer', async () => {
      let started!: () => void;
      const reached = new Promise<void>((resolve) => {
        started = resolve;
      });
      routeCaz121((init: RequestInit | undefined) => {
        started();
        return headersNever(init);
      });
      const caller = new AbortController();

      const pending = call('CAZ121', caller.signal);
      await reached;
      caller.abort();
      const result = await pending;

      expect(result.isError).toBe(true);
      expect(
        (result.structuredContent as { error: { code: number; message: string } }).error,
      ).toMatchObject({
        code: JsonRpcErrorCode.RequestCancelled,
        message: 'NWS API request cancelled — the caller disconnected.',
      });
    });
  });

  describe('error paths spend no source-check request', () => {
    /** Source-check reads routed to 200, so any one made would be recorded and answer. */
    const routeSourceReads = (zone: string) =>
      route({
        [recordUrl(zone)]: caz121ZoneRecordList,
        [latestUrl('ZFP', 'STO')]: stoZfp,
        [latestUrl('CWF', 'STO')]: sewCwf,
      });

    it.each([
      {
        reason: 'zone_not_found',
        zone: 'XXZ123',
        upstream: {
          [forecastUrl('XXZ123')]: () => json(notFoundProblem, 404),
          [probeUrl('XXZ123')]: () => json(notFoundProblem, 404),
        },
        expected: [forecastUrl('XXZ123'), probeUrl('XXZ123')],
      },
      {
        reason: 'zone_forecast_unavailable',
        zone: 'AKZ829',
        upstream: {
          [forecastUrl('AKZ829')]: () => json(notFoundProblem, 404),
          [probeUrl('AKZ829')]: zoneRecordResponse,
        },
        expected: [forecastUrl('AKZ829'), probeUrl('AKZ829')],
      },
      {
        reason: 'marine_forecast_unsupported',
        zone: 'GMZ056',
        upstream: {
          [forecastUrl('GMZ056')]: () => json(marineForecastNotSupportedProblem, 404),
          [probeUrl('GMZ056')]: offshoreZoneRecordResponse,
        },
        expected: [forecastUrl('GMZ056')],
      },
    ])('$reason keeps its request list', async ({ reason, zone, upstream, expected }) => {
      route(upstream);
      routeSourceReads(zone);

      const result = await call(zone);

      expect(result.isError).toBe(true);
      expect(
        (result.structuredContent as { error: { data?: { reason?: string } } }).error.data?.reason,
      ).toBe(reason);
      expect(calls).toEqual(expected);
    });
  });

  describe('zone record caching (issue #91)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
    });

    it('caches successful zone record lookups for 1 hour and still fetches forecast + latest product', async () => {
      routeCaz121();

      const first = await call('CAZ121');
      expect(noticeOf(first)).toBe(CAZ121_EXPIRED);
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')]);

      calls.length = 0;
      vi.advanceTimersByTime(3_599_000);
      const second = await call('CAZ121');
      expect(noticeOf(second)).toBe(CAZ121_EXPIRED);
      expect(calls).toEqual([forecastUrl('CAZ121'), latestUrl('ZFP', 'STO')]);

      // Past 1-hour TTL, the expired record entry is deleted and re-fetched.
      calls.length = 0;
      vi.advanceTimersByTime(1_000);
      const third = await call('CAZ121');
      expect(noticeOf(third)).toBe(CAZ121_EXPIRED);
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')]);
    });

    it.each<[string, unknown]>([
      ['an empty feature list', { features: [] }],
      ['a feature without properties', { features: [{}] }],
      ['a feature with null properties', { features: [{ properties: null }] }],
    ])('never caches failed or malformed zone record reads (%s)', async (_label, badBody) => {
      routeCaz121();
      route({ [recordUrl('CAZ121')]: badBody });

      const first = await call('CAZ121');
      expect(noticeOf(first)).toBe(unchecked('NWS did not return the zone record'));
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121')]);

      // Subsequent call when NWS recovers must fetch the zone record again and succeed.
      calls.length = 0;
      route({ [recordUrl('CAZ121')]: caz121ZoneRecordList });
      const second = await call('CAZ121');
      expect(noticeOf(second)).toBe(CAZ121_EXPIRED);
      expect(calls).toEqual([forecastUrl('CAZ121'), recordUrl('CAZ121'), latestUrl('ZFP', 'STO')]);
    });

    it('keeps error-path probeRecord uncached across repeat unavailable zone calls', async () => {
      route({
        [forecastUrl('AKZ829')]: () => json(notFoundProblem, 404),
        [probeUrl('AKZ829')]: zoneRecordResponse,
      });

      const first = await call('AKZ829');
      expect(first.isError).toBe(true);
      expect(calls).toEqual([forecastUrl('AKZ829'), probeUrl('AKZ829')]);

      calls.length = 0;
      const second = await call('AKZ829');
      expect(second.isError).toBe(true);
      expect(calls).toEqual([forecastUrl('AKZ829'), probeUrl('AKZ829')]);
    });
  });

  describe('outer call deadline interaction with checkZoneSource (issue #92)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T01:40:00Z'));
    });

    /**
     * Shorten the 55-second outer call deadline to `outerMs` so tests can observe the outer
     * deadline firing before `BEST_EFFORT_TIMEOUT_MS` (8 s).
     */
    function fakeShortOuterDeadline(outerMs: number): void {
      fakeTimeoutSignals((ms) => (ms === 55_000 ? outerMs : ms));
    }

    it.each(['record', 'product'] as const)(
      'degrades cleanly to %s_unread instead of Timeout when the outer 55 s deadline fires during checkZoneSource',
      async (stage) => {
        fakeShortOuterDeadline(4_000);
        routeCaz121();
        route({
          [stage === 'record' ? recordUrl('CAZ121') : latestUrl('ZFP', 'STO')]: headersNever,
        });

        let settled = false;
        const pending = call('CAZ121').then((result) => {
          settled = true;
          return result;
        });

        await vi.advanceTimersByTimeAsync(3_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);

        const result = await pending;
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          zoneId: 'CAZ121',
          periods: caz121ZoneForecastResponse.properties.periods,
        });
        expect(noticeOf(result)).toBe(
          unchecked(
            stage === 'record'
              ? 'NWS did not return the zone record'
              : 'NWS did not return the newest ZFP on file for STO',
          ),
        );
      },
    );

    it('fails with Timeout carrying the forecast URL when the outer deadline fires on the main hop', async () => {
      fakeShortOuterDeadline(4_000);
      routeCaz121();
      route({ [forecastUrl('CAZ121')]: headersNever });

      const pending = call('CAZ121');
      await vi.advanceTimersByTimeAsync(4_000);
      const result = await pending;

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: { timeoutMs: 55_000, url: forecastUrl('CAZ121') },
        },
      });
      expect(textOf(result)).toContain(forecastUrl('CAZ121'));
    });

    it('keeps the original 500 when the outer deadline fires during error-path probeRecord', async () => {
      fakeShortOuterDeadline(15_000);
      let forecastAttempt = 0;
      route({
        [forecastUrl('AKZ829')]: () => {
          forecastAttempt += 1;
          return json(unexpectedProblem, 500);
        },
        [probeUrl('AKZ829')]: headersNever,
      });

      // 3 attempts of 500 with 2 s + 4 s backoff finish at 6 s; probeRecord hangs past outer deadline (15 s).
      const pending = call('AKZ829');
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await pending;

      expect(forecastAttempt).toBe(3);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: { status: 500 },
        },
      });
    });
  });
});
