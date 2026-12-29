/**
 * @fileoverview Tests for a fire zone the requested office's FWF lacks: the office NWS's
 * own zone list puts it under is named with the call that returns it, and every way the
 * lookup can come up short leaves the plain unknown_section error. Each case runs the
 * real tool and service over a strict fetch fake, so an unexpected request fails it.
 * Zone and office pairs are the live API's of 2026-12-27.
 * @module tests/tools/fwf-neighbor-office
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getOfficeDiscussionTool } from '@/mcp-server/tools/definitions/get-office-discussion.tool.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import { FIRE_ZONE_CODE_PATTERN } from '@/services/nws/office-products.js';
import { fakeTimeoutSignals } from '../helpers/fake-timeout-signals.js';

const API = 'https://api.weather.gov';
const LIST = '/products/types/FWF/locations/TWC';
const PRODUCT = '/products/fwf-1';
const FILING = '/products/types/FWF/locations';
const zonesPath = (...codes: string[]) =>
  `/zones/fire?id=${codes.join(',')}&include_geometry=false`;
const zoneList = (zones: Record<string, unknown>) => ({
  type: 'FeatureCollection',
  features: Object.entries(zones).map(([id, gridIdentifier]) => ({
    properties: { id, type: 'fire', gridIdentifier },
  })),
});
const filing = (...codes: string[]) => ({
  locations: Object.fromEntries(codes.map((code) => [code, `${code} office`])),
});

/** Tucson's FWF, whose zones are AZZ150 to AZZ154: it carries none of the zones asked for here. */
const twcFwf = JSON.parse(
  readFileSync(new URL('../fixtures/products/twc-fwf.json', import.meta.url), 'utf8'),
) as { issuanceTime: string; productText: string };

const GENERIC =
  "A few fire weather zones have their forecast in a neighboring office's FWF instead.";
const CONTRACT_HINT =
  'Re-call with names from the available sections this error lists, or omit sections to get the whole product (or its outline when it is too large).';

describe('nws_get_office_discussion — a fire zone in a neighboring office', () => {
  const http = createFetchMock();
  const route = (path: string, body: unknown, status = 200) =>
    http.route({ match: `${API}${path}`, respond: () => Response.json(body, { status }) });
  const hang = (path: string) =>
    http.route({
      match: `${API}${path}`,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason));
        }),
    });
  const requested = () => http.calls.map((call) => call.request.url.replace(API, ''));

  beforeEach(() => {
    http.install();
    initNwsService();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(twcFwf.issuanceTime) });
    route(LIST, {
      '@graph': [{ id: 'fwf-1', issuanceTime: twcFwf.issuanceTime, issuingOffice: 'KTWC' }],
    });
    route(PRODUCT, twcFwf);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    http.restore();
    http.reset();
  });

  const run = (sections: string[], options?: Parameters<typeof runToolContract>[2]) =>
    runToolContract(
      getOfficeDiscussionTool,
      { office: 'TWC', product_type: 'FWF', sections } as never,
      options,
    );
  const fail = async (sections: string[]) => {
    const result = await run(sections);
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: {
        code: number;
        data: { reason: string; recovery: { hint: string }; unmatched: string[] };
        message: string;
      };
    };
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unknown_section' },
    });
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    /** What follows the available sections, which every case here shares. */
    const said = error.message.slice(error.message.lastIndexOf(')') + 3);
    return { error, hint: error.data.recovery.hint, said, text };
  };

  it('names the office and the call on both surfaces', async () => {
    route(zonesPath('ALZ014'), zoneList({ ALZ014: 'HUN' }));
    route(FILING, filing('BMX', 'HUN', 'TWC'));

    const { error, hint, said, text } = await fail(['alz014']);
    expect(error.message).toContain('No section of the TWC FWF matches "alz014". Available');
    expect(said).toBe('NWS lists ALZ014 under office "HUN".');
    expect(hint).toBe(
      'Call nws_get_office_discussion with office "HUN", product_type "FWF", and sections ["ALZ014"].',
    );
    expect(text).toContain('NWS lists ALZ014 under office "HUN".');
    expect(text).toContain(
      'Recovery: Call nws_get_office_discussion with office "HUN", product_type "FWF", and sections `["ALZ014"]`.',
    );
    expect(requested()).toEqual([LIST, PRODUCT, zonesPath('ALZ014'), FILING]);
  });

  it('names each office once, with all its zones, for codes in several', async () => {
    const codes = ['TNZ076', 'MOZ098', 'TNZ092', 'MOZ106', 'ALZ014'] as const;
    route(
      zonesPath(...codes),
      // NWS answers in its own order.
      zoneList({ ALZ014: 'HUN', MOZ098: 'PAH', MOZ106: 'PAH', TNZ076: 'OHX', TNZ092: 'OHX' }),
    );
    route(FILING, filing('HUN', 'OHX', 'PAH'));

    const { hint } = await fail([...codes, 'tnz076']);
    expect(hint).toBe(
      'Call nws_get_office_discussion with office "HUN", product_type "FWF", and sections ["ALZ014"]. Call nws_get_office_discussion with office "PAH", product_type "FWF", and sections ["MOZ098","MOZ106"]. Call nws_get_office_discussion with office "OHX", product_type "FWF", and sections ["TNZ076","TNZ092"].',
    );
  });

  it('offers no FWF call for an office with none on file', async () => {
    route(zonesPath('MIZ086', 'MIZ087'), zoneList({ MIZ086: 'MQT', MIZ087: 'MQT' }));
    route(FILING, filing('HUN'));

    const { hint, said } = await fail(['MIZ086', 'MIZ087']);
    expect(said).toBe('NWS lists MIZ086, MIZ087 under office "MQT", which has no FWF on file.');
    expect(hint).toBe(
      'For fire weather alerts in MIZ086, MIZ087, call nws_search_alerts with zones ["MIZ086","MIZ087"].',
    );
  });

  it.each([
    ['refused', { status: 404 }, 404],
    ['unusable', { locations: 7 }, 200],
  ])('says so when the list of offices with an FWF is %s', async (_label, body, status) => {
    route(zonesPath('ALZ014'), zoneList({ ALZ014: 'HUN' }));
    route(FILING, body, status);

    const { hint, said } = await fail(['ALZ014']);
    expect(said).toBe(
      'NWS lists ALZ014 under office "HUN"; whether it has an FWF on file could not be checked.',
    );
    expect(hint).toContain('with office "HUN", product_type "FWF", and sections ["ALZ014"]');
  });

  it('covers a neighbor, an office with no FWF, and names no office has, in one call', async () => {
    route(zonesPath('ALZ014', 'MIZ086', 'AZZ999'), zoneList({ ALZ014: 'HUN', MIZ086: 'MQT' }));
    route(FILING, filing('HUN'));

    // AZZ150 is in this product, so nothing is said of it.
    const { error, hint, said } = await fail(['AZZ150', 'ALZ014', 'MIZ086', 'AZZ999', 'NOPE']);
    expect(error.data.unmatched).toEqual(['ALZ014', 'MIZ086', 'AZZ999', 'NOPE']);
    expect(said).toBe(
      `NWS lists ALZ014 under office "HUN". NWS lists MIZ086 under office "MQT", which has no FWF on file. ${GENERIC}`,
    );
    expect(hint).toBe(
      'Call nws_get_office_discussion with office "HUN", product_type "FWF", and sections ["ALZ014"]. For fire weather alerts in MIZ086, call nws_search_alerts with zones ["MIZ086"]. For "AZZ999", "NOPE", re-call with names from the available sections this error lists.',
    );
  });

  describe('leaves the error as it was', () => {
    it.each([
      ['NWS has no such zone', zoneList({}), 200],
      ['the record names the office asked', zoneList({ ALZ014: 'TWC' }), 200],
      ['the record names no office', zoneList({ ALZ014: undefined }), 200],
      ['the record names something no product is filed under', zoneList({ ALZ014: '../x' }), 200],
      ['the lookup is refused', { status: 400 }, 400],
      ['the lookup is unusable', { features: 'none' }, 200],
    ])('when %s', async (_label, body, status) => {
      route(zonesPath('ALZ014'), body, status);
      const { hint, said } = await fail(['ALZ014']);
      expect(said).toBe(GENERIC);
      expect(hint).toBe(CONTRACT_HINT);
      // No neighbor, so who has an FWF is not asked.
      expect(requested()).toEqual([LIST, PRODUCT, zonesPath('ALZ014')]);
    });

    it('when the lookup hangs past its window', async () => {
      vi.useRealTimers();
      vi.useFakeTimers({ now: new Date(twcFwf.issuanceTime) });
      fakeTimeoutSignals();
      hang(zonesPath('ALZ014'));

      const pending = fail(['ALZ014']);
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await pending).said).toBe(GENERIC);
    });

    it.each([['NOPE'], ['AZC019'], ['ALZ14'], ['ALZ0144'], ['GMZ040'], ['XXZ001'], ['ALZ014-015']])(
      'with no zone request for %s, which is no fire zone code',
      async (name) => {
        const { hint, said } = await fail([name]);
        expect(said).toBe(GENERIC);
        expect(hint).toBe(CONTRACT_HINT);
        expect(requested()).toEqual([LIST, PRODUCT]);
      },
    );
  });

  it('asks nothing more when every section is found', async () => {
    expect((await run(['AZZ150'])).isError).toBeFalsy();
    expect(requested()).toEqual([LIST, PRODUCT]);
  });

  it("asks nothing of another type's unmatched zone", async () => {
    route('/products/types/ZFP/locations/TWC', {
      '@graph': [{ id: 'fwf-1', issuanceTime: twcFwf.issuanceTime, issuingOffice: 'KTWC' }],
    });
    const result = await runToolContract(getOfficeDiscussionTool, {
      office: 'TWC',
      product_type: 'ZFP',
      sections: ['ALZ014'],
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).not.toContain('neighboring');
    expect(requested()).toEqual(['/products/types/ZFP/locations/TWC', PRODUCT]);
  });

  it("propagates the caller's cancellation during the lookup", async () => {
    const caller = new AbortController();
    http.route({
      match: `${API}${zonesPath('ALZ014')}`,
      respond: (request) =>
        new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason));
          caller.abort();
        }),
    });
    const result = await run(['ALZ014'], { context: { signal: caller.signal } });
    expect(result.isError).toBe(true);
    expect((result.structuredContent as { error: { code: number } }).error.code).toBe(
      JsonRpcErrorCode.RequestCancelled,
    );
  });

  it('holds the product read and the lookup to one 55-second deadline', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date(twcFwf.issuanceTime) });
    // The deadline falls 2 s into the lookup, inside its own 8 s window.
    fakeTimeoutSignals((ms) => (ms === 55_000 ? 2_000 : ms));
    hang(zonesPath('ALZ014'));

    const started = Date.now();
    const pending = fail(['ALZ014']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending).said).toBe(GENERIC);
    expect(Date.now() - started).toBe(2_000);
  });

  it('knows every area NWS has fire zones in, and no marine or made-up one', () => {
    const areas =
      'AK AL AR AS AZ CA CO CT DC DE FL FM GA GU HI IA ID IL IN KS KY LA MA MD ME MH MI MN MO MP MS MT NC ND NE NH NJ NM NV NY OH OK OR PA PR PW RI SC SD TN TX UT VA VI VT WA WI WV WY';
    for (const area of areas.split(' ')) {
      expect(FIRE_ZONE_CODE_PATTERN.test(`${area}Z014`), area).toBe(true);
    }
    for (const area of ['AM', 'AN', 'GM', 'LC', 'LM', 'PH', 'PK', 'PM', 'PS', 'PZ', 'SL', 'XX']) {
      expect(FIRE_ZONE_CODE_PATTERN.test(`${area}Z014`), area).toBe(false);
    }
  });
});
