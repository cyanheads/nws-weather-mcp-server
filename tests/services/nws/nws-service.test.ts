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
  forecastResponse,
  gridlessMarinePointsResponse,
  invalidAlertProblem,
  KEEPALIVE_ALERT_ID,
  keepaliveAlertFeature,
  landOnlyAlertCountsResponse,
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
                onset: '2026-06-21T11:00:00-07:00',
                ends: null,
                expires: '2026-06-27T12:00:00-07:00',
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
      const result = await service.getNwsService().searchAlerts({ event: ['air quality'] }, ctx);

      expect(result.alerts).toHaveLength(1);
      expect(result.alerts[0]!.id).toBe('urn:oid:duplicated-air-quality');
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
        .mockResolvedValueOnce(jsonResponse(observationResponse));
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
        .mockResolvedValueOnce(jsonResponse(observationResponse));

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
        .mockResolvedValueOnce(jsonResponse(observationResponse));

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
        .mockResolvedValueOnce(jsonResponse(observationResponse));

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
        .mockResolvedValueOnce(jsonResponse(stationsResponse))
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
        .mockResolvedValueOnce(jsonResponse(observationResponse));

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
      expect(distances).toEqual([...distances].sort((a, b) => a - b));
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
      ['ZFP', 'PR'],
      ['SPS', 'pq1'],
    ])('admits the 2–3 character %s location %j and requests it', async (productType, office) => {
      const definition = tools.getOfficeDiscussionTool;
      expect(advertised(definition, 'office').test(office)).toBe(true);

      const urls = await requested(definition, { office, product_type: productType });

      expect(urls[0]?.pathname).toBe(
        `/products/types/${productType}/locations/${office.toUpperCase()}`,
      );
    });

    it.each([
      ['searchAlertsTool', 'area'],
      ['searchAlertsTool', 'point'],
      ['searchAlertsTool', 'zone'],
      ['searchAlertsTool', 'start'],
      ['searchAlertsTool', 'end'],
      ['getObservationHistoryTool', 'start'],
      ['getObservationHistoryTool', 'end'],
    ] as const)('%s admits a blank %s, which the request leaves off', async (name, field) => {
      const definition = tools[name] as Definition;
      for (const blank of ['', '   ']) {
        expect(advertised(definition, field).test(blank)).toBe(true);
        const args = {
          ...(name === 'getObservationHistoryTool' ? { station_id: 'KSEA' } : {}),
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

  describe('init/accessor', () => {
    it('throws if service not initialized', async () => {
      vi.resetModules();
      const fresh = await import('@/services/nws/nws-service.js');
      expect(() => fresh.getNwsService()).toThrow('not initialized');
    });
  });
});
