/**
 * @fileoverview Tests that each tool takes the names its sibling tools give the same input
 * (issue #116): an alias answers as its target does, a call with both is refused, and the
 * advertised schema names only the target.
 * @module tests/tools/input-aliases
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findStationsTool } from '@/mcp-server/tools/definitions/find-stations.tool.js';
import { getAlertTool } from '@/mcp-server/tools/definitions/get-alert.tool.js';
import { getForecastTool } from '@/mcp-server/tools/definitions/get-forecast.tool.js';
import { getObservationHistoryTool } from '@/mcp-server/tools/definitions/get-observation-history.tool.js';
import { getObservationsTool } from '@/mcp-server/tools/definitions/get-observations.tool.js';
import { getPointOutlooksTool } from '@/mcp-server/tools/definitions/get-point-outlooks.tool.js';
import { getRiverForecastTool } from '@/mcp-server/tools/definitions/get-river-forecast.tool.js';
import { getZoneForecastTool } from '@/mcp-server/tools/definitions/get-zone-forecast.tool.js';
import { searchAlertsTool } from '@/mcp-server/tools/definitions/search-alerts.tool.js';
import { searchStormReportsTool } from '@/mcp-server/tools/definitions/search-storm-reports.tool.js';
import { initNwpsService } from '@/services/nwps/nwps-service.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import { initOutlookService } from '@/services/outlooks/outlook-service.js';
import { initStormReportService } from '@/services/storm-reports/storm-report-service.js';

const mockFetch = vi.fn<(input: string | URL | Request) => Promise<Response>>();

const POINT = { latitude: 47.6062, longitude: -122.3321 };
const ALERT_ID = 'urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1';

/** Tool, the call by its own names, then the same call by each alias. */
const CALLS = [
  [
    getZoneForecastTool,
    { zone_id: 'WAZ315' },
    [{ zone: 'WAZ315' }, { forecast_zone: 'WAZ315' }, { forecastZone: 'WAZ315' }],
  ],
  [searchAlertsTool, { zone: 'WAC033' }, [{ zone_id: 'WAC033' }, { zoneId: 'WAC033' }]],
  [getAlertTool, { alert_id: ALERT_ID }, [{ id: ALERT_ID }, { identifier: ALERT_ID }]],
  [getObservationsTool, { station_id: 'KSEA' }, [{ station: 'KSEA' }]],
  [getObservationHistoryTool, { station_id: 'KSEA' }, [{ station: 'KSEA' }]],
  [
    getRiverForecastTool,
    { gauge_id: 'MWEC1' },
    [{ gaugeId: 'MWEC1' }, { gauge: 'MWEC1' }, { lid: 'MWEC1' }],
  ],
  ...[
    getForecastTool,
    getObservationsTool,
    findStationsTool,
    getPointOutlooksTool,
    getRiverForecastTool,
    searchStormReportsTool,
  ].map(
    (tool) =>
      [
        tool,
        POINT,
        [
          { lat: POINT.latitude, lon: POINT.longitude },
          { lat: POINT.latitude, lng: POINT.longitude },
          { latitude: POINT.latitude, long: POINT.longitude },
        ],
      ] as const,
  ),
] as const;

const ROWS = CALLS.flatMap(([tool, canonical, variants]) =>
  variants.map(
    (variant) => [tool.name, Object.keys(variant).join(' + '), tool, canonical, variant] as const,
  ),
);

/** Run a call and return its result beside the upstream URLs it asked for. */
async function run(tool: (typeof CALLS)[number][0], args: Record<string, unknown>) {
  mockFetch.mockClear();
  const pending = runToolContract(tool as typeof getAlertTool, args as never);
  await vi.advanceTimersByTimeAsync(60_000);
  const result = await pending;
  return { result, urls: mockFetch.mock.calls.map(([input]) => String(input)) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  // The input a request carries is what an alias must reach; a 404 settles every tool.
  mockFetch.mockImplementation(async () => new Response('{}', { status: 404 }));
  initNwsService();
  initNwpsService();
  initOutlookService();
  initStormReportService();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('names carried over from a sibling tool (issue #116)', () => {
  it.each(ROWS)('%s takes %s as its own names', async (_name, _alias, tool, canonical, variant) => {
    const expected = await run(tool, canonical);
    const actual = await run(tool, variant);

    expect(expected.urls.length).toBeGreaterThan(0);
    expect(actual).toEqual(expected);
  });

  it.each(ROWS)(
    '%s refuses %s beside the name it stands for',
    async (_name, _alias, tool, canonical, variant) => {
      const { result, urls } = await run(tool, { ...variant, ...canonical });

      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(urls).toEqual([]);
    },
  );

  it('advertises none of the aliases', () => {
    for (const [tool] of CALLS) {
      const { properties } = z.toJSONSchema(tool.input, { io: 'input' });
      const aliases = Object.keys(tool.inputAliases ?? {});
      expect(aliases.length).toBeGreaterThan(0);
      expect(aliases.filter((alias) => alias in (properties ?? {}))).toEqual([]);
    }
  });
});
