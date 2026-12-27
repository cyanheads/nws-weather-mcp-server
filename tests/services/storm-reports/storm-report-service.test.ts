/**
 * @fileoverview Tests for StormReportService over a stand-in upstream: which requests a
 * search sends, what it keeps and collapses, what it says when it can't read everything, and
 * how calls share the product cache and the request limit.
 * @module tests/services/storm-reports/storm-report-service
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initNwsService } from '@/services/nws/nws-service.js';
import {
  getStormReportService,
  initStormReportService,
  type StormReportQuery,
  type StormReportSearch,
} from '@/services/storm-reports/storm-report-service.js';
import {
  after,
  type FakeEntry,
  type FakeProduct,
  hang,
  jsonResponse,
  productText,
  type StormReportUpstream,
  stubStormReportUpstream,
} from '../../fixtures/storm-report-upstream.js';
import { fakeTimeoutSignals } from '../../helpers/fake-timeout-signals.js';

const NOW = Date.parse('2026-12-27T18:00:00Z');
const TRUCKEE: StormReportQuery = {
  latitude: 39.33,
  longitude: -120.18,
  radiusKm: 50,
  windowStartMs: Date.parse('2026-12-26T18:00:00Z'),
};

/** A product issued `minutesAgo`, with one report unless given others. */
function product(
  id: string,
  minutesAgo: number,
  entries: readonly (FakeEntry | string)[] = [{ time: '0457 AM', place: id }],
  text: Omit<Parameters<typeof productText>[0], 'entries'> = {},
): FakeProduct {
  return {
    id,
    issuanceTime: new Date(NOW - minutesAgo * 60_000).toISOString().replace('.000Z', '+00:00'),
    productText: productText({ ...text, entries }),
  };
}

const products = (count: number, minutesAgo: (index: number) => number = (index) => index) =>
  Array.from({ length: count }, (_, index) => product(`p${index}`, minutesAgo(index)));

/** A search that has started, and its outcome once the clock has run. */
function start(query: StormReportQuery = TRUCKEE, signal?: AbortSignal) {
  const settled: { value?: StormReportSearch; error?: unknown } = {};
  const done = getStormReportService()
    .search(query, createMockContext(signal ? { signal } : {}))
    .then(
      (value) => {
        settled.value = value;
      },
      (error: unknown) => {
        settled.error = error;
      },
    );
  return { settled, done };
}

async function search(query?: StormReportQuery): Promise<StormReportSearch> {
  const { done, settled } = start(query);
  await vi.advanceTimersByTimeAsync(60_000);
  await done;
  if (!settled.value) throw settled.error;
  return settled.value;
}

async function failure(query?: StormReportQuery): Promise<unknown> {
  return await search(query).then(
    () => undefined,
    (error: unknown) => error,
  );
}

const places = ({ reports }: StormReportSearch) => reports.map(({ place }) => place);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  fakeTimeoutSignals();
  initNwsService();
  initStormReportService();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('what a search asks for', () => {
  it('asks both office layers a little past the circle, then lists their products once', async () => {
    const upstream = stubStormReportUpstream({
      land: ['STO', 'REV'],
      marine: ['REV', 'STU'],
      products: [product('a', 10)],
    });

    const result = await search();

    expect(result.offices).toEqual(['PPG', 'REV', 'STO']);
    for (const kind of ['land', 'marine'] as const) {
      const [url] = upstream.requests(kind);
      expect(url?.searchParams.get('geometry')).toBe('{"x":-120.18,"y":39.33}');
      expect(url?.searchParams.get('distance')).toBe('55500');
    }
    expect(upstream.requests('land')[0]?.searchParams.get('outFields')).toBe('cwa');
    expect(upstream.requests('marine')[0]?.searchParams.get('outFields')).toBe('wfo');
    const lists = upstream
      .requests('list')
      .map(({ searchParams }) => Object.fromEntries(searchParams));
    expect(lists).toEqual([
      { type: 'LSR', location: 'PPG,REV,STO', start: '2026-12-26T18:00:00Z', limit: '500' },
    ]);
    expect(upstream.requests('product').map(({ pathname }) => pathname)).toEqual(['/products/a']);
  });

  it('searches an area only marine zones reach', async () => {
    stubStormReportUpstream({ land: [], marine: ['PHI'], products: [] });
    expect(await search()).toMatchObject({ offices: ['PHI'], reports: [], productsListed: 0 });
  });

  it('fails as out_of_scope, with no product request, when no office covers the circle', async () => {
    const upstream = stubStormReportUpstream({ land: [], marine: [], products: [] });
    expect(await failure()).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'out_of_scope', radiusKm: 50 },
    });
    expect(upstream.requests('list')).toEqual([]);
  });

  it.each(['land', 'marine'] as const)('fails when the %s layer is down', async (layer) => {
    stubStormReportUpstream({
      products: [product('a', 10)],
      override: (url) =>
        url.pathname.endsWith(layer === 'land' ? '/1/query' : '/5/query')
          ? Promise.resolve(jsonResponse({ error: { code: 400, message: '' } }))
          : undefined,
    });
    expect(await failure()).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });

  it('reads products while the time zone is still on its way', async () => {
    const upstream = stubStormReportUpstream({
      products: [product('a', 10)],
      override: (url, signal) => (url.pathname.startsWith('/points/') ? hang(signal) : undefined),
    });
    const { done, settled } = start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(upstream.requests('product')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(8_000);
    await done;
    expect(settled.value?.reports).toHaveLength(1);
    expect(settled.value?.timeZone).toBeUndefined();
  });

  it('answers without a time zone when NWS has none for the point', async () => {
    stubStormReportUpstream({ timeZone: null, products: [product('a', 10)] });
    const result = await search();
    expect(result.timeZone).toBeUndefined();
    expect(result.reports).toHaveLength(1);
  });
});

describe('which reports it returns', () => {
  it('holds reports to the circle and the window, both edges included', async () => {
    stubStormReportUpstream({
      products: [
        product('a', 10, [
          { place: 'at the window start', time: '1000 AM', date: '12/26/2026' },
          { place: 'a minute before it', time: '0959 AM', date: '12/26/2026' },
          // 49.9 and 50.1 km north.
          { place: 'inside', time: '0457 AM', position: '39.77N 120.10W' },
          { place: 'outside', time: '0457 AM', position: '39.78N 120.10W' },
        ]),
      ],
    });
    expect(places(await search())).toEqual(['inside', 'at the window start']);
  });

  it('gives each report its distance, direction, office, and filing', async () => {
    stubStormReportUpstream({
      products: [
        product('a', 10, [{ time: '0457 AM', position: '39.33N 120.56W' }], {
          office: 'REV',
          title: 'Preliminary Local Storm Report...Corrected',
        }),
        product('b', 20, [{ time: '0456 AM', position: '39.33N 120.18W' }]),
      ],
    });
    const { reports } = await search();
    expect(reports).toMatchObject([
      {
        distanceKm: 32.7,
        bearing: 'W',
        office: 'REV',
        issuedAt: '2026-12-27T17:50:00Z',
        correction: true,
      },
      { distanceKm: 0, bearing: null, office: 'STO', correction: false },
    ]);
  });

  it('orders by event time, then distance, then the same way every time', async () => {
    const twin = { time: '0457 AM', position: '39.30N 120.20W' };
    const entries: FakeEntry[] = [
      { ...twin, place: 'twin one' },
      { ...twin, place: 'twin two' },
      { time: '0457 AM', position: '39.33N 120.18W', place: 'nearest' },
      { time: '0830 AM', position: '39.60N 120.20W', place: 'newest' },
    ];
    const state: StormReportUpstream = { products: [product('a', 10, entries)] };
    stubStormReportUpstream(state);
    const first = places(await search());
    expect(first.slice(0, 2)).toEqual(['newest', 'nearest']);

    state.products = [product('b', 10, entries.toReversed())];
    expect(places(await search())).toEqual(first);
  });

  it('collapses a report a summary repeats, filed when the first was', async () => {
    const entry: FakeEntry = {
      time: '0457 AM',
      magnitude: 'M10.2 inch',
      remarks: ['Storm total at the airport.'],
    };
    stubStormReportUpstream({
      products: [
        product('summary', 5, [
          { ...entry, eventType: 'SNOW', place: 'TRUCKEE', magnitude: 'M10.2 INCH' },
          { ...entry, remarks: ['Storm  total at the', 'airport.'] },
        ]),
        product('first', 90, [entry]),
        product('repeat', 45, [entry]),
      ],
    });
    const { reports } = await search();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ issuedAt: '2026-12-27T16:30:00Z', magnitude: '10.2' });
  });

  it.each<[string, Partial<FakeEntry>]>([
    ['time', { time: '0458 AM' }],
    ['position', { position: '39.31N 120.20W' }],
    ['type', { eventType: 'Sleet' }],
    ['place', { place: '1 N Truckee' }],
    ['county', { county: 'Placer' }],
    ['state', { state: 'NV' }],
    ['amount', { magnitude: 'M10.0 inch' }],
    ['precision', { magnitude: 'M10 inch' }],
    ['basis', { magnitude: 'E10.2 inch' }],
    ['unit', { magnitude: 'M10.2 mile' }],
    ['source', { source: 'Mesonet' }],
    ['remarks', { remarks: ['24 hour total.'] }],
  ])('keeps two reports that differ only in %s', async (_, difference) => {
    const entry: FakeEntry = { time: '0457 AM', magnitude: 'M10.2 inch' };
    stubStormReportUpstream({
      products: [product('a', 10, [entry]), product('b', 5, [{ ...entry, ...difference }])],
    });
    expect((await search()).reports).toHaveLength(2);
  });

  it('keeps one report that two offices each filed', async () => {
    stubStormReportUpstream({
      products: [
        product('a', 10, [{ time: '0457 AM' }]),
        product('b', 5, [{ time: '0457 AM' }], { office: 'REV' }),
      ],
    });
    expect((await search()).reports.map(({ office }) => office).sort()).toEqual(['REV', 'STO']);
  });
});

describe('entries it cannot read', () => {
  const bad = (time: string, date: string, position: string) =>
    [`${time.padEnd(12)}${'Snow'.padEnd(17)}${'Truckee'.padEnd(24)}${position}`, date, ''].join(
      '\n',
    );

  it('counts those that may belong to the search, once each', async () => {
    const undated = bad('0457 AM', '12/2X/2026', '39.30N 120.20W');
    stubStormReportUpstream({
      products: [
        product('a', 10, [
          undated,
          bad('0457 AM', '12/27/2026', ''),
          // Elsewhere, and before the window.
          bad('0457 AM', '12/2X/2026', '34.00N 118.20W'),
          bad('0457 AM', '12/20/2026', ''),
        ]),
        product('summary', 5, [undated], { office: 'STO' }),
        product('c', 4, [undated], { office: 'REV' }),
      ],
    });
    const { gaps, reports } = await search();
    expect(reports).toEqual([]);
    expect(gaps.unreadableEntries).toEqual({ count: 3, offices: ['REV', 'STO'] });
  });
});

describe('the product list', () => {
  it('reads a window of more than 500 products whole, each product once', async () => {
    // Two a minute, so every page ends inside a tie.
    const upstream = stubStormReportUpstream({
      products: products(1_203, (index) => Math.floor((index + 1) / 2)),
    });
    const result = await search();
    expect(result.productsListed).toBe(1_203);
    expect(result.reports).toHaveLength(1_203);
    expect(result.gaps).toEqual({
      failedProducts: 0,
      unreached: undefined,
      listedBackTo: undefined,
      unreadableEntries: { count: 0, offices: [] },
    });
    expect(upstream.requests('list').map(({ searchParams }) => searchParams.get('end'))).toEqual([
      null,
      '2026-12-27T13:50:00Z',
      '2026-12-27T09:41:00Z',
    ]);
    expect(upstream.requests('product')).toHaveLength(1_203);
  });

  it('asks once more after a page of exactly 500, and has them all', async () => {
    const upstream = stubStormReportUpstream({ products: products(500) });
    const result = await search();
    expect(result.reports).toHaveLength(500);
    expect(result.gaps.listedBackTo).toBeUndefined();
    expect(upstream.requests('list')).toHaveLength(2);
  });

  it('answers from the first page and says how far back it goes when a later one fails', async () => {
    stubStormReportUpstream({
      products: products(700),
      override: (url) =>
        url.searchParams.has('end') ? Promise.resolve(jsonResponse({}, 503)) : undefined,
    });
    const result = await search();
    expect(result.reports).toHaveLength(500);
    expect(result.gaps.listedBackTo).toBe('2026-12-27T09:41:00Z');
  });

  it('says so when more products share one instant than a page holds', async () => {
    stubStormReportUpstream({ products: products(620, () => 30) });
    const result = await search();
    expect(result.reports).toHaveLength(500);
    expect(result.gaps.listedBackTo).toBe('2026-12-27T17:30:00Z');
  });

  it('fails when the first page does', async () => {
    stubStormReportUpstream({
      products: products(3),
      override: (url) =>
        url.pathname === '/products' ? Promise.resolve(jsonResponse({}, 503)) : undefined,
    });
    expect(await failure()).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });
});

describe('products NWS does not serve', () => {
  const failing =
    (ids: readonly string[], respond: () => Response) =>
    (url: URL): Promise<Response> | undefined =>
      ids.some((id) => url.pathname === `/products/${id}`) ? Promise.resolve(respond()) : undefined;

  it('counts the ones that fail, retries spent, and returns the rest', async () => {
    const upstream = stubStormReportUpstream({
      products: products(5),
      override: failing(['p1', 'p3'], () => jsonResponse({}, 500)),
    });
    const result = await search();
    expect(places(result).sort()).toEqual(['p0', 'p2', 'p4']);
    expect(result.gaps).toMatchObject({ failedProducts: 2, unreached: undefined });
    expect(upstream.requests('product')).toHaveLength(3 + 2 * 3);
  });

  it('takes a product that answers on a retry', async () => {
    let attempts = 0;
    stubStormReportUpstream({
      products: products(2),
      override: (url) =>
        url.pathname === '/products/p1' && ++attempts === 1
          ? Promise.resolve(jsonResponse({}, 502))
          : undefined,
    });
    const result = await search();
    expect(result.reports).toHaveLength(2);
    expect(result.gaps.failedProducts).toBe(0);
  });

  it.each([
    ['expired', () => jsonResponse({}, 404)],
    ['without text', () => jsonResponse({ id: 'p1', issuanceTime: '2026-12-27T17:00:00+00:00' })],
  ])('counts one that is %s', async (_, respond) => {
    stubStormReportUpstream({ products: products(3), override: failing(['p1'], respond) });
    expect((await search()).gaps.failedProducts).toBe(1);
  });

  it('fails when none can be read, rather than report nothing', async () => {
    stubStormReportUpstream({
      products: products(3),
      override: failing(['p0', 'p1', 'p2'], () => jsonResponse({}, 500)),
    });
    expect(await failure()).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('NWS lists 3 storm report products'),
      data: { products: 3 },
    });
  });
});

describe('a search that runs out of time', () => {
  it('answers with what it read, and a second one goes on from there', async () => {
    const state: StormReportUpstream = {
      products: products(100),
      // 8 at once and 4 seconds each: 12 full rounds in the 50 seconds.
      override: (url, signal) =>
        url.pathname.startsWith('/products/')
          ? after(
              4_000,
              () =>
                jsonResponse(state.products.find(({ id }) => url.pathname === `/products/${id}`)),
              signal,
            )
          : undefined,
    };
    const upstream = stubStormReportUpstream(state);

    const { done, settled } = start();
    await vi.advanceTimersByTimeAsync(49_000);
    expect(settled).toEqual({});
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(settled.value?.reports).toHaveLength(96);
    // Newest first, so the ones left are the oldest.
    expect(settled.value?.gaps).toMatchObject({
      failedProducts: 0,
      unreached: { count: 4, newestIssuedAt: '2026-12-27T16:24:00Z' },
    });

    upstream.clear();
    const second = await search();
    expect(second.reports).toHaveLength(100);
    expect(second.gaps.unreached).toBeUndefined();
    expect(upstream.requests('product')).toHaveLength(4);
  });

  it.each([
    ['as a timeout with products still to read', 100, JsonRpcErrorCode.Timeout],
    ['as unavailable once every read has timed out', 3, JsonRpcErrorCode.ServiceUnavailable],
  ])('fails when NWS answers no product: %s', async (_, count, code) => {
    stubStormReportUpstream({
      products: products(count),
      override: (url, signal) => (url.pathname.startsWith('/products/') ? hang(signal) : undefined),
    });
    expect(await failure()).toMatchObject({ code, data: { products: count } });
  });
});

describe('calls that share the process', () => {
  const slow =
    (state: StormReportUpstream, ms: number) =>
    (url: URL, signal: AbortSignal | undefined): Promise<Response> | undefined =>
      url.pathname.startsWith('/products/')
        ? after(
            ms,
            () => jsonResponse(state.products.find(({ id }) => url.pathname === `/products/${id}`)),
            signal,
          )
        : undefined;

  it('reads a product once, however many calls want it', async () => {
    const state: StormReportUpstream = { products: products(20) };
    state.override = slow(state, 100);
    const upstream = stubStormReportUpstream(state);
    const [first, second] = await Promise.all([search(), search()]);
    expect(first.reports).toHaveLength(20);
    expect(second.reports).toEqual(first.reports);
    expect(upstream.requests('product')).toHaveLength(20);

    upstream.clear();
    expect((await search()).reports).toEqual(first.reports);
    expect(upstream.requests('product')).toEqual([]);
  });

  it('keeps 8 product requests in flight across calls, and lets a small one through a large one', async () => {
    const large = products(200);
    const small = [product('small', 5, [{ time: '0457 AM', place: 'small' }])];
    const state: StormReportUpstream = { products: [...large, ...small] };
    state.override = (url, signal) => {
      if (url.pathname === '/products') {
        // The small search's window starts later; answer it with its own product.
        const rows = url.searchParams.get('start') === '2026-12-27T17:00:00Z' ? small : large;
        return Promise.resolve(jsonResponse({ '@graph': rows }));
      }
      return slow(state, 1_000)(url, signal);
    };
    const upstream = stubStormReportUpstream(state);

    const big = start();
    await vi.advanceTimersByTimeAsync(3_000);
    const little = start({ ...TRUCKEE, windowStartMs: Date.parse('2026-12-27T17:00:00Z') });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(little.settled.value?.productsListed).toBe(1);
    expect(big.settled).toEqual({});
    await vi.advanceTimersByTimeAsync(40_000);
    await big.done;
    expect(big.settled.value?.reports).toHaveLength(200);
    expect(upstream.mostProductsAtOnce()).toBe(8);
  });

  it('does not fail one call when another that wants the same products leaves', async () => {
    const state: StormReportUpstream = { products: products(12) };
    state.override = slow(state, 2_000);
    const upstream = stubStormReportUpstream(state);
    const leaving = new AbortController();
    // The one that leaves started the reads.
    const left = start(TRUCKEE, leaving.signal);
    await vi.advanceTimersByTimeAsync(500);
    const stayed = start();
    await vi.advanceTimersByTimeAsync(500);
    leaving.abort();
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all([left.done, stayed.done]);
    expect(left.settled.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(stayed.settled.value?.reports).toHaveLength(12);
    expect(stayed.settled.value?.gaps.failedProducts).toBe(0);
    expect(upstream.requests('product')).toHaveLength(12);
  });

  it('stops asking when its only caller leaves, and reads again for the next', async () => {
    const state: StormReportUpstream = { products: products(40) };
    state.override = slow(state, 2_000);
    const upstream = stubStormReportUpstream(state);
    const leaving = new AbortController();
    const left = start(TRUCKEE, leaving.signal);
    await vi.advanceTimersByTimeAsync(500);
    leaving.abort();
    await left.done;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(upstream.requests('product')).toHaveLength(8);
    expect((await search()).reports).toHaveLength(40);
  });

  it('hands each call its own copy of a kept product', async () => {
    stubStormReportUpstream({ products: products(1) });
    const first = await search();
    (first.reports[0] as { place: string }).place = 'changed';
    expect(places(await search())).toEqual(['p0']);
  });

  it('pauses every call after a rate limit', async () => {
    let limited = false;
    const upstream = stubStormReportUpstream({
      products: products(30),
      override: (url) => {
        if (url.pathname !== '/products/p0' || limited) return;
        limited = true;
        return Promise.resolve(
          new Response('{}', { status: 429, headers: { 'Retry-After': '20' } }),
        );
      },
    });
    const { done, settled } = start();
    await vi.advanceTimersByTimeAsync(15_000);
    const during = upstream.requests('product').length;
    expect(during).toBeLessThan(30);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(upstream.requests('product')).toHaveLength(during);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(settled.value?.reports).toHaveLength(29);
    expect(settled.value?.gaps.failedProducts).toBe(1);
  });
});
