/**
 * @fileoverview Where an empty product list sends the caller, per office and product
 * type: the Anchorage and Pacific codes whose products are filed under another code or
 * that NWS has no office record for, the fire weather call that works when an office
 * files no FWF, and the national outlook beside an empty HWO. Each case runs the real
 * service over a strict fetch fake, so the requests it makes are checked too.
 * @module tests/services/nws/office-filing
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NwsService } from '@/services/nws/nws-service.js';
import { MARINE_FILING_LOCATIONS } from '@/services/nws/zone-products.js';

const API = 'https://api.weather.gov';
/** Codes the live API answers 404 for at `/offices/{code}` (2026-12-27). */
const NO_OFFICE_RECORD = new Set(['AER', 'ALU', 'PPG', 'PQE', 'PQ1', 'ZZZ']);

describe('getOfficeDiscussion on an empty product list', () => {
  const http = createFetchMock();

  beforeEach(() => {
    http.install();
    http.route(
      {
        match: /\/products\/types\/[A-Z]{3}\/locations\/[A-Z0-9]+$/,
        respond: () => Response.json({ '@graph': [] }),
      },
      {
        match: /\/offices\/[A-Z0-9]+$/,
        respond: (request: Request) => {
          const code = request.url.slice(request.url.lastIndexOf('/') + 1);
          return NO_OFFICE_RECORD.has(code)
            ? Response.json({ status: 404 }, { status: 404 })
            : Response.json({ id: code });
        },
      },
    );
  });
  afterEach(() => {
    http.restore();
    http.reset();
  });

  /** The no_products failure for an empty list, with the paths it requested. */
  const fail = async (office: string, productType: string) => {
    const error = (await new NwsService()
      .getOfficeDiscussion(office, productType, createMockContext({ tenantId: 'test' }))
      .catch((e: unknown) => e)) as McpError;
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'no_products', office, productType },
    });
    return {
      message: error.message,
      hint: (error.data as { recovery: { hint: string } }).recovery.hint,
      paths: http.calls.map((call) => call.request.url.replace(API, '')),
    };
  };

  it.each(['AER', 'ALU'])('keeps the marine hint for an empty CWF under %s', async (office) => {
    const { message, hint, paths } = await fail(office, 'CWF');
    expect(message).toBe(
      `No CWF is on file under location code "${office}". ${MARINE_FILING_LOCATIONS.CWF}`,
    );
    expect(hint).toBe(
      'Retry with one of the location codes this error names, or call nws_get_zone_forecast with the marine zone code: when NWS serves no zone forecast for the zone, its error names the product and location that carry it.',
    );
    expect(paths).toEqual([`/products/types/CWF/locations/${office}`]);
  });

  describe('Anchorage Special Weather Statements', () => {
    const AFD = 'For the forecast discussion, retry with office "AFC" and product_type "AFD".';

    it('sends the office code to both grid codes that file them', async () => {
      const { message, hint } = await fail('AFC', 'SPS');
      expect(message).toBe(
        'No SPS products are on file for office "AFC". SPS products are issued only when conditions warrant, and NWS keeps about 7 days of them. Try a different product type (AFD is near-always available).',
      );
      expect(hint).toBe(
        `Anchorage files its SPS under "AER" (Anchorage East) and "ALU" (Anchorage West), not "AFC": retry with each of those as office and product_type "SPS". ${AFD}`,
      );
    });

    it.each([
      ['ALU', 'AER', 'Anchorage East'],
      ['AER', 'ALU', 'Anchorage West'],
    ])('sends %s to %s and never back to itself', async (office, other, name) => {
      const { hint, paths } = await fail(office, 'SPS');
      expect(hint).toBe(
        `Anchorage also files SPS under "${other}" (${name}): retry with office "${other}" and product_type "SPS". ${AFD}`,
      );
      expect(hint).not.toContain(`"${office}"`);
      expect(paths).toEqual([`/products/types/SPS/locations/${office}`]);
    });

    it.each(['AER', 'ALU'])('names only the AFD for an empty HWO under %s', async (office) => {
      expect((await fail(office, 'HWO')).hint).toBe(AFD);
    });
  });

  describe('an office that files no FWF', () => {
    const HINT =
      'Retry with product_type "AFD" for this office\'s forecast discussion. For a fire zone from an alert, use the office in that alert\'s "office" field with product_type "FWF". For fire weather alerts, call nws_search_alerts with the fire zone code as zone.';

    it.each(['AFG', 'AJK', 'AFC', 'BUF'])('names the alert search for %s', async (office) => {
      const { message, hint, paths } = await fail(office, 'FWF');
      expect(message).toBe(
        `Office "${office}" has no FWF (Fire Weather Planning Forecast) on file — not every Weather Forecast Office issues one.`,
      );
      expect(hint).toBe(HINT);
      expect(paths).toEqual([`/products/types/FWF/locations/${office}`, `/offices/${office}`]);
    });

    it('treats American Samoa as an office though NWS has no office record for it', async () => {
      const { message, hint } = await fail('PPG', 'FWF');
      expect(message).toContain('Office "PPG" has no FWF');
      expect(hint).toBe(HINT);
    });
  });

  it.each(['SPS', 'HWO'])(
    'reads an empty %s at American Samoa as nothing issued, not a wrong code',
    async (type) => {
      const { message, hint, paths } = await fail('PPG', type);
      expect(message).toBe(
        `No ${type} products are on file for office "PPG". ${type} products are issued only when conditions warrant, and NWS keeps about 7 days of them. Try a different product type (AFD is near-always available).`,
      );
      expect(hint).toBe(
        `${type} products are issued only when conditions warrant. Retry with product_type "AFD" for the always-available forecast discussion.`,
      );
      expect(paths).toEqual([`/products/types/${type}/locations/PPG`]);
    },
  );

  it.each(['ZZZ', 'PQ1', 'PQE'])('still calls %s an unknown office', async (office) => {
    const { message, hint } = await fail(office, 'SPS');
    expect(message).toContain('Verify the 3-letter WFO code');
    expect(hint).toContain('Use nws_get_forecast with coordinates to find the office code');
  });

  describe('the national outlook beside an empty HWO', () => {
    const EPISODIC =
      'HWO products are issued only when conditions warrant. Retry with product_type "AFD" for the always-available forecast discussion.';

    it('names the SWO call as a separate product for an office in the contiguous US', async () => {
      const { hint } = await fail('OUN', 'HWO');
      expect(hint).toBe(
        `${EPISODIC} For severe thunderstorm risk across the contiguous US, a separate product from the Storm Prediction Center, use product_type "SWO" with office "DY1" (today), "DY2", "DY3", or "D48" (days 4 to 8).`,
      );
    });

    it.each(['AFC', 'AFG', 'AJK', 'GUM', 'HFO', 'SJU'])(
      'leaves it out for %s, which the outlook does not cover',
      async (office) => {
        expect((await fail(office, 'HWO')).hint).toBe(EPISODIC);
      },
    );

    it('leaves an empty SPS as it was', async () => {
      expect((await fail('OUN', 'SPS')).hint).toBe(
        'SPS products are issued only when conditions warrant. Retry with product_type "AFD" for the always-available forecast discussion.',
      );
    });
  });

  describe('Surf Zone Forecasts (SRF, issue #126)', () => {
    const SRF_HINT =
      'Retry with product_type "CWF" for coastal marine forecasts or "AFD" for this office\'s forecast discussion, or call nws_search_alerts for active rip current statements and coastal hazards.';

    it.each(['SEW', 'BOU', 'AFC'])(
      'cites coastal/seasonal issuance for valid WFO %s',
      async (office) => {
        const { message, hint, paths } = await fail(office, 'SRF');
        expect(message).toBe(
          `Office "${office}" has no SRF (Surf Zone Forecast) on file — only coastal Weather Forecast Offices issue one, and many do so only during beach season.`,
        );
        expect(hint).toBe(SRF_HINT);
        expect(paths).toEqual([`/products/types/SRF/locations/${office}`, `/offices/${office}`]);
      },
    );

    it('treats American Samoa as a valid office for SRF without probing /offices', async () => {
      const { message, hint, paths } = await fail('PPG', 'SRF');
      expect(message).toContain('Office "PPG" has no SRF');
      expect(hint).toBe(SRF_HINT);
      expect(paths).toEqual(['/products/types/SRF/locations/PPG']);
    });

    it('still probes /offices and calls ZZZ an unknown office on SRF', async () => {
      const { message, paths } = await fail('ZZZ', 'SRF');
      expect(message).toContain('Verify the 3-letter WFO code');
      expect(paths).toEqual(['/products/types/SRF/locations/ZZZ', '/offices/ZZZ']);
    });

    it.each(['AER', 'ALU'])('uses Anchorage grid wording for %s on SRF', async (office) => {
      const { message, paths } = await fail(office, 'SRF');
      expect(message).toContain("Anchorage's forecast grids");
      expect(paths).toEqual([`/products/types/SRF/locations/${office}`]);
    });
  });

  describe('station products (CLI and TAF, issue #126)', () => {
    it.each([
      ['CLI', 'ZZZ', '/products/types/CLI/locations/ZZZ'],
      ['CLI', 'KZZZ', '/products/types/CLI/locations/ZZZ'],
      ['TAF', 'ZZZ', '/products/types/TAF/locations/ZZZ'],
      ['TAF', 'KZZZ', '/products/types/TAF/locations/ZZZ'],
    ])(
      'never probes /offices or /locations for an empty %s list under %s',
      async (type, code, listPath) => {
        const { message, hint, paths } = await fail(code, type);
        expect(message).toContain(type);
        expect(message).not.toMatch(/WFO/);
        expect(hint).toContain('nws_find_stations');
        expect(paths).toEqual([listPath]);
      },
    );
  });
});
