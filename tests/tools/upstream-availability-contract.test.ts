/**
 * @fileoverview Wire-contract tests for how upstream availability failures reach
 * callers: marine forecast refusals (issues #38, #57), valid zones with no text forecast
 * and the point inside them (issues #40, #42), open-ocean points that 500 on every
 * request (issue #45), gridless land points (issue #47), a nearest station with
 * no current observation (issue #48), and an alert search at a point outside NWS
 * coverage (issue #58). Each case runs the real tool definition and
 * the real NWS service through `runToolContract` over a strict fetch fake, so the
 * 404 problem-type read, the retry loop, the zone-record probe, and the error
 * envelope are all exercised — nothing below the tool is mocked.
 * @module tests/tools/upstream-availability-contract
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  alaskaCoastalZoneRecordResponse,
  alertsResponse,
  coastalZoneForecastResponse,
  coastalZoneRecordResponse,
  forecastResponse,
  griddedMarinePointsResponse,
  gridlessLandPointsResponse,
  gridlessMarinePointsResponse,
  gulfOffshoreZoneRecordResponse,
  invalidGridpointProblem,
  invalidPointProblem,
  invalidZoneProblem,
  marineForecastNotSupportedProblem,
  multiPolygonZoneRecordResponse,
  notFoundProblem,
  nullGeometryZoneRecordResponse,
  observationResponse,
  offshoreZoneRecordResponse,
  outOfBoundsPointProblem,
  pointsResponse,
  polygonZoneRecordResponse,
  stationInfoResponse,
  stationsResponse,
  unexpectedProblem,
  zoneForecastResponse,
  zoneRecordList,
  zoneRecordResponse,
} from '../fixtures/nws-responses.js';

const API = 'https://api.weather.gov';
const MARINE_GRID = `${API}/gridpoints/PQR/74,145`;
/** The framework's hint for an upstream failure no declared reason or service hint covers. */
const REPEAT_LATER_HINT =
  'The upstream service is failing or unreachable, and nothing shows that this request was wrong. Wait a short time, then repeat the same call.';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/geo+json' },
  });
}

/** Every route answers each request with a fresh Response built from the body. */
function route(match: string, body: unknown, status = 200) {
  return { match, respond: () => json(body, status) };
}

/**
 * The two requests a served zone forecast adds (issue #84), routed: the zone's record
 * list, then its newest ZFP (public) or CWF (coastal), which answers 404 here, so the
 * forecast is served with a could-not-check notice. `urls` are in request order.
 */
function sourceCheck(zone: string, type: 'public' | 'coastal', location: string) {
  const urls = [
    `${API}/zones/forecast?id=${zone}&include_geometry=false`,
    `${API}/products/types/${type === 'public' ? 'ZFP' : 'CWF'}/locations/${location}/latest`,
  ] as const;
  return {
    urls,
    routes: [
      route(urls[0], zoneRecordList({ id: zone, type, gridIdentifier: location })),
      route(urls[1], notFoundProblem, 404),
    ],
  };
}

type Tools = typeof import('@/mcp-server/tools/definitions/index.js');
type ErrorEnvelope = {
  code: number;
  data?: { reason?: string; recovery?: { hint?: string }; [key: string]: unknown };
  message: string;
};

/** The error envelope from `structuredContent.error`, plus every text block joined. */
function errorOf(result: Awaited<ReturnType<typeof runToolContract>>) {
  expect(result.isError).toBe(true);
  const error = (result.structuredContent as { error: ErrorEnvelope }).error;
  const text = result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n');
  return { error, text };
}

/** Text of every content block of a success result. */
function textOf(result: Awaited<ReturnType<typeof runToolContract>>): string {
  expect(result.isError).toBeFalsy();
  return result.content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n');
}

function contractRecovery(
  definition: { errors?: readonly { reason: string; recovery: string }[] },
  reason: string,
): string | undefined {
  return definition.errors?.find((entry) => entry.reason === reason)?.recovery;
}

describe('upstream availability contract', () => {
  let tools: Tools;
  let http: FetchMockHarness;
  /** Backoff delays `withRetry` asked for, in order — the retry budget as observed. */
  let backoffDelays: number[];
  let origSetTimeout: typeof globalThis.setTimeout;

  beforeEach(async () => {
    // Fresh module graph per test: the service's /points cache is module state.
    vi.resetModules();
    const service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    tools = await import('@/mcp-server/tools/definitions/index.js');

    // Strict: an unrouted URL rejects, so no test can reach live NWS.
    http = createFetchMock();
    http.install();

    backoffDelays = [];
    origSetTimeout = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', ((fn: () => void, ms?: number) => {
      if (typeof ms === 'number' && ms >= 1000) backoffDelays.push(ms);
      return origSetTimeout(fn, 0);
    }) as typeof setTimeout);
  });

  afterEach(() => {
    http.restore();
    vi.stubGlobal('setTimeout', origSetTimeout);
    vi.unstubAllGlobals();
  });

  // -------------------------------------------------------------------------
  // #38 — marine forecasts
  // -------------------------------------------------------------------------

  describe('nws_get_forecast on marine coordinates', () => {
    it.each([
      { hourly: false, url: `${MARINE_GRID}/forecast` },
      { hourly: true, url: `${MARINE_GRID}/forecast/hourly` },
    ])(
      'turns a gridpoint MarineForecastNotSupported (hourly=$hourly) into marine_forecast_unsupported',
      async ({ hourly, url }) => {
        http.route(
          route(`${API}/points/46.2,-124.1`, griddedMarinePointsResponse),
          route(url, marineForecastNotSupportedProblem, 404),
        );

        const result = await runToolContract(tools.getForecastTool, {
          latitude: 46.2,
          longitude: -124.1,
          hourly,
        });
        const { error, text } = errorOf(result);
        const hint = contractRecovery(tools.getForecastTool, 'marine_forecast_unsupported');

        expect(error.code).toBe(JsonRpcErrorCode.NotFound);
        expect(error.data?.reason).toBe('marine_forecast_unsupported');
        expect(hint).toBeDefined();
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(error.message).toContain('PZZ251');
        expect(text).toContain(`Recovery: ${hint}`);
        expect(text).toContain('reason marine_forecast_unsupported');
        expect(http.calls.map((c) => c.request.url)).toEqual([`${API}/points/46.2,-124.1`, url]);
      },
    );

    it.each([
      { zone: 'PZZ251', points: griddedMarinePointsResponse },
      {
        zone: 'LMZ645',
        points: {
          properties: {
            ...griddedMarinePointsResponse.properties,
            forecastZone: `${API}/zones/forecast/LMZ645`,
          },
        },
      },
    ])(
      'names gridded marine zone $zone with forecastZone in data and the contract recovery (issue #82)',
      async ({ zone, points }) => {
        http.route(
          route(`${API}/points/46.2,-124.1`, points),
          route(`${MARINE_GRID}/forecast`, marineForecastNotSupportedProblem, 404),
        );

        const { error } = errorOf(
          await runToolContract(tools.getForecastTool, { latitude: 46.2, longitude: -124.1 }),
        );

        expect(error.message).toBe(
          `Coordinates (46.2, -124.1) are in marine zone ${zone}; NWS publishes no point forecast for marine areas.`,
        );
        expect(error.data).toMatchObject({ forecastZone: zone, latitude: 46.2, longitude: -124.1 });
        expect(error.data?.recovery?.hint).toBe(
          contractRecovery(tools.getForecastTool, 'marine_forecast_unsupported'),
        );
      },
    );

    it('fails a gridless marine point with marine_forecast_unsupported after one upstream call', async () => {
      http.route(route(`${API}/points/28,-90`, gridlessMarinePointsResponse));

      const result = await runToolContract(tools.getForecastTool, {
        latitude: 28,
        longitude: -90,
      });
      const { error, text } = errorOf(result);

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('marine_forecast_unsupported');
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getForecastTool, 'marine_forecast_unsupported'),
      );
      expect(error.message).toContain('GMZ056');
      expect(text).toContain('Recovery:');
      expect(http.calls).toHaveLength(1);
    });

    it('calls the gridless marine zone offshore, beyond the forecast grid (issue #82)', async () => {
      http.route(route(`${API}/points/28,-90`, gridlessMarinePointsResponse));

      const { error, text } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 28, longitude: -90 }),
      );
      const message =
        'Coordinates (28, -90) are in offshore marine zone GMZ056, beyond the NWS forecast grid; NWS publishes no point forecast for marine areas.';

      expect(error.message).toBe(message);
      expect(error.data).toMatchObject({ forecastZone: 'GMZ056', latitude: 28, longitude: -90 });
      expect(text).toContain(`Error: ${message}`);
      expect(http.calls).toHaveLength(1);
    });

    it('sends any marine zone to nws_get_zone_forecast, whose error routes it on (issues #82, #86)', () => {
      expect(contractRecovery(tools.getForecastTool, 'marine_forecast_unsupported')).toBe(
        'Call nws_get_zone_forecast with the marine zone in the message for its text forecast of wind and seas; for a zone it serves no zone forecast for, its error names the nws_get_office_discussion call that usually returns one. For a land forecast, retry nws_get_forecast with coordinates on nearby land; for marine hazards, use nws_search_alerts (by point, or by the marine zone code in the message).',
      );
    });

    it('reaches the coastal zone’s text forecast in one hop from the forecastZone in data (issue #82)', async () => {
      const check = sourceCheck('PZZ251', 'coastal', 'PQR');
      http.route(
        route(`${API}/points/46.2,-124.1`, griddedMarinePointsResponse),
        route(`${MARINE_GRID}/forecast`, marineForecastNotSupportedProblem, 404),
        route(`${API}/zones/forecast/PZZ251/forecast`, coastalZoneForecastResponse),
        ...check.routes,
      );

      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 46.2, longitude: -124.1 }),
      );
      const forecastZone = error.data?.forecastZone;
      expect(typeof forecastZone).toBe('string');
      const zone = await runToolContract(tools.getZoneForecastTool, {
        zone_id: String(forecastZone),
      });

      expect(zone.structuredContent).toMatchObject({
        zoneId: 'PZZ251',
        periods: [{ name: 'Today' }, { name: 'Tonight' }],
      });
      expect(textOf(zone)).toContain('Seas 3 to 5 ft');
      expect(http.calls.map((c) => c.request.url)).toEqual([
        `${API}/points/46.2,-124.1`,
        `${MARINE_GRID}/forecast`,
        `${API}/zones/forecast/PZZ251/forecast`,
        ...check.urls,
      ]);
    });

    it('still raises ServiceUnavailable for a land /points missing its grid URLs', async () => {
      http.route(
        route(`${API}/points/47.6,-122.3`, {
          properties: { ...pointsResponse.properties, type: 'land', forecast: null },
        }),
      );

      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 47.6, longitude: -122.3 }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.message).toContain('missing required URLs');
      expect(error.data?.reason).toBeUndefined();
    });

    it.each([
      { label: 'an InvalidPoint body', body: invalidPointProblem },
      { label: 'an empty body', body: {} },
    ])('keeps out_of_scope for a /points 404 with $label', async ({ body }) => {
      http.route(route(`${API}/points/51.5,-0.1`, body, 404));

      const { error, text } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 51.5, longitude: -0.1 }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('out_of_scope');
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getForecastTool, 'out_of_scope'),
      );
      expect(error.message).toContain('NWS only covers the US');
      expect(text).toContain('reason out_of_scope');
      expect(http.calls).toHaveLength(1);
    });

    it.each([
      { label: 'an InvalidGridpoint body', body: invalidGridpointProblem },
      { label: 'an untyped NotFound body', body: notFoundProblem },
      { label: 'no body', body: {} },
    ])('keeps the default not-found for a gridpoint 404 with $label', async ({ body }) => {
      http.route(
        route(`${API}/points/47.6,-122.3`, pointsResponse),
        route(pointsResponse.properties.forecast, body, 404),
      );

      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 47.6, longitude: -122.3 }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.message).toBe('Requested NWS resource not found.');
      expect(error.data?.reason).toBeUndefined();
    });

    it('still returns an inland forecast on both surfaces', async () => {
      http.route(
        route(`${API}/points/47.6,-122.3`, pointsResponse),
        route(pointsResponse.properties.forecast, forecastResponse),
      );

      const result = await runToolContract(tools.getForecastTool, {
        latitude: 47.6,
        longitude: -122.3,
      });

      expect(result.structuredContent).toMatchObject({
        location: { city: 'Seattle', forecastZone: 'WAZ558' },
        periods: [{ name: 'Today' }, { name: 'Tonight' }],
      });
      expect(textOf(result)).toContain('Forecast for Seattle, WA');
    });

    it('no longer names marine areas as valid input in its out_of_scope recovery', () => {
      const recovery = contractRecovery(tools.getForecastTool, 'out_of_scope');
      expect(recovery).not.toMatch(/adjacent marine areas/i);
      expect(recovery).toMatch(/do not cover marine areas/i);
    });
  });

  describe('station tools on marine coordinates', () => {
    it('gives nws_find_stations an empty list with its no-stations notice at a gridless point', async () => {
      http.route(route(`${API}/points/28,-90`, gridlessMarinePointsResponse));

      const result = await runToolContract(tools.findStationsTool, {
        latitude: 28,
        longitude: -90,
      });
      const structured = result.structuredContent as {
        notice?: string;
        shown: number;
        stations: unknown[];
        totalCount: number;
      };

      expect(structured.stations).toEqual([]);
      expect(structured.totalCount).toBe(0);
      expect(structured.shown).toBe(0);
      expect(structured.notice).toContain('No observation stations found');
      expect(structured.notice).not.toMatch(/adjacent marine areas/i);
      expect(textOf(result)).toContain(structured.notice!);
      expect(http.calls).toHaveLength(1);
    });

    it('gives nws_get_observations no_stations_nearby at a gridless point', async () => {
      http.route(route(`${API}/points/28,-90`, gridlessMarinePointsResponse));

      const { error, text } = errorOf(
        await runToolContract(tools.getObservationsTool, { latitude: 28, longitude: -90 }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('no_stations_nearby');
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getObservationsTool, 'no_stations_nearby'),
      );
      expect(text).toContain('Recovery:');
      expect(http.calls).toHaveLength(1);
    });

    it('still serves stations and observations at a gridded marine point', async () => {
      const freshObservation = {
        ...observationResponse,
        properties: { ...observationResponse.properties, timestamp: new Date().toISOString() },
      };
      http.route(
        route(`${API}/points/46.2,-124.1`, griddedMarinePointsResponse),
        route(`${MARINE_GRID}/stations`, stationsResponse),
        route(`${API}/stations/KSEA/observations/latest`, freshObservation),
      );

      const stations = await runToolContract(tools.findStationsTool, {
        latitude: 46.2,
        longitude: -124.1,
      });
      expect((stations.structuredContent as { stations: unknown[] }).stations).toHaveLength(3);

      const observations = await runToolContract(tools.getObservationsTool, {
        latitude: 46.2,
        longitude: -124.1,
      });
      expect(observations.structuredContent).toMatchObject({ stationId: 'KSEA' });
      expect(textOf(observations)).toContain('KSEA');
    });
  });

  // -------------------------------------------------------------------------
  // #47 — land points NWS serves no forecast grid for
  // -------------------------------------------------------------------------

  describe('gridless land points', () => {
    const PAGAN = `${API}/points/18.1072,145.7669`;

    it.each([{ hourly: false }, { hourly: true }])(
      'fails nws_get_forecast (hourly=$hourly) with no_forecast_grid after one upstream call',
      async ({ hourly }) => {
        http.route(route(PAGAN, gridlessLandPointsResponse));

        const { error, text } = errorOf(
          await runToolContract(tools.getForecastTool, {
            latitude: 18.1072,
            longitude: 145.7669,
            hourly,
          }),
        );
        const hint = contractRecovery(tools.getForecastTool, 'no_forecast_grid');

        expect(error.code).toBe(JsonRpcErrorCode.NotFound);
        expect(error.data?.reason).toBe('no_forecast_grid');
        expect(hint).toBeDefined();
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(error.data).toMatchObject({
          latitude: 18.1072,
          longitude: 145.7669,
          forecastZone: 'MPZ006',
        });
        expect(error.message).toContain('(18.1072, 145.7669)');
        expect(error.message).toContain('MPZ006');
        expect(text).toContain(`Recovery: ${hint}`);
        expect(text).toContain('reason no_forecast_grid');
        expect(http.calls).toHaveLength(1);
      },
    );

    it('declares no_forecast_grid as a service-thrown NotFound at notice severity, routed to nws_search_alerts', () => {
      const entry = tools.getForecastTool.errors?.find((e) => e.reason === 'no_forecast_grid');

      expect(entry).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        severity: 'notice',
        thrownBy: 'service',
      });
      expect(entry?.recovery).toContain('nws_search_alerts');
      expect(entry?.recovery).toMatch(/zone/);
    });

    it('names PPG ZFP then alerts for American Samoa gridless land points (issue #122)', async () => {
      const pagoPago = `${API}/points/-14.28,-170.7`;
      http.route(
        route(pagoPago, {
          ...gridlessLandPointsResponse,
          properties: {
            ...gridlessLandPointsResponse.properties,
            cwa: 'PPG',
            forecastZone: `${API}/zones/forecast/ASZ001`,
          },
        }),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: -14.28, longitude: -170.7 }),
      );
      const hint =
        'Call nws_get_office_discussion with sections ["ASZ001"] and office "PPG" with product_type "ZFP". For active hazards at this location, use nws_search_alerts with zone "ASZ001".';

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data).toMatchObject({
        reason: 'no_forecast_grid',
        latitude: -14.28,
        longitude: -170.7,
        forecastZone: 'ASZ001',
      });
      expect(error.data?.recovery?.hint).toBe(hint);
      expect(text).toContain('sections `["ASZ001"]` and office "PPG" with product_type "ZFP"');
      expect(http.calls).toHaveLength(1);
    });

    it('turns a gridpoint InvalidOffice 404 (e.g., FMZ035 PQW) into no_forecast_grid', async () => {
      const fais = `${API}/points/9.7631,140.5181`;
      const forecastUrl = `${API}/gridpoints/PQW/225,205/forecast`;
      http.route(
        route(fais, {
          properties: {
            ...pointsResponse.properties,
            cwa: 'PQW',
            gridId: 'PQW',
            gridX: 225,
            gridY: 205,
            forecast: forecastUrl,
            forecastHourly: `${API}/gridpoints/PQW/225,205/forecast/hourly`,
            forecastZone: `${API}/zones/forecast/FMZ035`,
          },
        }),
        route(
          forecastUrl,
          {
            type: 'https://api.weather.gov/problems/InvalidOffice',
            title: 'Invalid Office',
            status: 404,
            detail: 'Office pqw does not exist',
          },
          404,
        ),
      );

      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 9.7631, longitude: 140.5181 }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data).toMatchObject({
        reason: 'no_forecast_grid',
        latitude: 9.7631,
        longitude: 140.5181,
        forecastZone: 'FMZ035',
      });
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getForecastTool, 'no_forecast_grid'),
      );
    });

    it('caches the gridless land point, so a repeat call makes no request', async () => {
      http.route(route(PAGAN, gridlessLandPointsResponse));

      await runToolContract(tools.getForecastTool, { latitude: 18.1072, longitude: 145.7669 });
      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 18.1072, longitude: 145.7669 }),
      );

      expect(error.data?.reason).toBe('no_forecast_grid');
      expect(http.calls).toHaveLength(1);
    });

    it('gives nws_find_stations the gridless empty list and no-stations notice', async () => {
      http.route(route(PAGAN, gridlessLandPointsResponse));

      const result = await runToolContract(tools.findStationsTool, {
        latitude: 18.1072,
        longitude: 145.7669,
      });
      const structured = result.structuredContent as {
        notice?: string;
        shown: number;
        stations: unknown[];
        totalCount: number;
      };

      expect(structured.stations).toEqual([]);
      expect(structured.totalCount).toBe(0);
      expect(structured.shown).toBe(0);
      expect(structured.notice).toContain('No observation stations found');
      expect(textOf(result)).toContain(structured.notice!);
      expect(http.calls).toHaveLength(1);
    });

    it('gives nws_get_observations no_stations_nearby', async () => {
      http.route(route(PAGAN, gridlessLandPointsResponse));

      const { error, text } = errorOf(
        await runToolContract(tools.getObservationsTool, {
          latitude: 18.1072,
          longitude: 145.7669,
        }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('no_stations_nearby');
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getObservationsTool, 'no_stations_nearby'),
      );
      expect(text).toContain('Recovery:');
      expect(http.calls).toHaveLength(1);
    });

    it.each([
      { label: 'forecast', missing: { forecast: null } },
      { label: 'forecastHourly', missing: { forecastHourly: null } },
      { label: 'observationStations', missing: { observationStations: null } },
      { label: 'forecast and forecastHourly', missing: { forecast: null, forecastHourly: null } },
    ])('keeps ServiceUnavailable for a land /points missing only $label', async ({ missing }) => {
      http.route(
        route(`${API}/points/47.6,-122.3`, {
          properties: { ...pointsResponse.properties, type: 'land', ...missing },
        }),
      );

      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, { latitude: 47.6, longitude: -122.3 }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.message).toContain('missing required URLs');
      expect(error.data?.reason).toBeUndefined();
    });
  });

  describe('nws_get_zone_forecast on a marine zone', () => {
    const forecastUrl = (zone: string) => `${API}/zones/forecast/${zone}/forecast`;
    const recordUrl = (zone: string) => `${API}/zones/forecast/${zone}`;

    it('turns an offshore zone MarineForecastNotSupported into marine_forecast_unsupported naming its OFF by prefix, no probe (issue #86)', async () => {
      // The zone record is routed so a probe would be recorded: `http.calls` omits
      // requests the strict fake rejects as unhandled.
      http.route(
        route(forecastUrl('GMZ056'), marineForecastNotSupportedProblem, 404),
        route(recordUrl('GMZ056'), offshoreZoneRecordResponse),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'gmz056' }),
      );
      const hint =
        'Call nws_get_office_discussion with sections ["GMZ056"] and office "NT4" with product_type "OFF". For marine hazards, use nws_search_alerts with this zone code.';

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('marine_forecast_unsupported');
      expect(error.message).toBe(
        'Zone "GMZ056" is a marine zone NWS serves no zone forecast for; its text forecast is usually a segment of a marine product.',
      );
      expect(error.data?.recovery?.hint).toBe(hint);
      // The sections argument is a literal: content[] renders it as code, not \[escaped\].
      expect(text).toContain(
        'Recovery: Call nws_get_office_discussion with sections `["GMZ056"]` and office "NT4" with product_type "OFF".',
      );
      expect(http.calls.map((c) => c.request.url)).toEqual([forecastUrl('GMZ056')]);
    });

    it.each([
      { label: 'coastal', zone: 'LMZ645', record: coastalZoneRecordResponse },
      { label: 'offshore', zone: 'GMZ056', record: offshoreZoneRecordResponse },
    ])(
      'turns a NotFound 404 on a $label zone into marine_forecast_unsupported, with no point',
      async ({ zone, record }) => {
        http.route(route(forecastUrl(zone), notFoundProblem, 404), route(recordUrl(zone), record));

        const { error, text } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: zone }),
        );
        const hint = contractRecovery(tools.getZoneForecastTool, 'marine_forecast_unsupported');

        expect(error.code).toBe(JsonRpcErrorCode.NotFound);
        expect(error.data?.reason).toBe('marine_forecast_unsupported');
        expect(error.data?.zoneId).toBe(zone);
        // A point inside a marine zone is in the water, where nws_get_forecast refuses too.
        expect(error.data).not.toHaveProperty('latitude');
        expect(error.data).not.toHaveProperty('longitude');
        expect(error.message).toBe(
          `Zone "${zone}" is a marine zone NWS serves no zone forecast for; its text forecast is usually a segment of a marine product.`,
        );
        // Neither record carries a gridIdentifier, so nothing routes it: the contract recovery stands.
        expect(hint).toBeDefined();
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(text).toContain(`Recovery: ${hint}`);
        expect(text).toContain('reason marine_forecast_unsupported');
        // One forecast request, one record probe.
        expect(http.calls.map((c) => c.request.url)).toEqual([forecastUrl(zone), recordUrl(zone)]);
        expect(backoffDelays).toEqual([]);
      },
    );

    it.each([
      { label: 'an empty string', gridIdentifier: '' },
      { label: 'a number', gridIdentifier: 7 },
    ])(
      'keeps a coastal record whose gridIdentifier is $label marine, with the contract recovery',
      async ({ gridIdentifier }) => {
        // Only gridIdentifier is unreadable; the record's coastal type still marks it marine.
        const record = {
          ...coastalZoneRecordResponse,
          properties: { ...coastalZoneRecordResponse.properties, gridIdentifier },
        };
        http.route(
          route(forecastUrl('LMZ645'), notFoundProblem, 404),
          route(recordUrl('LMZ645'), record),
        );

        const { error, text } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: 'LMZ645' }),
        );
        const hint = contractRecovery(tools.getZoneForecastTool, 'marine_forecast_unsupported');

        expect(error.data?.reason).toBe('marine_forecast_unsupported');
        expect(hint).toBeDefined();
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(text).toContain(`Recovery: ${hint}`);
        // The record carries geometry, so a land reading would have offered its point.
        expect(error.data).not.toHaveProperty('latitude');
        expect(http.calls.map((c) => c.request.url)).toEqual([
          forecastUrl('LMZ645'),
          recordUrl('LMZ645'),
        ]);
      },
    );

    it('keeps a coastal gridIdentifier that is not a location token out of the recovery', async () => {
      const record = {
        properties: { ...alaskaCoastalZoneRecordResponse.properties, gridIdentifier: 'ST/O' },
      };
      http.route(
        route(forecastUrl('PKZ750'), notFoundProblem, 404),
        route(recordUrl('PKZ750'), record),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'PKZ750' }),
      );

      expect(error.data?.reason).toBe('marine_forecast_unsupported');
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getZoneForecastTool, 'marine_forecast_unsupported'),
      );
      expect(text).not.toContain('ST/O');
      expect(JSON.stringify(error)).not.toContain('ST/O');
      expect(http.calls.map((c) => c.request.url)).toEqual([
        forecastUrl('PKZ750'),
        recordUrl('PKZ750'),
      ]);
    });

    it.each([
      {
        label: "a coastal record's gridIdentifier, not its cwa",
        zone: 'PKZ750',
        record: alaskaCoastalZoneRecordResponse,
        hint: 'Call nws_get_office_discussion with sections ["PKZ750"] and office "ALU" with product_type "CWF". For marine hazards, use nws_search_alerts with this zone code.',
        absent: '"AFC"',
      },
      {
        label: "an offshore record's prefix, not its gridIdentifier",
        zone: 'GMZ040',
        record: gulfOffshoreZoneRecordResponse,
        hint: 'Call nws_get_office_discussion with sections ["GMZ040"] and office "NT4" with product_type "OFF". For marine hazards, use nws_search_alerts with this zone code.',
        absent: '"NH2"',
      },
    ])(
      'names the marine product $label routes to, with no extra request (issue #86)',
      async ({ zone, record, hint, absent }) => {
        http.route(route(forecastUrl(zone), notFoundProblem, 404), route(recordUrl(zone), record));

        const { error, text } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: zone }),
        );

        expect(error.data?.reason).toBe('marine_forecast_unsupported');
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(text).toContain(`sections \`["${zone}"]\``);
        expect(text).not.toContain(absent);
        expect(http.calls.map((c) => c.request.url)).toEqual([forecastUrl(zone), recordUrl(zone)]);
        expect(backoffDelays).toEqual([]);
      },
    );

    it('reaches the marine zone’s text forecast with the call its hint names (issue #86)', async () => {
      const product = JSON.parse(
        readFileSync(new URL('../fixtures/products/alu-cwf.json', import.meta.url), 'utf8'),
      ) as { issuanceTime: string; productText: string };
      const listUrl = `${API}/products/types/CWF/locations/ALU`;
      http.route(
        route(forecastUrl('PKZ750'), notFoundProblem, 404),
        route(recordUrl('PKZ750'), alaskaCoastalZoneRecordResponse),
        route(listUrl, { '@graph': [{ id: 'cwf-alu-1' }] }),
        route(`${API}/products/cwf-alu-1`, product),
      );
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(product.issuanceTime));

      try {
        const { error } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: 'PKZ750' }),
        );
        const [, sections, office, productType] =
          /sections (\[[^\]]+\]) and office "(\w+)" with product_type "(\w+)"/.exec(
            String(error.data?.recovery?.hint),
          ) ?? [];
        expect([office, productType]).toEqual(['ALU', 'CWF']);
        const discussion = await runToolContract(tools.getOfficeDiscussionTool, {
          office: String(office),
          product_type: productType,
          sections: JSON.parse(String(sections)) as string[],
        } as never);

        const productText = (discussion.structuredContent as { productText: string }).productText;
        expect(productText).toContain('PKZ750-281445-\nSitkinak to Castle Cape out to 15 NM-');
        expect(productText).not.toContain('PKZ751-');
        expect(http.calls.map((c) => c.request.url)).toEqual([
          forecastUrl('PKZ750'),
          recordUrl('PKZ750'),
          listUrl,
          `${API}/products/cwf-alu-1`,
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      { label: 'coastal', zone: 'LMZ645', record: coastalZoneRecordResponse },
      { label: 'offshore', zone: 'GMZ056', record: offshoreZoneRecordResponse },
    ])(
      'keeps an exhausted 500 on a $label zone the original ServiceUnavailable',
      async ({ zone, record }) => {
        // A 500 says nothing about whether a marine zone has a text forecast — most
        // coastal zones serve one — so it is neither unsupported nor unavailable.
        http.route(
          route(forecastUrl(zone), unexpectedProblem, 500),
          route(recordUrl(zone), record),
        );

        const { error } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: zone }),
        );

        expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
        expect(error.data?.reason).toBeUndefined();
        expect(error.data?.status).toBe(500);
        expect(error.data).not.toHaveProperty('latitude');
        expect(error.message).toBe('NWS returned HTTP 500. (failed after 3 attempts)');
        expect(http.calls.map((c) => c.request.url)).toEqual([
          forecastUrl(zone),
          forecastUrl(zone),
          forecastUrl(zone),
          recordUrl(zone),
        ]);
        expect(backoffDelays).toEqual([2000, 4000]);
      },
    );

    it('returns the periods of a coastal zone that serves a text forecast, with no probe and its CWF read (issue #84)', async () => {
      const check = sourceCheck('PZZ251', 'coastal', 'PQR');
      // Record routed so a probe would be recorded.
      http.route(
        route(forecastUrl('PZZ251'), coastalZoneForecastResponse),
        route(recordUrl('PZZ251'), coastalZoneRecordResponse),
        ...check.routes,
      );

      const result = await runToolContract(tools.getZoneForecastTool, { zone_id: 'PZZ251' });

      expect(result.structuredContent).toMatchObject({
        zoneId: 'PZZ251',
        periods: [{ name: 'Today' }, { name: 'Tonight' }],
        periodCount: 2,
      });
      expect(textOf(result)).toContain('Seas 3 to 5 ft');
      expect(http.calls.map((c) => c.request.url)).toEqual([forecastUrl('PZZ251'), ...check.urls]);
    });
  });

  describe('nws_get_office_discussion on a marine product type (issue #86)', () => {
    const GLF_FILING =
      'Great Lakes Open Lakes Forecasts are filed under lake codes, not office codes: "LS" (Lake Superior), "LM" (Lake Michigan), "LH" (Lake Huron), "LE" (Lake Erie), "LO" (Lake Ontario), "SC" (Lake St. Clair), and "SL" (St. Lawrence River).';
    const HINT =
      'Retry with one of the location codes this error names, or call nws_get_zone_forecast with the marine zone code: when NWS serves no zone forecast for the zone, its error names the product and location that carry it.';

    it('names the lake codes for an empty GLF list, with no /offices probe', async () => {
      const listUrl = `${API}/products/types/GLF/locations/MKX`;
      // The office record is routed so a probe would be recorded.
      http.route(route(listUrl, { '@graph': [] }), route(`${API}/offices/MKX`, { id: 'MKX' }));

      const { error, text } = errorOf(
        await runToolContract(tools.getOfficeDiscussionTool, {
          office: 'MKX',
          product_type: 'GLF',
        }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.message).toBe(`No GLF is on file under location code "MKX". ${GLF_FILING}`);
      expect(error.data).toMatchObject({
        reason: 'no_products',
        office: 'MKX',
        productType: 'GLF',
        recovery: { hint: HINT },
      });
      expect(text).toContain(`Recovery: ${HINT}`);
      expect(http.calls.map((c) => c.request.url)).toEqual([listUrl]);
    });

    it('names where the type is filed for a malformed code, with no request', async () => {
      const { error } = errorOf(
        await runToolContract(tools.getOfficeDiscussionTool, {
          office: 'L/S',
          product_type: 'GLF',
        }),
      );

      expect(error.message).toBe(`No GLF is on file under location code "L/S". ${GLF_FILING}`);
      expect(error.data?.reason).toBe('no_products');
      expect(http.calls).toEqual([]);
    });

    it('still probes /offices for an empty list of a non-marine type', async () => {
      const listUrl = `${API}/products/types/AFD/locations/LS`;
      http.route(
        route(listUrl, { '@graph': [] }),
        route(`${API}/offices/LS`, notFoundProblem, 404),
      );

      const { error } = errorOf(
        await runToolContract(tools.getOfficeDiscussionTool, { office: 'LS', product_type: 'AFD' }),
      );

      expect(error.message).toContain('Verify the 3-letter WFO code');
      expect(http.calls.map((c) => c.request.url)).toEqual([listUrl, `${API}/offices/LS`]);
    });
  });

  // -------------------------------------------------------------------------
  // #40 — valid zones with no text forecast
  // -------------------------------------------------------------------------

  describe('nws_get_zone_forecast availability', () => {
    const forecastUrl = (zone: string) => `${API}/zones/forecast/${zone}/forecast`;
    const recordUrl = (zone: string) => `${API}/zones/forecast/${zone}`;

    it('returns the forecast with exactly the two source-check requests added when the zone answers 200 (issue #84)', async () => {
      const check = sourceCheck('WAZ315', 'public', 'SEW');
      // Record routed so a probe would be recorded.
      http.route(
        route(forecastUrl('WAZ315'), zoneForecastResponse),
        route(recordUrl('WAZ315'), zoneRecordResponse),
        ...check.routes,
      );

      const result = await runToolContract(tools.getZoneForecastTool, { zone_id: 'WAZ315' });

      expect(result.structuredContent).toMatchObject({
        zoneId: 'WAZ315',
        periods: [{ name: 'Today' }, { name: 'Tonight' }],
        periodCount: 2,
      });
      expect(textOf(result)).toContain('Zone Forecast: WAZ315');
      expect(http.calls.map((c) => c.request.url)).toEqual([forecastUrl('WAZ315'), ...check.urls]);
      expect(backoffDelays).toEqual([]);
    });

    it('maps an exhausted 5xx on a zone whose record exists to zone_forecast_unavailable', async () => {
      http.route(
        route(forecastUrl('AKZ829'), unexpectedProblem, 500),
        route(recordUrl('AKZ829'), zoneRecordResponse),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'AKZ829' }),
      );
      const hint = contractRecovery(tools.getZoneForecastTool, 'zone_forecast_unavailable');

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('zone_forecast_unavailable');
      expect(hint).toBeDefined();
      expect(error.data?.recovery?.hint).toBe(hint);
      expect(error.message).toContain('HTTP 500');
      expect(text).toContain(`Recovery: ${hint}`);
      expect(text).toContain('reason zone_forecast_unavailable');
      // Same three forecast attempts as before, then one probe.
      expect(http.calls.map((c) => c.request.url)).toEqual([
        forecastUrl('AKZ829'),
        forecastUrl('AKZ829'),
        forecastUrl('AKZ829'),
        recordUrl('AKZ829'),
      ]);
      expect(backoffDelays).toEqual([2000, 4000]);
    });

    it('maps a 404 NotFound on a zone whose record exists to zone_forecast_unavailable', async () => {
      http.route(
        route(forecastUrl('PRZ001'), notFoundProblem, 404),
        route(recordUrl('PRZ001'), { properties: { id: 'PRZ001', name: 'San Juan' } }),
      );

      const { error } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'PRZ001' }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('zone_forecast_unavailable');
      expect(error.data?.recovery?.hint).toBe(
        contractRecovery(tools.getZoneForecastTool, 'zone_forecast_unavailable'),
      );
      expect(error.message).toContain('HTTP 404');
      expect(http.calls.map((c) => c.request.url)).toEqual([
        forecastUrl('PRZ001'),
        recordUrl('PRZ001'),
      ]);
      expect(backoffDelays).toEqual([]);
    });

    it('keeps zone_not_found when a NotFound zone has no record either (XXZ123)', async () => {
      http.route(
        route(forecastUrl('XXZ123'), notFoundProblem, 404),
        route(recordUrl('XXZ123'), notFoundProblem, 404),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'XXZ123' }),
      );
      const hint = contractRecovery(tools.getZoneForecastTool, 'zone_not_found');

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('zone_not_found');
      expect(error.data?.recovery?.hint).toBe(hint);
      expect(text).toContain(`Recovery: ${hint}`);
      expect(http.calls).toHaveLength(2);
    });

    it('maps an exhausted 5xx on a zone with no record to zone_not_found', async () => {
      http.route(
        route(forecastUrl('QQZ001'), unexpectedProblem, 500),
        route(recordUrl('QQZ001'), notFoundProblem, 404),
      );

      const { error } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'QQZ001' }),
      );

      expect(error.data?.reason).toBe('zone_not_found');
      expect(http.calls).toHaveLength(4);
    });

    it('re-throws the original exhausted 5xx when the probe also fails', async () => {
      http.route(
        route(forecastUrl('AKZ829'), unexpectedProblem, 500),
        route(recordUrl('AKZ829'), unexpectedProblem, 503),
      );

      const { error } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'AKZ829' }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBeUndefined();
      expect(error.data?.status).toBe(500);
      expect(error.message).toContain('failed after 3 attempts');
      // The probe is a single no-retry request.
      expect(http.calls).toHaveLength(4);
    });

    it.each([
      {
        label: 'a 500',
        respond: () => json(unexpectedProblem, 500),
        code: JsonRpcErrorCode.ServiceUnavailable,
      },
      {
        label: 'a 429',
        respond: () => new Response('', { status: 429, statusText: 'Too Many Requests' }),
        code: JsonRpcErrorCode.RateLimited,
      },
      {
        label: 'a timeout',
        respond: () => {
          const error = new Error('The operation timed out.');
          error.name = 'TimeoutError';
          throw error;
        },
        code: JsonRpcErrorCode.Timeout,
      },
    ])(
      'surfaces the probe failure, not a zone answer, when the probe after a NotFound 404 hits $label',
      async ({ respond, code }) => {
        http.route(route(forecastUrl('PRZ001'), notFoundProblem, 404), {
          match: recordUrl('PRZ001'),
          respond,
        });

        const { error } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: 'PRZ001' }),
        );

        // The NotFound 404 alone cannot say whether the zone exists; no reason may claim it.
        expect(error.code).toBe(code);
        expect(error.data?.reason).toBeUndefined();
        expect(http.calls.map((c) => c.request.url)).toEqual([
          forecastUrl('PRZ001'),
          recordUrl('PRZ001'),
        ]);
      },
    );

    it.each([
      { label: 'an exhausted 500', status: 500, body: unexpectedProblem, forecastCalls: 3 },
      { label: 'a NotFound 404', status: 404, body: notFoundProblem, forecastCalls: 1 },
    ])(
      'keeps a caller disconnect during the probe after $label as RequestCancelled',
      async ({ status, body, forecastCalls }) => {
        const controller = new AbortController();
        http.route(route(forecastUrl('AKZ829'), body, status), {
          match: recordUrl('AKZ829'),
          respond: () => {
            controller.abort();
            const error = new Error('The operation was aborted.');
            error.name = 'AbortError';
            throw error;
          },
        });

        const { error } = errorOf(
          await runToolContract(
            tools.getZoneForecastTool,
            { zone_id: 'AKZ829' },
            { context: { signal: controller.signal } },
          ),
        );

        expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
        expect(error.data?.reason).toBeUndefined();
        expect(http.calls).toHaveLength(forecastCalls + 1);
      },
    );

    it.each([
      { status: 501, attempts: 1 },
      { status: 502, attempts: 3 },
      { status: 503, attempts: 3 },
      { status: 504, attempts: 3 },
    ])(
      'keeps an exhausted $status the baseline error, with no probe',
      async ({ status, attempts }) => {
        // A gateway or availability status says nothing about one zone's product, so it is
        // never read as "no text forecast" — only a 500 that outlives the retry budget is.
        http.route(
          { match: forecastUrl('WAZ315'), respond: () => new Response('', { status }) },
          route(recordUrl('WAZ315'), zoneRecordResponse),
        );

        const { error } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: 'WAZ315' }),
        );

        expect(error.data?.reason).toBeUndefined();
        expect(error.data?.status).toBe(status);
        expect(http.calls.map((c) => c.request.url)).toEqual(
          Array(attempts).fill(forecastUrl('WAZ315')),
        );
      },
    );

    it('returns the forecast after a transient 5xx, with no probe', async () => {
      const check = sourceCheck('AKZ829', 'public', 'AFG');
      http.route(
        { match: forecastUrl('AKZ829'), once: true, respond: () => json(unexpectedProblem, 500) },
        route(forecastUrl('AKZ829'), zoneForecastResponse),
        ...check.routes,
      );

      const result = await runToolContract(tools.getZoneForecastTool, { zone_id: 'AKZ829' });

      expect(result.structuredContent).toMatchObject({ zoneId: 'AKZ829', periodCount: 2 });
      expect(textOf(result)).toContain('Zone Forecast: AKZ829');
      expect(http.calls.map((c) => c.request.url)).toEqual([
        forecastUrl('AKZ829'),
        forecastUrl('AKZ829'),
        ...check.urls,
      ]);
      // The source check's 404 is final: no backoff of its own.
      expect(backoffDelays).toEqual([2000]);
    });

    it.each([
      { label: 'InvalidZone (WAZ999)', zone: 'WAZ999', body: invalidZoneProblem },
      { label: 'InvalidZone (WAC033)', zone: 'WAC033', body: invalidZoneProblem },
      { label: 'InvalidZone (LMZ999)', zone: 'LMZ999', body: invalidZoneProblem },
      { label: 'no body', zone: 'WAZ999', body: {} },
    ])('keeps zone_not_found for a 404 with $label, no probe', async ({ zone, body }) => {
      // Record routed so a probe would be recorded, and would turn the answer.
      http.route(route(forecastUrl(zone), body, 404), route(recordUrl(zone), zoneRecordResponse));

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: zone }),
      );
      const hint = contractRecovery(tools.getZoneForecastTool, 'zone_not_found');

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('zone_not_found');
      expect(error.data?.recovery?.hint).toBe(hint);
      expect(text).toContain(`Recovery: ${hint}`);
      expect(http.calls).toHaveLength(1);
    });

    it('keeps a 429 as RateLimited, with no probe', async () => {
      http.route(
        {
          match: forecastUrl('WAZ315'),
          respond: () => new Response('', { status: 429, statusText: 'Too Many Requests' }),
        },
        route(recordUrl('WAZ315'), zoneRecordResponse),
      );

      const { error } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'WAZ315' }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(error.data?.reason).toBeUndefined();
      expect(http.calls.map((c) => c.request.url)).toEqual(Array(3).fill(forecastUrl('WAZ315')));
    });

    it('keeps a caller disconnect as RequestCancelled, with no probe', async () => {
      const controller = new AbortController();
      http.route(
        {
          match: forecastUrl('AKZ829'),
          respond: () => {
            controller.abort();
            const error = new Error('The operation was aborted.');
            error.name = 'AbortError';
            throw error;
          },
        },
        route(recordUrl('AKZ829'), zoneRecordResponse),
      );

      const { error } = errorOf(
        await runToolContract(
          tools.getZoneForecastTool,
          { zone_id: 'AKZ829' },
          { context: { signal: controller.signal } },
        ),
      );

      expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
      expect(http.calls).toHaveLength(1);
    });

    it('rejects a blank zone_id at the schema, before any request', async () => {
      const { error } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: '   ' }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data?.reason).toBe('invalid_arguments');
      expect(http.calls).toHaveLength(0);
    });

    it('declares zone_not_found for missing zones only', () => {
      const entry = tools.getZoneForecastTool.errors?.find((e) => e.reason === 'zone_not_found');
      expect(entry?.when).not.toMatch(/no forecast/i);
    });

    // #42 — a point inside the zone, from the probed record's geometry

    it('carries a point inside the zone from the record’s Polygon after an exhausted 500 (AKZ829)', async () => {
      http.route(
        route(forecastUrl('AKZ829'), unexpectedProblem, 500),
        route(recordUrl('AKZ829'), polygonZoneRecordResponse),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'akz829' }),
      );
      const hint = error.data?.recovery?.hint;

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('zone_forecast_unavailable');
      expect(error.data).toMatchObject({
        zoneId: 'AKZ829',
        upstreamStatus: 500,
        latitude: 64.514,
        longitude: -157.1651,
      });
      expect(error.message).toContain('HTTP 500');
      expect(error.message).toContain('(64.514, -157.1651)');
      expect(hint).toContain('nws_get_forecast');
      expect(hint).toContain('latitude 64.514');
      expect(hint).toContain('longitude -157.1651');
      expect(hint).not.toBe(
        contractRecovery(tools.getZoneForecastTool, 'zone_forecast_unavailable'),
      );
      expect(text).toContain(`Recovery: ${hint}`);
      expect(text).toContain('reason zone_forecast_unavailable');
      // Request count unchanged: three forecast attempts, then the one probe.
      expect(http.calls.map((c) => c.request.url)).toEqual([
        forecastUrl('AKZ829'),
        forecastUrl('AKZ829'),
        forecastUrl('AKZ829'),
        recordUrl('AKZ829'),
      ]);
    });

    it('carries a point inside a MultiPolygon zone whose centroid lies outside it (PRZ001 404)', async () => {
      http.route(
        route(forecastUrl('PRZ001'), notFoundProblem, 404),
        route(recordUrl('PRZ001'), multiPolygonZoneRecordResponse),
      );

      const { error, text } = errorOf(
        await runToolContract(tools.getZoneForecastTool, { zone_id: 'PRZ001' }),
      );

      expect(error.data?.reason).toBe('zone_forecast_unavailable');
      expect(error.data).toMatchObject({ upstreamStatus: 404, latitude: 66, longitude: -159 });
      expect(error.message).toContain('(66, -159)');
      expect(error.data?.recovery?.hint).toContain('latitude 66 and longitude -159');
      expect(text).toContain(`Recovery: ${error.data?.recovery?.hint}`);
      expect(http.calls.map((c) => c.request.url)).toEqual([
        forecastUrl('PRZ001'),
        recordUrl('PRZ001'),
      ]);
    });

    it.each([
      { label: 'geometry: null', record: nullGeometryZoneRecordResponse },
      { label: 'no geometry field', record: zoneRecordResponse },
      {
        label: 'an unusable geometry',
        record: { ...zoneRecordResponse, geometry: { type: 'Point', coordinates: [-150, 64] } },
      },
    ])(
      'omits the point and keeps the contract recovery for a record with $label',
      async ({ record }) => {
        http.route(
          route(forecastUrl('AKZ829'), unexpectedProblem, 500),
          route(recordUrl('AKZ829'), record),
        );

        const { error, text } = errorOf(
          await runToolContract(tools.getZoneForecastTool, { zone_id: 'AKZ829' }),
        );
        const hint = contractRecovery(tools.getZoneForecastTool, 'zone_forecast_unavailable');

        expect(error.data?.reason).toBe('zone_forecast_unavailable');
        expect(error.data).not.toHaveProperty('latitude');
        expect(error.data).not.toHaveProperty('longitude');
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(text).toContain(`Recovery: ${hint}`);
      },
    );

    it('says a point forecast is usually, not always, available', () => {
      const recovery = contractRecovery(tools.getZoneForecastTool, 'zone_forecast_unavailable');

      expect(recovery).toMatch(/usually/);
      expect(recovery).not.toMatch(/NWS serves point forecasts for zones/);
    });

    // #100 — the ZFP segment that usually carries the text, from the probed record's gridIdentifier

    describe('a land zone whose ZFP carries its text (issue #100)', () => {
      const POINT = { latitude: 66, longitude: -159 };
      const IN_TURN =
        ', trying each in turn: a product that does not carry the zone fails as unknown_section';
      const zfpCall = (zone: string, offices: string, tail = '') =>
        `Call nws_get_office_discussion with sections ["${zone}"] and office ${offices} with product_type "ZFP"${tail}. The zone's text forecast is usually a segment of its office's Zone Forecast Product.`;
      const pointCall = (zone: string) =>
        `all nws_get_forecast with latitude 66 and longitude -159, a point inside ${zone}, for its point forecast, which NWS usually serves.`;

      /** A public zone record with the interior point above, filed under `gridIdentifier`. */
      const landRecord = (gridIdentifier?: unknown) => ({
        ...multiPolygonZoneRecordResponse,
        properties: { ...multiPolygonZoneRecordResponse.properties, gridIdentifier },
      });

      /** The failure of `zone`, whose forecast endpoint and record answer as given. */
      async function failureOf(zone: string, status: 404 | 500, record: unknown) {
        http.route(
          route(forecastUrl(zone), status === 404 ? notFoundProblem : unexpectedProblem, status),
          route(recordUrl(zone), record),
        );
        return errorOf(await runToolContract(tools.getZoneForecastTool, { zone_id: zone }));
      }

      it.each([
        ['PRZ001', 'SJU', 404, '"PR"', ''],
        ['PRZ001', 'SJU', 500, '"PR"', ''],
        ['AKZ701', 'AER', 404, '"AER"', ''],
        ['AKZ829', 'AFG', 404, '"WCZ", "NSB", or "AFG"', IN_TURN],
        ['AKZ829', 'AFG', 500, '"WCZ", "NSB", or "AFG"', IN_TURN],
      ] as const)(
        'names the ZFP call for %s (grid %s, HTTP %i) first, then the interior point',
        async (zone, grid, status, offices, tail) => {
          const { error, text } = await failureOf(zone, status, landRecord(grid));
          const hint = `${zfpCall(zone, offices, tail)} Or c${pointCall(zone)}`;

          expect(error.code).toBe(JsonRpcErrorCode.NotFound);
          expect(error.data).toMatchObject({
            reason: 'zone_forecast_unavailable',
            zoneId: zone,
            upstreamStatus: status,
            ...POINT,
          });
          expect(error.message).toContain(
            `Zone "${zone}" exists, but the NWS zone forecast endpoint returned HTTP ${status} for it. (66, -159) is a point inside the zone.`,
          );
          expect(error.data?.recovery?.hint).toBe(hint);
          // The argument the caller sends back reads as code, with no escapes inside it.
          expect(text).toContain(`sections \`["${zone}"]\` and office ${offices}`);
          // The forecast attempts, then the one probe the failure already cost.
          expect(http.calls.map((c) => c.request.url)).toEqual([
            ...Array(status === 500 ? 3 : 1).fill(forecastUrl(zone)),
            recordUrl(zone),
          ]);
        },
      );

      it.each([
        { zone: 'MPZ004', grid: 'GUM', label: 'MPZ004 omitted from GUM ZFP' },
        { zone: 'PRZ001', grid: undefined, label: 'no gridIdentifier' },
        { zone: 'PRZ001', grid: '', label: 'an empty gridIdentifier' },
        { zone: 'PRZ001', grid: 7, label: 'a gridIdentifier that is a number' },
        { zone: 'PRZ001', grid: 'S/U', label: 'a gridIdentifier that is not a location token' },
      ])('gives the point alone for $label', async ({ zone, grid }) => {
        const { error, text } = await failureOf(zone, 404, landRecord(grid));

        expect(error.data).toMatchObject({ reason: 'zone_forecast_unavailable', ...POINT });
        expect(error.data?.recovery?.hint).toBe(`C${pointCall(zone)}`);
        expect(text).not.toContain('ZFP');
        expect(JSON.stringify(error)).not.toContain('S/U');
      });

      it('omits ZFP for MPZ004 even when geometry is null (issue #122)', async () => {
        const { error, text } = await failureOf('MPZ004', 404, {
          ...landRecord('GUM'),
          geometry: null,
        });

        expect(error.data).not.toHaveProperty('latitude');
        expect(error.data?.recovery?.hint).toBe(
          'Call nws_get_forecast with coordinates inside MPZ004 for its point forecast, which NWS usually serves.',
        );
        expect(text).not.toContain('ZFP');
      });

      it.each([404, 500] as const)(
        'names PPG ZFP then alerts for ASZ001 (HTTP %i) and omits point forecast (issue #122)',
        async (status) => {
          const { error, text } = await failureOf('ASZ001', status, landRecord('PPG'));

          expect(error.code).toBe(JsonRpcErrorCode.NotFound);
          expect(error.data).toMatchObject({
            reason: 'zone_forecast_unavailable',
            zoneId: 'ASZ001',
            upstreamStatus: status,
          });
          expect(error.data).not.toHaveProperty('latitude');
          expect(error.data).not.toHaveProperty('longitude');
          expect(error.message).not.toContain('a point inside');
          expect(error.data?.recovery?.hint).toBe(
            `${zfpCall('ASZ001', '"PPG"')} For active hazards, use nws_search_alerts with zone "ASZ001".`,
          );
          expect(text).toContain('sections `["ASZ001"]` and office "PPG" with product_type "ZFP"');
          expect(text).not.toContain('nws_get_forecast');
        },
      );

      it.each([
        ['MHZ002', 'PQE', false],
        ['FMZ001', 'PQE', true],
        ['PWZ001', 'PQW', false],
        ['MPZ005', 'GUM', false],
        ['MPZ006', 'GUM', true],
        ['MPZ007', 'GUM', false],
      ] as const)(
        'names alerts alone for gridless no-ZFP zone %s (%s, nullGeom=%s) (issue #122)',
        async (zone, grid, nullGeom) => {
          const record = nullGeom ? { ...landRecord(grid), geometry: null } : landRecord(grid);
          const { error, text } = await failureOf(zone, 404, record);

          expect(error.data).toMatchObject({
            reason: 'zone_forecast_unavailable',
            zoneId: zone,
            upstreamStatus: 404,
          });
          expect(error.data).not.toHaveProperty('latitude');
          expect(error.data).not.toHaveProperty('longitude');
          expect(error.message).not.toContain('a point inside');
          expect(error.data?.recovery?.hint).toBe(
            `Use nws_search_alerts with zone "${zone}" for active hazards in this zone.`,
          );
          expect(text).not.toContain('ZFP');
          expect(text).not.toContain('nws_get_forecast');
        },
      );

      it('gives the ZFP call alone for a record with no usable geometry', async () => {
        const { error } = await failureOf('PRZ001', 404, { ...landRecord('SJU'), geometry: null });

        expect(error.data).not.toHaveProperty('latitude');
        expect(error.data).not.toHaveProperty('longitude');
        expect(error.message).not.toContain('a point inside');
        expect(error.data?.recovery?.hint).toBe(zfpCall('PRZ001', '"PR"'));
      });

      it('gives the contract recovery, the ZFP call first, when the record gives neither', async () => {
        const { error } = await failureOf('PRZ001', 404, { ...landRecord(), geometry: null });
        const recovery = contractRecovery(tools.getZoneForecastTool, 'zone_forecast_unavailable')!;

        expect(error.data?.recovery?.hint).toBe(recovery);
        expect(recovery.indexOf('nws_get_office_discussion')).toBeGreaterThan(-1);
        expect(recovery.indexOf('nws_get_forecast with coordinates')).toBeGreaterThan(
          recovery.indexOf('nws_get_office_discussion'),
        );
      });

      it('never says NWS has no text forecast for the zone, on any hint or contract text', async () => {
        const denies = /no (zone )?text (forecast|product)|has no zone forecast/i;
        const { error } = await failureOf('PMZ001', 404, landRecord('PQE'));
        const entry = tools.getZoneForecastTool.errors!.find(
          (e) => e.reason === 'zone_forecast_unavailable',
        )!;

        for (const said of [
          error.message,
          error.data?.recovery?.hint,
          entry.when,
          entry.recovery,
        ]) {
          expect(said).not.toMatch(denies);
        }
        expect(entry.when).toContain('endpoint');
      });

      it('reaches the zone’s text forecast with the call its hint names', async () => {
        const product = JSON.parse(
          readFileSync(new URL('../fixtures/products/sew-zfp.json', import.meta.url), 'utf8'),
        ) as { issuanceTime: string; productText: string };
        const { error } = await failureOf('WAZ315', 404, landRecord('SEW'));
        expect(error.data?.recovery?.hint).toContain(zfpCall('WAZ315', '"SEW"'));

        const listUrl = `${API}/products/types/ZFP/locations/SEW`;
        http.route(
          route(listUrl, { '@graph': [{ id: 'zfp-sew-1' }] }),
          route(`${API}/products/zfp-sew-1`, product),
        );
        const segment = await runToolContract(tools.getOfficeDiscussionTool, {
          office: 'SEW',
          product_type: 'ZFP',
          sections: ['WAZ315'],
        });

        expect(segment.isError).toBeFalsy();
        expect((segment.structuredContent as { productText: string }).productText).toContain(
          'WAZ315',
        );
      });
    });
  });

  describe('exhausted 5xx on other tools stays the baseline ServiceUnavailable', () => {
    it.each([
      {
        name: 'nws_get_forecast',
        run: (t: Tools) =>
          runToolContract(t.getForecastTool, { latitude: 47.6, longitude: -122.3 }),
        routes: [
          route(`${API}/points/47.6,-122.3`, pointsResponse),
          route(pointsResponse.properties.forecast, unexpectedProblem, 500),
        ],
      },
      {
        name: 'nws_get_observations',
        run: (t: Tools) => runToolContract(t.getObservationsTool, { station_id: 'KSEA' }),
        routes: [
          route(`${API}/stations/KSEA`, { properties: { name: 'Seattle' } }),
          route(`${API}/stations/KSEA/observations/latest`, unexpectedProblem, 500),
        ],
      },
      {
        name: 'nws_get_office_discussion',
        run: (t: Tools) => runToolContract(t.getOfficeDiscussionTool, { office: 'SEW' }),
        routes: [route(`${API}/products/types/AFD/locations/SEW`, unexpectedProblem, 500)],
      },
      {
        name: 'nws_search_alerts',
        run: (t: Tools) => runToolContract(t.searchAlertsTool, { area: 'WA' }),
        routes: [
          {
            match: (request: Request) => {
              const url = new URL(request.url);
              return url.origin === API && url.pathname.startsWith('/alerts/active');
            },
            respond: () => json(unexpectedProblem, 500),
          },
        ],
      },
      {
        name: 'nws_search_alerts (no filter)',
        run: (t: Tools) => runToolContract(t.searchAlertsTool, {}),
        routes: [
          {
            match: (request: Request) => new URL(request.url).pathname === '/alerts/active',
            respond: () => json(unexpectedProblem, 500),
          },
        ],
      },
      {
        name: 'nws_find_stations (station list)',
        run: (t: Tools) =>
          runToolContract(t.findStationsTool, { latitude: 47.6, longitude: -122.3 }),
        routes: [
          route(`${API}/points/47.6,-122.3`, pointsResponse),
          route(pointsResponse.properties.observationStations, unexpectedProblem, 500),
        ],
      },
      {
        name: 'nws_get_observations (coordinates, observation URL)',
        run: (t: Tools) =>
          runToolContract(t.getObservationsTool, { latitude: 47.6, longitude: -122.3 }),
        routes: [
          route(`${API}/points/47.6,-122.3`, pointsResponse),
          route(pointsResponse.properties.observationStations, stationsResponse),
          route(`${API}/stations/KBFI/observations/latest`, unexpectedProblem, 500),
        ],
      },
    ])('$name', async ({ run, routes }) => {
      http.route(...routes);

      const { error, text } = errorOf(await run(tools));

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBeUndefined();
      expect(error.data?.recovery?.hint).toBe(REPEAT_LATER_HINT);
      expect(error.data?.status).toBe(500);
      expect(error.data?.retryAttempts).toBe(3);
      expect(error.message).toBe('NWS returned HTTP 500. (failed after 3 attempts)');
      expect(text).toContain(`Recovery: ${REPEAT_LATER_HINT}`);
      expect(backoffDelays).toEqual([2000, 4000]);
    });
  });

  // -------------------------------------------------------------------------
  // #45 — /points 5xx outcomes other than an exhausted 500
  // -------------------------------------------------------------------------

  describe('/points 5xx other than an exhausted 500', () => {
    const pointsUrl = `${API}/points/47.6,-122.3`;

    it('returns the forecast when a /points 500 is followed by a 200', async () => {
      http.route(
        { match: pointsUrl, once: true, respond: () => json(unexpectedProblem, 500) },
        route(pointsUrl, pointsResponse),
        route(pointsResponse.properties.forecast, forecastResponse),
      );

      const result = await runToolContract(tools.getForecastTool, {
        latitude: 47.6,
        longitude: -122.3,
      });

      expect(result.structuredContent).toMatchObject({ location: { city: 'Seattle' } });
      expect(textOf(result)).toContain('Forecast for Seattle, WA');
      expect(http.calls.map((c) => c.request.url)).toEqual([
        pointsUrl,
        pointsUrl,
        pointsResponse.properties.forecast,
      ]);
      expect(backoffDelays).toEqual([2000]);
    });

    const exhausted = ' (failed after 3 attempts)';
    it.each([
      {
        status: 501,
        attempts: 1,
        suffix: '',
        code: JsonRpcErrorCode.ServiceUnavailable,
        advice: /won't help|not help|will fail/,
      },
      {
        status: 502,
        attempts: 3,
        suffix: exhausted,
        code: JsonRpcErrorCode.ServiceUnavailable,
        advice: /Wait a short time, then repeat/,
      },
      {
        status: 503,
        attempts: 3,
        suffix: exhausted,
        code: JsonRpcErrorCode.ServiceUnavailable,
        advice: /Wait a short time, then repeat/,
      },
      {
        status: 504,
        attempts: 3,
        suffix: exhausted,
        code: JsonRpcErrorCode.Timeout,
        advice: /Wait a short time, then repeat/,
      },
    ])(
      'surfaces a /points $status unchanged',
      async ({ status, attempts, suffix, code, advice }) => {
        http.route({ match: pointsUrl, respond: () => new Response('', { status }) });

        const { error, text } = errorOf(
          await runToolContract(tools.getForecastTool, { latitude: 47.6, longitude: -122.3 }),
        );

        expect(error.code).toBe(code);
        expect(error.data?.status).toBe(status);
        expect(error.data?.reason).toBeUndefined();
        expect(error.data?.recovery?.hint).toMatch(advice);
        expect(error.data?.recovery?.hint).not.toContain('open-ocean');
        expect(error.message).toBe(`NWS returned HTTP ${status}.${suffix}`);
        expect(text).toContain('Recovery:');
        expect(http.calls.map((c) => c.request.url)).toEqual(Array(attempts).fill(pointsUrl));
      },
    );
  });

  // -------------------------------------------------------------------------
  // #45 — a 500 on every request at some open-ocean points
  // -------------------------------------------------------------------------

  describe('an exhausted 500 on a point-keyed request', () => {
    it.each([
      {
        name: 'nws_get_forecast',
        run: (t: Tools, latitude: number, longitude: number) =>
          runToolContract(t.getForecastTool, { latitude, longitude }),
      },
      {
        name: 'nws_find_stations',
        run: (t: Tools, latitude: number, longitude: number) =>
          runToolContract(t.findStationsTool, { latitude, longitude }),
      },
      {
        name: 'nws_get_observations',
        run: (t: Tools, latitude: number, longitude: number) =>
          runToolContract(t.getObservationsTool, { latitude, longitude }),
      },
    ])('$name names the /points coordinates and gives both readings', async ({ run }) => {
      const pointsUrl = `${API}/points/25,-70`;
      http.route(route(pointsUrl, unexpectedProblem, 500));

      const { error, text } = errorOf(await run(tools, 25, -70));
      const hint = error.data?.recovery?.hint;

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBeUndefined();
      expect(error.data).toMatchObject({ status: 500, url: pointsUrl, retryAttempts: 3 });
      expect(error.message).toContain('(25, -70)');
      expect(error.message).toContain('failed after 3 attempts');
      expect(hint).toMatch(/open-ocean points/);
      expect(hint).toMatch(/move it toward the US coast/);
      expect(hint).toMatch(/on land.*later retry may succeed/);
      expect(hint).toMatch(/nws_search_alerts.*point/);
      expect(text).toContain(`Recovery: ${hint}`);
      // Same budget as any 500: three attempts, 2 s then 4 s, and nothing extra.
      expect(http.calls.map((c) => c.request.url)).toEqual(Array(3).fill(pointsUrl));
      expect(backoffDelays).toEqual([2000, 4000]);
    });

    it('names the truncated coordinates it requested', async () => {
      const pointsUrl = `${API}/points/25.1234,-70.9876`;
      http.route(route(pointsUrl, unexpectedProblem, 500));

      const { error } = errorOf(
        await runToolContract(tools.getForecastTool, {
          latitude: 25.123456,
          longitude: -70.987654,
        }),
      );

      expect(error.message).toContain('(25.1234, -70.9876)');
      expect(error.data?.url).toBe(pointsUrl);
    });

    it('nws_search_alerts names the point and routes a point at sea to a marine filter', async () => {
      http.route({
        match: (request: Request) => {
          const url = new URL(request.url);
          return url.pathname === '/alerts/active' && url.searchParams.get('point') === '25,-70';
        },
        respond: () => json(unexpectedProblem, 500),
      });

      const { error, text } = errorOf(
        await runToolContract(tools.searchAlertsTool, { point: '25,-70' }),
      );
      const hint = error.data?.recovery?.hint;

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBeUndefined();
      expect(error.data).toMatchObject({ status: 500, retryAttempts: 3 });
      expect(error.data?.url).toContain('point=25%2C-70');
      expect(error.message).toContain('"25,-70"');
      expect(error.message).toContain('failed after 3 attempts');
      expect(hint).toMatch(/open-ocean points/);
      expect(hint).toMatch(/region "AT"/);
      expect(hint).toMatch(/marine area or zone/);
      expect(hint).toMatch(/on land.*later retry may succeed/);
      expect(hint).not.toMatch(/nws_search_alerts/);
      expect(text).toContain(`Recovery: ${hint}`);
      expect(http.calls).toHaveLength(3);
      expect(backoffDelays).toEqual([2000, 4000]);
    });
  });

  // -------------------------------------------------------------------------
  // #58 — nws_search_alerts at a point outside NWS coverage
  // -------------------------------------------------------------------------

  describe('nws_search_alerts at a point outside NWS coverage', () => {
    /** Answer the alerts search at `point` with `body`; anything else stays unrouted. */
    function routeAlertsAtPoint(point: string, body: unknown, status: number) {
      http.route({
        match: (request: Request) => {
          const url = new URL(request.url);
          return (
            url.hostname === 'api.weather.gov' &&
            url.pathname === '/alerts/active' &&
            url.searchParams.get('point') === point
          );
        },
        respond: () => json(body, status),
      });
    }

    it.each(['10,10', '-47.6,-122.3'])(
      'fails "%s" as invalid_point with the declared recovery on both surfaces',
      async (point) => {
        routeAlertsAtPoint(point, outOfBoundsPointProblem, 400);

        const { error, text } = errorOf(await runToolContract(tools.searchAlertsTool, { point }));
        const recovery =
          'Provide "lat,lon" with latitude -90 to 90 and longitude -180 to 180 (e.g., "47.6,-122.3") for a location NWS covers: the US states, territories, or adjacent marine areas.';

        expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
        expect(error.data?.reason).toBe('invalid_point');
        expect(error.data?.recovery?.hint).toBe(recovery);
        expect(error.message).toBe(
          `Point "${point}" is outside NWS coverage (NWS: Parameter "point" is invalid: out of bounds).`,
        );
        expect(text).toContain(`Recovery: ${recovery}`);
        // A 400 is not transient: one request, no backoff.
        expect(http.calls).toHaveLength(1);
        expect(backoffDelays).toEqual([]);
      },
    );

    it('keeps a 400 naming another parameter reason-less on a point search', async () => {
      routeAlertsAtPoint(
        '47.6,-122.3',
        { ...outOfBoundsPointProblem, detail: 'Parameter "status" is invalid: unknown value' },
        400,
      );

      const { error, text } = errorOf(
        await runToolContract(tools.searchAlertsTool, { point: '47.6,-122.3' }),
      );

      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBeUndefined();
      expect(error.data?.recovery).toBeUndefined();
      expect(error.message).toBe('Parameter "status" is invalid: unknown value');
      expect(text).not.toContain('Recovery:');
    });

    it('returns alerts for an in-coverage point as before', async () => {
      routeAlertsAtPoint('47.6,-122.3', alertsResponse, 200);

      const result = await runToolContract(tools.searchAlertsTool, { point: '47.6,-122.3' });

      expect(textOf(result)).toContain('Wind Advisory');
      expect(
        (result.structuredContent as { alerts: { id: string }[] }).alerts.map((a) => a.id),
      ).toEqual([alertsResponse.features[0]!.properties.id]);
    });
  });

  // -------------------------------------------------------------------------
  // #48 — no current observation at a coordinate's nearest station
  // -------------------------------------------------------------------------

  describe('nws_get_observations with no current observation at the nearest station', () => {
    it('reads a 404 on observations/latest as no_observations on both paths', async () => {
      http.route(
        route(`${API}/points/47.6,-122.3`, pointsResponse),
        route(pointsResponse.properties.observationStations, stationsResponse),
        route(`${API}/stations/KBFI`, stationInfoResponse),
        route(`${API}/stations/KBFI/observations/latest`, notFoundProblem, 404),
        route(`${API}/stations/KSEA/observations/latest`, notFoundProblem, 404),
        route(`${API}/stations/KPAE/observations/latest`, notFoundProblem, 404),
      );
      const hint = contractRecovery(tools.getObservationsTool, 'no_observations');

      const byCoordinates = errorOf(
        await runToolContract(tools.getObservationsTool, { latitude: 47.6, longitude: -122.3 }),
      );
      const byStation = errorOf(
        await runToolContract(tools.getObservationsTool, { station_id: 'KBFI' }),
      );

      for (const { error, text } of [byCoordinates, byStation]) {
        expect(error.code).toBe(JsonRpcErrorCode.NotFound);
        expect(error.data?.reason).toBe('no_observations');
        expect(error.data?.stationId).toBe('KBFI');
        expect(error.message).toBe("Station 'KBFI' has no recent observations.");
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(text).toContain(`Recovery: ${hint}`);
      }
    });
  });

  /**
   * Caller-supplied IDs become single path segments. Every NWS zone, station, and
   * office ID is a plain alphanumeric token, so anything else fails as the tool's
   * not-found reason before a request: a "." or ".." segment resolves onto the
   * parent path even when percent-encoded, and an encoded traversal is refused by
   * the upstream edge.
   */
  describe('caller-supplied path IDs', () => {
    const requested = () => http.calls.map((c) => c.request.url).sort();

    it.each(['../../alerts/active', '..', '.', 'WAZ315/forecast', 'KSEA%2F', 'K SEA'])(
      'fails %j as each tool’s not-found reason with no request',
      async (id) => {
        const zone = errorOf(await runToolContract(tools.getZoneForecastTool, { zone_id: id }));
        const station = errorOf(
          await runToolContract(tools.getObservationsTool, { station_id: id }),
        );
        const office = errorOf(
          await runToolContract(tools.getOfficeDiscussionTool, { office: id }),
        );
        const alert = errorOf(await runToolContract(tools.getAlertTool, { alert_id: id }));

        expect(zone.error.data?.reason).toBe('zone_not_found');
        expect(station.error.data?.reason).toBe('station_not_found');
        expect(office.error.data?.reason).toBe('no_products');
        expect(office.error.message).toContain('Verify the 3-letter WFO code');
        // Issue #69: the field nws_get_forecast actually returns.
        expect(office.error.message).toContain(
          'The office code is the "location.office" field of nws_get_forecast output.',
        );
        expect(office.error.message).not.toContain('cwa');
        expect(alert.error.data?.reason).toBe('alert_not_found');
        expect(http.calls).toHaveLength(0);
      },
    );

    const alertId = 'urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1';

    it.each([
      '',
      `${alertId}/../../active`,
      `${alertId}/..`,
      `https://api.weather.gov/alerts/${alertId}`,
      alertId.toUpperCase(),
      alertId.replaceAll('.', '%2E'),
    ])('fails alert_id %j as alert_not_found with no request', async (id) => {
      const { error, text } = errorOf(await runToolContract(tools.getAlertTool, { alert_id: id }));
      const message =
        'alert_id is not an NWS alert ID. NWS alert IDs read "urn:oid:2.49.0.1.840.0." followed by a 40-character lowercase hex hash, a 3-digit segment, and a version (e.g., "urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1").';
      const hint =
        'Pass an id from nws_search_alerts, or a references[].identifier from an alert it returned, exactly as given; NWS no longer serves messages sent more than about 7 days ago.';

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('alert_not_found');
      expect(error.data?.recovery?.hint).toBe(hint);
      expect(error.message).toBe(message);
      expect(text).toContain(message);
      expect(text).toContain(`Recovery: ${hint.replace('[]', '\\[\\]')}`);
      expect(http.calls).toHaveLength(0);
    });

    it('does not serve another office’s product for office ".."', async () => {
      // "/products/types/AFD/locations/.." resolves to /products/types/AFD/, which NWS
      // redirects to the AFD list of every office.
      http.route(
        route(`${API}/products/types/AFD/`, {
          '@graph': [{ id: 'khnx1', productCode: 'AFD', issuingOffice: 'KHNX' }],
        }),
        route(`${API}/products/khnx1`, {
          issuanceTime: '2026-09-24T10:33:00+00:00',
          issuingOffice: 'KHNX',
          productCode: 'AFD',
          productName: 'Area Forecast Discussion',
          productText: 'AFDHNX\n.SYNOPSIS...',
          wmoCollectiveId: 'FXUS66',
        }),
      );

      const { error } = errorOf(
        await runToolContract(tools.getOfficeDiscussionTool, { office: '..' }),
      );

      expect(error.data?.reason).toBe('no_products');
      expect(http.calls).toHaveLength(0);
    });

    it('does not read zone "." as an existing zone with no text product', async () => {
      // "." resolves the forecast to /zones/forecast/forecast (404 NotFound) and the
      // probe to /zones/forecast/ — the zone collection, a 200.
      http.route(
        route(`${API}/zones/forecast/forecast`, notFoundProblem, 404),
        route(`${API}/zones/forecast/`, { type: 'FeatureCollection', features: [] }),
      );

      const { error } = errorOf(await runToolContract(tools.getZoneForecastTool, { zone_id: '.' }));

      expect(error.data?.reason).toBe('zone_not_found');
      expect(http.calls).toHaveLength(0);
    });

    it('does not read station "." as an existing station with no observations', async () => {
      // "." resolves the metadata leg to /stations/ — the station collection, a 200.
      http.route(
        route(`${API}/stations/`, { type: 'FeatureCollection', features: [] }),
        route(`${API}/stations/observations/latest`, notFoundProblem, 404),
      );

      const { error } = errorOf(
        await runToolContract(tools.getObservationsTool, { station_id: '.' }),
      );

      expect(error.data?.reason).toBe('station_not_found');
      expect(http.calls).toHaveLength(0);
    });

    it('requests the same URLs as before for a valid station_id', async () => {
      http.route(
        route(`${API}/stations/KSEA`, stationInfoResponse),
        route(`${API}/stations/KSEA/observations/latest`, observationResponse),
      );

      const result = await runToolContract(tools.getObservationsTool, { station_id: 'ksea' });

      expect(result.structuredContent).toMatchObject({ stationId: 'KSEA' });
      expect(requested()).toEqual([
        `${API}/stations/KSEA`,
        `${API}/stations/KSEA/observations/latest`,
      ]);
    });

    it('requests the same URLs as before for a valid office', async () => {
      http.route(
        route(`${API}/products/types/AFD/locations/SEW`, {
          '@graph': [{ id: 'abc123', productCode: 'AFD', issuingOffice: 'KSEW' }],
        }),
        route(`${API}/products/abc123`, {
          issuanceTime: '2026-09-24T10:33:00+00:00',
          issuingOffice: 'KSEW',
          productCode: 'AFD',
          productName: 'Area Forecast Discussion',
          productText: 'AFDSEW\n.SYNOPSIS...',
          wmoCollectiveId: 'FXUS66',
        }),
      );

      const result = await runToolContract(tools.getOfficeDiscussionTool, { office: 'sew' });

      expect(result.structuredContent).toMatchObject({ productCode: 'AFD' });
      expect(http.calls.map((c) => c.request.url)).toEqual([
        `${API}/products/types/AFD/locations/SEW`,
        `${API}/products/abc123`,
      ]);
    });
  });
});
