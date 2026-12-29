/**
 * @fileoverview Tests for the NWS API service layer.
 * @module tests/services/nws/nws-service
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGED_OUT_ALERT_ID,
  alertCountsResponse,
  alertMessageFeature,
  alertsResponse,
  alertTypesCatalogResponse,
  alertTypesResponse,
  ascendingReferencesAlertsResponse,
  CURRENT_ALERT_ID,
  capParametersAlertsResponse,
  capReference,
  currentAlertFeature,
  duplicateAlertsResponse,
  emptyAlertsResponse,
  FLOOD_WARNING_POLYGON_ALERT_ID,
  floodWarningPolygonAlertFeature,
  forecastResponse,
  gridlessMarinePointsResponse,
  invalidAlertProblem,
  KEEPALIVE_ALERT_ID,
  keepaliveAlertFeature,
  landOnlyAlertCountsResponse,
  MULTI_POLYGON_ALERT_ID,
  multiPolygonAlertFeature,
  notFoundProblem,
  observationFeature,
  observationResponse,
  outOfBoundsPointProblem,
  pointsResponse,
  RED_FLAG_ALERT_ID,
  redFlagAlertFeature,
  SUPERSEDED_ALERT_ID,
  stationInfoResponse,
  stationsResponse,
  supersededAlertFeature,
  THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID,
  thunderstormWatchNullGeometryAlertFeature,
  unexpectedProblem,
  updateAlertsResponse,
  updateAlertWithReferences,
  windowAlertMessages,
  zoneTypedAlertsResponse,
} from '../../fixtures/nws-responses.js';
import { fakeTimeoutSignals } from '../../helpers/fake-timeout-signals.js';

const mockFetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();

vi.stubGlobal('fetch', mockFetch);

/** Helper: create a mock Response from a JSON body. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/geo+json' },
  });
}

/** Observation response with a fresh timestamp relative to the active clock. */
function freshObservationResponse(overrides: Record<string, unknown> = {}) {
  return {
    ...observationResponse,
    properties: {
      ...observationResponse.properties,
      timestamp: new Date(Date.now() - 5 * 60_000).toISOString(),
      ...overrides,
    },
  };
}

describe('NwsService', () => {
  let service: Awaited<typeof import('@/services/nws/nws-service.js')>;

  beforeEach(async () => {
    vi.resetModules();
    mockFetch.mockReset();
    // A request no test queued a response for fails loudly instead of reaching live NWS.
    mockFetch.mockImplementation(async (input) => {
      throw new Error(`Unmocked fetch: ${String(input)}`);
    });

    delete process.env.NWS_USER_AGENT;
    service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getForecast', () => {
    it('resolves points then fetches forecast', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      expect(result.location.city).toBe('Seattle');
      expect(result.location.state).toBe('WA');
      expect(result.location.office).toBe('SEW');
      expect(result.location.forecastZone).toBe('WAZ558');
      expect(result.location.county).toBe('WAC033');
      expect(result.forecast.periods).toHaveLength(2);
      expect(result.forecast.periods[0]!.name).toBe('Today');
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('reads a forecast NWS sends without updateTime as updateTime null', async () => {
      const { updateTime: _omitted, ...properties } = forecastResponse.properties;
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse({ properties }));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      expect(result.forecast.updateTime).toBeNull();
      expect(result.forecast.generatedAt).toBe(forecastResponse.properties.generatedAt);
    });

    it('uses cached points on second call', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);
      await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      // Points fetched once, forecast fetched twice
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it.each([
      // Four-decimal inputs go as given, though 39.7392 * 10000 is 397391.99999999994.
      [39.7392, -104.9903, '/points/39.7392,-104.9903'],
      [61.2181, -149.9003, '/points/61.2181,-149.9003'],
      [47.6062, -122.3321, '/points/47.6062,-122.3321'],
      // Past four decimals, digits are cut, never rounded.
      [47.606299, -122.332199, '/points/47.6062,-122.3321'],
    ])('requests /points for (%d, %d) at four decimals: %s', async (lat, lon, path) => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      await service
        .getNwsService()
        .getForecast(lat, lon, false, createMockContext({ tenantId: 'test' }));

      expect(new URL(String(mockFetch.mock.calls[0]![0])).pathname).toBe(path);
    });

    it('fetches hourly forecast URL when hourly=true', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().getForecast(47.6062, -122.3321, true, ctx);

      const secondCall = mockFetch.mock.calls[1]!;
      expect(secondCall[0]).toContain('forecast/hourly');
    });
  });

  describe('searchAlerts', () => {
    it('returns alerts matching filters', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(alertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .searchAlerts({ area: 'WA', event: ['wind'], status: 'Actual' }, ctx);

      expect(result.alerts).toHaveLength(1);
      expect(result.alerts[0]!.event).toBe('Wind Advisory');
      expect(result.alerts[0]!.severity).toBe('Moderate');
      expect(result.alerts[0]!.ends).toBe('2026-04-03T18:00:00-07:00');
    });

    describe('CAP parameters (issue #66)', () => {
      const RIW_PROPERTIES = capParametersAlertsResponse.features[1]!.properties;

      /** One captured alert with its parameters replaced, parsed by a search. */
      async function parseWithParameters(parameters: unknown) {
        mockFetch.mockResolvedValueOnce(
          jsonResponse({ features: [{ properties: { ...RIW_PROPERTIES, parameters } }] }),
        );
        const result = await service
          .getNwsService()
          .searchAlerts({}, createMockContext({ tenantId: 'test' }));
        return result.alerts[0]!;
      }

      it('surfaces office, vtec, nwsHeadline, and hazard from each captured parameters block', async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(capParametersAlertsResponse));

        const ctx = createMockContext({ tenantId: 'test' });
        const result = await service.getNwsService().searchAlerts({}, ctx);

        expect(
          result.alerts.map(({ event, office, vtec, nwsHeadline, hazard }) => ({
            event,
            office,
            vtec,
            nwsHeadline,
            hazard,
          })),
        ).toEqual([
          {
            event: 'Severe Thunderstorm Warning',
            office: 'LOX',
            vtec: ['/O.CON.KLOX.SV.W.0012.000000T0000Z-261022T1745Z/'],
            nwsHeadline:
              'A SEVERE THUNDERSTORM WARNING REMAINS IN EFFECT UNTIL 1045 AM PDT FOR CENTRAL LOS ANGELES COUNTY',
            hazard: {
              maxHailSize: 'Up to .75',
              maxWindGust: '60 MPH',
              hailThreat: 'RADAR INDICATED',
              windThreat: 'RADAR INDICATED',
              tornadoDetection: 'POSSIBLE',
              eventMotionDescription:
                '2026-10-22T17:17:00-00:00...storm...222DEG...11KT...34.0,-118.1',
            },
          },
          {
            event: 'Red Flag Warning',
            office: 'RIW',
            vtec: ['/O.CON.KRIW.FW.W.0031.261023T1800Z-261024T0200Z/'],
            nwsHeadline: 'RED FLAG WARNING REMAINS IN EFFECT FROM NOON TO 8 PM MDT FRIDAY',
            hazard: null,
          },
          {
            // AWIPS identifier CWFALU: "ALU" is a product location code, not an office.
            event: 'Gale Warning',
            office: 'AFC',
            vtec: ['/O.NEW.PAFC.GL.W.1538.261023T1300Z-261024T1300Z/'],
            nwsHeadline: 'GALE WARNING FRIDAY AND FRIDAY NIGHT',
            hazard: null,
          },
          {
            event: 'Special Weather Statement',
            office: 'GUM',
            vtec: [],
            nwsHeadline:
              'INVEST 97W DEVELOPING OVER THE NORTHERN MARSHALL ISLANDS, NOW THE SUBJECT OF A TROPICAL CYCLONE FORMATION ALERT... ...LOCALLY HEAVY SHOWERS, SURGING WEST WINDS AND SWELL EXPECTED',
            hazard: null,
          },
          {
            event: 'Rip Current Statement',
            office: 'SJU',
            vtec: ['/O.CON.TJSJ.RP.S.0023.000000T0000Z-261024T2200Z/'],
            nwsHeadline:
              'HIGH RIP CURRENT RISK REMAINS IN EFFECT THROUGH SATURDAY AFTERNOON... ...HIGH SURF ADVISORY REMAINS IN EFFECT UNTIL 6 PM AST THIS EVENING',
            hazard: null,
          },
          {
            event: 'Tsunami Warning',
            office: null,
            vtec: ['/T.NEW.PAAQ.TS.W.9018.261021T1631Z-261021T1731Z/'],
            nwsHeadline: null,
            hazard: null,
          },
          { event: 'Test Message', office: null, vtec: [], nwsHeadline: null, hazard: null },
        ]);
      });

      it('carries none of the parameters it does not surface', async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(capParametersAlertsResponse));

        const ctx = createMockContext({ tenantId: 'test' });
        const serialized = JSON.stringify(await service.getNwsService().searchAlerts({}, ctx));

        for (const key of ['BLOCKCHANNEL', 'EAS-ORG', 'AWIPSidentifier', 'eventEndingTime']) {
          expect(serialized).not.toContain(key);
        }
        expect(serialized).not.toContain('"parameters"');
      });

      it.each([
        ['a contiguous-US office', 'WWUS85 KRIW 230445', 'RIW'],
        ['an Alaska office', 'FZAK52 PAFC 230020', 'AFC'],
        ['Honolulu', 'FXHW60 PHFO 230706', 'HFO'],
        ['Guam', 'WWPQ81 PGUM 230232', 'GUM'],
        ['San Juan, whose AFD location is SJU', 'WHCA42 TJSJ 230740', 'SJU'],
        // The header of Pago Pago's own AFD; no American Samoa alert was captured.
        ['Pago Pago, whose AFD location is PPG', 'FXZS60 NSTU 230110', 'PPG'],
        ['a corrected header with a BBB suffix', 'WGUS75 KTWC 230254 RRA', 'TWC'],
        ['the National Tsunami Warning Center', 'WEPA41 PAAQ 211631', null],
        // Same header shape under the Pacific Tsunami Warning Center's centre code.
        ['the Pacific Tsunami Warning Center', 'WEPA41 PHEB 211631', null],
        ['the national test message', 'NZUS91 KWBC 230824', null],
        ['a header with no separators', 'WWUS85KRIW230445', null],
        ['a header missing its time group', 'WWUS85 KRIW', null],
        // The heading is the whole field: nothing before it, nothing after the BBB group.
        ['text before the heading', 'X WWUS85 KRIW 230445', null],
        ['a time group with a seventh digit', 'WWUS85 KRIW 2304451', null],
        ['a lowercase centre', 'WWUS85 kriw 230445', null],
        ['an empty header', '', null],
      ])('derives office from %s', async (_label, wmo, office) => {
        const alert = await parseWithParameters({
          ...RIW_PROPERTIES.parameters,
          WMOidentifier: [wmo],
        });

        expect(alert.office).toBe(office);
      });

      it.each([
        ['no parameters block', undefined],
        ['an empty parameters block', {}],
        ['parameters that are not an object', 'VTEC'],
        ['none of the surfaced keys', { BLOCKCHANNEL: ['EAS'], 'EAS-ORG': ['WXR'] }],
        [
          'values that are not string arrays',
          { WMOidentifier: 'WWUS85 KRIW 230445', VTEC: [1], NWSheadline: [] },
        ],
      ])(
        'reads %s as no office, no VTEC, no headline, and no hazard',
        async (_label, parameters) => {
          const alert = await parseWithParameters(parameters);

          expect(alert).toMatchObject({ office: null, vtec: [], nwsHeadline: null, hazard: null });
        },
      );

      it('keeps each hazard tag NWS sent, element 0, verbatim, and no other key', async () => {
        const alert = await parseWithParameters({
          ...RIW_PROPERTIES.parameters,
          waterspoutDetection: ['POSSIBLE'],
          flashFloodDetection: ['RADAR AND GAUGE INDICATED', 'OBSERVED'],
          maxWindGust: ['Up to 34 knots'],
          WEAHandling: ['Imminent Threat'],
        });

        expect(alert.hazard).toEqual({
          maxWindGust: 'Up to 34 knots',
          flashFloodDetection: 'RADAR AND GAUGE INDICATED',
          waterspoutDetection: 'POSSIBLE',
        });
      });

      it('keeps every VTEC string NWS sent, in order', async () => {
        const vtec = [
          '/O.EXT.KRIW.FW.W.0031.261023T1800Z-261024T0200Z/',
          '/O.CAN.KRIW.FW.A.0012.261023T1800Z-261024T0200Z/',
        ];
        const alert = await parseWithParameters({ ...RIW_PROPERTIES.parameters, VTEC: vtec });

        expect(alert.vtec).toEqual(vtec);
      });
    });

    it('maps a null ends to null for open-ended hazards (regression: issue #18)', async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          features: [
            {
              properties: {
                id: 'urn:oid:open-ended',
                event: 'Flood Warning',
                headline: 'Flood Warning until further notice',
                description: 'Open-ended flooding.',
                instruction: null,
                severity: 'Severe',
                urgency: 'Expected',
                certainty: 'Likely',
                areaDesc: 'Chelan County',
                sent: '2026-06-21T10:30:00-07:00',
                effective: '2026-06-21T10:30:00-07:00',
                onset: '2026-06-21T11:00:00-07:00',
                ends: null,
                expires: '2026-06-27T12:00:00-07:00',
                status: 'Actual',
                messageType: 'Alert',
                senderName: 'NWS Pendleton OR',
                affectedZones: ['https://api.weather.gov/zones/forecast/WAZ027'],
              },
            },
          ],
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts[0]!.ends).toBeNull();
      expect(result.alerts[0]!.onset).toBe('2026-06-21T11:00:00-07:00');
    });

    it('keeps each affected zone paired with its upstream type (regression: issue #31)', async () => {
      // The zone type lives in the /zones/{type}/{code} URL. Keeping only the
      // last segment flattened forecast, county, and fire zones into one
      // indistinguishable string[], so callers could not tell which codes chain
      // into nws_get_zone_forecast.
      mockFetch.mockResolvedValueOnce(jsonResponse(zoneTypedAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts[0]!.affectedZones).toEqual([
        { code: 'WAZ558', type: 'forecast' },
        { code: 'WAZ507', type: 'forecast' },
      ]);
      expect(result.alerts[1]!.affectedZones).toEqual([{ code: 'WAC033', type: 'county' }]);
      expect(result.alerts[2]!.affectedZones).toEqual([
        { code: 'WAZ027', type: 'forecast' },
        { code: 'WAC007', type: 'county' },
        { code: 'WAZ690', type: 'fire' },
      ]);
    });

    it('reports an unrecognized zone URL shape as an unknown type rather than guessing', async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          features: [
            {
              properties: {
                ...alertsResponse.features[0]!.properties,
                affectedZones: ['WAZ558'],
              },
            },
          ],
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts[0]!.affectedZones).toEqual([{ code: 'WAZ558', type: 'unknown' }]);
    });

    it('maps the CAP lifecycle fields on an original issuance (issue #33)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(alertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts[0]).toMatchObject({
        sent: '2026-04-03T06:00:00-07:00',
        effective: '2026-04-03T06:00:00-07:00',
        status: 'Actual',
        messageType: 'Alert',
        references: [],
      });
      // The hazard-timing fields keep their own meaning alongside the new ones.
      expect(result.alerts[0]!.onset).toBe('2026-04-03T12:00:00-07:00');
      expect(result.alerts[0]!.ends).toBe('2026-04-03T18:00:00-07:00');
      expect(result.alerts[0]!.expires).toBe('2026-04-04T00:00:00-07:00');
    });

    it('compacts prior-alert references on an Update message to identifier and sent (issue #33)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(updateAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts[0]!.messageType).toBe('Update');
      expect(result.alerts[0]!.references).toEqual([
        {
          identifier: 'urn:oid:2.49.0.1.840.0.update.001.1',
          sent: '2026-08-12T21:54:00-06:00',
        },
        {
          identifier: 'urn:oid:2.49.0.1.840.0.update.000.1',
          sent: '2026-08-12T18:30:00-06:00',
        },
      ]);
      // The upstream @id and sender keys are deliberately not carried through.
      expect(JSON.stringify(result.alerts[0]!.references)).not.toContain('sender');
      expect(JSON.stringify(result.alerts[0]!.references)).not.toContain('@id');
    });

    it('treats an absent references array as no prior messages', async () => {
      const { references: _dropped, ...withoutReferences } = alertsResponse.features[0]!.properties;
      mockFetch.mockResolvedValueOnce(
        jsonResponse({ features: [{ properties: withoutReferences }] }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts[0]!.references).toEqual([]);
    });

    describe('references ordering (issue #56)', () => {
      /** Answer every /alerts/active request with `body`; any other URL stays unmocked. */
      function serveAlerts(body: unknown) {
        mockFetch.mockImplementation(async (input) => {
          const url = new URL(String(input));
          if (url.hostname === 'api.weather.gov' && url.pathname === '/alerts/active') {
            return jsonResponse(body);
          }
          throw new Error(`Unmocked fetch: ${url.href}`);
        });
      }

      async function referencesFor(references: ReturnType<typeof capReference>[]) {
        serveAlerts(updateAlertWithReferences(references));
        const ctx = createMockContext({ tenantId: 'test' });
        const result = await service.getNwsService().searchAlerts({}, ctx);
        return result.alerts[0]!.references;
      }

      it('sorts references that arrive oldest first to newest first', async () => {
        serveAlerts(ascendingReferencesAlertsResponse);

        const ctx = createMockContext({ tenantId: 'test' });
        const result = await service.getNwsService().searchAlerts({}, ctx);

        expect(result.alerts[0]!.references).toEqual([
          { identifier: 'urn:oid:2.49.0.1.840.0.asc.003.1', sent: '2026-10-16T01:08:00-05:00' },
          { identifier: 'urn:oid:2.49.0.1.840.0.asc.002.1', sent: '2026-10-16T00:33:00-05:00' },
          { identifier: 'urn:oid:2.49.0.1.840.0.asc.001.1', sent: '2026-10-16T00:15:00-05:00' },
        ]);
      });

      it('lists the sorted identifiers in that order on both surfaces of nws_search_alerts', async () => {
        serveAlerts(ascendingReferencesAlertsResponse);
        const { searchAlertsTool } = await import(
          '@/mcp-server/tools/definitions/search-alerts.tool.js'
        );

        const result = await runToolContract(searchAlertsTool, {});
        const text = result.content
          .filter((block) => block.type === 'text')
          .map((block) => (block as { text: string }).text)
          .join('\n');
        const supersedes = text.split('\n').filter((line) => line.startsWith('**Supersedes:**'));
        const expected = ['003', '002', '001'].map((n) => `urn:oid:2.49.0.1.840.0.asc.${n}.1`);

        expect(result.isError).toBeFalsy();
        expect(
          (
            result.structuredContent as { alerts: { references: { identifier: string }[] }[] }
          ).alerts[0]!.references.map((r) => r.identifier),
        ).toEqual(expected);
        // One Supersedes line, listing exactly these identifiers in this order.
        expect(supersedes).toHaveLength(1);
        expect(supersedes[0]!.match(/urn:oid:\S+/g)).toEqual(expected);
      });

      it('compares instants, not strings, across a DST change', async () => {
        // 01:30-04:00 is 05:30Z; 01:15-05:00 is 06:15Z, the later instant despite
        // its earlier wall-clock string.
        const references = await referencesFor([
          capReference('urn:oid:edt', '2026-11-01T01:30:00-04:00'),
          capReference('urn:oid:est', '2026-11-01T01:15:00-05:00'),
        ]);

        expect(references.map((r) => r.identifier)).toEqual(['urn:oid:est', 'urn:oid:edt']);
      });

      it('keeps upstream relative order for references sent at the same instant', async () => {
        // Each pair below is one instant; the second pair is written in two offsets,
        // so a string comparison would reorder it.
        const references = await referencesFor([
          capReference('urn:oid:older', '2026-10-15T23:43:00-05:00'),
          capReference('urn:oid:same-a', '2026-10-16T01:14:00-05:00'),
          capReference('urn:oid:same-b', '2026-10-16T01:14:00-05:00'),
          capReference('urn:oid:offset-a', '2026-10-16T00:00:00-05:00'),
          capReference('urn:oid:offset-b', '2026-10-16T05:00:00Z'),
        ]);

        expect(references.map((r) => r.identifier)).toEqual([
          'urn:oid:same-a',
          'urn:oid:same-b',
          'urn:oid:offset-a',
          'urn:oid:offset-b',
          'urn:oid:older',
        ]);
      });

      it('sorts a reference with an unparseable sent last, keeping its value verbatim', async () => {
        const references = await referencesFor([
          capReference('urn:oid:garbled', 'not-a-timestamp'),
          capReference('urn:oid:earlier', '2026-10-16T00:15:00-05:00'),
          capReference('urn:oid:blank', ''),
          capReference('urn:oid:later', '2026-10-16T01:08:00-05:00'),
        ]);

        expect(references).toEqual([
          { identifier: 'urn:oid:later', sent: '2026-10-16T01:08:00-05:00' },
          { identifier: 'urn:oid:earlier', sent: '2026-10-16T00:15:00-05:00' },
          { identifier: 'urn:oid:garbled', sent: 'not-a-timestamp' },
          { identifier: 'urn:oid:blank', sent: '' },
        ]);
      });
    });

    it('collapses byte-identical duplicate features on id, keeping the first occurrence (issue #36)', async () => {
      // `/alerts/active` repeats some alerts verbatim within one response. The
      // second copy carries no information, so passing it through inflates every
      // downstream count and makes a caller's own dedupe look like truncation.
      mockFetch.mockResolvedValueOnce(jsonResponse(duplicateAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts.map((alert) => alert.id)).toEqual([
        'urn:oid:duplicated-air-quality',
        'urn:oid:distinct-wind-advisory',
      ]);
      // The surviving copy is the first occurrence, unmodified.
      expect(result.alerts[0]).toMatchObject({
        event: 'Air Quality Alert',
        areaDesc: 'Central Washington',
        sent: '2026-04-03T08:00:00-07:00',
      });
    });

    it('collapses duplicates before the event filter, so a matching alert is counted once (issue #36)', async () => {
      // Dedupe has to run on the raw feature array. Filtering first and dedupeing
      // after would leave the duplicate in play for any caller reading the count
      // off the filtered set.
      mockFetch.mockResolvedValueOnce(jsonResponse(duplicateAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({ event: ['air  quality'] }, ctx);

      expect(result.alerts).toHaveLength(1);
      expect(result.alerts[0]!.id).toBe('urn:oid:duplicated-air-quality');
      // Keeps deduplicated unfiltered alerts in memory so event rewrites never refetch /alerts/active.
      expect(result.unfilteredAlerts?.map((alert) => alert.id)).toEqual([
        'urn:oid:duplicated-air-quality',
        'urn:oid:distinct-wind-advisory',
      ]);
    });

    it('sends region_type lowercased and region comma-joined upstream (issue #32)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(emptyAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().searchAlerts({ region: ['GL', 'GM'] }, ctx);

      expect(String(mockFetch.mock.calls[0]![0])).toBe(
        'https://api.weather.gov/alerts/active?region=GL%2CGM',
      );

      mockFetch.mockResolvedValueOnce(jsonResponse(emptyAlertsResponse));
      await service.getNwsService().searchAlerts({ region_type: 'Marine' }, ctx);

      // NWS rejects "Marine" with its own enumeration error — only the lowercase
      // form is accepted upstream.
      expect(String(mockFetch.mock.calls[1]![0])).toBe(
        'https://api.weather.gov/alerts/active?region_type=marine',
      );
    });

    it.each([
      [{ areas: ['MA', 'ME', 'RI'] }, 'area=MA%2CME%2CRI'],
      [{ zones: ['PZZ131', 'PZZ135'] }, 'zone=PZZ131%2CPZZ135'],
      [{ urgency: ['Unknown', 'Immediate'] }, 'urgency=Unknown%2CImmediate'],
      [{ areas: [], zones: [], urgency: [] }, ''],
    ])('sends %j to both alert endpoints (issues #104, #105)', async (filters, query) => {
      mockFetch.mockImplementation(async () => jsonResponse(emptyAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().searchAlerts(filters, ctx);
      await service.getNwsService().searchAlertWindow({ ...filters, limit: 26 }, ctx);

      expect(mockFetch.mock.calls.map(([url]) => String(url))).toEqual([
        `https://api.weather.gov/alerts/active${query && `?${query}`}`,
        `https://api.weather.gov/alerts?${query && `${query}&`}limit=26`,
      ]);
    });

    it('looks up every zone code in one request, reading one code with two records once (issue #98)', async () => {
      const record = (id: string, type: string) => ({
        type: 'Feature',
        geometry: null,
        properties: { '@type': 'wx:Zone', id, type },
      });
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          features: [
            record('CAZ288', 'fire'),
            record('NDZ040', 'fire'),
            record('NDZ040', 'public'),
          ],
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const lookup = await service
        .getNwsService()
        .lookUpZones(['NDZ040', 'WAZ999', 'CAZ288'], ctx, ctx.signal);

      expect(lookup).toEqual({ status: 'read', known: new Set(['CAZ288', 'NDZ040']) });
      expect(mockFetch.mock.calls.map(([url]) => String(url))).toEqual([
        'https://api.weather.gov/zones?id=NDZ040%2CWAZ999%2CCAZ288&include_geometry=false',
      ]);
    });

    it('omits region and region_type from the query when they are not supplied', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(emptyAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().searchAlerts({ region: [], area: 'WA' }, ctx);

      const url = String(mockFetch.mock.calls[0]![0]);
      expect(url).not.toContain('region');
      expect(url).toContain('area=WA');
    });

    it('normalizes each supported status value to lowercase for the upstream API', async () => {
      mockFetch.mockImplementation(async () => jsonResponse(emptyAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const statuses = ['Actual', 'Exercise', 'System', 'Test', 'Draft'] as const;

      for (const status of statuses) {
        await service.getNwsService().searchAlerts({ status }, ctx);
      }

      const urls = mockFetch.mock.calls.map(([url]) => String(url));
      expect(urls).toEqual(
        statuses.map(
          (status) => `https://api.weather.gov/alerts/active?status=${status.toLowerCase()}`,
        ),
      );
    });

    it('returns empty array when no alerts', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(emptyAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().searchAlerts({}, ctx);

      expect(result.alerts).toHaveLength(0);
    });

    describe('nws_search_alerts continuation over the real service (issue #63)', () => {
      it('requests the minting query upstream when the cursor is sent alone', async () => {
        mockFetch.mockImplementation(async () => jsonResponse(duplicateAlertsResponse));
        const { searchAlertsTool } = await import(
          '@/mcp-server/tools/definitions/search-alerts.tool.js'
        );

        const first = await runToolContract(searchAlertsTool, { area: 'wa', limit: 1 });
        const nextCursor = (first.structuredContent as { nextCursor: string }).nextCursor;
        const second = await runToolContract(searchAlertsTool, { cursor: nextCursor });

        expect(second.isError).toBeFalsy();
        expect(second.structuredContent).toMatchObject({
          alerts: [{ id: 'urn:oid:distinct-wind-advisory' }],
          totalCount: 2,
          appliedFilters: 'area=WA',
        });
        expect(mockFetch.mock.calls.map(([url]) => String(url))).toEqual([
          'https://api.weather.gov/alerts/active?area=WA&status=actual',
          'https://api.weather.gov/alerts/active?area=WA&status=actual',
        ]);
      });

      it.each([
        ['a malformed token', 'not-a-real-cursor'],
        // `encodeCursor` refuses this window, so the token is built raw.
        ['a fractional offset', Buffer.from('{"offset":1.5,"limit":3}').toString('base64url')],
        [
          'carried filters that fail the area check',
          encodeCursor({ offset: 3, limit: 3, filters: { area: 'ZZ' } }),
        ],
      ])('fails %s as invalid_cursor without a request', async (_label, cursor) => {
        const { searchAlertsTool } = await import(
          '@/mcp-server/tools/definitions/search-alerts.tool.js'
        );

        const result = await runToolContract(searchAlertsTool, { area: 'WA', cursor });

        expect(result.isError).toBe(true);
        expect(
          (result.structuredContent as { error: { code: number; data?: { reason?: string } } })
            .error,
        ).toMatchObject({
          code: JsonRpcErrorCode.InvalidParams,
          data: { reason: 'invalid_cursor' },
        });
        // The beforeEach catch-all records and rejects any request, so none went out.
        expect(mockFetch).not.toHaveBeenCalled();
      });
    });

    /**
     * Window mode through the real tool and this service, over a fetch fake. Date is
     * pinned so the windows below sit inside NWS's 7-day retention.
     */
    describe('nws_search_alerts window mode over the real service (issue #81)', () => {
      type Message = readonly [id: string, sent: string, event: string, messageType: string];
      interface Page {
        alerts: { id: string; sent: string }[];
        nextCursor?: string;
        notice?: string;
        text: string;
        totalCount?: number;
      }

      const WINDOW = { start: '2026-11-11T02:00:00Z', end: '2026-11-11T03:00:00Z' } as const;
      let searchAlertsTool: Awaited<
        typeof import('@/mcp-server/tools/definitions/search-alerts.tool.js')
      >['searchAlertsTool'];

      beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-11T12:00:00Z'));
        ({ searchAlertsTool } = await import(
          '@/mcp-server/tools/definitions/search-alerts.tool.js'
        ));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      /**
       * Answer `/alerts` as NWS does over `messages`: the ones sent within `start` and
       * `end`, inclusive and compared by instant, newest first, at most `limit`, with
       * the messages that share an instant shuffled anew on every request.
       * `/alerts/types` serves the live catalog. Returns every requested URL and, per
       * `/alerts` response, the IDs it served in order.
       */
      function serveWindow(messages: readonly Message[]) {
        const requests: URL[] = [];
        const served: string[][] = [];
        let seed = 81;
        const random = () => {
          seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
          return seed / 2 ** 32;
        };
        mockFetch.mockImplementation(async (input) => {
          const url = new URL(String(input));
          requests.push(url);
          if (url.pathname === '/alerts/types') return jsonResponse(alertTypesCatalogResponse);
          if (url.pathname !== '/alerts') throw new Error(`Unexpected fetch: ${url}`);
          const bound = (name: string, missing: number) => {
            const value = url.searchParams.get(name);
            return value === null ? missing : Date.parse(value);
          };
          const startMs = bound('start', Number.NEGATIVE_INFINITY);
          const endMs = bound('end', Number.POSITIVE_INFINITY);
          const ties = new Map<number, Message[]>();
          for (const message of messages) {
            const sentMs = Date.parse(message[1]);
            if (sentMs < startMs || sentMs > endMs) continue;
            const tie = ties.get(sentMs);
            if (tie) tie.push(message);
            else ties.set(sentMs, [message]);
          }
          const page = [...ties]
            .sort(([a], [b]) => b - a)
            .flatMap(([, tie]) => {
              const shuffled = [...tie];
              for (let i = shuffled.length - 1; i > 0; i--) {
                const j = Math.floor(random() * (i + 1));
                [shuffled[i], shuffled[j]] = [shuffled[j] as Message, shuffled[i] as Message];
              }
              return shuffled;
            })
            .slice(0, Number(url.searchParams.get('limit')));
          served.push(page.map(([id]) => id));
          return jsonResponse({ features: page.map((message) => alertMessageFeature(...message)) });
        });
        return { requests, served };
      }

      /** Run a search from `args`, then follow each nextCursor alone to the last page. */
      async function walk(args: Record<string, unknown>): Promise<Page[]> {
        const pages: Page[] = [];
        let next: Record<string, unknown> | undefined = args;
        while (next && pages.length < 40) {
          const result: Awaited<ReturnType<typeof runToolContract>> = await runToolContract(
            searchAlertsTool,
            next as never,
          );
          expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
          const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join();
          const page: Page = { ...(result.structuredContent as Omit<Page, 'text'>), text };
          pages.push(page);
          next = page.nextCursor ? { cursor: page.nextCursor } : undefined;
        }
        return pages;
      }

      /** Each `/alerts` request's window bounds, limit, and whether it sent NWS's cursor. */
      const windowParams = (requests: readonly URL[]) =>
        requests
          .filter((url) => url.pathname === '/alerts')
          .map((url) => [
            url.searchParams.get('start'),
            url.searchParams.get('end'),
            url.searchParams.get('limit'),
            url.searchParams.has('cursor'),
          ]);

      const idsOf = (pages: readonly Page[]) =>
        pages.flatMap((page) => page.alerts.map((a) => a.id));

      it('walks 51 messages at limit 7, each once and newest first, though NWS reorders ties', async () => {
        const { requests, served } = serveWindow(windowAlertMessages);

        const pages = await walk({ ...WINDOW, limit: 7 });

        // 51 = 7 × 7 + 2: the last page holds the remainder, never nothing.
        expect(pages.map((page) => page.alerts.length)).toEqual([7, 7, 7, 7, 7, 7, 7, 2]);
        const ids = idsOf(pages);
        expect([...ids].sort()).toEqual(windowAlertMessages.map(([id]) => id).sort());
        const sentMs = pages.flatMap((page) => page.alerts.map((a) => Date.parse(a.sent)));
        expect(sentMs).toEqual([...sentMs].sort((a, b) => b - a));
        for (const page of pages) {
          expect(page.totalCount).toBeUndefined();
          for (const alert of page.alerts)
            expect(page.text).toContain(escapeMarkdownInline(alert.id));
        }
        // Each request ends at the instant the previous page ended at and asks for the
        // messages already returned there, plus a page, plus one; none sends NWS's cursor.
        const start = WINDOW.start;
        expect(windowParams(requests)).toEqual([
          [start, WINDOW.end, '8', false],
          [start, '2026-11-11T02:44:00Z', '11', false],
          [start, '2026-11-11T02:37:00Z', '14', false],
          [start, '2026-11-11T02:37:00Z', '21', false],
          [start, '2026-11-11T02:37:00Z', '28', false],
          [start, '2026-11-11T02:37:00Z', '35', false],
          [start, '2026-11-11T02:33:00Z', '12', false],
          [start, '2026-11-11T02:33:00Z', '19', false],
        ]);
        // The four requests that served 14 or more of the 30-message tie each served it
        // in a different order.
        const tieOrders = served
          .filter((page) => page.length >= 14)
          .map((page) => page.slice(0, 14));
        expect(new Set(tieOrders.map((order) => order.join())).size).toBe(4);
      });

      it('returns a window holding exactly limit messages in one request, with no nextCursor', async () => {
        const { requests } = serveWindow(windowAlertMessages);

        // 02:44Z to 03:00Z holds 8 messages: one at 02:57Z, three at 02:51Z, four at 02:44Z.
        const pages = await walk({ start: '2026-11-11T02:44:00Z', end: WINDOW.end, limit: 8 });

        expect(pages).toHaveLength(1);
        expect(pages[0]!.alerts).toHaveLength(8);
        expect(pages[0]!.nextCursor).toBeUndefined();
        expect(pages[0]!.notice).toBeUndefined();
        expect(windowParams(requests)).toEqual([['2026-11-11T02:44:00Z', WINDOW.end, '9', false]]);
      });

      it('walks a window whose start equals its end through the 30 messages sent at that instant', async () => {
        const instant = '2026-11-11T02:37:00Z';
        const { requests } = serveWindow(windowAlertMessages);

        const pages = await walk({ start: instant, end: instant });

        expect(pages.map((page) => page.alerts.length)).toEqual([25, 5]);
        expect(idsOf(pages).sort()).toEqual(
          windowAlertMessages
            .filter(([, sent]) => Date.parse(sent) === Date.parse(instant))
            .map(([id]) => id)
            .sort(),
        );
        expect(windowParams(requests)).toEqual([
          [instant, instant, '26', false],
          [instant, instant, '51', false],
        ]);
      });

      it('stops a walk through a tie no request can page past, never asking for more than 500', async () => {
        // 500 segments of one product, all sent at one instant.
        const hash = 'ab'.repeat(20);
        const tie = Array.from(
          { length: 500 },
          (_, i): Message => [
            `urn:oid:2.49.0.1.840.0.${hash}.${String((i >> 1) + 1).padStart(3, '0')}.${(i % 2) + 1}`,
            '2026-11-11T02:37:00Z',
            'Small Craft Advisory',
            'Update',
          ],
        );
        const { requests } = serveWindow(tie);

        const pages = await walk({ ...WINDOW });

        // A token carries the IDs returned at the tie, and the next request asks for
        // those plus a page plus one, so a page shrinks to fit 500: at 475 carried the
        // 20th page holds 24, and at 499 carried no request can page past the tie.
        expect(pages.map((page) => page.alerts.length)).toEqual([...Array(19).fill(25), 24]);
        expect(new Set(idsOf(pages)).size).toBe(499);
        expect(pages.at(-1)!.nextCursor).toBeUndefined();
        expect(pages.at(-1)!.notice).toContain('already returned 499 issued at');
        const limits = windowParams(requests).map(([, , limit]) => Number(limit));
        expect(limits).toHaveLength(20);
        expect(Math.max(...limits)).toBe(500);
        expect(windowParams(requests).some(([, , , cursor]) => cursor)).toBe(false);
      });

      it.each([
        ['Alert', 'Actual', 'alert', 'actual'],
        ['Update', 'Exercise', 'update', 'exercise'],
        ['Cancel', 'Test', 'cancel', 'test'],
      ] as const)(
        'sends message_type %s and status %s lowercased to /alerts/active and /alerts',
        async (messageType, status, sentType, sentStatus) => {
          mockFetch.mockImplementation(async () => jsonResponse(emptyAlertsResponse));

          await runToolContract(searchAlertsTool, { message_type: messageType, status });
          await runToolContract(searchAlertsTool, {
            message_type: messageType,
            status,
            start: WINDOW.start,
          });

          expect(
            mockFetch.mock.calls.map(([input]) => {
              const url = new URL(String(input));
              return [
                url.pathname,
                url.searchParams.get('status'),
                url.searchParams.get('message_type'),
              ];
            }),
          ).toEqual([
            ['/alerts/active', sentStatus, sentType],
            ['/alerts', sentStatus, sentType],
          ]);
        },
      );

      it.each([
        [['thunderstorm'], 'Severe Thunderstorm Warning,Severe Thunderstorm Watch'],
        [
          ['TORNADO', ' thunderstorm '],
          'Severe Thunderstorm Warning,Severe Thunderstorm Watch,Tornado Warning,Tornado Watch',
        ],
      ])(
        'resolves event %j to the type names it matches and sends them to /alerts',
        async (event, sent) => {
          const { requests } = serveWindow([]);

          const result = await runToolContract(searchAlertsTool, { ...WINDOW, event });

          expect(result.isError).toBeFalsy();
          expect(requests.map((url) => url.pathname)).toEqual(['/alerts/types', '/alerts']);
          expect(requests[1]!.searchParams.getAll('event')).toEqual([sent]);
        },
      );

      it('answers an event term no type matches with no alerts and no /alerts request', async () => {
        const { requests } = serveWindow(windowAlertMessages);

        const result = await runToolContract(searchAlertsTool, { ...WINDOW, event: ['hailnado'] });

        expect(result.isError).toBeFalsy();
        expect(requests.map((url) => url.pathname)).toEqual(['/alerts/types']);
        const page = result.structuredContent as { alerts: unknown[]; notice: string };
        expect(page.alerts).toEqual([]);
        expect(page.notice).toContain('nws_list_alert_types');
        const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join();
        expect(text).toContain('nws_list_alert_types');
      });

      it('fails an event search when /alerts/types carries no type names, rather than answering no match', async () => {
        const requests: string[] = [];
        mockFetch.mockImplementation(async (input) => {
          const url = new URL(String(input));
          requests.push(url.pathname);
          if (url.pathname === '/alerts/types') return jsonResponse({});
          throw new Error(`Unexpected fetch: ${url}`);
        });

        const result = await runToolContract(searchAlertsTool, { ...WINDOW, event: ['tornado'] });

        expect(result.isError).toBe(true);
        expect((result.structuredContent as { error: { code: number } }).error.code).toBe(
          JsonRpcErrorCode.SerializationError,
        );
        expect(requests).toEqual(['/alerts/types']);
      });

      it.each([
        ['start alone', { start: WINDOW.start }],
        ['end alone', { end: WINDOW.end }],
        ['start equal to end', { start: WINDOW.start, end: WINDOW.start }],
      ])('serves %s as a window, sending only the bounds given', async (_label, window) => {
        mockFetch.mockImplementation(async () => jsonResponse(emptyAlertsResponse));

        const result = await runToolContract(searchAlertsTool, window);

        expect(result.isError).toBeFalsy();
        expect((result.structuredContent as { window: unknown }).window).toEqual(window);
        const urls = mockFetch.mock.calls.map(([input]) => new URL(String(input)));
        expect(urls.map((url) => url.pathname)).toEqual(['/alerts']);
        expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({
          status: 'actual',
          ...window,
          limit: '26',
        });
      });
    });

    it('passes query params to the API and keeps event matching local', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(emptyAlertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service
        .getNwsService()
        .searchAlerts(
          { area: 'WA', severity: ['Severe', 'Extreme'], event: ['tornado'], status: 'Actual' },
          ctx,
        );

      const url = mockFetch.mock.calls[0]![0] as string;
      expect(url).toContain('area=WA');
      expect(url).toContain('severity=Severe%2CExtreme');
      expect(url).toContain('status=actual');
      expect(url).not.toContain('event=');
    });

    it('maps upstream 400 responses to validation errors', async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({ title: 'Bad Request', detail: 'Invalid alert query' }, 400),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
      await expect(result).rejects.toThrow('Invalid alert query');
    });

    it('maps upstream parameterErrors to actionable validation errors', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            correlationId: '5ac24233',
            parameterErrors: [
              {
                parameter: 'query.area',
                message: 'parameters may not be used together: area, point',
              },
            ],
            title: 'Bad Request',
            detail: 'Bad Request',
            status: 400,
          }),
          {
            status: 400,
            headers: { 'Content-Type': 'application/problem+json' },
          },
        ),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
      await expect(result).rejects.toThrow('parameters may not be used together: area, point');
    });

    it('maps title-only upstream 400 responses to validation errors', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ title: 'Bad Request' }, 400));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
      await expect(result).rejects.toThrow('Bad Request');
    });

    it('maps plain-text upstream 400 responses to validation errors', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('Upstream rejected the query', {
          status: 400,
          headers: { 'Content-Type': 'text/plain' },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
      await expect(result).rejects.toThrow('NWS API returned 400: Bad Request');
    });

    describe('a point outside NWS coverage (issue #58)', () => {
      /** Answer every /alerts/active request with one 400 body; any other URL stays unmocked. */
      function rejectAlerts(body: unknown) {
        mockFetch.mockImplementation(async (input) => {
          const url = new URL(String(input));
          if (url.hostname === 'api.weather.gov' && url.pathname === '/alerts/active') {
            return jsonResponse(body, 400);
          }
          throw new Error(`Unmocked fetch: ${url.href}`);
        });
      }

      it('raises the out-of-bounds point 400 as invalid_point, naming the point, with one request', async () => {
        rejectAlerts(outOfBoundsPointProblem);

        const ctx = createMockContext({ tenantId: 'test' });
        const error = await service
          .getNwsService()
          .searchAlerts({ point: '10,10' }, ctx)
          .catch((e: unknown) => e);

        expect(error).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'invalid_point', status: 400 },
        });
        expect((error as Error).message).toBe(
          'Point "10,10" is outside NWS coverage (NWS: Parameter "point" is invalid: out of bounds).',
        );
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      it('keeps a 400 InvalidParameter naming another parameter reason-less and verbatim', async () => {
        rejectAlerts({
          ...outOfBoundsPointProblem,
          detail: 'Parameter "status" is invalid: unknown value',
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const error = await service
          .getNwsService()
          .searchAlerts({ point: '47.6,-122.3' }, ctx)
          .catch((e: unknown) => e);

        expect(error).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
        expect((error as { data?: { reason?: unknown } }).data?.reason).toBeUndefined();
        expect((error as Error).message).toBe('Parameter "status" is invalid: unknown value');
      });

      it('keeps a 400 of another problem type reason-less on a point search', async () => {
        rejectAlerts({
          ...outOfBoundsPointProblem,
          type: 'https://api.weather.gov/problems/BadRequest',
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const error = await service
          .getNwsService()
          .searchAlerts({ point: '10,10' }, ctx)
          .catch((e: unknown) => e);

        expect(error).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
        expect((error as { data?: { reason?: unknown } }).data?.reason).toBeUndefined();
        expect((error as Error).message).toBe('Parameter "point" is invalid: out of bounds');
      });
    });
  });

  describe('getAlert', () => {
    const requestedUrls = () => mockFetch.mock.calls.map(([input]) => String(input));

    it('requests /alerts/{id} once and parses the Feature like a search result', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(currentAlertFeature));

      const ctx = createMockContext({ tenantId: 'test' });
      const alert = await service.getNwsService().getAlert(CURRENT_ALERT_ID, ctx);

      expect(requestedUrls()).toEqual([`https://api.weather.gov/alerts/${CURRENT_ALERT_ID}`]);
      const { properties } = currentAlertFeature;
      expect(alert).toEqual({
        id: CURRENT_ALERT_ID,
        event: 'Freeze Warning',
        headline: properties.headline,
        description: properties.description,
        instruction: properties.instruction,
        severity: 'Severe',
        urgency: 'Expected',
        certainty: 'Likely',
        areaDesc: 'Divide; Burke; Renville',
        sent: '2026-10-16T07:15:00-05:00',
        effective: '2026-10-16T07:15:00-05:00',
        onset: '2026-10-16T07:15:00-05:00',
        ends: '2026-10-16T10:00:00-05:00',
        expires: '2026-10-16T10:00:00-05:00',
        status: 'Actual',
        messageType: 'Update',
        // Upstream listed these oldest first; the shared parser puts the immediate
        // predecessor first and compacts each entry to identifier + sent.
        references: [
          { identifier: SUPERSEDED_ALERT_ID, sent: '2026-10-16T01:14:00-05:00' },
          {
            identifier: 'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.001.2',
            sent: '2026-10-15T23:43:00-05:00',
          },
          {
            identifier: 'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.002.1',
            sent: '2026-10-15T23:43:00-05:00',
          },
        ],
        senderName: 'NWS Bismarck ND',
        affectedZones: [
          { code: 'NDZ001', type: 'forecast' },
          { code: 'NDZ002', type: 'forecast' },
          { code: 'NDZ003', type: 'forecast' },
        ],
        // This trimmed capture carries no parameters block.
        office: null,
        vtec: [],
        nwsHeadline: null,
        hazard: null,
        geometry: null,
      });
    });

    it('derives the office of a fetched Red Flag Warning from its parameters (issue #66)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(redFlagAlertFeature));

      const ctx = createMockContext({ tenantId: 'test' });
      const alert = await service.getNwsService().getAlert(RED_FLAG_ALERT_ID, ctx);

      expect(alert).toMatchObject({
        office: 'BIS',
        vtec: ['/O.NEW.KBIS.FW.W.0019.261023T1800Z-261024T0200Z/'],
        nwsHeadline: 'RED FLAG WARNING IN EFFECT FROM NOON TO 8 PM MDT FRIDAY',
        hazard: null,
        affectedZones: [
          { code: 'NDZ040', type: 'fire' },
          { code: 'NDZ043', type: 'fire' },
        ],
      });
    });

    it('returns the same fields a search returns for the same Feature', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(currentAlertFeature))
        .mockResolvedValueOnce(jsonResponse({ features: [currentAlertFeature] }));

      const ctx = createMockContext({ tenantId: 'test' });
      const fetched = await service.getNwsService().getAlert(CURRENT_ALERT_ID, ctx);
      const searched = await service.getNwsService().searchAlerts({}, ctx);

      expect(fetched).toEqual(searched.alerts[0]);
    });

    it('fetches a superseded message with its own lifecycle and references', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(supersededAlertFeature));

      const ctx = createMockContext({ tenantId: 'test' });
      const alert = await service.getNwsService().getAlert(SUPERSEDED_ALERT_ID, ctx);

      expect(alert.id).toBe(SUPERSEDED_ALERT_ID);
      expect(alert.messageType).toBe('Update');
      expect(alert.sent).toBe('2026-10-16T01:14:00-05:00');
      expect(alert.references.map((r) => r.identifier)).toEqual([
        'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.001.2',
        'urn:oid:2.49.0.1.840.0.478df6166ade7585f4aed605340188fa5f655ff1.002.1',
      ]);
      // replacedBy/replacedAt are not part of the alert shape the two tools share.
      expect(alert).not.toHaveProperty('replacedBy');
    });

    it('accepts the KEEPALIVE heartbeat ID and keeps its null fields null', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(keepaliveAlertFeature));

      const ctx = createMockContext({ tenantId: 'test' });
      const alert = await service.getNwsService().getAlert(KEEPALIVE_ALERT_ID, ctx);

      expect(requestedUrls()).toEqual([`https://api.weather.gov/alerts/${KEEPALIVE_ALERT_ID}`]);
      expect(alert).toMatchObject({
        status: 'Test',
        headline: null,
        onset: null,
        ends: null,
        references: [],
        affectedZones: [{ code: 'MDC031', type: 'county' }],
      });
    });

    it('requests an ID with surrounding whitespace trimmed', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(currentAlertFeature));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().getAlert(` \n${CURRENT_ALERT_ID}\t `, ctx);

      expect(requestedUrls()).toEqual([`https://api.weather.gov/alerts/${CURRENT_ALERT_ID}`]);
    });

    it('maps the 404 InvalidAlert problem to alert_not_found without retrying', async () => {
      mockFetch.mockResolvedValue(jsonResponse(invalidAlertProblem, 404));

      const ctx = createMockContext({ tenantId: 'test' });
      const error = await service
        .getNwsService()
        .getAlert(AGED_OUT_ALERT_ID, ctx)
        .catch((e: unknown) => e);

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'alert_not_found', alertId: AGED_OUT_ALERT_ID },
      });
      expect((error as Error).message).toBe(
        `NWS has no alert "${AGED_OUT_ALERT_ID}": the ID does not exist, or the message is past the ~7 days NWS keeps alerts.`,
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('keeps an exhausted 500 a retryable outage, not alert_not_found', async () => {
      const origSetTimeout = globalThis.setTimeout;
      vi.stubGlobal('setTimeout', (fn: () => void) => origSetTimeout(fn, 0));
      mockFetch.mockImplementation(async () => jsonResponse(unexpectedProblem, 500));

      const ctx = createMockContext({ tenantId: 'test' });
      const error = await service
        .getNwsService()
        .getAlert(CURRENT_ALERT_ID, ctx)
        .catch((e: unknown) => e)
        .finally(() => vi.stubGlobal('setTimeout', origSetTimeout));

      expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
      expect((error as { data?: { reason?: unknown } }).data?.reason).toBeUndefined();
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it.each([
      ['empty', ''],
      ['whitespace only', '   '],
      ['traversal', '../alerts/active'],
      ['traversal suffix', `${CURRENT_ALERT_ID}/../active`],
      ['URL form', `https://api.weather.gov/alerts/${CURRENT_ALERT_ID}`],
      ['uppercased', CURRENT_ALERT_ID.toUpperCase()],
      ['uppercase prefix', CURRENT_ALERT_ID.replace('urn:oid:', 'URN:OID:')],
      ['uppercase hex', CURRENT_ALERT_ID.replace('654087301e', '654087301E')],
      ['short hash', CURRENT_ALERT_ID.replace('654087301e', '654087301')],
      ['missing version', CURRENT_ALERT_ID.replace(/\.1$/, '')],
      ['trailing dot', `${CURRENT_ALERT_ID}.`],
      ['percent-encoded', CURRENT_ALERT_ID.replaceAll(':', '%3A')],
      ['inner whitespace', CURRENT_ALERT_ID.replace('.001.', '. 001.')],
      ['lowercase keepalive', KEEPALIVE_ALERT_ID.toLowerCase()],
      ['foreign OID root', CURRENT_ALERT_ID.replace('2.49.0.1.840.0', '2.49.0.1.124.0')],
    ])('rejects a malformed ID (%s) as alert_not_found with no request', async (_label, id) => {
      const ctx = createMockContext({ tenantId: 'test' });
      const error = await service
        .getNwsService()
        .getAlert(id, ctx)
        .catch((e: unknown) => e);

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'alert_not_found' },
      });
      expect((error as Error).message).toBe(
        'alert_id is not an NWS alert ID. NWS alert IDs read "urn:oid:2.49.0.1.840.0." followed by a 40-character lowercase hex hash, a 3-digit segment, and a version (e.g., "urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1").',
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('accepts every ID shape the shared pattern documents', () => {
      expect(service.ALERT_ID_PATTERN.test(CURRENT_ALERT_ID)).toBe(true);
      expect(service.ALERT_ID_PATTERN.test(SUPERSEDED_ALERT_ID)).toBe(true);
      expect(service.ALERT_ID_PATTERN.test(KEEPALIVE_ALERT_ID)).toBe(true);
      // Multi-digit segment versions occur upstream (versions .1–.3 observed).
      expect(service.ALERT_ID_PATTERN.test(CURRENT_ALERT_ID.replace(/\.1$/, '.12'))).toBe(true);
      expect(service.ALERT_ID_PATTERN.flags).toBe('');
    });

    it('parses Polygon and MultiPolygon geometry, strips extra keys, and coerces null/omitted/non-polygon/malformed to null (issue #95)', async () => {
      const withBbox = {
        ...floodWarningPolygonAlertFeature,
        geometry: {
          ...floodWarningPolygonAlertFeature.geometry,
          bbox: [-113.03, 32.97, -112.26, 33.41],
        },
      };
      const omittedGeometry = { properties: thunderstormWatchNullGeometryAlertFeature.properties };
      const pointGeometry = {
        ...thunderstormWatchNullGeometryAlertFeature,
        geometry: { type: 'Point', coordinates: [-122.3, 47.6] },
      };
      const lineGeometry = {
        ...thunderstormWatchNullGeometryAlertFeature,
        geometry: {
          type: 'LineString',
          coordinates: [
            [-122.3, 47.6],
            [-122.2, 47.7],
          ],
        },
      };
      const malformedPolygon = {
        ...thunderstormWatchNullGeometryAlertFeature,
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-122.3, 47.6],
              [-122.2, 47.6],
              [-122.2, 47.7],
            ],
          ],
        },
      };

      mockFetch
        .mockResolvedValueOnce(jsonResponse(withBbox))
        .mockResolvedValueOnce(jsonResponse(multiPolygonAlertFeature))
        .mockResolvedValueOnce(jsonResponse(thunderstormWatchNullGeometryAlertFeature))
        .mockResolvedValueOnce(jsonResponse(omittedGeometry))
        .mockResolvedValueOnce(jsonResponse(pointGeometry))
        .mockResolvedValueOnce(jsonResponse(lineGeometry))
        .mockResolvedValueOnce(jsonResponse(malformedPolygon))
        .mockResolvedValueOnce(
          jsonResponse({
            features: [
              withBbox,
              multiPolygonAlertFeature,
              thunderstormWatchNullGeometryAlertFeature,
            ],
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            features: [withBbox, thunderstormWatchNullGeometryAlertFeature],
          }),
        );

      const ctx = createMockContext({ tenantId: 'test' });
      const nws = service.getNwsService();

      const polygon = await nws.getAlert(FLOOD_WARNING_POLYGON_ALERT_ID, ctx);
      expect(polygon.geometry).toEqual(floodWarningPolygonAlertFeature.geometry);
      expect(polygon.geometry).not.toHaveProperty('bbox');

      const multi = await nws.getAlert(MULTI_POLYGON_ALERT_ID, ctx);
      expect(multi.geometry).toEqual(multiPolygonAlertFeature.geometry);

      const nullGeom = await nws.getAlert(THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID, ctx);
      expect(nullGeom.geometry).toBeNull();

      for (let i = 0; i < 4; i++) {
        const coerced = await nws.getAlert(THUNDERSTORM_WATCH_NULL_GEOM_ALERT_ID, ctx);
        expect(coerced.geometry).toBeNull();
      }

      const active = await nws.searchAlerts({}, ctx);
      expect(active.alerts.map((a) => a.geometry)).toEqual([
        floodWarningPolygonAlertFeature.geometry,
        multiPolygonAlertFeature.geometry,
        null,
      ]);

      const windowed = await nws.searchAlertWindow(
        { start: '2026-12-12T00:00:00Z', end: '2026-12-14T00:00:00Z', limit: 10 },
        ctx,
      );
      expect(windowed.alerts.map((a) => a.geometry)).toEqual([
        floodWarningPolygonAlertFeature.geometry,
        null,
      ]);
    });
  });

  describe('getObservation', () => {
    it('fetches by station ID directly', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
        .mockResolvedValueOnce(jsonResponse(observationResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getObservation({ stationId: 'KSEA' }, ctx);

      expect(result.observation.stationId).toBe('KSEA');
      expect(result.observation.stationName).toBe('Seattle, Seattle-Tacoma International Airport');
      expect(result.observation.timeZone).toBe('America/Los_Angeles');
      expect(result.observation.temperature.value).toBe(14.4);
      expect(result.observation.textDescription).toBe('Mostly Cloudy');
    });

    it('parses the 1-, 3-, and 6-hour precipitation amounts (issue #65)', async () => {
      // KSLC 2026-10-23T02:54Z, raw `… P0013 60024 …`.
      const mm = (value: number | null) => ({
        unitCode: 'wmoUnit:mm',
        value,
        qualityControl: value == null ? 'Z' : 'C',
      });
      mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
        jsonResponse({
          properties: {
            ...observationResponse.properties,
            precipitationLastHour: mm(3.3),
            precipitationLast3Hours: mm(6.1),
            precipitationLast6Hours: mm(null),
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.precipitationLastHour.value).toBe(3.3);
      expect(observation.precipitationLast3Hours.value).toBe(6.1);
      expect(observation.precipitationLast6Hours.value).toBeNull();
    });

    it('reads absent precipitation keys as no amount reported', async () => {
      // A 5-minute record (KDEN 2026-10-23T04:25Z) carries precipitationLast3Hours
      // with a null value and omits the 1- and 6-hour keys entirely.
      const {
        precipitationLastHour: _1h,
        precipitationLast6Hours: _6h,
        ...fiveMinute
      } = observationResponse.properties;
      mockFetch
        .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
        .mockResolvedValueOnce(jsonResponse({ properties: fiveMinute }));

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.precipitationLastHour.value).toBeNull();
      expect(observation.precipitationLast3Hours.value).toBeNull();
      expect(observation.precipitationLast6Hours.value).toBeNull();
    });

    it('parses sea-level pressure beside the altimeter setting (issue #80)', async () => {
      // KDEN 2026-11-11T11:53Z, raw `… A3028 RMK AO2 SLP223 …`: NWS dropped the
      // altimeter and decoded the SLP remark.
      mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
        jsonResponse({
          properties: {
            ...observationResponse.properties,
            barometricPressure: { unitCode: 'wmoUnit:Pa', value: null, qualityControl: 'Z' },
            seaLevelPressure: { unitCode: 'wmoUnit:Pa', value: 102230, qualityControl: 'V' },
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.barometricPressure.value).toBeNull();
      expect(observation.seaLevelPressure.value).toBe(102230);
    });

    it('reads an absent seaLevelPressure key as not reported', async () => {
      const { seaLevelPressure: _slp, ...withoutSeaLevel } = observationResponse.properties;
      mockFetch
        .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
        .mockResolvedValueOnce(jsonResponse({ properties: withoutSeaLevel }));

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.seaLevelPressure).toEqual({ value: null, unitCode: '' });
      expect(observation.barometricPressure.value).toBe(101325);
    });

    it('returns the raw report verbatim and the record elevation, with no distance by station ID (issues #83, #87)', async () => {
      /**
       * PHNL 2026-11-28T00:53Z: NWS left temperature, dewpoint, wind, and the altimeter
       * undecoded while the raw report carries them. A double space, a trailing space,
       * and a line break are what a trim or whitespace collapse would change.
       */
      const raw =
        'PHNL 280053Z 03011G20KT 10SM FEW025 SCT045 BKN060 24/13 A3003 RMK AO2  SLP169 T02440128 \n';
      mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
        jsonResponse({
          properties: {
            ...observationResponse.properties,
            rawMessage: raw,
            elevation: { unitCode: 'wmoUnit:m', value: 5 },
            temperature: { unitCode: 'wmoUnit:degC', value: null, qualityControl: 'Z' },
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getObservation({ stationId: 'PHNL' }, ctx);

      expect(result.observation.rawMessage).toBe(raw);
      expect(result.observation.elevation).toEqual({ unitCode: 'wmoUnit:m', value: 5 });
      expect(result.observation.temperature.value).toBeNull();
      expect(result).not.toHaveProperty('stationDistanceKm');
    });

    it.each([
      ['an empty string', { rawMessage: '' }],
      ['an absent key', {}],
      // Not a report: the output schema's z.string() would refuse any of these.
      ['null', { rawMessage: null }],
      ['a number', { rawMessage: 42 }],
      ['an object', { rawMessage: {} }],
    ])('reads a rawMessage sent as %s as ""', async (_label, raw) => {
      // BUSW1 (a non-METAR network) sends rawMessage: "".
      const { rawMessage: _raw, ...withoutRaw } = observationResponse.properties;
      mockFetch
        .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
        .mockResolvedValueOnce(jsonResponse({ properties: { ...withoutRaw, ...raw } }));

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.rawMessage).toBe('');
      expect(observation.temperature.value).toBe(14.4);
    });

    it('reads an absent elevation key as not reported', async () => {
      const { elevation: _elevation, ...withoutElevation } = observationResponse.properties;
      mockFetch
        .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
        .mockResolvedValueOnce(jsonResponse({ properties: withoutElevation }));

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.elevation).toEqual({ value: null, unitCode: '' });
    });

    it.each([
      ['a non-numeric value', { unitCode: 'wmoUnit:m', value: 'abc' }],
      ['an object value', { unitCode: 'wmoUnit:m', value: {} }],
      ['a value in feet', { unitCode: 'wmoUnit:ft', value: 430 }],
    ])(
      'answers nws_get_observations with stationElevationM null for an elevation with %s',
      async (_label, elevation) => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
          .mockResolvedValueOnce(
            jsonResponse({ properties: { ...observationResponse.properties, elevation } }),
          );
        const { getObservationsTool } = await import(
          '@/mcp-server/tools/definitions/get-observations.tool.js'
        );

        const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });
        const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          stationId: 'KSEA',
          stationElevationM: null,
        });
        expect(text).not.toContain('Station Elevation');
      },
    );

    it('answers nws_get_observations without stationDistanceKm when the station coordinates give no distance', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(
          jsonResponse({
            features: stationsResponse.features.map((feature) => ({
              ...feature,
              geometry: { coordinates: ['a', 'b'] },
            })),
          }),
        )
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));
      const { getObservationsTool } = await import(
        '@/mcp-server/tools/definitions/get-observations.tool.js'
      );

      const result = await runToolContract(getObservationsTool, {
        latitude: 47.6062,
        longitude: -122.3321,
      });
      const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).not.toHaveProperty('stationDistanceKm');
      expect(text).not.toContain('Station Distance');
    });

    it('returns the distance to the station it chose, to 0.1 km, on the coordinates path (issue #87)', async () => {
      // KSEA (18.1 km) is listed first; KBFI (8.77 km by haversine) is nearest.
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(
          jsonResponse({
            features: [
              stationsResponse.features[0],
              stationsResponse.features[2],
              stationsResponse.features[1],
            ],
          }),
        )
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

      expect(result.observation.stationId).toBe('KBFI');
      expect(result.stationDistanceKm).toBe(8.8);
      expect(result.observation.rawMessage).toBe(observationResponse.properties.rawMessage);
      expect(result.observation.elevation.value).toBe(131);
    });

    it('resolves nearest station from coordinates', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(stationsResponse))
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

      expect(result.observation.stationId).toBe('KBFI');
    });

    it('selects the nearest station instead of the first returned station', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(
          jsonResponse({
            features: [
              stationsResponse.features[0],
              stationsResponse.features[2],
              stationsResponse.features[1],
            ],
          }),
        )
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

      expect(result.observation.stationId).toBe('KBFI');
    });

    it('throws station_not_found (not no_observations) when a station ID does not exist', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse({}, 404))
        .mockResolvedValueOnce(jsonResponse({}, 404));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getObservation({ stationId: 'ZZZZ' }, ctx);

      await expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'station_not_found' },
      });
      await expect(result).rejects.toThrow("Station 'ZZZZ' not found");
      await expect(result).rejects.not.toMatchObject({ data: { reason: 'no_observations' } });
    });

    it('prefers station_not_found even when the observations 404 lands first (regression: issue #19)', async () => {
      // Reproduce the production race: the observations/latest 404 resolves before
      // the station-metadata 404. Promise.all let the observations leg win and
      // mask the missing station; Promise.allSettled + station-first priority must
      // still classify a nonexistent station as station_not_found.
      mockFetch.mockImplementation(async (url) => {
        if (String(url).endsWith('/observations/latest')) {
          return jsonResponse({}, 404); // settles immediately — would win a race
        }
        // Station-metadata leg settles later, so the observations 404 lands first.
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse({}, 404);
      });

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getObservation({ stationId: 'ZZZZ' }, ctx);

      await expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'station_not_found' },
      });
      await expect(result).rejects.not.toMatchObject({ data: { reason: 'no_observations' } });
    });

    it('throws notFound when the station has no recent observations', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
        jsonResponse({
          ...observationResponse,
          properties: {
            ...observationResponse.properties,
            timestamp: null,
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getObservation({ stationId: 'KSEA' }, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.NotFound });
      await expect(result).rejects.toThrow('has no recent observations');
    });

    it('throws no_observations (not station_not_found) when observations/latest returns 404 for a known station', async () => {
      // Station metadata succeeds; observations/latest 404 must surface reason: 'no_observations',
      // not reason: 'station_not_found'. Before the fix both legs shared stationNotFoundFactory.
      mockFetch
        .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
        .mockResolvedValueOnce(jsonResponse({}, 404));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getObservation({ stationId: 'KSEA' }, ctx);

      await expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'no_observations' },
      });
      // Crucially — must NOT be station_not_found
      await expect(result).rejects.not.toMatchObject({
        data: { reason: 'station_not_found' },
      });
    });

    it('throws notFound when the nearest station has no recent observations', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse({ features: [stationsResponse.features[1]] }))
        .mockResolvedValueOnce(
          jsonResponse({
            ...observationResponse,
            properties: {
              ...observationResponse.properties,
              timestamp: null,
            },
          }),
        );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service
        .getNwsService()
        .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.NotFound });
      await expect(result).rejects.toThrow('has no recent observations');
    });

    it('retries observationStationsUrl fetch on transient 500 before succeeding (coord path)', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse({}, 500)) // transient failure on stations fetch
        .mockResolvedValueOnce(jsonResponse(stationsResponse)) // retry succeeds
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

      expect(result.observation.stationId).toBe('KBFI');
      // 4 fetch calls: points, stations (fail), stations (retry), observation
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    it('throws when no stations found', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse({ features: [] }));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service
        .getNwsService()
        .getObservation({ latitude: 47.6, longitude: -122.3 }, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.NotFound });
      await expect(result).rejects.toThrow('No observation stations found');
    });

    describe('K-prefixed ICAO hint on 3-letter station_not_found (issue #94)', () => {
      const EXPECTED_HINT =
        'Retry with station_id "KSEA", or use nws_find_stations to discover valid station IDs near a coordinate.';

      it.each([
        ['uppercase', 'SEA'],
        ['lowercase', 'sea'],
      ])(
        'probes K{id} after 404 on %s 3-letter ID and names KSEA with station name',
        async (_label, inputId) => {
          mockFetch.mockImplementation(async (input) => {
            const url = String(input);
            if (url === 'https://api.weather.gov/stations/SEA')
              return jsonResponse(notFoundProblem, 404);
            if (url === 'https://api.weather.gov/stations/SEA/observations/latest') {
              return jsonResponse(notFoundProblem, 404);
            }
            if (url === 'https://api.weather.gov/stations/KSEA') {
              return jsonResponse(stationInfoResponse);
            }
            throw new Error(`Unexpected URL: ${url}`);
          });

          const ctx = createMockContext({ tenantId: 'test' });
          const error = await service
            .getNwsService()
            .getObservation({ stationId: inputId }, ctx)
            .catch((e: unknown) => e);

          expect(error).toMatchObject({
            code: JsonRpcErrorCode.NotFound,
            message:
              "Station 'SEA' not found. Did you mean KSEA (Seattle, Seattle-Tacoma International Airport)?",
            data: {
              stationId: 'SEA',
              reason: 'station_not_found',
              recovery: { hint: EXPECTED_HINT },
            },
          });
          expect(mockFetch.mock.calls.map(([input]) => String(input))).toContain(
            'https://api.weather.gov/stations/KSEA',
          );
        },
      );

      it.each([
        ['missing', { properties: { stationIdentifier: 'KSEA' } }],
        ['null', { properties: { stationIdentifier: 'KSEA', name: null } }],
        ['blank', { properties: { stationIdentifier: 'KSEA', name: '   ' } }],
      ])('omits empty parentheses when K{id} properties.name is %s', async (_label, body) => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/stations/KSEA') return jsonResponse(body);
          return jsonResponse(notFoundProblem, 404);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const error = await service
          .getNwsService()
          .getObservation({ stationId: 'SEA' }, ctx)
          .catch((e: unknown) => e);

        expect(error).toMatchObject({
          code: JsonRpcErrorCode.NotFound,
          message: "Station 'SEA' not found. Did you mean KSEA?",
          data: {
            stationId: 'SEA',
            reason: 'station_not_found',
            recovery: { hint: EXPECTED_HINT },
          },
        });
      });

      it('returns unchanged station_not_found when K{id} also 404s (e.g., ANC -> KANC)', async () => {
        mockFetch.mockImplementation(async () => jsonResponse(notFoundProblem, 404));

        const ctx = createMockContext({ tenantId: 'test' });
        const error = await service
          .getNwsService()
          .getObservation({ stationId: 'ANC' }, ctx)
          .catch((e: unknown) => e);

        expect(error).toMatchObject({
          code: JsonRpcErrorCode.NotFound,
          message: "Station 'ANC' not found.",
          data: { stationId: 'ANC', reason: 'station_not_found' },
        });
        expect((error as { data?: { recovery?: unknown } }).data?.recovery).toBeUndefined();
        expect(mockFetch.mock.calls.map(([input]) => String(input))).toContain(
          'https://api.weather.gov/stations/KANC',
        );
      });

      it.each(['KZZQ', '123', 'S43', '../SEA'])(
        'never probes K{id} for non-3-letter ID %j',
        async (stationId) => {
          mockFetch.mockImplementation(async () => jsonResponse(notFoundProblem, 404));

          const ctx = createMockContext({ tenantId: 'test' });
          await expect(
            service.getNwsService().getObservation({ stationId }, ctx),
          ).rejects.toMatchObject({
            code: JsonRpcErrorCode.NotFound,
            data: { reason: 'station_not_found' },
          });

          const urls = mockFetch.mock.calls.map(([input]) => String(input));
          expect(urls.some((u) => u.includes(`/stations/K${stationId.toUpperCase()}`))).toBe(false);
        },
      );

      it('never probes K{id} when primary 3-letter lookup succeeds or fails with 5xx', async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(stationInfoResponse))
          .mockResolvedValueOnce(jsonResponse(observationResponse));

        const ctx = createMockContext({ tenantId: 'test' });
        await service.getNwsService().getObservation({ stationId: 'ABC' }, ctx);
        expect(mockFetch.mock.calls.map(([input]) => String(input))).not.toContain(
          'https://api.weather.gov/stations/KABC',
        );

        mockFetch.mockReset();
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/stations/SEA')
            return jsonResponse(unexpectedProblem, 500);
          return jsonResponse(observationResponse);
        });

        await expect(
          service.getNwsService().getObservation({ stationId: 'SEA' }, ctx),
        ).rejects.toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
        expect(mockFetch.mock.calls.map(([input]) => String(input))).not.toContain(
          'https://api.weather.gov/stations/KSEA',
        );
      });

      it.each([
        ['HTTP 500', () => jsonResponse(unexpectedProblem, 500)],
        ['invalid JSON', () => new Response('not-json', { status: 200 })],
        ['empty object', () => jsonResponse({})],
        ['missing stationIdentifier', () => jsonResponse({ properties: {} })],
        [
          'blank stationIdentifier',
          () => jsonResponse({ properties: { stationIdentifier: '  ' } }),
        ],
        [
          'non-string stationIdentifier',
          () => jsonResponse({ properties: { stationIdentifier: 123, name: 'Bad' } }),
        ],
        [
          'non-string name',
          () => jsonResponse({ properties: { stationIdentifier: 'KSEA', name: 42 } }),
        ],
      ])(
        'degrades silently to unchanged station_not_found when K{id} probe returns %s',
        async (_label, makeProbeResponse) => {
          mockFetch.mockImplementation(async (input) => {
            const url = String(input);
            if (url === 'https://api.weather.gov/stations/KSEA') return makeProbeResponse();
            return jsonResponse(notFoundProblem, 404);
          });

          const ctx = createMockContext({ tenantId: 'test' });
          const error = await service
            .getNwsService()
            .getObservation({ stationId: 'SEA' }, ctx)
            .catch((e: unknown) => e);

          expect(error).toMatchObject({
            code: JsonRpcErrorCode.NotFound,
            message: "Station 'SEA' not found.",
            data: { stationId: 'SEA', reason: 'station_not_found' },
          });
          expect((error as { data?: { recovery?: unknown } }).data?.recovery).toBeUndefined();
        },
      );

      it('degrades silently when K{id} probe exceeds the 8 s best-effort timeout', async () => {
        vi.useFakeTimers();
        fakeTimeoutSignals();
        try {
          mockFetch.mockImplementation(async (input, init) => {
            const url = String(input);
            if (url === 'https://api.weather.gov/stations/KSEA') {
              return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => {
                  reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
                });
              });
            }
            return jsonResponse(notFoundProblem, 404);
          });

          const ctx = createMockContext({ tenantId: 'test' });
          const pending = service
            .getNwsService()
            .getObservation({ stationId: 'SEA' }, ctx)
            .catch((e: unknown) => e);

          await vi.advanceTimersByTimeAsync(8_000);
          const error = await pending;

          expect(error).toMatchObject({
            code: JsonRpcErrorCode.NotFound,
            message: "Station 'SEA' not found.",
            data: { stationId: 'SEA', reason: 'station_not_found' },
          });
          expect((error as { data?: { recovery?: unknown } }).data?.recovery).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
      });

      it('propagates programmer errors thrown during the K{id} probe', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/stations/KSEA') {
            throw new RangeError('unexpected programmer bug');
          }
          return jsonResponse(notFoundProblem, 404);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        await expect(
          service.getNwsService().getObservation({ stationId: 'SEA' }, ctx),
        ).rejects.toThrow(RangeError);
      });

      it('propagates RequestCancelled when the caller aborts during the K{id} probe', async () => {
        const controller = new AbortController();
        mockFetch.mockImplementation(async (input, init) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/stations/KSEA') {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
              });
              controller.abort(new DOMException('Caller disconnected', 'AbortError'));
            });
          }
          return jsonResponse(notFoundProblem, 404);
        });

        const ctx = createMockContext({ tenantId: 'test', signal: controller.signal });
        await expect(
          service.getNwsService().getObservation({ stationId: 'SEA' }, ctx),
        ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      });

      it('enriches station_not_found on getObservationHistory the same way', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/stations/SEA')
            return jsonResponse(notFoundProblem, 404);
          if (url.startsWith('https://api.weather.gov/stations/SEA/observations')) {
            return jsonResponse({ features: [] });
          }
          if (url === 'https://api.weather.gov/stations/KSEA') {
            return jsonResponse(stationInfoResponse);
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const error = await service
          .getNwsService()
          .getObservationHistory({ stationId: 'sea', limit: 5 }, ctx)
          .catch((e: unknown) => e);

        expect(error).toMatchObject({
          code: JsonRpcErrorCode.NotFound,
          message:
            "Station 'SEA' not found. Did you mean KSEA (Seattle, Seattle-Tacoma International Airport)?",
          data: {
            stationId: 'SEA',
            reason: 'station_not_found',
            recovery: { hint: EXPECTED_HINT },
          },
        });
      });
    });
  });

  describe('findStations', () => {
    it('returns stations sorted by proximity', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(stationsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().findStations(47.6062, -122.3321, ctx);

      expect(result.stations.length).toBeGreaterThan(0);
      expect(result.stations[0]!.stationId).toBeDefined();
      // Each station should have distance and bearing
      for (const s of result.stations) {
        expect(s.distance).toBeGreaterThanOrEqual(0);
        expect(s.bearing).toBeTruthy();
      }
    });

    it('returns every station upstream reported, un-truncated, so the tool can page it', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(stationsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().findStations(47.6062, -122.3321, ctx);

      // The service applies no limit — nws_find_stations windows this array with
      // paginateArray, which needs the complete set to offer a next page.
      expect(result.stations).toHaveLength(stationsResponse.features.length);
      const distances = result.stations.map((s) => s.distance);
      expect(distances.every((d): d is number => typeof d === 'number')).toBe(true);
      const numeric = distances.filter((d): d is number => d !== null);
      expect(numeric).toEqual([...numeric].sort((a, b) => a - b));
    });

    it('returns no stations for a gridless marine point, and caches the point (issue #38)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(gridlessMarinePointsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const first = await service.getNwsService().findStations(28, -90, ctx);
      const second = await service.getNwsService().findStations(28, -90, ctx);

      expect(first.stations).toEqual([]);
      expect(second.stations).toEqual([]);
      // One /points request: no station list to follow, and the answer is cached.
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    describe('Alaska airport fallback for empty AER/ALU grids (issue #120)', () => {
      const AK_STATIONS_PAGE1 = 'https://api.weather.gov/stations?state=AK&limit=500';
      const AK_STATIONS_PAGE2 =
        'https://api.weather.gov/stations?state%5B0%5D=AK&limit=500&cursor=eyJzIjo1MDB9';
      const AK_STATIONS_PAGE3 =
        'https://api.weather.gov/stations?state%5B0%5D=AK&limit=500&cursor=eyJzIjoxMDAwfQ%3D%3D';

      const anchoragePoints = {
        properties: {
          type: 'land',
          gridId: 'AER',
          gridX: 143,
          gridY: 236,
          forecast: 'https://api.weather.gov/gridpoints/AER/143,236/forecast',
          forecastHourly: 'https://api.weather.gov/gridpoints/AER/143,236/forecast/hourly',
          observationStations: 'https://api.weather.gov/gridpoints/AER/143,236/stations',
          timeZone: 'America/Anchorage',
          forecastZone: 'https://api.weather.gov/zones/forecast/AKZ701',
          county: 'https://api.weather.gov/zones/county/AKC020',
        },
      };

      const cookInletPoints = {
        properties: {
          type: 'marine',
          gridId: 'AER',
          gridX: 113,
          gridY: 210,
          forecast: 'https://api.weather.gov/gridpoints/AER/113,210/forecast',
          forecastHourly: 'https://api.weather.gov/gridpoints/AER/113,210/forecast/hourly',
          observationStations: 'https://api.weather.gov/gridpoints/AER/113,210/stations',
          timeZone: 'America/Anchorage',
          forecastZone: 'https://api.weather.gov/zones/forecast/PKZ740',
          county: null,
        },
      };

      const fairbanksPoints = {
        properties: {
          type: 'land',
          gridId: 'AFG',
          gridX: 350,
          gridY: 200,
          forecast: 'https://api.weather.gov/gridpoints/AFG/350,200/forecast',
          forecastHourly: 'https://api.weather.gov/gridpoints/AFG/350,200/forecast/hourly',
          observationStations: 'https://api.weather.gov/gridpoints/AFG/350,200/stations',
          timeZone: 'America/Anchorage',
          forecastZone: 'https://api.weather.gov/zones/forecast/AKZ844',
          county: 'https://api.weather.gov/zones/county/AKC090',
        },
      };

      const americanSamoaPoints = {
        properties: {
          type: 'land',
          gridId: null,
          gridX: null,
          gridY: null,
          forecast: null,
          forecastHourly: null,
          observationStations: null,
          forecastZone: 'https://api.weather.gov/zones/forecast/ASZ001',
        },
      };

      function akStationFeature(
        id: string,
        name: string,
        lon: number,
        lat: number,
        zone = 'AKZ701',
      ) {
        return {
          properties: {
            stationIdentifier: id,
            name,
            elevation: { value: 42, unitCode: 'wmoUnit:m' },
            timeZone: 'America/Anchorage',
            county: 'https://api.weather.gov/zones/county/AKC020',
            forecast: `https://api.weather.gov/zones/forecast/${zone}`,
          },
          geometry: { coordinates: [lon, lat] },
        };
      }

      const akPage1Features = [
        akStationFeature('VEIAPANC', 'Anchorage Non-Airport', -149.901, 61.219),
        akStationFeature('PRTA2', '5-Char River Gauge', -149.88, 61.21),
        akStationFeature('CUTX', 'Non-P Four-Letter Tower', -149.87, 61.21),
        akStationFeature('HOMX', 'Homer Non-P Mesonet', -151.5, 59.64),
        akStationFeature('PANC', 'Ted Stevens Anchorage Intl', -149.9964, 61.1744),
        akStationFeature('PFWS', 'South Naknek Nr 2 Airport', -157.0, 58.7),
      ];

      const akPage2Features = [
        // Duplicate PANC across pages must deduplicate to first entry.
        akStationFeature('PANC', 'Duplicate PANC', -149.9964, 61.1744),
        akStationFeature('PAMR', 'Anchorage, Merrill Field Airport', -149.85, 61.22),
        akStationFeature('POKA', 'Point Lay LRRS Airport', -163.0, 69.73),
        akStationFeature('PPIT', 'Nunapitchuk Airport', -162.44, 60.9),
        akStationFeature('PAEN', 'Kenai Municipal Airport', -151.245, 60.573, 'AKZ723'),
      ];

      it('paginates /stations?state=AK, stops on empty page despite non-null next, filters /^P[A-Z]{3}$/, deduplicates, and sorts by distance for AK* land', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
            return jsonResponse(anchoragePoints);
          }
          if (url === anchoragePoints.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          if (url === AK_STATIONS_PAGE1) {
            return jsonResponse({
              features: akPage1Features,
              pagination: { next: AK_STATIONS_PAGE2 },
            });
          }
          if (url === AK_STATIONS_PAGE2) {
            return jsonResponse({
              features: akPage2Features,
              pagination: { next: AK_STATIONS_PAGE3 },
            });
          }
          if (url === AK_STATIONS_PAGE3) {
            // NWS emits a non-null pagination.next even on the empty terminal page.
            return jsonResponse({
              features: [],
              pagination: {
                next: 'https://api.weather.gov/stations?state%5B0%5D=AK&limit=500&cursor=eyJzIjoxNTAwfQ%3D%3D',
              },
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const result = await service.getNwsService().findStations(61.2181, -149.9003, ctx);

        expect(result.alaskaFallback).toBe(true);
        // Only PA*, PF*, PO*, PP* kept; VEIAPANC, PRTA2, CUTX, HOMX dropped; PANC deduplicated.
        expect(result.stations.map((s) => s.stationId)).toEqual([
          'PAMR',
          'PANC',
          'PAEN',
          'PFWS',
          'PPIT',
          'POKA',
        ]);
        expect(result.stations[0]!.distance).toBeLessThan(result.stations[1]!.distance!);
        expect(result.stations[0]!.bearing).toBeTruthy();
        // 5 fetches: points + grid stations + 3 state pages (stopped on empty page 3).
        expect(mockFetch).toHaveBeenCalledTimes(5);
      });

      it('triggers Alaska fallback for gridded coastal PK* cells and resolves coordinate observations', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/60.5,-151.5') {
            return jsonResponse(cookInletPoints);
          }
          if (url === cookInletPoints.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          if (url === AK_STATIONS_PAGE1) {
            return jsonResponse({
              features: akPage2Features,
              pagination: { next: AK_STATIONS_PAGE2 },
            });
          }
          if (url === AK_STATIONS_PAGE2) {
            return jsonResponse({ features: [], pagination: { next: AK_STATIONS_PAGE3 } });
          }
          if (url === 'https://api.weather.gov/stations/PAEN/observations/latest') {
            return jsonResponse(
              freshObservationResponse({ temperature: { value: -17, unitCode: 'wmoUnit:degC' } }),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const obs = await service
          .getNwsService()
          .getObservation({ latitude: 60.5, longitude: -151.5 }, ctx);

        expect(obs.alaskaFallback).toBe(true);
        expect(obs.observation.stationId).toBe('PAEN');
        expect(obs.stationDistanceKm).toBeGreaterThan(0);
      });

      it('never requests /stations?state=AK for non-empty AK grids, non-AK empty grids, or gridless points', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/64.8378,-147.7164') {
            return jsonResponse(fairbanksPoints);
          }
          if (url === fairbanksPoints.properties.observationStations) {
            return jsonResponse({
              features: [akStationFeature('PAFA', 'Fairbanks Intl', -147.856, 64.815, 'AKZ844')],
            });
          }
          if (url === 'https://api.weather.gov/points/47.6062,-122.3321') {
            return jsonResponse(pointsResponse);
          }
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          if (url === 'https://api.weather.gov/points/-14.28,-170.7') {
            return jsonResponse(americanSamoaPoints);
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const fairbanks = await service.getNwsService().findStations(64.8378, -147.7164, ctx);
        const seattleEmpty = await service.getNwsService().findStations(47.6062, -122.3321, ctx);
        const samoa = await service.getNwsService().findStations(-14.28, -170.7, ctx);

        expect(fairbanks.alaskaFallback).toBe(false);
        expect(fairbanks.stations.map((s) => s.stationId)).toEqual(['PAFA']);
        expect(seattleEmpty.alaskaFallback).toBe(false);
        expect(seattleEmpty.stations).toEqual([]);
        expect(samoa.alaskaFallback).toBe(false);
        expect(samoa.stations).toEqual([]);
        expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/stations?state=AK'))).toBe(
          false,
        );
      });

      it.each([
        ['different host', 'https://evil.example/stations?state=AK&cursor=2'],
        ['host prefix spoofing', 'https://api.weather.gov.evil.example/stations?cursor=2'],
        ['downgraded http scheme', 'http://api.weather.gov/stations?state=AK&cursor=2'],
        ['unparseable URL', 'not a valid url'],
      ])(
        'refuses off-origin pagination.next (%s) without requesting it and without caching',
        async (_label, badNext) => {
          mockFetch.mockImplementation(async (input) => {
            const url = String(input);
            if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
              return jsonResponse(anchoragePoints);
            }
            if (url === anchoragePoints.properties.observationStations) {
              return jsonResponse({ features: [] });
            }
            if (url === AK_STATIONS_PAGE1) {
              return jsonResponse({
                features: akPage1Features,
                pagination: { next: badNext },
              });
            }
            throw new Error(`Unexpected URL: ${url}`);
          });

          const ctx = createMockContext({ tenantId: 'test' });
          await expect(
            service.getNwsService().findStations(61.2181, -149.9003, ctx),
          ).rejects.toMatchObject({ code: JsonRpcErrorCode.SerializationError });
          expect(mockFetch.mock.calls.some(([u]) => String(u) === badNext)).toBe(false);
        },
      );

      it('stops on repeated pagination.next URL and enforces the 20-page cap', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
            return jsonResponse(anchoragePoints);
          }
          if (url === anchoragePoints.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          if (url === AK_STATIONS_PAGE1) {
            return jsonResponse({
              features: [akStationFeature('PANC', 'Anchorage', -149.99, 61.17)],
              pagination: { next: AK_STATIONS_PAGE1 },
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const repeated = await service.getNwsService().findStations(61.2181, -149.9003, ctx);
        expect(repeated.stations.map((s) => s.stationId)).toEqual(['PANC']);
        expect(
          mockFetch.mock.calls.filter(([u]) => String(u).startsWith(AK_STATIONS_PAGE1)),
        ).toHaveLength(1);

        // Fresh instance to test the 20-page cap.
        service.initNwsService();
        mockFetch.mockReset();
        let statePages = 0;
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
            return jsonResponse(anchoragePoints);
          }
          if (url === anchoragePoints.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          const parsed = new URL(url);
          if (
            parsed.hostname === 'api.weather.gov' &&
            parsed.pathname === '/stations' &&
            parsed.search.length > 1
          ) {
            statePages += 1;
            const code = `PA${String.fromCharCode(65 + Math.floor(statePages / 26))}${String.fromCharCode(65 + (statePages % 26))}`;
            return jsonResponse({
              features: [akStationFeature(code, `Station ${statePages}`, -149.9, 61.2)],
              pagination: {
                next: `https://api.weather.gov/stations?state=AK&limit=500&p=${statePages + 1}`,
              },
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const capped = await service.getNwsService().findStations(61.2181, -149.9003, ctx);
        expect(statePages).toBe(20);
        expect(capped.stations).toHaveLength(20);
      });

      it('shares one state sweep across concurrent cold callers, keeps sibling alive on abort, does not cache empty sweeps, and resets on initNwsService()', async () => {
        let stateSweeps = 0;
        const gate = Promise.withResolvers<void>();
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
            return jsonResponse(anchoragePoints);
          }
          if (url === anchoragePoints.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          if (url === AK_STATIONS_PAGE1) {
            stateSweeps += 1;
            await gate.promise;
            return jsonResponse({
              features: [akStationFeature('PAMR', 'Merrill Field', -149.85, 61.22)],
              pagination: { next: null },
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const abortA = new AbortController();
        const ctxA = createMockContext({ tenantId: 'test', signal: abortA.signal });
        const ctxB = createMockContext({ tenantId: 'test' });

        const reqA = service.getNwsService().findStations(61.2181, -149.9003, ctxA);
        const reqB = service.getNwsService().findStations(61.2181, -149.9003, ctxB);

        // Wait until both callers are queued on the in-flight state sweep.
        await vi.waitFor(() => expect(stateSweeps).toBe(1));
        abortA.abort(new DOMException('Caller A gone', 'AbortError'));
        await expect(reqA).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });

        // Sibling caller B still receives the completed sweep and populates cache.
        gate.resolve();
        const resB = await reqB;
        expect(resB.alaskaFallback).toBe(true);
        expect(resB.stations.map((s) => s.stationId)).toEqual(['PAMR']);
        expect(stateSweeps).toBe(1);

        // Warm cache hit makes zero new state-sweep requests.
        const resC = await service.getNwsService().findStations(61.2181, -149.9003, ctxB);
        expect(resC.stations.map((s) => s.stationId)).toEqual(['PAMR']);
        expect(stateSweeps).toBe(1);

        // Empty sweep is not cached (TTL 0), and fresh initNwsService() isolates cache.
        service.initNwsService();
        let emptySweepCalls = 0;
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
            return jsonResponse(anchoragePoints);
          }
          if (url === anchoragePoints.properties.observationStations) {
            return jsonResponse({ features: [] });
          }
          if (url === AK_STATIONS_PAGE1) {
            emptySweepCalls += 1;
            return jsonResponse({ features: [], pagination: { next: null } });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const empty1 = await service.getNwsService().findStations(61.2181, -149.9003, ctxB);
        const empty2 = await service.getNwsService().findStations(61.2181, -149.9003, ctxB);
        expect(empty1.stations).toEqual([]);
        expect(empty1.alaskaFallback).toBe(false);
        expect(empty2.stations).toEqual([]);
        expect(emptySweepCalls).toBe(2);
      });

      it('maps 55 s call-deadline expiry during the Alaska station sweep to Timeout', async () => {
        vi.useFakeTimers();
        // Fire the 55 s call deadline before the 10 s per-attempt timeout expires.
        fakeTimeoutSignals((ms) => (ms === 55_000 ? 4_000 : ms));
        try {
          mockFetch.mockImplementation(async (input, init) => {
            const url = String(input);
            if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
              return jsonResponse(anchoragePoints);
            }
            if (url === anchoragePoints.properties.observationStations) {
              return jsonResponse({ features: [] });
            }
            if (url === AK_STATIONS_PAGE1) {
              return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
                  once: true,
                });
              });
            }
            throw new Error(`Unexpected URL: ${url}`);
          });

          const pending = service
            .getNwsService()
            .findStations(61.2181, -149.9003, createMockContext({ tenantId: 'test' }))
            .then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            );

          await vi.advanceTimersByTimeAsync(4_000);
          const outcome = await pending;
          expect(outcome).toMatchObject({
            error: {
              code: JsonRpcErrorCode.Timeout,
              data: { timeoutMs: 55_000, url: AK_STATIONS_PAGE1 },
            },
          });
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe('coordinate observation station walk & 2-hour history check (issue #123)', () => {
      const NOW = new Date('2026-12-29T13:30:00Z');
      const FRESH_TS = '2026-12-29T13:00:00+00:00'; // 30m old
      const BOUNDARY_FRESH_TS = '2026-12-29T11:30:00+00:00'; // exact 2h old (fresh)
      const BOUNDARY_STALE_TS = '2026-12-29T11:29:59+00:00'; // 2h + 1s (stale)
      const STALE_TS = '2026-12-23T06:55:00+00:00'; // 150.6h old

      function makeStation(id: string, lon: number, lat: number, withCoords = true) {
        return {
          properties: {
            stationIdentifier: id,
            name: `Station ${id}`,
            elevation: { value: 100, unitCode: 'wmoUnit:m' },
            timeZone: 'America/Los_Angeles',
            county: 'https://api.weather.gov/zones/county/WAC033',
            forecast: 'https://api.weather.gov/zones/forecast/WAZ558',
          },
          geometry: withCoords ? { coordinates: [lon, lat] } : null,
        };
      }

      function obsJson(overrides: Record<string, unknown> = {}) {
        return {
          properties: {
            ...observationResponse.properties,
            timestamp: FRESH_TS,
            ...overrides,
          },
        };
      }

      function historyFeature(timestamp: string, overrides: Record<string, unknown> = {}) {
        return {
          id: `https://api.weather.gov/stations/X/observations/${timestamp}`,
          properties: {
            ...observationResponse.properties,
            timestamp,
            ...overrides,
          },
        };
      }

      beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('qualifies Station 1 with 0 C decoded temp or undecoded METAR raw temp in 1 observation request', async () => {
        // Case 1: 0 °C decoded temp (falsy number must count as present!)
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse(stationsResponse);
          }
          if (url === 'https://api.weather.gov/stations/KBFI/observations/latest') {
            return jsonResponse(
              obsJson({ temperature: { value: 0, unitCode: 'wmoUnit:degC' }, rawMessage: '' }),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const zeroRes = await service
          .getNwsService()
          .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

        expect(zeroRes.observation.stationId).toBe('KBFI');
        expect(zeroRes.observation.temperature.value).toBe(0);
        expect(zeroRes.passedOver).toBeUndefined();
        expect(zeroRes.earlierReport).toBeUndefined();
        expect(
          mockFetch.mock.calls.filter(([u]) => String(u).includes('/observations')),
        ).toHaveLength(1);

        // Case 2: PHNL undecoded METAR temperature (temperature.value: null + raw METAR temp)
        service.initNwsService();
        mockFetch.mockReset();
        const phnlRaw =
          'PHNL 291253Z 05012G17KT 10SM FEW025 SCT030 BKN040 22/17 A3014 RMK AO2 RAE35 SLP207 P0000 T02170172 $';
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse({
              features: [makeStation('PHNL', -122.33, 47.6), makeStation('KSEA', -122.3, 47.44)],
            });
          }
          if (url === 'https://api.weather.gov/stations/PHNL/observations/latest') {
            return jsonResponse(
              obsJson({
                timestamp: BOUNDARY_FRESH_TS,
                temperature: { value: null, unitCode: 'wmoUnit:degC' },
                rawMessage: phnlRaw,
              }),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const phnlRes = await service
          .getNwsService()
          .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

        expect(phnlRes.observation.stationId).toBe('PHNL');
        expect(phnlRes.observation.temperature.value).toBeNull();
        expect(phnlRes.observation.rawMessage).toBe(phnlRaw);
        expect(phnlRes.passedOver).toBeUndefined();
        expect(
          mockFetch.mock.calls.filter(([u]) => String(u).includes('/observations')),
        ).toHaveLength(1);
      });

      it('checks 2-hour history on fresh temp-less Station 1: sets earlierReport only when strictly older (WGRM8 vs ASHW1/TWHIT)', async () => {
        // WGRM8: latest 12:12Z lacks temp, earlier 11:35Z has -10.56 C -> sets earlierReport
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse({
              features: [makeStation('WGRM8', -122.33, 47.6), makeStation('KSEA', -122.3, 47.44)],
            });
          }
          if (url === 'https://api.weather.gov/stations/WGRM8/observations/latest') {
            return jsonResponse(
              obsJson({
                timestamp: '2026-12-29T12:12:00+00:00',
                temperature: { value: null, unitCode: 'wmoUnit:degC' },
                rawMessage: '',
              }),
            );
          }
          const parsed = new URL(url);
          if (
            parsed.hostname === 'api.weather.gov' &&
            parsed.pathname === '/stations/WGRM8/observations' &&
            parsed.searchParams.has('start')
          ) {
            return jsonResponse({
              features: [
                // Latest without temp
                historyFeature('2026-12-29T12:12:00+00:00', {
                  temperature: { value: null, unitCode: 'wmoUnit:degC' },
                  rawMessage: '',
                }),
                // Qualifying earlier report within 2h
                historyFeature('2026-12-29T11:45:00+00:00', {
                  temperature: { value: -10.56, unitCode: 'wmoUnit:degC' },
                  rawMessage: '',
                }),
                // Older >2h report ignored even if listed
                historyFeature('2026-12-29T10:12:00+00:00', {
                  temperature: { value: -9.0, unitCode: 'wmoUnit:degC' },
                  rawMessage: '',
                }),
              ],
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const wgrm8 = await service
          .getNwsService()
          .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

        expect(wgrm8.observation.stationId).toBe('WGRM8');
        expect(wgrm8.observation.temperature.value).toBe(-10.56);
        expect(wgrm8.passedOver).toBeUndefined();
        expect(wgrm8.earlierReport).toEqual({
          latestTimestamp: '2026-12-29T12:12:00+00:00',
          selectedTimestamp: '2026-12-29T11:45:00+00:00',
        });

        // ASHW1 (same timestamp) & TWHIT (newer timestamp): NO earlierReport notice!
        for (const [station, latestTs, listTs, temp] of [
          ['ASHW1', '2026-12-29T13:10:00+00:00', '2026-12-29T13:10:00+00:00', 1.67],
          ['TWHIT', '2026-12-29T13:00:00+00:00', '2026-12-29T13:30:00+00:00', -2.4],
        ] as const) {
          service.initNwsService();
          mockFetch.mockReset();
          mockFetch.mockImplementation(async (input) => {
            const url = String(input);
            if (url.includes('/points/')) return jsonResponse(pointsResponse);
            if (url === pointsResponse.properties.observationStations) {
              return jsonResponse({ features: [makeStation(station, -122.33, 47.6)] });
            }
            if (url === `https://api.weather.gov/stations/${station}/observations/latest`) {
              return jsonResponse(
                obsJson({
                  timestamp: latestTs,
                  temperature: { value: null, unitCode: 'wmoUnit:degC' },
                  rawMessage: '',
                }),
              );
            }
            const parsed = new URL(url);
            if (
              parsed.hostname === 'api.weather.gov' &&
              parsed.pathname === `/stations/${station}/observations` &&
              parsed.searchParams.has('start')
            ) {
              return jsonResponse({
                features: [
                  historyFeature(listTs, {
                    temperature: { value: temp, unitCode: 'wmoUnit:degC' },
                    rawMessage: '',
                  }),
                ],
              });
            }
            throw new Error(`Unexpected URL: ${url}`);
          });

          const res = await service
            .getNwsService()
            .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

          expect(res.observation.stationId).toBe(station);
          expect(res.observation.temperature.value).toBe(temp);
          expect(res.observation.timestamp).toBe(listTs);
          expect(res.earlierReport).toBeUndefined();
        }
      });

      it('walks up to 5 stations skipping blank/invalid IDs and records every passed-over reason before returning the qualifying station', async () => {
        const list = [
          makeStation('', -122.332, 47.606), // skipped before probing
          makeStation('../BAD', -122.332, 47.606), // skipped before probing
          makeStation('ST1', -122.3321, 47.6062), // 0 km -> stale (2h + 1s)
          makeStation('ST2', -122.34, 47.61), // fresh temp-less -> 2h history also temp-less
          makeStation('ST3', -122.35, 47.62), // 500 -> unreadable (best-effort)
          makeStation('ST4', -122.36, 47.63), // unreadable timestamp
          makeStation('ST5', -122.37, 47.64), // qualifies!
        ];

        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse({ features: list });
          }
          if (url === 'https://api.weather.gov/stations/ST1/observations/latest') {
            return jsonResponse(obsJson({ timestamp: BOUNDARY_STALE_TS }));
          }
          if (url === 'https://api.weather.gov/stations/ST2/observations/latest') {
            return jsonResponse(
              obsJson({
                temperature: { value: null, unitCode: 'wmoUnit:degC' },
                rawMessage: 'ST2 291300Z AUTO 10SM A3027 RMK AO2',
              }),
            );
          }
          const parsed = new URL(url);
          if (
            parsed.hostname === 'api.weather.gov' &&
            parsed.pathname === '/stations/ST2/observations' &&
            parsed.searchParams.has('start')
          ) {
            return jsonResponse({
              features: [
                historyFeature(FRESH_TS, {
                  temperature: { value: null, unitCode: 'wmoUnit:degC' },
                  rawMessage: 'ST2 291300Z AUTO 10SM A3027 RMK AO2',
                }),
              ],
            });
          }
          if (url === 'https://api.weather.gov/stations/ST3/observations/latest') {
            return jsonResponse(unexpectedProblem, 500);
          }
          if (url === 'https://api.weather.gov/stations/ST4/observations/latest') {
            return jsonResponse(obsJson({ timestamp: 'not-a-timestamp' }));
          }
          if (url === 'https://api.weather.gov/stations/ST5/observations/latest') {
            return jsonResponse(obsJson({ temperature: { value: 6, unitCode: 'wmoUnit:degC' } }));
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const pending = service
          .getNwsService()
          .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);
        // ST3 500 retries once with 2 s backoff inside readBestEffort.
        await vi.advanceTimersByTimeAsync(3_000);
        const result = await pending;

        expect(result.observation.stationId).toBe('ST5');
        expect(result.observation.temperature.value).toBe(6);
        expect(result.stationDistanceKm).toBeGreaterThan(0);
        expect(result.passedOver).toEqual([
          { stationId: 'ST1', distanceKm: 0, reason: 'stale', ageHours: 2 },
          { stationId: 'ST2', distanceKm: expect.any(Number), reason: 'no_temperature' },
          { stationId: 'ST3', distanceKm: expect.any(Number), reason: 'unreadable' },
          { stationId: 'ST4', distanceKm: expect.any(Number), reason: 'unreadable_timestamp' },
        ]);
      });

      it('stops after 5 stations (never probing station 6) and replays Station 1 cached observation or no_observations without re-fetching', async () => {
        const sixStations = [
          makeStation('ST1', -122.33, 47.606),
          makeStation('ST2', -122.34, 47.61),
          makeStation('ST3', -122.35, 47.62),
          makeStation('ST4', -122.36, 47.63),
          makeStation('ST5', -122.37, 47.64),
          makeStation('ST6', -122.38, 47.65),
        ];

        // Case A: Station 1 is stale, Stations 2..5 return 404, Station 6 is healthy (must not be fetched).
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse({ features: sixStations });
          }
          if (url === 'https://api.weather.gov/stations/ST1/observations/latest') {
            return jsonResponse(
              obsJson({ timestamp: STALE_TS, temperature: { value: 1, unitCode: 'wmoUnit:degC' } }),
            );
          }
          if (/\/stations\/ST[2-5]\/observations\/latest$/.test(url)) {
            return jsonResponse(notFoundProblem, 404);
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const replayed = await service
          .getNwsService()
          .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

        expect(replayed.observation.stationId).toBe('ST1');
        expect(replayed.observation.timestamp).toBe(STALE_TS);
        expect(replayed.passedOver).toBeUndefined();
        const obsCalls = mockFetch.mock.calls
          .map(([u]) => String(u))
          .filter((u) => u.includes('/observations'));
        expect(obsCalls).toEqual([
          'https://api.weather.gov/stations/ST1/observations/latest',
          'https://api.weather.gov/stations/ST2/observations/latest',
          'https://api.weather.gov/stations/ST3/observations/latest',
          'https://api.weather.gov/stations/ST4/observations/latest',
          'https://api.weather.gov/stations/ST5/observations/latest',
        ]);

        // Case B: Station 1 returns 404, Stations 2..5 also fail -> replays Station 1's no_observations error.
        service.initNwsService();
        mockFetch.mockReset();
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse({ features: sixStations });
          }
          if (/\/stations\/ST[1-5]\/observations\/latest$/.test(url)) {
            return jsonResponse(notFoundProblem, 404);
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        await expect(
          service.getNwsService().getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx),
        ).rejects.toMatchObject({
          code: JsonRpcErrorCode.NotFound,
          data: { stationId: 'ST1', reason: 'no_observations' },
        });
        expect(
          mockFetch.mock.calls.filter(([u]) => String(u).includes('/stations/ST1/')),
        ).toHaveLength(1);
        expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/stations/ST6/'))).toBe(
          false,
        );
      });

      it('propagates Station 1 non-404 errors (500, SerializationError) unchanged without walking to Station 2', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse(stationsResponse);
          }
          if (url === 'https://api.weather.gov/stations/KBFI/observations/latest') {
            return jsonResponse({ invalid: true });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        await expect(
          service.getNwsService().getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx),
        ).rejects.toMatchObject({ code: JsonRpcErrorCode.SerializationError });
        expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/stations/KSEA/'))).toBe(
          false,
        );
      });

      it('propagates caller abort as RequestCancelled during fallback, and halts fallback on outer 55 s deadline expiry', async () => {
        fakeTimeoutSignals();
        const controller = new AbortController();
        mockFetch.mockImplementation(async (input, init) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse(stationsResponse);
          }
          if (url === 'https://api.weather.gov/stations/KBFI/observations/latest') {
            return jsonResponse(obsJson({ timestamp: STALE_TS }));
          }
          if (url === 'https://api.weather.gov/stations/KSEA/observations/latest') {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
                once: true,
              });
              controller.abort(new DOMException('Caller gone', 'AbortError'));
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        await expect(
          service
            .getNwsService()
            .getObservation(
              { latitude: 47.6062, longitude: -122.3321 },
              createMockContext({ tenantId: 'test', signal: controller.signal }),
            ),
        ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });

        // Outer 55 s deadline expiry during Station 2 halts fallback (never probes Station 3)
        // and replays Station 1's cached observation.
        service.initNwsService();
        mockFetch.mockReset();
        fakeTimeoutSignals((ms) => (ms === 55_000 ? 4_000 : ms));
        mockFetch.mockImplementation(async (input, init) => {
          const url = String(input);
          if (url.includes('/points/')) return jsonResponse(pointsResponse);
          if (url === pointsResponse.properties.observationStations) {
            return jsonResponse(stationsResponse);
          }
          if (url === 'https://api.weather.gov/stations/KBFI/observations/latest') {
            return jsonResponse(obsJson({ timestamp: STALE_TS }));
          }
          if (url === 'https://api.weather.gov/stations/KSEA/observations/latest') {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
                once: true,
              });
            });
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const pending = service
          .getNwsService()
          .getObservation(
            { latitude: 47.6062, longitude: -122.3321 },
            createMockContext({ tenantId: 'test' }),
          );
        await vi.advanceTimersByTimeAsync(4_000);
        const result = await pending;

        expect(result.observation.stationId).toBe('KBFI');
        expect(result.passedOver).toBeUndefined();
        expect(mockFetch.mock.calls.some(([u]) => String(u).includes('/stations/KPAE/'))).toBe(
          false,
        );
      });

      it('composes #120 Alaska fallback with #123 station walk (passing over temp-less PFWS to PAMR)', async () => {
        mockFetch.mockImplementation(async (input) => {
          const url = String(input);
          if (url === 'https://api.weather.gov/points/61.2181,-149.9003') {
            return jsonResponse({
              properties: {
                type: 'land',
                gridId: 'AER',
                gridX: 143,
                gridY: 236,
                forecast: 'https://api.weather.gov/gridpoints/AER/143,236/forecast',
                forecastHourly: 'https://api.weather.gov/gridpoints/AER/143,236/forecast/hourly',
                observationStations: 'https://api.weather.gov/gridpoints/AER/143,236/stations',
                timeZone: 'America/Anchorage',
                forecastZone: 'https://api.weather.gov/zones/forecast/AKZ701',
                county: 'https://api.weather.gov/zones/county/AKC020',
              },
            });
          }
          if (url === 'https://api.weather.gov/gridpoints/AER/143,236/stations') {
            return jsonResponse({ features: [] });
          }
          if (url === 'https://api.weather.gov/stations?state=AK&limit=500') {
            return jsonResponse({
              features: [makeStation('PFWS', -149.89, 61.218), makeStation('PAMR', -149.85, 61.22)],
              pagination: { next: null },
            });
          }
          if (url === 'https://api.weather.gov/stations/PFWS/observations/latest') {
            return jsonResponse(
              obsJson({
                temperature: { value: null, unitCode: 'wmoUnit:degC' },
                rawMessage: 'PFWS 291312Z AUTO 35009KT 10SM BKN010 RMK AO2 CIG 008V011 FZRANO $',
              }),
            );
          }
          const parsed = new URL(url);
          if (
            parsed.hostname === 'api.weather.gov' &&
            parsed.pathname === '/stations/PFWS/observations' &&
            parsed.searchParams.has('start')
          ) {
            return jsonResponse({ features: [] });
          }
          if (url === 'https://api.weather.gov/stations/PAMR/observations/latest') {
            return jsonResponse(
              obsJson({
                temperature: { value: -15.6, unitCode: 'wmoUnit:degC' },
                rawMessage:
                  'PAMR 291300Z 00000KT 10SM FEW001 OVC095 M16/M18 A2902 RMK AO2 T11561178 $',
              }),
            );
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const ctx = createMockContext({ tenantId: 'test' });
        const result = await service
          .getNwsService()
          .getObservation({ latitude: 61.2181, longitude: -149.9003 }, ctx);

        expect(result.alaskaFallback).toBe(true);
        expect(result.observation.stationId).toBe('PAMR');
        expect(result.passedOver).toEqual([
          { stationId: 'PFWS', distanceKm: expect.any(Number), reason: 'no_temperature' },
        ]);
      });

      it('leaves direct station_id calls unchanged even when stale or lacking temperature', async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
          jsonResponse(
            obsJson({
              timestamp: STALE_TS,
              temperature: { value: null, unitCode: 'wmoUnit:degC' },
              rawMessage: '',
            }),
          ),
        );

        const ctx = createMockContext({ tenantId: 'test' });
        const result = await service.getNwsService().getObservation({ stationId: 'KSEA' }, ctx);

        expect(result.alaskaFallback).toBe(false);
        expect(result.observation.timestamp).toBe(STALE_TS);
        expect(result.passedOver).toBeUndefined();
        expect(result.earlierReport).toBeUndefined();
        expect(mockFetch).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('listAlertTypes', () => {
    it('returns event type names', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(alertTypesResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const types = await service.getNwsService().listAlertTypes(ctx);

      expect(types).toContain('Tornado Warning');
      expect(types).toContain('Wind Advisory');
      expect(types.length).toBe(6);
    });

    it('lookUpAlertTypes returns read types, degrades upstream failures to unread, and propagates caller abort (issue #121)', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(alertTypesResponse));
      const ctx = createMockContext({ tenantId: 'test' });
      const read = await service.getNwsService().lookUpAlertTypes(ctx, ctx.signal);
      expect(read).toEqual({ status: 'read', types: alertTypesResponse.eventTypes });

      mockFetch.mockResolvedValueOnce(jsonResponse({ eventTypes: [] }));
      const malformed = await service.getNwsService().lookUpAlertTypes(ctx, ctx.signal);
      expect(malformed).toEqual({ status: 'unread' });

      const controller = new AbortController();
      controller.abort();
      const cancelledCtx = createMockContext({ tenantId: 'test', signal: controller.signal });
      await expect(
        service.getNwsService().lookUpAlertTypes(cancelledCtx, controller.signal),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    });
  });

  describe('getAlertCounts', () => {
    it('requests the count endpoint with no query string and drops the zones map', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(alertCountsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const counts = await service.getNwsService().getAlertCounts(ctx);

      expect(String(mockFetch.mock.calls[0]![0])).toBe(
        'https://api.weather.gov/alerts/active/count',
      );
      expect(counts).toEqual({
        total: 224,
        land: 124,
        marine: 100,
        areas: alertCountsResponse.areas,
        regions: alertCountsResponse.regions,
      });
      expect(counts).not.toHaveProperty('zones');
    });

    it.each([
      ['an empty object', {}],
      ['a bare array', []],
      ['absent', undefined],
    ])('reads a regions map sent as %s as empty', async (_label, regions) => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ ...landOnlyAlertCountsResponse, regions }));

      const ctx = createMockContext({ tenantId: 'test' });
      const counts = await service.getNwsService().getAlertCounts(ctx);

      expect(counts.regions).toEqual({});
      expect(counts.areas).toEqual({ OK: 2, KS: 1 });
    });
  });

  describe('getObservationHistory', () => {
    const stationUrl = 'https://api.weather.gov/stations/KSEA';

    it('fetches the station record and the observation list, mapping each feature', async () => {
      mockFetch.mockImplementation(async (input) =>
        String(input) === stationUrl
          ? jsonResponse(stationInfoResponse)
          : jsonResponse({
              features: [
                observationFeature('2026-09-30T10:20:00+00:00'),
                observationFeature('2026-09-30T10:15:00+00:00', { temperature: undefined }),
              ],
            }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservationHistory({ stationId: 'ksea', limit: 2 }, ctx);

      expect(result.stationId).toBe('KSEA');
      expect(result.stationName).toBe('Seattle, Seattle-Tacoma International Airport');
      expect(result.timeZone).toBe('America/Los_Angeles');
      expect(result.observations.map((o) => o.timestamp)).toEqual([
        '2026-09-30T10:20:00+00:00',
        '2026-09-30T10:15:00+00:00',
      ]);
      expect(result.observations[0]!.stationId).toBe('KSEA');
      // An omitted measurement stays null, never 0.
      expect(result.observations[1]!.temperature.value).toBeNull();
    });

    it('sends limit, start, and end upstream, encoding the offset sign', async () => {
      mockFetch.mockImplementation(async (input) =>
        String(input) === stationUrl
          ? jsonResponse(stationInfoResponse)
          : jsonResponse({ features: [] }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().getObservationHistory(
        {
          stationId: 'KSEA',
          limit: 5,
          start: '2026-09-29T17:00:00-07:00',
          end: '2026-09-30T12:00:00+00:00',
        },
        ctx,
      );

      const listUrl = new URL(
        mockFetch.mock.calls.map(([input]) => String(input)).find((u) => u !== stationUrl)!,
      );
      expect(listUrl.pathname).toBe('/stations/KSEA/observations');
      expect(Object.fromEntries(listUrl.searchParams)).toEqual({
        limit: '5',
        start: '2026-09-29T17:00:00-07:00',
        end: '2026-09-30T12:00:00+00:00',
      });
      expect(listUrl.search).toContain('end=2026-09-30T12%3A00%3A00%2B00%3A00');
    });

    it('rejects a non-alphanumeric station ID as station_not_found without a request', async () => {
      const ctx = createMockContext({ tenantId: 'test' });
      const result = service
        .getNwsService()
        .getObservationHistory({ stationId: '../KSEA', limit: 5 }, ctx);

      await expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'station_not_found', stationId: '../KSEA' },
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('carries each feature raw report verbatim, "" when the key is absent (issue #83)', async () => {
      const { rawMessage: _raw, ...withoutRaw } = observationFeature(
        '2026-09-30T10:10:00+00:00',
      ).properties;
      mockFetch.mockImplementation(async (input) =>
        String(input) === stationUrl
          ? jsonResponse(stationInfoResponse)
          : jsonResponse({
              features: [
                observationFeature('2026-09-30T10:20:00+00:00'),
                observationFeature('2026-09-30T10:15:00+00:00', { rawMessage: '' }),
                { properties: withoutRaw },
              ],
            }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservationHistory({ stationId: 'KSEA', limit: 3 }, ctx);

      expect(result.observations.map((o) => o.rawMessage)).toEqual([
        'KSEA 031153Z 20010KT 10SM BKN050 14/08 A2992 RMK AO2 SLP132 T01440083',
        '',
        '',
      ]);
    });
  });

  describe('error handling', () => {
    let origSetTimeout: typeof globalThis.setTimeout;

    beforeEach(() => {
      origSetTimeout = globalThis.setTimeout;
      // Skip retry delays in tests
      vi.stubGlobal('setTimeout', (fn: () => void) => origSetTimeout(fn, 0));
    });

    afterEach(() => {
      vi.stubGlobal('setTimeout', origSetTimeout);
    });

    it('throws descriptive error on 404', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse({}, 404));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getForecast(99.0, 0.0, false, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
      await expect(result).rejects.toThrow('NWS only covers the US');
    });

    it('throws serviceUnavailable when the forecast response is HTML instead of JSON', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(pointsResponse)).mockImplementation(
        async () =>
          new Response('<!DOCTYPE html><html><body>Service unavailable</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
      await expect(result).rejects.toThrow('NWS API returned HTML instead of JSON');
    });

    it('throws serviceUnavailable when /points omits required URLs', async () => {
      mockFetch.mockImplementation(async () =>
        jsonResponse({
          properties: {
            gridId: 'SEW',
            gridX: 123,
            gridY: 45,
            relativeLocation: {
              properties: {
                city: 'Seattle',
                state: 'WA',
              },
            },
            timeZone: 'America/Los_Angeles',
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
      await expect(result).rejects.toThrow('NWS /points response missing required URLs');
    });

    it('preserves rateLimited errors after repeated 429 responses', async () => {
      mockFetch.mockImplementation(
        async () =>
          new Response('', {
            status: 429,
            statusText: 'Too Many Requests',
          }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);

      await expect(result).rejects.toMatchObject({ code: JsonRpcErrorCode.RateLimited });
      await expect(result).rejects.toThrow(/HTTP 429/);
    });

    it('retries on 500 and succeeds', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse({}, 500))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      expect(result.forecast.periods).toHaveLength(2);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('retries on transient network errors and succeeds', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      expect(result.forecast.periods).toHaveLength(2);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('throws serviceUnavailable after max retries', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse({}, 500))
        .mockResolvedValueOnce(jsonResponse({}, 500))
        .mockResolvedValueOnce(jsonResponse({}, 500));

      const ctx = createMockContext({ tenantId: 'test' });
      await expect(
        service.getNwsService().getForecast(47.6062, -122.3321, false, ctx),
      ).rejects.toThrow();
    });
  });

  describe('cancellation and upstream status classification', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Build the DOMException-shaped rejection `fetch` raises on an aborted signal. */
    function abortRejection(): Error {
      const error = new Error('The operation was aborted.');
      error.name = 'AbortError';
      return error;
    }

    it('retries an upstream 500 and surfaces ServiceUnavailable once attempts are spent', async () => {
      mockFetch.mockImplementation(async () => jsonResponse({}, 500));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch.mock.calls.length).toBeGreaterThan(1);
    });

    it('surfaces ServiceUnavailable when a network failure outlives the retries', async () => {
      mockFetch.mockImplementation(async () => {
        throw new TypeError('fetch failed');
      });

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: 'NWS API unavailable after 3 attempts.',
        data: { retryAttempts: 3 },
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('fails fast on an upstream 501 instead of retrying a method NWS does not implement', async () => {
      mockFetch.mockImplementation(async () => jsonResponse({}, 501));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { retryable: false },
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('classifies a caller disconnect as RequestCancelled, not Timeout', async () => {
      const controller = new AbortController();
      mockFetch.mockImplementation(async () => {
        controller.abort();
        throw abortRejection();
      });

      const ctx = createMockContext({ tenantId: 'test', signal: controller.signal });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.RequestCancelled,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('classifies a caller disconnect on a retry attempt as RequestCancelled', async () => {
      const controller = new AbortController();
      mockFetch.mockResolvedValueOnce(jsonResponse({}, 500)).mockImplementation(async () => {
        controller.abort();
        throw abortRejection();
      });

      const ctx = createMockContext({ tenantId: 'test', signal: controller.signal });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.RequestCancelled,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('classifies a caller disconnect during retry backoff as RequestCancelled', async () => {
      const controller = new AbortController();
      mockFetch.mockImplementation(async () => jsonResponse({}, 500));

      const ctx = createMockContext({ tenantId: 'test', signal: controller.signal });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.RequestCancelled,
      });

      // Let the first attempt fail and arm the backoff sleep, then disconnect.
      await vi.advanceTimersByTimeAsync(0);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      controller.abort();

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('still classifies an upstream stall as Timeout when the caller is present', async () => {
      mockFetch.mockImplementation(async () => {
        const error = new Error('The operation timed out.');
        error.name = 'TimeoutError';
        throw error;
      });

      const ctx = createMockContext({ tenantId: 'test' });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.Timeout,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
    });

    /**
     * A 200 whose body never completes: the stream errors only when its request's
     * signal aborts, so the failure surfaces from the body read rather than from
     * `fetch()` itself. `onPull` runs when the stream is asked for data.
     */
    function stalledBodyResponse(init: RequestInit | undefined, onPull?: () => void): Response {
      return new Response(
        new ReadableStream({
          start(stream) {
            init?.signal?.addEventListener('abort', () => stream.error(init.signal?.reason), {
              once: true,
            });
          },
          pull() {
            onPull?.();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/geo+json' } },
      );
    }

    it('classifies a body that stalls past the attempt timeout as a retried Timeout', async () => {
      fakeTimeoutSignals();
      mockFetch.mockImplementation(async (_url, init) => stalledBodyResponse(init));

      const ctx = createMockContext({ tenantId: 'test' });
      let settled = false;
      const result = service
        .getNwsService()
        .searchAlerts({}, ctx)
        .finally(() => {
          settled = true;
        });
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        data: { timeoutMs: 10_000 },
      });

      // Each body read is cut at 10 s; the backoffs are 2 s and 4 s, so attempts start at 0, 12 s, and 26 s.
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(23_999);
      expect(settled).toBe(false);
      expect(mockFetch).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('serves the response when a stalled body is followed by a complete one', async () => {
      fakeTimeoutSignals();
      mockFetch
        .mockImplementationOnce(async (_url, init) => stalledBodyResponse(init))
        .mockImplementation(async () => jsonResponse(alertsResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      let settled = false;
      const result = service
        .getNwsService()
        .searchAlerts({}, ctx)
        .finally(() => {
          settled = true;
        });

      // The first body read is cut at 10 s; the retry goes out after the 2 s backoff.
      await vi.advanceTimersByTimeAsync(9_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect((await result).alerts.map((a) => a.id)).toEqual(['urn:oid:2.49.0.1.840.0.abc123']);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('classifies a caller disconnect during the body read as RequestCancelled', async () => {
      const controller = new AbortController();
      mockFetch.mockImplementation(async (_url, init) =>
        stalledBodyResponse(init, () => controller.abort()),
      );

      const ctx = createMockContext({ tenantId: 'test', signal: controller.signal });
      const result = service.getNwsService().searchAlerts({}, ctx);
      const assertion = expect(result).rejects.toMatchObject({
        code: JsonRpcErrorCode.RequestCancelled,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  /**
   * Each patterned input runs through the real tool and this service over a fetch that
   * answers 404 to everything, so the first request a raw value produces is the one
   * the handler and service build from it today.
   */
  describe('advertised input patterns (issue #54)', () => {
    type Tools = typeof import('@/mcp-server/tools/definitions/index.js');
    type Definition = Tools[keyof Tools];
    let tools: Tools;
    let origSetTimeout: typeof globalThis.setTimeout;

    beforeEach(async () => {
      tools = await import('@/mcp-server/tools/definitions/index.js');
      mockFetch.mockImplementation(async () => jsonResponse(notFoundProblem, 404));
      // Retry backoff, if any, runs immediately.
      origSetTimeout = globalThis.setTimeout;
      vi.stubGlobal('setTimeout', (fn: () => void) => origSetTimeout(fn, 0));
    });

    afterEach(() => {
      vi.stubGlobal('setTimeout', origSetTimeout);
    });

    /** The pattern a client reads from the definition's advertised input schema. */
    function advertised(definition: Definition, field: string): RegExp {
      const schema = z.toJSONSchema(definition.input, { io: 'input' }) as {
        properties: Record<string, { pattern?: string }>;
      };
      const source = schema.properties[field]?.pattern;
      expect(source, `${definition.name}.${field}`).toBeTypeOf('string');
      return new RegExp(source as string, 'u');
    }

    /** URLs requested while the tool runs on `args`. */
    async function requested(definition: Definition, args: Record<string, unknown>) {
      const before = mockFetch.mock.calls.length;
      await runToolContract(definition as never, args as never);
      return mockFetch.mock.calls.slice(before).map(([input]) => new URL(String(input)));
    }

    /**
     * `path` is a path some request hits exactly; `param`, for a query-string field,
     * is the one value every request sends for it.
     */
    it.each([
      ['searchAlertsTool', 'area', 'wa', '/alerts/active', 'WA'],
      ['searchAlertsTool', 'area', ' WA ', '/alerts/active', 'WA'],
      ['searchAlertsTool', 'point', '47.6,-122.3', '/alerts/active', '47.6,-122.3'],
      ['searchAlertsTool', 'point', ' 47.6 , -122.3 ', '/alerts/active', '47.6,-122.3'],
      ['searchAlertsTool', 'point', '4 7.6,-122.3', '/alerts/active', '47.6,-122.3'],
      ['searchAlertsTool', 'zone', 'waz315', '/alerts/active', 'WAZ315'],
      ['searchAlertsTool', 'zone', ' WAZ315 ', '/alerts/active', 'WAZ315'],
      ['searchAlertsTool', 'zone', 'wac033', '/alerts/active', 'WAC033'],
      ['getObservationsTool', 'station_id', 'ksea', '/stations/KSEA'],
      ['getObservationsTool', 'station_id', ' KSEA ', '/stations/KSEA'],
      ['getObservationsTool', 'station_id', '000PG', '/stations/000PG'],
      ['getObservationsTool', 'station_id', '0007W', '/stations/0007W'],
      ['getObservationsTool', 'station_id', 'NTC1612401', '/stations/NTC1612401'],
      ['getObservationHistoryTool', 'station_id', ' ksea ', '/stations/KSEA'],
      ['getObservationHistoryTool', 'station_id', 'NTC1612401', '/stations/NTC1612401'],
      [
        'getObservationHistoryTool',
        'start',
        '2026-10-15T05:00:00-07:00',
        '/stations/KSEA/observations',
        '2026-10-15T05:00:00-07:00',
      ],
      [
        'getObservationHistoryTool',
        'start',
        '2026-10-15T12:00:00.123456Z',
        '/stations/KSEA/observations',
        '2026-10-15T12:00:00.123456Z',
      ],
      [
        'getObservationHistoryTool',
        'start',
        ' 2026-10-15T12:00:00Z ',
        '/stations/KSEA/observations',
        '2026-10-15T12:00:00Z',
      ],
      [
        'getObservationHistoryTool',
        'end',
        '2026-10-16T12:00:00Z',
        '/stations/KSEA/observations',
        '2026-10-16T12:00:00Z',
      ],
      // A lowercase t or z and a colon-less offset reach NWS in canonical form.
      [
        'getObservationHistoryTool',
        'start',
        '2026-10-15t12:00:00z',
        '/stations/KSEA/observations',
        '2026-10-15T12:00:00Z',
      ],
      [
        'getObservationHistoryTool',
        'start',
        '2026-10-15T05:00:00-0700',
        '/stations/KSEA/observations',
        '2026-10-15T05:00:00-07:00',
      ],
      ['searchAlertsTool', 'start', '2026-11-10T00:00:00Z', '/alerts', '2026-11-10T00:00:00Z'],
      ['searchAlertsTool', 'start', '2026-11-10t00:00:00z', '/alerts', '2026-11-10T00:00:00Z'],
      [
        'searchAlertsTool',
        'start',
        '2026-11-09T18:00:00-0600',
        '/alerts',
        '2026-11-09T18:00:00-06:00',
      ],
      [
        'searchAlertsTool',
        'end',
        ' 2026-11-10T06:00:00+0000 ',
        '/alerts',
        '2026-11-10T06:00:00+00:00',
      ],
      ['getOfficeDiscussionTool', 'office', 'sew', '/products/types/AFD/locations/SEW'],
      ['getOfficeDiscussionTool', 'office', ' SEW ', '/products/types/AFD/locations/SEW'],
      ['getZoneForecastTool', 'zone_id', 'waz315', '/zones/forecast/WAZ315/forecast'],
      ['getZoneForecastTool', 'zone_id', ' WAZ315 ', '/zones/forecast/WAZ315/forecast'],
      ['getAlertTool', 'alert_id', ` ${CURRENT_ALERT_ID} `, `/alerts/${CURRENT_ALERT_ID}`],
    ] as const)(
      '%s %s %j matches its pattern and requests %s',
      async (name, field, value, path, param?: string) => {
        const definition = tools[name] as Definition;
        expect(advertised(definition, field).test(value)).toBe(true);

        const args = {
          ...(name === 'getObservationHistoryTool' && field !== 'station_id'
            ? { station_id: 'KSEA' }
            : {}),
          [field]: value,
        };
        const urls = await requested(definition, args);

        expect(urls.map((url) => url.pathname)).toContain(path);
        if (param !== undefined) {
          expect(urls.flatMap((url) => url.searchParams.getAll(field))).toEqual([param]);
        }
      },
    );

    it.each([
      ['ZFP', 'PR', 'PR'],
      ['SPS', 'pq1', 'PQ1'],
      ['CLI', 'KSEA', 'SEA'],
      ['CLI', 'PAFA', 'FAI'],
      ['CLI', 'K1V4', '1V4'],
      ['TAF', 'KABE', 'ABE'],
    ])(
      'admits the 2–4 character %s location %j and requests %s',
      async (productType, office, location) => {
        const definition = tools.getOfficeDiscussionTool;
        expect(advertised(definition, 'office').test(office)).toBe(true);

        const urls = await requested(definition, { office, product_type: productType });

        expect(urls[0]?.pathname).toBe(`/products/types/${productType}/locations/${location}`);
      },
    );

    it.each([
      ['searchAlertsTool', 'area'],
      ['searchAlertsTool', 'point'],
      ['searchAlertsTool', 'zone'],
      ['searchAlertsTool', 'start'],
      ['searchAlertsTool', 'end'],
      ['getObservationHistoryTool', 'start'],
      ['getObservationHistoryTool', 'end'],
      ['getOfficeDiscussionTool', 'issued_before'],
    ] as const)('%s admits a blank %s, which the request leaves off', async (name, field) => {
      const definition = tools[name] as Definition;
      for (const blank of ['', '   ']) {
        expect(advertised(definition, field).test(blank)).toBe(true);
        const args = {
          ...(name === 'getObservationHistoryTool' ? { station_id: 'KSEA' } : {}),
          ...(name === 'getOfficeDiscussionTool' ? { office: 'SEW' } : {}),
          [field]: blank,
        };
        const urls = await requested(definition, args);
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.every((url) => !url.searchParams.has(field))).toBe(true);
      }
    });

    it('resolves a blank station_id from coordinates, which its pattern admits', async () => {
      const definition = tools.getObservationsTool;
      for (const blank of ['', '  ']) {
        expect(advertised(definition, 'station_id').test(blank)).toBe(true);
        const urls = await requested(definition, {
          station_id: blank,
          latitude: 47.6062,
          longitude: -122.3321,
        });
        expect(urls[0]?.pathname).toBe('/points/47.6062,-122.3321');
      }
    });

    /**
     * Seeded fuzz over random strings from each field's alphabet and edits of valid
     * seeds. A raw value that reaches fetch passed every lexical check the tool and
     * service make, so the field's pattern must admit it, or a validating client would
     * refuse a value the server serves. office and zone_id are the exception: the
     * service sends any alphanumeric code upstream, and their patterns narrow it to
     * the shapes NWS serves (every product location is 2–3 characters, and only
     * Z-infix zones carry a zone forecast), so for those two the check runs the
     * other way — nothing the pattern admits is refused before a request.
     *
     * The corpus is built once, when the suite is collected, from one PRNG sequence,
     * so each field draws the same values on every run, and a value drawn twice runs
     * once. Each field's values run in slices of at least FUZZ_SLICE, each its own
     * case, so no slice shares another's time budget, and each slice must reach both
     * outcomes on its own.
     */
    const FUZZ_SLICE = 500;
    const fuzzCorpus = (() => {
      let state = 54;
      const random = () => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
        return state / 2 ** 32;
      };
      const pick = (chars: string) => chars[Math.floor(random() * chars.length)] as string;
      const randomString = (chars: string, maxLength: number) =>
        Array.from({ length: Math.floor(random() * (maxLength + 1)) }, () => pick(chars)).join('');
      const edit = (seed: string, chars: string) => {
        let value = seed;
        for (let n = 1 + Math.floor(random() * 3); n > 0; n--) {
          const at = Math.floor(random() * (value.length + 1));
          const op = Math.floor(random() * 4);
          if (op === 0) value = value.slice(0, at) + pick(chars) + value.slice(at);
          else if (op === 1) value = value.slice(0, at) + value.slice(at + 1);
          else if (op === 2) value = value.slice(0, at) + pick(chars) + value.slice(at + 1);
          else value = `${pick(' \t')}${value}${pick(' \t')}`;
        }
        return value;
      };

      const fields = [
        { name: 'searchAlertsTool', field: 'area', chars: 'waWAgmGMqQ1 \t-', seeds: ['WA', 'gm'] },
        {
          name: 'searchAlertsTool',
          field: 'point',
          chars: '0123456789.,-+ \t',
          seeds: ['47.6,-122.3', '-14.3,-170.7', '47,-122'],
        },
        {
          name: 'searchAlertsTool',
          field: 'zone',
          chars: 'waWAzZcCqQ0123456789 \t-',
          seeds: ['WAZ315', 'pzc135'],
        },
        {
          name: 'getObservationsTool',
          field: 'station_id',
          chars: 'kseaKSEA0179 \t-_./%',
          seeds: ['KSEA', '000PG'],
        },
        {
          name: 'getObservationHistoryTool',
          field: 'station_id',
          chars: 'kseaKSEA0179 \t-_./%',
          seeds: ['KSEA', 'NTC1612401'],
        },
        {
          name: 'getObservationHistoryTool',
          field: 'start',
          base: { station_id: 'KSEA' },
          chars: '0123456789-:TtZz.+ ',
          seeds: ['2026-10-15T12:00:00Z', '2026-10-15T05:00:00.123456-07:00'],
        },
        {
          name: 'getObservationHistoryTool',
          field: 'end',
          base: { station_id: 'KSEA' },
          chars: '0123456789-:TtZz.+ ',
          seeds: ['2026-10-16T12:00:00Z', '2026-10-16T05:00:00+05:30'],
        },
        {
          name: 'getOfficeDiscussionTool',
          field: 'office',
          chars: 'sewSEWpqPQ1 \t-./',
          seeds: ['SEW', 'pq1', 'PR'],
          upstreamNarrowed: true,
        },
        {
          name: 'getZoneForecastTool',
          field: 'zone_id',
          chars: 'waWAzZcC0123456789 \t-',
          seeds: ['WAZ315', 'pzz135'],
          upstreamNarrowed: true,
        },
        {
          name: 'getAlertTool',
          field: 'alert_id',
          chars: '0123456789abcdefABCDEF.:-urnoidKEPALIV \t/',
          seeds: [CURRENT_ALERT_ID, KEEPALIVE_ALERT_ID],
          noRandom: true,
        },
        // Last, so the fields above draw the values they always have.
        {
          name: 'searchAlertsTool',
          field: 'start',
          chars: '0123456789-:TtZz.+ ',
          seeds: ['2026-11-10T00:00:00Z', '2026-11-09T18:00:00-06:00', '2026-11-10t06:00:00+0000'],
        },
        {
          name: 'getOfficeDiscussionTool',
          field: 'issued_before',
          base: { office: 'SEW' },
          chars: '0123456789-:TtZz.+ ',
          seeds: ['2026-12-29T11:00:00Z', '2026-12-29T03:00:00-08:00', '2026-12-29t11:00:00+0000'],
        },
      ] as const;

      return fields.flatMap((spec) => {
        const values: string[] = [...spec.seeds];
        for (let i = 0; i < 1000; i++) {
          const seed = spec.seeds[Math.floor(random() * spec.seeds.length)] as string;
          values.push(edit(seed, spec.chars));
          if (!('noRandom' in spec)) values.push(randomString(spec.chars, 14));
        }
        const unique = [...new Set(values)];
        // Dealt round-robin, so every slice samples the seeds, edits, and random
        // strings alike, and none is a short tail.
        const slices = Math.max(1, Math.floor(unique.length / FUZZ_SLICE));
        return Array.from({ length: slices }, (_, k) => ({
          ...spec,
          label: `${spec.name}.${spec.field} (slice ${k + 1} of ${slices})`,
          values: unique.filter((_, i) => i % slices === k),
        }));
      });
    })();

    it.each(fuzzCorpus)(
      'agrees with the lexical checks on every fuzzed $label value',
      async (spec) => {
        const definition = tools[spec.name] as Definition;
        const pattern = advertised(definition, spec.field);
        const base = 'base' in spec ? spec.base : {};
        const disagreements: string[] = [];
        let reached = 0;
        let refused = 0;
        for (const value of spec.values) {
          const urls = await requested(definition, { ...base, [spec.field]: value });
          const admitted = pattern.test(value);
          if (urls.length > 0) reached++;
          else refused++;
          const disagrees =
            'upstreamNarrowed' in spec
              ? admitted && urls.length === 0
              : !admitted && urls.length > 0;
          if (disagrees) disagreements.push(JSON.stringify(value));
        }
        // Both outcomes occur, so the fuzz exercises the checks rather than one branch.
        expect(reached, 'reached').toBeGreaterThan(20);
        expect(refused, 'refused').toBeGreaterThan(20);
        expect(disagreements).toEqual([]);
      },
    );

    /**
     * Clients compile these patterns over caller text, most with a backtracking engine.
     * Two `\s*` that can both match one whitespace run (`^\s*(?:X)?\s*$` with X absent)
     * backtrack quadratically on a long run that ends in a refused character, so each
     * pattern keeps its whitespace runs unambiguous. Each shape is timed in thread CPU
     * at both ends of a 64× span, with equal total characters at each end (64 calls on
     * the short text, 1 on the long), so a linear pattern costs about the same at
     * both ends and a quadratic one 64× more. The long side doubles up to the span and
     * stops at the first length past the absolute bound, so a quadratic pattern fails
     * within its first doublings instead of backtracking through the whole span.
     * Shapes built on digit runs stop at 40k characters: from about 80k, Bun's engine
     * (JavaScriptCore) moves a long run of nested-quantifier matches onto a slower
     * path, a constant-factor step that is not growth.
     */
    it('keeps every advertised pattern linear on adversarial input', () => {
      const cpuMs = () => {
        const { user, system } = process.threadCpuUsage();
        return (user + system) / 1000;
      };
      /** Least thread CPU of three runs of `calls` matches of `text`. */
      const cost = (pattern: RegExp, text: string, calls: number) => {
        let best = Number.POSITIVE_INFINITY;
        for (let run = 0; run < 3; run++) {
          const start = cpuMs();
          for (let i = 0; i < calls; i++) pattern.test(text);
          best = Math.min(best, cpuMs() - start);
        }
        return best;
      };
      const shapes = [
        { name: 'whitespace run', short: 5_000, build: (n: number) => `${' '.repeat(n)}!` },
        {
          name: 'value then whitespace run',
          short: 5_000,
          build: (n: number) => `1,1${' '.repeat(n)}!`,
        },
        {
          name: 'letters then whitespace run',
          short: 5_000,
          build: (n: number) => `${'a'.repeat(n / 2)}${' '.repeat(n / 2)}!`,
        },
        { name: 'digit run', short: 625, build: (n: number) => `${'1'.repeat(n)}!` },
        { name: 'spaced digits', short: 625, build: (n: number) => `${'1 '.repeat(n / 2)}!` },
      ];
      const patterned = [
        ['searchAlertsTool', 'area'],
        ['searchAlertsTool', 'point'],
        ['searchAlertsTool', 'zone'],
        ['getObservationsTool', 'station_id'],
        ['getObservationHistoryTool', 'station_id'],
        ['getObservationHistoryTool', 'start'],
        ['getOfficeDiscussionTool', 'office'],
        ['getOfficeDiscussionTool', 'issued_before'],
        ['getZoneForecastTool', 'zone_id'],
        ['getAlertTool', 'alert_id'],
      ] as const;

      const slow: string[] = [];
      for (const [name, field] of patterned) {
        const pattern = advertised(tools[name] as Definition, field);
        for (const shape of shapes) {
          const span = shape.short * 64;
          const shortText = shape.build(shape.short);
          // A pattern is slow only when every one of three measurements says so, so a
          // GC pause or scheduler stall inside one measurement does not fail the run;
          // a quadratic pattern is slow on all three.
          let verdict = '';
          for (let attempt = 0; attempt < 3; attempt++) {
            verdict = '';
            const shortTotal = cost(pattern, shortText, 64);
            for (let length = shape.short * 2; length <= span; length *= 2) {
              const longCall = cost(pattern, shape.build(length), 1);
              if (longCall >= 50) {
                verdict = `${name}.${field} on ${shape.name}: ${longCall.toFixed(2)} ms at ${length}`;
                break;
              }
              if (length < span) continue;
              // Per-call cost ratio across the span; a 50µs floor under the short side
              // keeps timer noise on near-instant refusals from reading as growth.
              const ratio = (longCall / Math.max(shortTotal, 0.05)) * 64;
              if (ratio >= 256) {
                verdict = `${name}.${field} on ${shape.name}: ratio ${ratio.toFixed(0)} at ${span}`;
              }
            }
            if (!verdict) break;
          }
          if (verdict) slow.push(verdict);
        }
      }

      expect(slow).toEqual([]);
    });
  });

  describe('upstream schema validation (issue #90)', () => {
    it.each([
      ['a bare number for temperature', { temperature: 14.4 }],
      ['missing unitCode on dewpoint', { dewpoint: { value: 8.3 } }],
      ['a string value on windSpeed', { windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 'fast' } }],
      ['a bare number on cloudLayers[].base', { cloudLayers: [{ amount: 'BKN', base: 1524 }] }],
    ])(
      'rejects a malformed observation NwsValue (%s) as SerializationError',
      async (_label, override) => {
        mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
          jsonResponse({
            properties: {
              ...observationResponse.properties,
              ...override,
            },
          }),
        );

        const ctx = createMockContext({ tenantId: 'test' });
        await expect(
          service.getNwsService().getObservation({ stationId: 'KSEA' }, ctx),
        ).rejects.toMatchObject({ code: JsonRpcErrorCode.SerializationError });
      },
    );

    it('rejects a malformed nested feature in observation history as SerializationError', async () => {
      mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
        jsonResponse({
          features: [
            observationFeature('2026-09-30T10:20:00+00:00'),
            observationFeature('2026-09-30T10:15:00+00:00', { temperature: 14.4 as unknown }),
          ],
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      await expect(
        service.getNwsService().getObservationHistory({ stationId: 'KSEA', limit: 5 }, ctx),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.SerializationError });
    });

    it('accepts sparse observation wire shapes (cloudLayers: null, omitted precipitation and textDescription)', async () => {
      const {
        textDescription: _desc,
        precipitationLastHour: _p1,
        precipitationLast6Hours: _p6,
        ...sparseProps
      } = observationResponse.properties;
      mockFetch.mockResolvedValueOnce(jsonResponse(stationInfoResponse)).mockResolvedValueOnce(
        jsonResponse({
          properties: {
            ...sparseProps,
            cloudLayers: null,
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const { observation } = await service
        .getNwsService()
        .getObservation({ stationId: 'KSEA' }, ctx);

      expect(observation.textDescription).toBe('');
      expect(observation.cloudLayers).toEqual([]);
      expect(observation.precipitationLastHour.value).toBeNull();
      expect(observation.precipitationLast6Hours.value).toBeNull();
    });

    it.each([
      ['a bare number for probabilityOfPrecipitation', { probabilityOfPrecipitation: 50 }],
      ['a bare number for dewpoint', { dewpoint: 8.5 }],
      ['a string for temperature', { temperature: '62' }],
    ])(
      'rejects a malformed forecast period field (%s) past the first period as SerializationError',
      async (_label, override) => {
        mockFetch.mockResolvedValueOnce(jsonResponse(pointsResponse)).mockResolvedValueOnce(
          jsonResponse({
            properties: {
              ...forecastResponse.properties,
              periods: [
                forecastResponse.properties.periods[0],
                { ...forecastResponse.properties.periods[1], ...override },
              ],
            },
          }),
        );

        const ctx = createMockContext({ tenantId: 'test' });
        await expect(
          service.getNwsService().getForecast(47.6062, -122.3321, false, ctx),
        ).rejects.toMatchObject({ code: JsonRpcErrorCode.SerializationError });
      },
    );

    it('accepts daily forecast periods omitting dewpoint and relativeHumidity', async () => {
      const {
        dewpoint: _d,
        relativeHumidity: _rh,
        ...dailyPeriod
      } = forecastResponse.properties.periods[0]!;
      mockFetch.mockResolvedValueOnce(jsonResponse(pointsResponse)).mockResolvedValueOnce(
        jsonResponse({
          properties: {
            ...forecastResponse.properties,
            periods: [dailyPeriod],
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      expect(result.forecast.periods[0]!.dewpoint).toEqual({
        value: null,
        unitCode: 'wmoUnit:degC',
      });
      expect(result.forecast.periods[0]!.relativeHumidity).toEqual({
        value: null,
        unitCode: 'wmoUnit:percent',
      });
    });

    it.each(['not-a-date', '', '2026-02-30T00:00:00Z'])(
      'rejects an unparseable alert.sent (%s) as SerializationError across alert endpoints',
      async (badSent) => {
        const badFeature = {
          properties: {
            ...alertsResponse.features[0]!.properties,
            sent: badSent,
          },
        };
        mockFetch
          .mockResolvedValueOnce(
            jsonResponse({
              features: [alertsResponse.features[0], badFeature],
            }),
          )
          .mockResolvedValueOnce(jsonResponse(badFeature));

        const ctx = createMockContext({ tenantId: 'test' });
        await expect(service.getNwsService().searchAlerts({}, ctx)).rejects.toMatchObject({
          code: JsonRpcErrorCode.SerializationError,
        });
        await expect(service.getNwsService().getAlert(CURRENT_ALERT_ID, ctx)).rejects.toMatchObject(
          {
            code: JsonRpcErrorCode.SerializationError,
          },
        );
      },
    );

    it('fails windowed nws_search_alerts with SerializationError (-32070), not ValidationError, when boundary alert.sent is unparseable', async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          features: [
            {
              properties: {
                ...alertsResponse.features[0]!.properties,
                id: 'urn:oid:bad-boundary',
                sent: 'not-a-date',
              },
            },
            {
              properties: {
                ...alertsResponse.features[0]!.properties,
                id: 'urn:oid:extra-row',
                sent: '2026-04-03T05:00:00-07:00',
              },
            },
          ],
        }),
      );
      const { searchAlertsTool } = await import(
        '@/mcp-server/tools/definitions/search-alerts.tool.js'
      );

      const result = await runToolContract(searchAlertsTool, {
        start: '2026-04-03T00:00:00Z',
        end: '2026-04-04T00:00:00Z',
        limit: 1,
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.SerializationError },
      });
    });

    it.each([
      ['hourly', true],
      ['7-day', false],
    ])(
      'fails %s nws_get_forecast with SerializationError (-32070) when /points timeZone is invalid',
      async (_mode, hourly) => {
        mockFetch
          .mockResolvedValueOnce(
            jsonResponse({
              properties: {
                ...pointsResponse.properties,
                timeZone: 'Bogus/Zone',
              },
            }),
          )
          .mockResolvedValueOnce(jsonResponse(forecastResponse));
        const { getForecastTool } = await import(
          '@/mcp-server/tools/definitions/get-forecast.tool.js'
        );

        const result = await runToolContract(getForecastTool, {
          latitude: 47.6062,
          longitude: -122.3321,
          hourly,
        });

        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.SerializationError },
        });
      },
    );

    it('rejects a gridded /points response missing gridId or with non-numeric gridX as SerializationError', async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse({
          properties: {
            ...pointsResponse.properties,
            gridX: '125',
          },
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      await expect(
        service.getNwsService().getForecast(47.6062, -122.3321, false, ctx),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.SerializationError });
    });

    it('coerces an invalid /stations/{id} timeZone to null without crashing format() in observation tools', async () => {
      const bogusStation = {
        properties: {
          ...stationInfoResponse.properties,
          timeZone: 'Bogus/Zone',
        },
      };
      mockFetch
        .mockResolvedValueOnce(jsonResponse(bogusStation))
        .mockResolvedValueOnce(jsonResponse(observationResponse))
        .mockResolvedValueOnce(jsonResponse(bogusStation))
        .mockResolvedValueOnce(
          jsonResponse({ features: [observationFeature('2026-09-30T10:20:00+00:00')] }),
        );
      const { getObservationsTool } = await import(
        '@/mcp-server/tools/definitions/get-observations.tool.js'
      );
      const { getObservationHistoryTool } = await import(
        '@/mcp-server/tools/definitions/get-observation-history.tool.js'
      );

      const latest = await runToolContract(getObservationsTool, { station_id: 'KSEA' });
      expect(latest.isError).toBeFalsy();
      expect(latest.structuredContent).toMatchObject({ stationId: 'KSEA', timeZone: null });

      const history = await runToolContract(getObservationHistoryTool, {
        station_id: 'KSEA',
        limit: 5,
      });
      expect(history.isError).toBeFalsy();
      expect(history.structuredContent).toMatchObject({ stationId: 'KSEA', timeZone: null });
    });

    it('coerces an invalid station-list timeZone to null on coordinates nws_get_observations', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(
          jsonResponse({
            features: stationsResponse.features.map((f) => ({
              ...f,
              properties: { ...f.properties, timeZone: 'Bogus/Zone' },
            })),
          }),
        )
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));
      const { getObservationsTool } = await import(
        '@/mcp-server/tools/definitions/get-observations.tool.js'
      );

      const result = await runToolContract(getObservationsTool, {
        latitude: 47.6062,
        longitude: -122.3321,
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ timeZone: null });
    });

    it('leaves distance and bearing null (never [0, 0]) and sorts unknown-geometry stations last', async () => {
      const [first, second] = stationsResponse.features;
      mockFetch.mockResolvedValueOnce(jsonResponse(pointsResponse)).mockResolvedValueOnce(
        jsonResponse({
          features: [
            { ...first, geometry: null },
            {
              ...second,
              properties: { ...second!.properties, county: undefined },
            },
            {
              properties: {
                stationIdentifier: 'KNOG',
                name: 'No Geometry Field',
                elevation: { unitCode: 'wmoUnit:m', value: 12 },
                timeZone: 'America/Los_Angeles',
                forecast: 'https://api.weather.gov/zones/forecast/WAZ558',
              },
            },
            {
              ...first,
              properties: { ...first!.properties, stationIdentifier: 'KBAD' },
              geometry: { type: 'Point', coordinates: ['a', 'b'] },
            },
          ],
        }),
      );

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service.getNwsService().findStations(47.6062, -122.3321, ctx);

      expect(result.stations.map((s) => s.stationId)).toEqual([
        second!.properties.stationIdentifier,
        first!.properties.stationIdentifier,
        'KNOG',
        'KBAD',
      ]);
      expect(result.stations[0]!.distance).toBeGreaterThan(0);
      expect(result.stations[0]!.distance).toBeLessThan(50);
      expect(result.stations[0]!.bearing).toEqual(expect.any(String));
      expect(result.stations[0]!.county).toBe('');
      for (const unknown of result.stations.slice(1)) {
        expect(unknown.distance).toBeNull();
        expect(unknown.bearing).toBeNull();
      }
    });

    it('prefers a station with finite coordinates over a leading null-geometry station in getObservation', async () => {
      const [first, second] = stationsResponse.features;
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(
          jsonResponse({
            features: [{ ...first, geometry: null }, second],
          }),
        )
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));

      const ctx = createMockContext({ tenantId: 'test' });
      const result = await service
        .getNwsService()
        .getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx);

      expect(result.observation.stationId).toBe(second!.properties.stationIdentifier);
      expect(result.stationDistanceKm).toBeGreaterThan(0);
      expect(result.stationDistanceKm).toBeLessThan(50);
    });

    it('omits stationDistanceKm (never fabricating [0, 0]) when every listed station has geometry: null', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(
          jsonResponse({
            features: stationsResponse.features.map((feature) => ({
              ...feature,
              geometry: null,
            })),
          }),
        )
        .mockResolvedValueOnce(jsonResponse(freshObservationResponse()));
      const { getObservationsTool } = await import(
        '@/mcp-server/tools/definitions/get-observations.tool.js'
      );

      const result = await runToolContract(getObservationsTool, {
        latitude: 47.6062,
        longitude: -122.3321,
      });
      const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).not.toHaveProperty('stationDistanceKm');
      expect(text).not.toContain('Station Distance');
    });

    it.each([
      ['non-numeric total', { ...alertCountsResponse, total: '224' }],
      ['non-numeric area count', { ...alertCountsResponse, areas: { WA: 'two' } }],
      ['non-empty regions array', { ...alertCountsResponse, regions: ['GM'] }],
    ])(
      'rejects malformed /alerts/active/count (%s) as SerializationError',
      async (_label, body) => {
        mockFetch.mockResolvedValueOnce(jsonResponse(body));

        const ctx = createMockContext({ tenantId: 'test' });
        await expect(service.getNwsService().getAlertCounts(ctx)).rejects.toMatchObject({
          code: JsonRpcErrorCode.SerializationError,
        });
      },
    );
  });

  describe('points cache eviction and instance scoping (issue #91)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('isolates /points cache per NwsService instance when initNwsService() is called again', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse))
        .mockResolvedValueOnce(jsonResponse(pointsResponse))
        .mockResolvedValueOnce(jsonResponse(forecastResponse));

      const ctx = createMockContext({ tenantId: 'test' });
      await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);
      // Re-initializing without vi.resetModules() must start with an empty cache.
      service.initNwsService();
      await service.getNwsService().getForecast(47.6062, -122.3321, false, ctx);

      const pointsCalls = mockFetch.mock.calls.filter(([u]) => String(u).includes('/points/'));
      expect(pointsCalls).toHaveLength(2);
    });

    it('evicts expired /points entries and caps retained entries at 1,000', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));

      let pointsRequests = 0;
      mockFetch.mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/points/')) {
          pointsRequests += 1;
          return jsonResponse(gridlessMarinePointsResponse);
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const ctx = createMockContext({ tenantId: 'test' });
      const nws = service.getNwsService();

      // Populate 1,001 distinct 4-decimal coordinates within the TTL window.
      // Entry 0 must be evicted when entry 1,000 is inserted, while entry 1 stays cached.
      for (let i = 0; i <= 1_000; i += 1) {
        const lat = Number((25 + i * 0.001).toFixed(4));
        await nws.findStations(lat, -80.1, ctx);
      }
      expect(pointsRequests).toBe(1_001);

      // Entry 1 (25.001) is still within the 1,000-entry cap → cache hit.
      await nws.findStations(25.001, -80.1, ctx);
      expect(pointsRequests).toBe(1_001);

      // Entry 0 (25.0) was evicted as oldest → re-fetched.
      await nws.findStations(25, -80.1, ctx);
      expect(pointsRequests).toBe(1_002);

      // Past the 1-hour TTL, re-fetching a previously cached coordinate hits /points again.
      vi.advanceTimersByTime(3_600_000);
      await nws.findStations(25, -80.1, ctx);
      expect(pointsRequests).toBe(1_003);
    });

    it('deletes expired /points entry on read even when the refresh fails', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));

      const ctx = createMockContext({ tenantId: 'test' });
      const nws = service.getNwsService();

      mockFetch.mockResolvedValueOnce(jsonResponse(gridlessMarinePointsResponse));
      await nws.findStations(25.5, -80.5, ctx);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Advance past 1-hour TTL, then fail the refresh with 404.
      vi.advanceTimersByTime(3_600_000);
      mockFetch.mockResolvedValueOnce(jsonResponse(notFoundProblem, 404));
      await expect(nws.findStations(25.5, -80.5, ctx)).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
      });

      // Rolling the clock back inside the old TTL proves the expired entry was deleted, not left stale.
      vi.setSystemTime(new Date('2026-12-01T00:30:00Z'));
      mockFetch.mockResolvedValueOnce(jsonResponse(gridlessMarinePointsResponse));
      await nws.findStations(25.5, -80.5, ctx);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });

  describe('shared 55-second call deadline on chained requests (issue #92)', () => {
    /** Headers never arrive; rejects only when the request signal aborts. */
    function hangHeaders(init: RequestInit | undefined): Promise<Response> {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    }

    /** 200 whose body stream stalls with highWaterMark: 0 until the request signal aborts. */
    function hangBody(init: RequestInit | undefined): Response {
      return new Response(
        new ReadableStream(
          {
            start(controller) {
              init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
                once: true,
              });
            },
          },
          { highWaterMark: 0 },
        ),
        { status: 200, headers: { 'Content-Type': 'application/geo+json' } },
      );
    }

    /** Delay for `ms` while respecting abort, then return a JSON response. */
    function delayedJson(
      body: unknown,
      ms: number,
      init: RequestInit | undefined,
      status = 200,
    ): Promise<Response> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse(body, status)), ms);
        init?.signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(init.signal?.reason);
          },
          { once: true },
        );
      });
    }

    /**
     * Spend 35 s on a hop: two 10 s hung attempts (+ 2 s and 4 s backoffs = 26 s),
     * then answer after 9 s on attempt 3.
     */
    function slowThirdAttempt(body: unknown) {
      let attempt = 0;
      return (init: RequestInit | undefined): Promise<Response> => {
        attempt += 1;
        if (attempt <= 2) return hangHeaders(init);
        return delayedJson(body, 9_000, init);
      };
    }

    /**
     * Advance fake timers to the 55-second boundary (1 ms before, then the final 1 ms) and
     * assert the promise settles right at 55 s as a Timeout carrying `expectedUrl`.
     */
    async function expectDeadlineTimeout(
      promise: Promise<unknown>,
      expectedUrl: string,
    ): Promise<{ error: Error }> {
      let settled = false;
      const pending = promise.then(
        (value) => {
          settled = true;
          return { value };
        },
        (error: unknown) => {
          settled = true;
          return { error };
        },
      );

      await vi.advanceTimersByTimeAsync(54_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const outcome = await pending;
      expect(settled).toBe(true);
      expect(outcome).toMatchObject({
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: { timeoutMs: 55_000, url: expectedUrl },
        },
      });
      return outcome as { error: Error };
    }

    beforeEach(() => {
      vi.useFakeTimers();
      fakeTimeoutSignals();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(['headers', 'body'] as const)(
      'bounds getForecast without grid layers to 55 s when /forecast stalls on %s',
      async (stallKind) => {
        const pointsHop = slowThirdAttempt(pointsResponse);
        let forecastAttempt = 0;
        mockFetch.mockImplementation(async (input, init) => {
          const url = String(input);
          if (url.includes('/points/')) return pointsHop(init);
          if (url === pointsResponse.properties.forecast) {
            forecastAttempt += 1;
            if (forecastAttempt === 1) return hangHeaders(init);
            return stallKind === 'headers' ? hangHeaders(init) : hangBody(init);
          }
          throw new Error(`Unexpected URL: ${url}`);
        });

        const outcome = await expectDeadlineTimeout(
          service
            .getNwsService()
            .getForecast(47.6062, -122.3321, false, createMockContext({ tenantId: 'test' })),
          pointsResponse.properties.forecast,
        );
        expect(outcome.error.message).toContain(pointsResponse.properties.forecast);
      },
    );

    it('reclassifies mid-backoff deadline expiry as Timeout with the active hop URL', async () => {
      const pointsHop = slowThirdAttempt(pointsResponse); // 35 s
      let forecastAttempt = 0;
      mockFetch.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/points/')) return pointsHop(init);
        if (url === pointsResponse.properties.forecast) {
          forecastAttempt += 1;
          // Attempt 1 hangs 10 s (45 s), 2 s backoff (47 s), attempt 2 answers 500 at 6 s (53 s),
          // then 4 s backoff spans 53..57 s so the 55 s deadline fires mid-backoff.
          if (forecastAttempt === 1) return hangHeaders(init);
          return delayedJson(unexpectedProblem, 6_000, init, 500);
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      await expectDeadlineTimeout(
        service
          .getNwsService()
          .getForecast(47.6062, -122.3321, false, createMockContext({ tenantId: 'test' })),
        pointsResponse.properties.forecast,
      );
      expect(forecastAttempt).toBe(2);
    });

    it.each(['uncached', 'cached'] as const)(
      'bounds coordinate getObservation (%s /points) to 55 s with the observation hop URL',
      async (cacheState) => {
        const ctx = createMockContext({ tenantId: 'test' });
        const nws = service.getNwsService();
        if (cacheState === 'cached') {
          mockFetch
            .mockResolvedValueOnce(jsonResponse(pointsResponse))
            .mockResolvedValueOnce(jsonResponse(forecastResponse));
          await nws.getForecast(47.6062, -122.3321, false, ctx);
          mockFetch.mockReset();
        }

        const pointsHop = slowThirdAttempt(pointsResponse); // 35 s when uncached
        const stationsHop =
          cacheState === 'cached'
            ? slowThirdAttempt(stationsResponse) // 35 s
            : (() => {
                let attempt = 0;
                return (init: RequestInit | undefined) => {
                  attempt += 1;
                  // 10 s timeout + 2 s backoff + 3 s on attempt 2 = 15 s (total 50 s)
                  return attempt === 1
                    ? hangHeaders(init)
                    : delayedJson(stationsResponse, 3_000, init);
                };
              })();

        const latestUrl = 'https://api.weather.gov/stations/KBFI/observations/latest';
        mockFetch.mockImplementation(async (input, init) => {
          const url = String(input);
          if (url.includes('/points/')) return pointsHop(init);
          if (url === pointsResponse.properties.observationStations) return stationsHop(init);
          if (url === latestUrl) return hangHeaders(init);
          throw new Error(`Unexpected URL: ${url}`);
        });

        await expectDeadlineTimeout(
          nws.getObservation({ latitude: 47.6062, longitude: -122.3321 }, ctx),
          latestUrl,
        );
      },
    );

    it('keeps genuine caller abort as RequestCancelled on chained coordinate getObservation', async () => {
      const caller = new AbortController();
      const pointsHop = slowThirdAttempt(pointsResponse);
      mockFetch.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/points/')) return pointsHop(init);
        if (url === pointsResponse.properties.observationStations) return hangHeaders(init);
        throw new Error(`Unexpected URL: ${url}`);
      });

      const pending = service
        .getNwsService()
        .getObservation(
          { latitude: 47.6062, longitude: -122.3321 },
          createMockContext({ tenantId: 'test', signal: caller.signal }),
        );
      const assertion = expect(pending).rejects.toMatchObject({
        code: JsonRpcErrorCode.RequestCancelled,
      });

      await vi.advanceTimersByTimeAsync(40_000);
      caller.abort();
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
    });

    it('bounds findStations (/points -> /stations) to 55 s with the stations hop URL', async () => {
      const pointsHop = slowThirdAttempt(pointsResponse);
      mockFetch.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/points/')) return pointsHop(init);
        if (url === pointsResponse.properties.observationStations) return hangHeaders(init);
        throw new Error(`Unexpected URL: ${url}`);
      });

      await expectDeadlineTimeout(
        service
          .getNwsService()
          .findStations(47.6062, -122.3321, createMockContext({ tenantId: 'test' })),
        pointsResponse.properties.observationStations,
      );
    });

    it('bounds getOfficeDiscussion (list -> /products/{id}) to 55 s with the product hop URL', async () => {
      const listUrl = 'https://api.weather.gov/products/types/AFD/locations/SEW';
      const productUrl = 'https://api.weather.gov/products/afd-latest-1';
      const listHop = slowThirdAttempt({
        '@graph': [{ id: 'afd-latest-1', issuanceTime: '2026-12-29T11:00:00+00:00' }],
      });
      mockFetch.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === listUrl) return listHop(init);
        if (url === productUrl) return hangHeaders(init);
        throw new Error(`Unexpected URL: ${url}`);
      });

      await expectDeadlineTimeout(
        service
          .getNwsService()
          .getOfficeDiscussion('SEW', 'AFD', createMockContext({ tenantId: 'test' })),
        productUrl,
      );
    });

    it('shares the call deadline across getOfficeDiscussion empty-list /offices/{office} probe', async () => {
      fakeTimeoutSignals((ms) => (ms === 55_000 ? 4_000 : ms));
      const listUrl = 'https://api.weather.gov/products/types/HWO/locations/SEW';
      const officeUrl = 'https://api.weather.gov/offices/SEW';
      mockFetch.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url === listUrl) return jsonResponse({ '@graph': [] });
        if (url === officeUrl) return hangHeaders(init);
        throw new Error(`Unexpected URL: ${url}`);
      });

      const pending = service
        .getNwsService()
        .getOfficeDiscussion('SEW', 'HWO', createMockContext({ tenantId: 'test' }))
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );

      await vi.advanceTimersByTimeAsync(4_000);
      const outcome = await pending;
      expect(outcome).toMatchObject({
        error: {
          code: JsonRpcErrorCode.Timeout,
          data: { timeoutMs: 55_000, url: officeUrl },
        },
      });
    });
  });

  describe('init/accessor', () => {
    it('throws if service not initialized', async () => {
      vi.resetModules();
      const fresh = await import('@/services/nws/nws-service.js');
      expect(() => fresh.getNwsService()).toThrow('not initialized');
    });
  });
});
