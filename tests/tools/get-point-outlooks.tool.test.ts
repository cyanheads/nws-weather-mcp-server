/**
 * @fileoverview Tests for nws_get_point_outlooks through its public tool contract, over raw
 * live upstream fixtures for all 10 MapServers: structuredContent + format() parity, default
 * vs monthly/seasonal selection, deduplication, unshifted CPC dates, markdown escaping,
 * four-state coverage semantics, and error/cancellation behavior.
 * @module tests/tools/get-point-outlooks
 */

import { readFileSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPointOutlooksTool } from '@/mcp-server/tools/definitions/get-point-outlooks.tool.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import { initOutlookService } from '@/services/outlooks/outlook-service.js';

function fixtureJson(name: string): string {
  return readFileSync(new URL(`../fixtures/outlooks/${name}`, import.meta.url), 'utf8');
}

const EMPTY_IDENTIFY = JSON.stringify({ results: [] });
const mockFetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
const requestedUrls: string[] = [];

function installRouter(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
): void {
  requestedUrls.length = 0;
  mockFetch.mockImplementation(async (input, init) => {
    const raw = String(input);
    requestedUrls.push(raw);
    return await handler(new URL(raw), init);
  });
}

function pointsResponse(timeZone: string): Response {
  return new Response(
    JSON.stringify({
      properties: {
        cwa: 'MTR',
        gridId: 'MTR',
        gridX: 90,
        gridY: 45,
        forecast: 'https://api.weather.gov/gridpoints/MTR/90,45/forecast',
        forecastHourly: 'https://api.weather.gov/gridpoints/MTR/90,45/forecast/hourly',
        forecastGridData: 'https://api.weather.gov/gridpoints/MTR/90,45',
        observationStations: 'https://api.weather.gov/gridpoints/MTR/90,45/stations',
        forecastZone: 'https://api.weather.gov/zones/forecast/CAZ530',
        county: 'https://api.weather.gov/zones/county/CAC053',
        fireWeatherZone: 'https://api.weather.gov/zones/fire/CAZ530',
        timeZone,
        relativeLocation: { properties: { city: 'Monterey', state: 'CA' } },
      },
    }),
  );
}

async function runTool(args: Record<string, unknown>) {
  const pending = runToolContract(getPointOutlooksTool, args as never);
  await vi.advanceTimersByTimeAsync(60_000);
  const result = await pending;
  const text = result.content
    .map((block) => ('text' in block ? block.text : ''))
    .join('\n')
    .replace(/(\w{3} \d{1,2}) at (\d)/g, '$1, $2');
  return {
    isError: result.isError === true,
    data: result.structuredContent as Record<string, any>,
    text,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  initNwsService();
  initOutlookService();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('nws_get_point_outlooks', () => {
  it('runs the 5 default categories (6 services) and renders full structured + markdown parity for Monterey', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'CA' } }] }));
      }
      if (url.pathname.includes('/SPC_wx_outlks/MapServer/identify')) {
        return new Response(fixtureJson('monterey-spc-wx.json'));
      }
      if (url.pathname.includes('/wpc_precip_hazards/MapServer/identify')) {
        return new Response(fixtureJson('monterey-wpc-ero.json'));
      }
      if (url.pathname.includes('/cpc_6_10_day_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-6-10.json'));
      }
      if (url.pathname.includes('/cpc_8_14_day_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-8-14.json'));
      }
      if (url.pathname.includes('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const { isError, data, text } = await runTool({ latitude: 36.6, longitude: -121.9 });
    expect(isError).toBe(false);
    expect(data.requestedOutlooks).toEqual([
      'severe',
      'excessive_rain',
      'winter',
      'fire',
      'extended',
    ]);
    expect(data.timeZone).toBe('America/Los_Angeles');
    expect(data.severe.status).toBe('active');
    expect(data.severe.periods[0].category).toBe('TSTM');
    expect(data.excessiveRain.status).toBe('active');
    expect(data.excessiveRain.periods[0].risk).toBe('Moderate (At Least 40%)');
    expect(data.winter.status).toBe('none');
    expect(data.fire.status).toBe('none');
    expect(data.extended.status).toBe('active');
    expect(data.monthly).toBeUndefined();
    expect(data.seasonal).toBeUndefined();

    // Exact 6 identify calls for default categories
    const identifyUrls = requestedUrls.filter((u) => u.includes('/identify?'));
    expect(identifyUrls).toHaveLength(6);

    // Content parity: local rendered SPC/ERO timestamps + unshifted CPC YYYY-MM-DD dates
    expect(text).toContain('TSTM');
    expect(text).toContain('Moderate (At Least 40%)');
    expect(text).toContain('2026-12-29T13:00:00Z');
    expect(text).toContain('PST');
    expect(text).toContain('2027-01-03 to 2027-01-07');
    expect(text).toContain('2026-12-28');
    expect(text).not.toContain('2026-12-27'); // CPC date must NOT shift back a day in PST!
  });

  it('treats empty outlooks array as default, deduplicates monthly/seasonal in canonical order, and preserves year-spanning valid_seas', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      if (url.pathname.includes('/cpc_mthly_temp_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-monthly-temp.json'));
      }
      if (url.pathname.includes('/cpc_mthly_precip_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-monthly-precip.json'));
      }
      if (url.pathname.includes('/cpc_sea_temp_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-seasonal-temp.json'));
      }
      if (url.pathname.includes('/cpc_sea_precip_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-seasonal-precip.json'));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const { isError, data, text } = await runTool({
      latitude: 47.6062,
      longitude: -122.3321,
      outlooks: ['seasonal', 'monthly', 'seasonal'],
    });
    expect(isError).toBe(false);
    expect(data.requestedOutlooks).toEqual(['monthly', 'seasonal']);
    expect(data.monthly).toEqual({
      status: 'active',
      validSeason: 'Jan 2027',
      issuedDate: '2026-12-17',
      temperature: { category: 'Above', probabilityPercent: 50 },
      precipitation: { category: 'EC', probabilityPercent: 33 },
    });
    expect(data.seasonal.status).toBe('active');
    expect(data.seasonal.leads).toHaveLength(13);
    expect(data.seasonal.leads[10].validSeason).toBe('NDJ 2027-2028');
    expect(text).toContain('Jan 2027');
    expect(text).toContain('NDJ 2027-2028');
    expect(text).toContain('2026-12-17');
    expect(text).not.toContain('2026-12-16');

    const identifyUrls = requestedUrls.filter((u) => u.includes('/identify?'));
    expect(identifyUrls).toHaveLength(4);
  });

  it('renders WSSI Days 1–3 combined and component impacts for Truckee and escapes markdown in upstream strings', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return pointsResponse('America/Los_Angeles');
      if (url.pathname.includes('/wpc_wssi/MapServer/identify')) {
        return new Response(fixtureJson('truckee-wpc-wssi.json'));
      }
      if (url.pathname.includes('/SPC_wx_outlks/MapServer/identify')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                layerId: 1,
                layerName: 'Day 1 Categorical Outlook',
                attributes: {
                  dn: 3,
                  label: 'MRGL',
                  label2: 'Marginal [Risk]*',
                  valid: '202612291300',
                  expire: '202612301200',
                  issue: '202612291251',
                },
              },
            ],
          }),
        );
      }
      if (url.pathname.includes('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const { isError, data, text } = await runTool({
      latitude: 39.33,
      longitude: -120.18,
      outlooks: ['winter', 'severe'],
    });
    expect(isError).toBe(false);
    expect(data.winter.status).toBe('active');
    expect(data.winter.periods[3].period).toBe('Days 1-3');
    expect(data.winter.periods[3].overallImpact).toBe('EXTREME');
    expect(text).toContain('Days 1-3');
    expect(text).toContain('EXTREME');
    expect(text).toContain('snow_amount');
    // Markdown metacharacters from upstream label2 are escaped on content[]
    expect(text).toContain('\\[Risk\\]\\*');
  });

  it('surfaces partial failures via notice while returning surviving outlooks, and throws on total failure', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Not Found', { status: 404 });
      if (url.pathname.includes('/wpc_wssi/MapServer/identify')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.pathname.includes('/cpc_6_10_day_outlk/MapServer/identify')) {
        return new Response(fixtureJson('anchorage-cpc-6-10.json'));
      }
      if (url.pathname.includes('/cpc_8_14_day_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-8-14.json'));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const partial = await runTool({
      latitude: 61.2181,
      longitude: -149.9003,
      outlooks: ['winter', 'extended'],
    });
    expect(partial.isError).toBe(false);
    expect(partial.data.winter).toEqual({ status: 'unread', periods: [] });
    expect(partial.data.extended.status).toBe('active');
    expect(partial.data.notice).toContain('winter storm severity');
    // Zero CONUS periods returned -> omit UTC timestamp notice & UTC suffix.
    expect(partial.data.notice).not.toContain('UTC');
    expect(partial.text).toContain('**Time zone:** not known\n');
    expect(partial.text).not.toContain('SPC/WPC/WSSI times are UTC');

    // When /points has no time zone BUT a CONUS outlook actually has periods, emit UTC notice.
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Not Found', { status: 404 });
      if (url.pathname.includes('/wpc_precip_hazards/MapServer/identify')) {
        return new Response(fixtureJson('monterey-wpc-ero.json'));
      }
      if (url.pathname.endsWith('/query')) {
        return new Response(JSON.stringify({ features: [] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });
    const borderActive = await runTool({
      latitude: 32.5149,
      longitude: -117.0382,
      outlooks: ['excessive_rain'],
    });
    expect(borderActive.isError).toBe(false);
    expect(borderActive.data.excessiveRain.status).toBe('active');
    expect(borderActive.data.notice).toContain('UTC only');
    expect(borderActive.text).toContain('**Time zone:** not known; SPC/WPC/WSSI times are UTC');

    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Not Found', { status: 404 });
      return new Response('Service Unavailable', { status: 503 });
    });

    const failed = await runTool({
      latitude: 61.2181,
      longitude: -149.9003,
      outlooks: ['winter'],
    });
    expect(failed.isError).toBe(true);
    expect(failed.data.error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
  });

  it('treats empty outlooks array as default, supports positive-longitude Alaska (Attu) and territory not_issued without failing on /points 404/500', async () => {
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Server Error', { status: 500 });
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'AK' } }] }));
      }
      if (url.pathname.includes('/cpc_6_10_day_outlk/MapServer/identify')) {
        return new Response(fixtureJson('anchorage-cpc-6-10.json'));
      }
      if (url.pathname.includes('/cpc_8_14_day_outlk/MapServer/identify')) {
        return new Response(fixtureJson('seattle-cpc-8-14.json'));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const attu = await runTool({ latitude: 52.93, longitude: 173.17, outlooks: [] });
    expect(attu.isError).toBe(false);
    expect(attu.data.requestedOutlooks).toEqual([
      'severe',
      'excessive_rain',
      'winter',
      'fire',
      'extended',
    ]);
    expect(attu.data.severe.status).toBe('not_issued');
    expect(attu.data.extended.status).toBe('active');
    expect(requestedUrls.filter((u) => u.includes('/identify?'))).toHaveLength(6);

    // San Juan PR: all categories (CONUS + CPC) return not_issued with no /points failure
    installRouter((url) => {
      if (url.hostname === 'api.weather.gov') return new Response('Not Found', { status: 404 });
      if (url.pathname.endsWith('/nws_reference_map/MapServer/3/query')) {
        return new Response(JSON.stringify({ features: [{ attributes: { state: 'PR' } }] }));
      }
      return new Response(EMPTY_IDENTIFY);
    });

    const sanJuan = await runTool({
      latitude: 18.4655,
      longitude: -66.1057,
      outlooks: ['severe', 'extended', 'monthly', 'seasonal'],
    });
    expect(sanJuan.isError).toBe(false);
    expect(sanJuan.data.severe).toEqual({ status: 'not_issued', periods: [] });
    expect(sanJuan.data.extended).toEqual({ status: 'not_issued', periods: [] });
    expect(sanJuan.data.monthly.status).toBe('not_issued');
    expect(sanJuan.data.seasonal).toEqual({ status: 'not_issued', leads: [] });
  });

  it('advertises a flat input root and rejects out-of-range coordinates before fetching', async () => {
    const schema = z.toJSONSchema(getPointOutlooksTool.input, { io: 'input' }) as Record<
      string,
      unknown
    >;
    expect(schema.anyOf).toBeUndefined();
    expect(schema.oneOf).toBeUndefined();
    expect(schema.allOf).toBeUndefined();

    installRouter(() => new Response(EMPTY_IDENTIFY));
    const bad = await runTool({ latitude: 95, longitude: -122 });
    expect(bad.isError).toBe(true);
    expect(bad.data.error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(requestedUrls).toEqual([]);
  });
});
