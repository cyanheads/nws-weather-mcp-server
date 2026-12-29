/**
 * @fileoverview Tests for the river gauge service: what an area search asks for and keeps,
 * what each way of NWPS failing leads to, and the request limit and cache every caller of a
 * server shares.
 * @module tests/services/nwps/nwps-service
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getNwpsService, initNwpsService } from '@/services/nwps/nwps-service.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import {
  CAPTURED_AT,
  forecastSeries,
  gaugeRecord,
  hang,
  json,
  mapRow,
  RATE_LIMITED,
  riverUpstream,
  STAGEFLOW_CAPTURED_AT,
  stageflowCapture,
  UNKNOWN_GAUGE,
} from '../../fixtures/river-upstream.js';
import { fakeTimeoutSignals } from '../../helpers/fake-timeout-signals.js';

const MIRABEL = { latitude: 38.4941, longitude: -122.8533 };

let upstream: ReturnType<typeof riverUpstream>;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(CAPTURED_AT) });
  fakeTimeoutSignals();
  upstream = riverUpstream();
  vi.stubGlobal('fetch', upstream.fetch);
  initNwsService();
  initNwpsService();
});

afterEach(() => {
  getNwpsService().dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The settled value or error, once `ms` have passed on the fake clock. */
async function settle<T>(call: Promise<T>, ms = 60_000): Promise<T> {
  const settled = call.catch((error: unknown) => error as T);
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}
const look = (id: string, signal?: AbortSignal) =>
  getNwpsService().getGauge(id, createMockContext(signal && { signal }));
const lookObserved = (id: string, signal?: AbortSignal) =>
  getNwpsService().getGauge(id, createMockContext(signal && { signal }), { includeObserved: true });
const nwpsPaths = () =>
  upstream.urls('nwps').map(({ pathname }) => pathname.replace('/nwps/v1/gauges/', ''));

describe('findGauges', () => {
  const find = (point: { latitude: number; longitude: number }, radiusKm: number) =>
    settle(getNwpsService().findGauges(point, radiusKm, createMockContext()), 0);

  it('lists the gauges in the circle nearest first, and sends NWPS nothing', async () => {
    const { gauges, timeZone } = await find(MIRABEL, 50);
    expect(gauges.map((g) => [g.gaugeId, g.distanceKm, g.bearing])).toEqual([
      ['MWEC1', 0, 'SW'],
      ['WDSC1', 2.6, 'NNW'],
      ['IRAC1', 3.8, 'W'],
    ]);
    expect(timeZone).toBe('America/Los_Angeles');
    expect(nwpsPaths()).toEqual([]);
  });

  it('asks for a slightly wider circle, then holds gauges to the radius asked for', async () => {
    // WDSC1 is 2.60 km away: inside the wider circle of a 2.59 km search, outside its own.
    expect((await find(MIRABEL, 2.59)).gauges.map((g) => g.gaugeId)).toEqual(['MWEC1']);
    expect((await find(MIRABEL, 2.61)).gauges.map((g) => g.gaugeId)).toEqual(['MWEC1', 'WDSC1']);
    expect(upstream.urls('map')[0]?.searchParams.get('distance')).toBe('2616');
  });

  it('orders gauges at one place by ID', async () => {
    const twin = { ...mapRow('observed', 'MWEC1'), gaugelid: 'AAAC1' };
    upstream.observed = [mapRow('observed', 'MWEC1'), twin];
    upstream.forecast = [];
    expect((await find(MIRABEL, 1)).gauges.map((g) => g.gaugeId)).toEqual(['AAAC1', 'MWEC1']);
  });

  it('returns none of the records the service places at 0, 0 and 1, 1', async () => {
    expect((await find({ latitude: 0.5, longitude: 0.5 }, 500)).gauges).toEqual([]);
  });

  it('measures across the 180th meridian', async () => {
    const { gauges } = await find({ latitude: 51.88, longitude: 179.5 }, 300);
    expect(gauges.map((g) => [g.gaugeId, g.distanceKm, g.bearing])).toEqual([
      ['ADKA2', 265.6, 'E'],
    ]);
  });

  it('answers without a time zone when NWS has none for the point', async () => {
    upstream.timeZone = undefined;
    const { gauges, timeZone } = await find(MIRABEL, 1);
    expect(gauges).toHaveLength(1);
    expect(timeZone).toBeUndefined();
  });

  it('fails when the map service does, rather than find nothing', async () => {
    upstream.map = () => json({}, 503);
    expect(
      await settle(getNwpsService().findGauges(MIRABEL, 50, createMockContext())),
    ).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });
});

describe('getGauge', () => {
  it('reads the record and its series, dating the forecast by the series', async () => {
    upstream.serve('MWEC1');
    expect(await settle(look('mwec1'), 0)).toMatchObject({
      source: 'nwps',
      timeZone: 'America/Los_Angeles',
      gauge: { highestForecast: { level: 61.19, issuedTime: '2026-12-27T16:36:00Z' } },
      series: { status: 'read', matchesRecord: true },
    });
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow/forecast']);
    // The record names its own zone.
    expect(upstream.urls('points')).toEqual([]);
  });

  it('gives each reader its own copy of a kept gauge', async () => {
    upstream.serve('MWEC1');
    const first = await settle(look('MWEC1'), 0);
    const kept = structuredClone(first);
    if (first.gauge.floodStages) Object.assign(first.gauge.floodStages, { minor: 1 });
    Object.assign(first.gauge.observed, { level: 1 });

    expect(await settle(look('MWEC1'), 0)).toEqual(kept);
    expect(nwpsPaths()).toHaveLength(2);
  });

  it('leaves the issuance unknown when the series is of another forecast', async () => {
    upstream.serve('AZAO3');
    expect(await settle(look('AZAO3'), 0)).toMatchObject({
      gauge: { highestForecast: { flow: 0.069, issuedTime: null } },
      series: { status: 'read', matchesRecord: false },
    });
  });

  it.each([
    ['ESLN8', 'no forecast'],
    ['ALSQ9', 'a gauge out of service'],
    ['BURC1', 'a forecast on a gauge out of service'],
  ])('asks for no series for %s: %s', async (id) => {
    upstream.serve(id, { series: false });
    expect(await settle(look(id), 0)).toMatchObject({ series: { status: 'not_requested' } });
    expect(nwpsPaths()).toEqual([id]);
  });

  it('looks up a time zone the record does not name', async () => {
    const record = gaugeRecord('ESLN8');
    record.timeZone = 'GMT0GMT';
    upstream.nwps.ESLN8 = () => json(record);
    upstream.timeZone = 'America/Chicago';
    expect(await settle(look('ESLN8'), 0)).toMatchObject({ timeZone: 'America/Chicago' });
    expect(upstream.urls('points')[0]?.pathname).toBe('/points/47.8686,-98.3575');
  });

  it.each([
    ['an empty answer', () => json(forecastSeries('WCLA3')), 'none', 2],
    ['an unknown gauge', UNKNOWN_GAUGE, 'none', 2],
    ['a rate limit', RATE_LIMITED, 'failed', 2],
    ['a 500, retried once', () => json({}, 500), 'failed', 3],
    ['an unusable body', () => json({ data: 'x' }), 'failed', 2],
    ['no answer', hang, 'failed', 2],
  ])('keeps the record when the series gets %s', async (_label, answer, status, requests) => {
    upstream.serve('MWEC1');
    upstream.nwps['MWEC1/stageflow/forecast'] = answer;
    expect(await settle(look('MWEC1'))).toMatchObject({
      source: 'nwps',
      gauge: { gaugeId: 'MWEC1', highestForecast: { level: 61.19, issuedTime: null } },
      series: { status },
    });
    expect(nwpsPaths()).toHaveLength(requests);
  });

  it.each([
    'MWEC1;',
    "MWEC1' OR '1'='1",
    '../gauges',
    'MWE C1',
    'ÀBCD1',
    'MWEC',
    'MWEC12',
    '1466800',
    'A'.repeat(80_000),
  ])('refuses %.20s without a request', async (id) => {
    expect(await settle(look(id), 0)).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'gauge_not_found' },
    });
    expect(upstream.fetch).not.toHaveBeenCalled();
  });
});

/** Each way NWPS can fail to give a gauge's record, and the requests it is given. */
const FAILURES = [
  ['a rate limit', RATE_LIMITED, 1, { rateLimited: true, retryAfterSec: 60 }],
  ['a 500', () => json({}, 500), 2, { rateLimited: false }],
  ['a 504', () => json({}, 504), 2, { rateLimited: false }],
  ['a refusal', () => json({}, 403), 1, { rateLimited: false }],
  ['no answer in time', hang, 2, { rateLimited: false }],
  [
    'a network failure',
    () => Promise.reject(new TypeError('fetch failed')),
    2,
    { rateLimited: false },
  ],
  ['a page instead of JSON', () => new Response('<!DOCTYPE html>'), 2, { rateLimited: false }],
  ['a record without readings', () => json({ lid: 'MWEC1' }), 1, { rateLimited: false }],
  // Not NWPS's words for an unknown gauge, so it says nothing about the gauge.
  [
    'a 404 from something else',
    () => json({ message: 'no route' }, 404),
    2,
    { rateLimited: false },
  ],
  ['a 404 that is no JSON', () => new Response('gone', { status: 404 }), 2, { rateLimited: false }],
] as const;

describe('getGauge when NWPS can not be read', () => {
  it.each(FAILURES)(
    'answers %s from the map service',
    async (_label, answer, requests, failure) => {
      upstream.nwps.MWEC1 = answer;
      const lookup = await settle(look('MWEC1'));
      expect(lookup).toMatchObject({
        source: 'map',
        failure,
        gauge: { gaugeId: 'MWEC1', highestForecast: { level: 60.61 } },
        timeZone: 'America/Los_Angeles',
      });
      expect(lookup).not.toHaveProperty('detail');
      expect(nwpsPaths()).toHaveLength(requests);
    },
  );

  it.each(FAILURES)(
    'keeps %s as the failure for an ID the map service lacks',
    async (_label, answer, _requests, { rateLimited }) => {
      upstream.nwps['11466800'] = answer;
      const error = (await settle(look('11466800'))) as unknown as {
        code: number;
        data?: { reason?: string; retryAfter?: number };
      };
      expect(upstream.urls('map')).toHaveLength(2);
      expect(error.code).not.toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe(rateLimited ? 'rate_limited' : undefined);
      if (rateLimited) {
        expect(error).toMatchObject({
          code: JsonRpcErrorCode.RateLimited,
          data: { retryAfter: 60 },
        });
      }
    },
  );

  it('keeps the NWPS failure when the map service fails too', async () => {
    upstream.nwps.MWEC1 = RATE_LIMITED;
    upstream.map = () => json({}, 500);
    expect(await settle(look('MWEC1'))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', gaugeId: 'MWEC1' },
    });
  });

  it('never falls back for a gauge NWPS says does not exist', async () => {
    upstream.nwps.MWEC1 = UNKNOWN_GAUGE;
    expect(await settle(look('MWEC1'), 0)).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'gauge_not_found', gaugeId: 'MWEC1' },
    });
    expect(upstream.urls('map')).toEqual([]);
  });

  it('answers for a gauge the map service has no position for, in UTC', async () => {
    upstream.nwps.NRSF1 = RATE_LIMITED;
    expect(await settle(look('NRSF1'))).toMatchObject({
      source: 'map',
      gauge: { gaugeId: 'NRSF1', position: null, observed: { level: 0.78 } },
      timeZone: undefined,
    });
    expect(upstream.urls('points')).toEqual([]);
  });

  it('treats a map record without a name as no record of the gauge', async () => {
    upstream.nwps.ACOM2 = RATE_LIMITED;
    expect(await settle(look('ACOM2'))).toMatchObject({ data: { reason: 'rate_limited' } });
  });

  it('answers a hang on both sides inside the call deadline', async () => {
    upstream.nwps.MWEC1 = hang;
    upstream.map = hang;
    const settled = look('MWEC1').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(55_000);
    expect(await settled).toMatchObject({ code: JsonRpcErrorCode.Timeout });
  });
});

describe('the caller leaving', () => {
  it.each([
    ['during the record', 0, () => (upstream.nwps.MWEC1 = hang)],
    [
      'during the series',
      0,
      () => {
        upstream.serve('MWEC1');
        upstream.nwps['MWEC1/stageflow/forecast'] = hang;
      },
    ],
    [
      'during the fallback',
      0,
      () => {
        upstream.nwps.MWEC1 = RATE_LIMITED;
        upstream.map = hang;
      },
    ],
    ['between attempts', 500, () => (upstream.nwps.MWEC1 = () => json({}, 500))],
  ])('is a cancellation %s, not a fallback', async (_label, waitMs, arrange) => {
    arrange();
    const controller = new AbortController();
    const settled = look('MWEC1', controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(waitMs);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await settled).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});

describe('the cache', () => {
  it('answers a repeat within 5 minutes without a request, in any case', async () => {
    upstream.serve('MWEC1');
    const first = await settle(look('MWEC1'), 0);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(await settle(look('mwec1'), 0)).toEqual(first);
    expect(nwpsPaths()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1);
    await settle(look('MWEC1'), 0);
    expect(nwpsPaths()).toHaveLength(4);
  });

  it('keeps an answer that there is no series', async () => {
    upstream.serve('MWEC1');
    upstream.nwps['MWEC1/stageflow/forecast'] = () => json(forecastSeries('WCLA3'));
    await settle(look('MWEC1'), 0);
    await settle(look('MWEC1'), 0);
    expect(nwpsPaths()).toHaveLength(2);
  });

  it.each([
    ['a failed record', () => (upstream.nwps.MWEC1 = () => json({ lid: 'MWEC1' })), 'map'],
    [
      'a failed series',
      () => (upstream.nwps['MWEC1/stageflow/forecast'] = () => json({ data: 'x' })),
      'nwps',
    ],
  ])('does not keep %s', async (_label, fail, source) => {
    upstream.serve('MWEC1');
    fail();
    expect(await settle(look('MWEC1'), 0)).toMatchObject({ source });

    upstream.serve('MWEC1');
    expect(await settle(look('MWEC1'), 0)).toMatchObject({ series: { status: 'read' } });
  });

  it('shares one load between callers, and one leaving does not end it for the other', async () => {
    let release = () => {};
    upstream.serve('MWEC1');
    upstream.nwps.MWEC1 = (signal) =>
      new Promise((resolve, reject) => {
        release = () => resolve(json(gaugeRecord('MWEC1')));
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    const leaving = new AbortController();
    const left = look('MWEC1', leaving.signal).catch((error: unknown) => error);
    const stayed = look('MWEC1');
    await vi.advanceTimersByTimeAsync(1_000);

    leaving.abort();
    expect(await left).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    release();
    expect(await stayed).toMatchObject({ source: 'nwps', series: { status: 'read' } });
    expect(nwpsPaths()).toHaveLength(2);
  });

  it('starts afresh after every caller has left', async () => {
    upstream.nwps.MWEC1 = hang;
    const leaving = new AbortController();
    const left = look('MWEC1', leaving.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    leaving.abort();
    await left;

    upstream.serve('MWEC1');
    expect(await settle(look('MWEC1'), 0)).toMatchObject({ source: 'nwps' });
  });
});

describe('the request limit', () => {
  /** Ten gauges without a forecast: one request each. */
  async function spendLimit() {
    for (let i = 0; i < 10; i++) {
      upstream.nwps[`TSTA${i}`] = () => json(gaugeRecord('ESLN8'));
      expect(await settle(look(`TSTA${i}`), 0)).toMatchObject({ source: 'nwps' });
    }
  }

  it('sends NWPS at most 10 requests in 5 minutes', async () => {
    await spendLimit();
    upstream.serve('MWEC1');
    expect(await settle(look('MWEC1'), 0)).toMatchObject({
      source: 'map',
      failure: { rateLimited: true, retryAfterSec: 300 },
    });
    expect(nwpsPaths()).toHaveLength(10);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await settle(look('MWEC1'), 0)).toMatchObject({ source: 'nwps' });
  });

  it('keeps the record when only the series is past the limit', async () => {
    upstream.serve('MWEC1');
    for (let i = 0; i < 9; i++) {
      upstream.nwps[`TSTA${i}`] = () => json(gaugeRecord('ESLN8'));
      await settle(look(`TSTA${i}`), 0);
    }
    expect(await settle(look('MWEC1'), 0)).toMatchObject({
      source: 'nwps',
      series: { status: 'failed', failure: { rateLimited: true, retryAfterSec: 300 } },
    });
  });

  it('tells a caller whose gauge the map service lacks how long to wait', async () => {
    await spendLimit();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(await settle(look('11466800'), 0)).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      message:
        'The NWS river API\'s limit of 10 requests in 5 minutes is reached, so gauge "11466800" could not be looked up. Retry in 200 seconds.',
      data: { reason: 'rate_limited', retryAfter: 200 },
    });
    expect(nwpsPaths()).toHaveLength(10);
  });

  it('waits for a slot about to open instead of falling back', async () => {
    await spendLimit();
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 3_000);
    upstream.serve('ESLN8', { series: false });
    expect(await settle(look('ESLN8'), 3_000)).toMatchObject({ source: 'nwps' });
  });

  it('lets a caller leave while waiting for a slot, its request never sent', async () => {
    await spendLimit();
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 3_000);
    upstream.serve('ESLN8', { series: false });
    const leaving = new AbortController();
    const left = look('ESLN8', leaving.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    leaving.abort();
    expect(await left).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(nwpsPaths()).toHaveLength(10);
    expect(upstream.urls('map')).toEqual([]);
  });

  it('pauses every gauge after a 429, then asks again', async () => {
    upstream.nwps.MWEC1 = RATE_LIMITED;
    await settle(look('MWEC1'), 0);
    upstream.serve('ESLN8', { series: false });
    expect(await settle(look('ESLN8'), 20_000)).toMatchObject({
      source: 'map',
      failure: { retryAfterSec: 60 },
    });
    expect(nwpsPaths()).toEqual(['MWEC1']);

    await vi.advanceTimersByTimeAsync(40_000);
    expect(await settle(look('ESLN8'), 0)).toMatchObject({ source: 'nwps' });
  });
});

describe('USGS cache aliasing and observed stageflow (#124)', () => {
  it('aliases USGS site-number lookups to canonical gaugeId in both directions', async () => {
    upstream.nwps['11466800'] = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['11466800/stageflow/forecast'] = () => json(forecastSeries('MWEC1'));

    const first = await settle(look('11466800'), 0);
    expect(first).toMatchObject({ source: 'nwps', gauge: { gaugeId: 'MWEC1' } });
    expect(nwpsPaths()).toEqual(['11466800', '11466800/stageflow/forecast']);

    // Canonical LID hits cache with 0 extra NWPS requests.
    const second = await settle(look('MWEC1'), 0);
    expect(second).toEqual(first);
    expect(nwpsPaths()).toEqual(['11466800', '11466800/stageflow/forecast']);

    // Reverse direction on a fresh service: canonical LID then USGS site number hits cache.
    getNwpsService().dispose();
    initNwpsService();
    upstream.fetch.mockClear();
    upstream.serve('MWEC1');
    const byLid = await settle(look('MWEC1'), 0);
    const byUsgs = await settle(look('11466800'), 0);
    expect(byUsgs).toEqual(byLid);
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow/forecast']);
  });

  it('replaces /stageflow/forecast with /stageflow when includeObserved is true on a forecast gauge', async () => {
    const sf = { ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') };
    upstream.nwps.MWEC1 = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['MWEC1/stageflow'] = () => json(sf);

    const result = (await settle(lookObserved('MWEC1'), 0)) as Record<string, unknown>;
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow']);
    expect(result).toMatchObject({
      source: 'nwps',
      gauge: { highestForecast: { level: 61.19, issuedTime: '2026-12-27T16:36:00Z' } },
      series: { status: 'read', matchesRecord: true },
      observed: {
        status: 'read',
        series: { main: 'level', levelUnit: 'ft', flowUnit: 'kcfs' },
      },
    });
    const observedPoints = (result.observed as { series: { points: { validTime: string }[] } })
      .series.points;
    expect(observedPoints).toHaveLength(2867);
    // Reversed newest-first.
    expect(observedPoints[0]?.validTime).toBe('2026-12-29T12:45:00Z');
    expect(observedPoints.at(-1)?.validTime).toBe('2026-11-29T14:15:00Z');
  });

  it('keeps series not_requested on a no-forecast gauge when includeObserved is true', async () => {
    upstream.nwps.ESLN8 = () => json(gaugeRecord('ESLN8'));
    upstream.nwps['ESLN8/stageflow'] = () => json(stageflowCapture('WDSC1'));

    const result = await settle(lookObserved('ESLN8'), 0);
    expect(nwpsPaths()).toEqual(['ESLN8', 'ESLN8/stageflow']);
    expect(result).toMatchObject({
      source: 'nwps',
      series: { status: 'not_requested' },
      observed: { status: 'read' },
    });
  });

  it('shares cache across plain and observed modes in both directions', async () => {
    const sf = { ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') };
    upstream.serve('MWEC1');
    upstream.nwps['MWEC1/stageflow'] = () => json(sf);

    // Plain first: 2 requests.
    await settle(look('MWEC1'), 0);
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow/forecast']);

    // Then observed: upgrades with ONLY 1 request (/stageflow).
    const upgraded = await settle(lookObserved('MWEC1'), 0);
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow/forecast', 'MWEC1/stageflow']);
    expect(upgraded).toMatchObject({ source: 'nwps', observed: { status: 'read' } });

    // Then plain again: 0 requests, observed stays not_requested.
    const plainAgain = await settle(look('MWEC1'), 0);
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow/forecast', 'MWEC1/stageflow']);
    expect(plainAgain).toMatchObject({ source: 'nwps', observed: { status: 'not_requested' } });
  });

  it('holds multiple 6-minute stageflow gauges under the 16 MiB cache budget without evicting', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    const blba = stageflowCapture('BLBA1');
    for (const id of ['BLBA1', 'BLBA2', 'BLBA3', 'BLBA4']) {
      const rec = { ...gaugeRecord('ESLN8'), lid: id, usgsId: '' };
      upstream.nwps[id] = () => json(rec);
      upstream.nwps[`${id}/stageflow`] = () => json(blba);
      await settle(lookObserved(id), 0);
    }
    expect(nwpsPaths()).toHaveLength(8);

    // Re-reading the first 6-minute gauge still hits cache (2 MiB would have evicted it after 2).
    const hit = await settle(lookObserved('BLBA1'), 0);
    expect(hit).toMatchObject({ source: 'nwps', observed: { status: 'read' } });
    expect(nwpsPaths()).toHaveLength(8);
  });

  it('does not cache a failed /stageflow on cold or upgrade loads', async () => {
    upstream.nwps.MWEC1 = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['MWEC1/stageflow'] = () => json({ observed: 'bad' });
    const coldFail = await settle(lookObserved('MWEC1'), 0);
    expect(coldFail).toMatchObject({
      source: 'nwps',
      series: { status: 'failed' },
      observed: { status: 'failed' },
    });

    // Retry succeeds because the failed load was not cached.
    upstream.nwps['MWEC1/stageflow'] = () =>
      json({ ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') });
    const coldRetry = await settle(lookObserved('MWEC1'), 0);
    expect(coldRetry).toMatchObject({
      source: 'nwps',
      series: { status: 'read' },
      observed: { status: 'read' },
    });

    // Upgrade failure preserves cached forecastSeries and does not cache the failure.
    getNwpsService().dispose();
    initNwpsService();
    upstream.fetch.mockClear();
    upstream.serve('MWEC1');
    await settle(look('MWEC1'), 0);
    upstream.nwps['MWEC1/stageflow'] = RATE_LIMITED;
    const upgradeFail = await settle(lookObserved('MWEC1'), 0);
    expect(upgradeFail).toMatchObject({
      source: 'nwps',
      series: { status: 'read' },
      observed: { status: 'failed', failure: { rateLimited: true, retryAfterSec: 60 } },
    });
    await vi.advanceTimersByTimeAsync(60_000);
    upstream.nwps['MWEC1/stageflow'] = () =>
      json({ ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') });
    const upgradeRetry = await settle(lookObserved('MWEC1'), 0);
    expect(upgradeRetry).toMatchObject({
      source: 'nwps',
      series: { status: 'read' },
      observed: { status: 'read' },
    });
  });

  it('propagates caller cancellation during /stageflow upgrade without degrading', async () => {
    upstream.serve('MWEC1');
    await settle(look('MWEC1'), 0);
    upstream.nwps['MWEC1/stageflow'] = hang;
    const controller = new AbortController();
    const pending = lookObserved('MWEC1', controller.signal).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(await pending).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});
