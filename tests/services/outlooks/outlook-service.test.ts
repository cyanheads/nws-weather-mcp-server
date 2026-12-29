/**
 * @fileoverview Tests for OutlookService orchestration: 4-state coverage classification,
 * conditional NWS States Borders query, cached best-effort metadata lookups, coastal hit
 * preservation, partial vs total failure semantics, and caller cancellation propagation.
 * @module tests/services/outlooks/outlook-service
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initNwsService } from '@/services/nws/nws-service.js';
import { getOutlookService, initOutlookService } from '@/services/outlooks/outlook-service.js';
import { fakeTimeoutSignals } from '../../helpers/fake-timeout-signals.js';

function fixtureJson(name: string): string {
  return readFileSync(new URL(`../../fixtures/outlooks/${name}`, import.meta.url), 'utf8');
}

const EMPTY_IDENTIFY = JSON.stringify({ results: [] });

type RouteResponder = (url: URL, init?: RequestInit) => Response | Promise<Response>;

const mockFetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
const recordedUrls: string[] = [];

function installRouter(handler: RouteResponder): void {
  recordedUrls.length = 0;
  mockFetch.mockImplementation(async (input, init) => {
    const rawUrl = String(input);
    recordedUrls.push(rawUrl);
    return await handler(new URL(rawUrl), init);
  });
}

function pointsResponse(timeZone: string): Response {
  return new Response(
    JSON.stringify({
      properties: {
        cwa: 'SEW',
        gridId: 'SEW',
        gridX: 124,
        gridY: 67,
        forecast: 'https://api.weather.gov/gridpoints/SEW/124,67/forecast',
        forecastHourly: 'https://api.weather.gov/gridpoints/SEW/124,67/forecast/hourly',
        forecastGridData: 'https://api.weather.gov/gridpoints/SEW/124,67',
        observationStations: 'https://api.weather.gov/gridpoints/SEW/124,67/stations',
        forecastZone: 'https://api.weather.gov/zones/forecast/WAZ315',
        county: 'https://api.weather.gov/zones/county/WAC033',
        fireWeatherZone: 'https://api.weather.gov/zones/fire/WAZ654',
        timeZone,
        relativeLocation: { properties: { city: 'Seattle', state: 'WA' } },
      },
    }),
  );
}

function metaQueryFeature(attrs: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({ exceededTransferLimit: true, features: [{ attributes: attrs }] }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  fakeTimeoutSignals();
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  initNwsService();
  initOutlookService();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function runWithTimers<T>(promise: Promise<T>): Promise<T> {
  const settled = promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await vi.advanceTimersByTimeAsync(60_000);
  const outcome = await settled;
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

describe('OutlookService', () => {
  it('classifies CONUS quiet point as none, caches metadata across calls, and skips state check on CPC-only calls', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'WA' } }] }));
      }
      if (url.pathname.endsWith('/SPC_wx_outlks/MapServer/1/query')) {
        return metaQueryFeature({
          valid: '202612291300',
          expire: '202612301200',
          issue: '202612291251',
        });
      }
      if (url.pathname.endsWith('/wpc_precip_hazards/MapServer/0/query')) {
        return metaQueryFeature({
          start_time: '2026-12-29 12:00:00',
          end_time: '2026-12-30 12:00:00',
          issue_time: '2026-12-29 08:21:00',
        });
      }
      if (url.pathname.endsWith('/wpc_wssi/MapServer/1/query')) {
        return metaQueryFeature({
          start_time: '12Z 2026/12/29',
          end_time: '12Z 2026/12/30',
          issue_time: '12Z 2026/12/29',
        });
      }
      if (url.pathname.endsWith('/SPC_firewx/MapServer/1/query')) {
        return metaQueryFeature({ valid: '202612291200', expire: '202612301200' });
      }
      if (url.pathname.endsWith('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      if (url.pathname.includes('/cpc_6_10_day_outlk/')) {
        return new Response(fixtureJson('seattle-cpc-6-10.json'));
      }
      if (url.pathname.includes('/cpc_8_14_day_outlk/')) {
        return new Response(fixtureJson('seattle-cpc-8-14.json'));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const first = await runWithTimers(
      getOutlookService().getPointOutlooks(47.6062, -122.3321, undefined, createMockContext()),
    );
    expect(first.timeZone).toBe('America/Los_Angeles');
    expect(first.severe?.status).toBe('none');
    expect(first.severe?.periods[0]).toMatchObject({
      period: 'Day 1',
      category: null,
      validStart: '2026-12-29T13:00:00Z',
      validEnd: '2026-12-30T12:00:00Z',
      issuedAt: '2026-12-29T12:51:00Z',
    });
    // Days 5–8 have no time columns — never queried
    expect(recordedUrls.some((u) => u.includes('/SPC_wx_outlks/MapServer/22/query'))).toBe(false);
    expect(first.excessiveRain?.status).toBe('none');
    expect(first.excessiveRain?.periods[0]?.validStart).toBe('2026-12-29T12:00:00Z');
    expect(first.winter?.status).toBe('none');
    expect(first.winter?.periods[0]?.validEnd).toBe('2026-12-30T12:00:00Z');
    expect(first.fire?.status).toBe('none');
    expect(first.fire?.periods[0]).toMatchObject({
      validStart: '2026-12-29T12:00:00Z',
      validEnd: '2026-12-30T12:00:00Z',
      issuedAt: null,
    });
    expect(first.extended?.status).toBe('active');
    expect(first.monthly).toBeUndefined();
    expect(first.seasonal).toBeUndefined();

    const stateBorderUrl = recordedUrls.find((u) => u.includes('/nws_reference_map/MapServer/3/'));
    expect(stateBorderUrl).toBeDefined();
    expect(new URL(stateBorderUrl ?? '').searchParams.get('outFields')).toBe('state');

    const metadataQueriesFirst = recordedUrls.filter(
      (u) => u.includes('/vector/rest/services/') && u.endsWith('f=json') && u.includes('/query?'),
    );
    expect(metadataQueriesFirst.length).toBe(21);
    for (const metaUrl of metadataQueriesFirst) {
      const where = new URL(metaUrl).searchParams.get('where') ?? '';
      expect(where).toMatch(/^(?:valid|start_time) IS NOT NULL$/);
    }

    // Second CONUS call reuses cached metadata (0 new layer metadata queries)
    recordedUrls.length = 0;
    await runWithTimers(
      getOutlookService().getPointOutlooks(45.52, -122.67, undefined, createMockContext()),
    );
    const metadataQueriesSecond = recordedUrls.filter(
      (u) => u.includes('/vector/rest/services/') && u.includes('/query?'),
    );
    expect(metadataQueriesSecond).toEqual([]);

    // CPC-only call skips both nws_reference_map layer 3 and api.weather.gov /points
    recordedUrls.length = 0;
    const cpcOnly = await runWithTimers(
      getOutlookService().getPointOutlooks(47.6062, -122.3321, ['extended'], createMockContext()),
    );
    expect(cpcOnly.extended?.status).toBe('active');
    expect(recordedUrls.some((u) => u.includes('/nws_reference_map/'))).toBe(false);
    expect(recordedUrls.some((u) => new URL(u).hostname === 'api.weather.gov')).toBe(false);
  });

  it('classifies Alaska/Hawaii CONUS services as not_issued while keeping CPC active, and handles /points 500 on territories', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Server Error', { status: 500 });
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'AK' } }] }));
      }
      if (url.pathname.includes('/cpc_6_10_day_outlk/')) {
        return new Response(fixtureJson('anchorage-cpc-6-10.json'));
      }
      if (url.pathname.includes('/cpc_8_14_day_outlk/')) {
        return new Response(fixtureJson('seattle-cpc-8-14.json'));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const ak = await runWithTimers(
      getOutlookService().getPointOutlooks(61.2181, -149.9003, undefined, createMockContext()),
    );
    expect(ak.timeZone).toBeNull();
    expect(ak.severe).toEqual({ status: 'not_issued', periods: [] });
    expect(ak.excessiveRain).toEqual({ status: 'not_issued', periods: [] });
    expect(ak.winter).toEqual({ status: 'not_issued', periods: [] });
    expect(ak.fire).toEqual({ status: 'not_issued', periods: [] });
    expect(ak.extended?.status).toBe('active');
    expect(ak.extended?.periods[0]?.temperature).toEqual({
      category: 'Normal',
      probabilityPercent: 36,
    });
    // No metadata queries should run for not_issued outlooks
    expect(
      recordedUrls.filter((u) => u.includes('/vector/rest/services/') && u.includes('/query?')),
    ).toEqual([]);
  });

  it('preserves real polygon hits over coastal water even when state border query is empty', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Not Found', { status: 404 });
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      if (url.pathname.includes('/SPC_wx_outlks/MapServer/identify')) {
        return new Response(fixtureJson('monterey-spc-wx.json'));
      }
      if (url.pathname.includes('/wpc_precip_hazards/MapServer/identify')) {
        return new Response(fixtureJson('monterey-wpc-ero.json'));
      }
      if (url.pathname.includes('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const res = await runWithTimers(
      getOutlookService().getPointOutlooks(36.7, -122.0, undefined, createMockContext()),
    );
    expect(res.severe?.status).toBe('active');
    expect(res.severe?.periods[0]?.category).toBe('TSTM');
    expect(res.excessiveRain?.status).toBe('active');
    expect(res.excessiveRain?.periods[0]?.risk).toBe('Moderate (At Least 40%)');
    // Zero-hit CONUS services over water become not_issued
    expect(res.winter?.status).toBe('not_issued');
    expect(res.fire?.status).toBe('not_issued');
    expect(res.extended?.status).toBe('not_issued');
  });

  it('marks zero-hit CONUS outlooks unread when state check fails, without affecting active or CPC outlooks', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Chicago');
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response('Unavailable', { status: 503 });
      }
      if (url.pathname.includes('/SPC_wx_outlks/MapServer/identify')) {
        return new Response(fixtureJson('monterey-spc-wx.json'));
      }
      if (url.pathname.includes('/cpc_6_10_day_outlk/')) {
        return new Response(fixtureJson('seattle-cpc-6-10.json'));
      }
      if (url.pathname.includes('/cpc_8_14_day_outlk/')) {
        return new Response(fixtureJson('seattle-cpc-8-14.json'));
      }
      if (url.pathname.includes('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const res = await runWithTimers(
      getOutlookService().getPointOutlooks(39.295, -98.047, undefined, createMockContext()),
    );
    expect(res.severe?.status).toBe('active');
    expect(res.extended?.status).toBe('active');
    expect(res.excessiveRain?.status).toBe('unread');
    expect(res.winter?.status).toBe('unread');
    expect(res.fire?.status).toBe('unread');
    expect(res.unreadNotices.join(' ')).toContain('contiguous US');
  });

  it('degrades failed metadata lookups to null times without marking CONUS none outlooks unread', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Chicago');
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'KS' } }] }));
      }
      if (url.pathname.includes('/SPC_firewx/MapServer/identify')) {
        return new Response(fixtureJson('kansas-dummy-spc-firewx.json'));
      }
      if (url.pathname.includes('/query')) {
        return new Response('Outage', { status: 503 });
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const res = await runWithTimers(
      getOutlookService().getPointOutlooks(39.295, -98.047, ['fire'], createMockContext()),
    );
    expect(res.fire?.status).toBe('none');
    expect(res.fire?.periods).toHaveLength(8);
    expect(res.fire?.periods[0]).toEqual({
      period: 'Day 1',
      windRhRisk: null,
      dryThunderstormRisk: null,
      validStart: null,
      validEnd: null,
      issuedAt: null,
    });
    expect(res.unreadNotices).toEqual([]);
  });

  it('handles partial service failure as unread with notice, and throws on total service failure', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      if (url.pathname.includes('/SPC_wx_outlks/')) {
        return new Response('Bad Gateway', { status: 502 });
      }
      if (url.pathname.includes('/cpc_mthly_temp_outlk/')) {
        return new Response(fixtureJson('seattle-cpc-monthly-temp.json'));
      }
      if (url.pathname.includes('/cpc_mthly_precip_outlk/')) {
        return new Response('Bad Gateway', { status: 502 });
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const partial = await runWithTimers(
      getOutlookService().getPointOutlooks(
        47.6062,
        -122.3321,
        ['severe', 'monthly'],
        createMockContext(),
      ),
    );
    expect(partial.severe).toEqual({ status: 'unread', periods: [] });
    expect(partial.monthly).toEqual({
      status: 'active',
      validSeason: 'Jan 2027',
      issuedDate: '2026-12-17',
      temperature: { category: 'Above', probabilityPercent: 50 },
      precipitation: null,
    });
    expect(partial.unreadNotices.join(' ')).toContain('severe');
    expect(partial.unreadNotices.join(' ')).toContain('monthly precipitation');

    // Total failure: every requested service fails → throws underlying McpError
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      return new Response('Bad Gateway', { status: 502 });
    });

    await expect(
      runWithTimers(
        getOutlookService().getPointOutlooks(
          47.6062,
          -122.3321,
          ['severe', 'winter'],
          createMockContext(),
        ),
      ),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });

  it('shares in-flight metadata lookups across concurrent callers via getOrLoad and degrades stalled metadata on best-effort timeout', async () => {
    let resolveDay1Meta: ((response: Response) => void) | undefined;
    let day1MetaCalls = 0;

    installRouter((url, init) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'WA' } }] }));
      }
      if (url.pathname.endsWith('/wpc_wssi/MapServer/1/query')) {
        day1MetaCalls++;
        return new Promise<Response>((resolve, reject) => {
          resolveDay1Meta = resolve;
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
      }
      if (url.pathname.endsWith('/wpc_wssi/MapServer/2/query')) {
        // Stalls until the 8s best-effort deadline fires — must degrade to null, never throw.
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        });
      }
      if (url.pathname.includes('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const p1 = getOutlookService().getPointOutlooks(
      47.6062,
      -122.3321,
      ['winter'],
      createMockContext(),
    );
    const p2 = getOutlookService().getPointOutlooks(
      45.52,
      -122.67,
      ['winter'],
      createMockContext(),
    );

    // Let identify + state check settle so both callers hit the shared Day 1 metadata load.
    await vi.advanceTimersByTimeAsync(100);
    expect(day1MetaCalls).toBe(1);
    resolveDay1Meta?.(
      metaQueryFeature({
        start_time: '12Z 2026/12/29',
        end_time: '12Z 2026/12/30',
        issue_time: '12Z 2026/12/29',
      }),
    );

    // Advance past best-effort timeout so stalled Day 2 metadata degrades cleanly.
    await vi.advanceTimersByTimeAsync(20_000);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(day1MetaCalls).toBe(1);
    expect(r1.winter?.status).toBe('none');
    expect(r2.winter?.status).toBe('none');
    expect(r1.winter?.periods[0]?.validStart).toBe('2026-12-29T12:00:00Z');
    expect(r2.winter?.periods[0]?.validStart).toBe('2026-12-29T12:00:00Z');
    expect(r1.winter?.periods[1]?.validStart).toBeNull();
  });

  it('propagates caller cancellation immediately as RequestCancelled', async () => {
    const controller = new AbortController();
    installRouter(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );

    const ctx = createMockContext({ signal: controller.signal });
    const pending = getOutlookService().getPointOutlooks(47.6062, -122.3321, ['severe'], ctx);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});
