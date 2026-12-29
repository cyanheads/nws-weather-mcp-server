/**
 * @fileoverview Tests for the national centers' products on nws_get_office_discussion:
 * the severe storm outlooks (SWO), the excessive rainfall and heavy snow discussions
 * (QPF), and the tropical outlooks and storm advisories (TWO, TCP, TCD). Each case runs
 * the real tool and service over a strict fetch fake, so an unrouted request, such as an
 * /offices probe, fails the call. The TCP and TCD fixtures are advisory 1 of Hurricane
 * Isaias from NHC's archive under the heading the API's text opens with; the rest are
 * captures of api.weather.gov.
 * @module tests/tools/office-outlooks
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getOfficeDiscussionTool } from '@/mcp-server/tools/definitions/get-office-discussion.tool.js';
import { initNwsService, type OfficeDiscussionResult } from '@/services/nws/nws-service.js';
import { fakeTimeoutSignals } from '../helpers/fake-timeout-signals.js';

const API = 'https://api.weather.gov';
const listPath = (type: string, code: string) => `/products/types/${type}/locations/${code}`;
const codesPath = (type: string) => `/products/types/${type}/locations`;

const loadProduct = (name: string): OfficeDiscussionResult =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/products/${name}.json`, import.meta.url), 'utf8'),
  ) as OfficeDiscussionResult;

/** `/products/types/{type}/locations` as NWS answers it: an empty map arrives as `[]`. */
const locations = (...codes: string[]) => ({
  '@context': [],
  locations: codes.length > 0 ? Object.fromEntries(codes.map((code) => [code, null])) : [],
});

type Recovery = { recovery: { hint: string } };

describe('nws_get_office_discussion — national outlooks', () => {
  const http = createFetchMock();
  const route = (path: string, body: unknown, status = 200) =>
    http.route({ match: `${API}${path}`, respond: () => Response.json(body, { status }) });
  const requested = () => http.calls.map((call) => call.request.url.replace(API, ''));

  beforeEach(() => {
    http.install();
    initNwsService();
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    http.restore();
    http.reset();
  });

  const call = async (args: Record<string, unknown>) => {
    const result = await runToolContract(getOfficeDiscussionTool, args as never);
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    return { result, structured: result.structuredContent as Record<string, unknown>, text };
  };
  /** Serve `product` as the sole product under its code and call for it at `now`. */
  const serve = async (
    product: OfficeDiscussionResult,
    office: string,
    now: string = product.issuanceTime,
    args: Record<string, unknown> = {},
  ) => {
    vi.setSystemTime(new Date(now));
    route(listPath(product.productCode, office), {
      '@graph': [
        {
          id: 'p1',
          issuanceTime: product.issuanceTime,
          issuingOffice: product.issuingOffice,
        },
      ],
    });
    route('/products/p1', product);
    return await call({ office, product_type: product.productCode, ...args });
  };
  /** Call for a code with no product, and read the failure. */
  const fail = async (productType: string, office: string) => {
    const { result, text } = await call({ office, product_type: productType });
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as {
      error: { code: number; data: Recovery & Record<string, unknown>; message: string };
    };
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'no_products', productType },
    });
    expect(text).toContain(error.message);
    // Nothing a WFO code lookup could answer is suggested for these types.
    expect(`${error.message} ${error.data.recovery.hint}`).not.toMatch(/nws_get_forecast|WFO/);
    return { message: error.message, hint: error.data.recovery.hint, text };
  };

  describe('serving', () => {
    it.each([
      ['dy1-swo', 'DY1', 'Severe Storm Outlook Narrative (AC)'],
      ['erd-qpf', 'ERD', 'Quantitative Precipitation Forecast'],
      ['at-two', 'AT', 'Tropical Weather Outlook and Summary'],
      ['at4-tcp', 'AT4', 'Public Tropical Cyclone Advisory'],
      ['at4-tcd', 'AT4', 'Tropical Cyclone Discussion'],
    ])('returns %s whole on both surfaces, with no notice', async (name, office, productName) => {
      const product = loadProduct(name);
      const { result, structured, text } = await serve(product, office);

      expect(result.isError).toBeFalsy();
      expect(structured).toEqual({ ...product, productName });
      expect(text).toContain(`\`\`\`text\n${product.productText}\n\`\`\``);
      expect(requested()).toEqual([listPath(product.productCode, office), '/products/p1']);
    });

    it('reads a storm code and type in lower case', async () => {
      const { structured } = await serve(loadProduct('at4-tcp'), 'AT4', undefined, {
        office: ' at4 ',
        product_type: 'tcp',
      });
      expect(structured.productCode).toBe('TCP');
    });

    it('says a product with no sections has none to select', async () => {
      const { result, text } = await serve(loadProduct('dy1-swo'), 'DY1', undefined, {
        sections: ['SUMMARY'],
      });
      expect(result.isError).toBe(true);
      expect(text).toContain(
        'No section of the DY1 SWO matches "SUMMARY". This product has no sections to select; omit sections to get it whole.',
      );
    });
  });

  describe('mesoscale discussions', () => {
    const NEWEST_ONLY =
      'Several mesoscale discussions can be in effect at once, and this is only the newest one issued; the Storm Prediction Center lists the others at https://www.spc.noaa.gov/products/md/.';

    it('says other discussions may be in effect beside the newest', async () => {
      const mcd = loadProduct('mcd-swo');
      const { structured, text } = await serve(mcd, 'MCD');
      expect(structured.productText).toBe(mcd.productText);
      expect(structured.notice).toBe(NEWEST_ONLY);
      expect(text).toContain('Several mesoscale discussions can be in effect at once');
    });

    it('names its expiry once past it, with no overdue notice at any age', async () => {
      const { structured } = await serve(loadProduct('mcd-swo'), 'MCD', '2026-12-29T00:00:00Z');
      expect(structured.notice).toBe(
        `This SWO expired at 2026-12-27T01:30Z and is no longer in effect; it is the newest SWO on file for MCD. ${NEWEST_ONLY}`,
      );
    });

    it('keeps the notice on a selection by the state codes of its zone line', async () => {
      const { structured } = await serve(loadProduct('mcd-swo'), 'MCD', undefined, {
        sections: ['TXZ000'],
      });
      expect(structured.productText).toContain('ARZ000-TXZ000-270130-');
      expect(structured.notice).toBe(
        `${NEWEST_ONLY} Returned 1 of 1 sections with the product header: ARZ000, TXZ000. Omit sections for the whole product.`,
      );
    });

    it('owes no such notice for another SWO', async () => {
      expect((await serve(loadProduct('dy1-swo'), 'DY1')).structured).not.toHaveProperty('notice');
    });
  });

  describe('a newest product its center should have replaced', () => {
    const OVERDUE_STORM = (type: string) =>
      `This ${type} was issued more than 12 hours ago, and advisories come at least every 6 hours while a storm is active, so this storm may no longer be active. Later storms reuse the code AT4.`;

    it.each([
      ['at4-tcp', 'AT4', 12, OVERDUE_STORM('TCP')],
      ['at4-tcd', 'AT4', 12, OVERDUE_STORM('TCD')],
      [
        'at-two',
        'AT',
        12,
        'This TWO was issued more than 12 hours ago, so it may not be current. One comes every 6 hours in hurricane season (May 15 to November 30; for "CP", from June 1). Outside it only special outlooks are issued, and each says when the next is due.',
      ],
      [
        'dy1-swo',
        'DY1',
        24,
        'This SWO was issued more than 24 hours ago, and a new one normally comes at least twice a day, so it is out of date. Its day numbers count from the day it was issued.',
      ],
      [
        'erd-qpf',
        'ERD',
        24,
        'This QPF was issued more than 24 hours ago, and a new one normally comes at least twice a day, so it is out of date. Its day numbers count from the day it was issued.',
      ],
    ])('flags %s only past its limit', async (name, office, hours, notice) => {
      const product = loadProduct(name);
      const limit = Date.parse(product.issuanceTime) + hours * 3_600_000;

      const atLimit = await serve(product, office, new Date(limit).toISOString());
      expect(atLimit.structured).not.toHaveProperty('notice');

      vi.setSystemTime(new Date(limit + 1));
      const past = await call({ office, product_type: product.productCode });
      expect(past.structured.productText).toBe(product.productText);
      expect(past.structured.notice).toBe(notice);
      expect(past.text).toContain(notice.slice(0, 40));
    });

    it('leaves an old AFD alone, whatever its age', async () => {
      const { structured } = await serve(loadProduct('box-afd'), 'BOX', '2026-12-27T00:00:00Z');
      expect(structured).not.toHaveProperty('notice');
    });

    it.each([
      ['mcd-swo', 'MCD'],
      ['at4-tcp', 'AT4'],
      ['at4-tcd', 'AT4'],
      ['at-two', 'AT'],
      ['dy1-swo', 'DY1'],
      ['erd-qpf', 'ERD'],
    ])(
      'suppresses outlookNotice on %s when issued_before is set, even past expiry or overdue threshold',
      async (name, office) => {
        const product = loadProduct(name);
        const olderTime = new Date(Date.parse(product.issuanceTime) - 36 * 3_600_000).toISOString();
        const olderProduct = { ...product, issuanceTime: olderTime };
        vi.setSystemTime(new Date(Date.parse(product.issuanceTime) + 48 * 3_600_000));
        route(listPath(product.productCode, office), {
          '@graph': [
            { id: 'p2', issuanceTime: product.issuanceTime, issuingOffice: product.issuingOffice },
            { id: 'p1', issuanceTime: olderTime, issuingOffice: product.issuingOffice },
          ],
        });
        route('/products/p1', olderProduct);

        const { result, structured } = await call({
          office,
          product_type: product.productCode,
          issued_before: product.issuanceTime,
        });
        expect(result.isError).toBeFalsy();
        const notice = String(structured.notice ?? '');
        expect(notice).not.toContain('newest');
        expect(notice).not.toContain('more than');
        expect(notice).not.toContain('Several mesoscale discussions');
        if (name === 'mcd-swo') {
          expect(notice).toMatch(
            /^This SWO expired at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z and is no longer in effect\.$/,
          );
        } else {
          expect(structured).not.toHaveProperty('notice');
        }
      },
    );

    it('skips /locations probe when non-empty outlook @graph has nothing older than issued_before', async () => {
      const product = loadProduct('dy1-swo');
      vi.setSystemTime(new Date(product.issuanceTime));
      route(listPath('SWO', 'DY1'), {
        '@graph': [
          { id: 'p1', issuanceTime: product.issuanceTime, issuingOffice: product.issuingOffice },
        ],
      });

      const { result } = await call({
        office: 'DY1',
        product_type: 'SWO',
        issued_before: product.issuanceTime,
      });
      expect(result.isError).toBe(true);
      const { error } = result.structuredContent as { error: { code: number; message: string } };
      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.message).toContain(product.issuanceTime);
      expect(requested()).toEqual([listPath('SWO', 'DY1')]);
    });
  });

  describe('nothing under the code given', () => {
    const STORM_CODES =
      'Each active storm has a code of its own, not its name: "AT" (Atlantic), "EP" (eastern Pacific), "CP" (central Pacific), or "PQ" (western Pacific, from Guam), then a digit from 1 to 5.';

    it.each([
      ['TCP', ['AT3', 'EP1'], '"AT3" or "EP1"'],
      ['TCD', ['PQ1'], '"PQ1"'],
      ['TCP', ['AT3', 'CP2', 'EP1'], '"AT3", "CP2", or "EP1"'],
    ])('names the storm codes with a %s on file: %j', async (type, codes, named) => {
      route(listPath(type, 'AT4'), { '@graph': [] });
      route(codesPath(type), locations(...codes));

      const { message, hint } = await fail(type, 'AT4');
      expect(message).toBe(
        `No ${type} is on file under location code "AT4": NWS keeps about 7 days of products, so none was issued under it in that time. ${STORM_CODES}`,
      );
      expect(hint).toBe(
        `On file now for other storms: product_type "${type}" with office ${named}; the text names the storm.`,
      );
      expect(requested()).toEqual([listPath(type, 'AT4'), codesPath(type)]);
    });

    it.each(['TCP', 'TCD'])('says none was issued when no %s is on file anywhere', async (type) => {
      route(listPath(type, 'AT4'), { '@graph': [] });
      route(codesPath(type), locations());

      const { message, hint, text } = await fail(type, 'AT4');
      expect(message).toBe(
        `No ${type} is on file under location code "AT4", nor under any other: NWS keeps about 7 days of products, so none was issued in that time. ${STORM_CODES}`,
      );
      expect(hint).toBe(
        'For systems that may still form, retry with product_type "TWO" and office "AT", "EP", or "CP". For tropical watches and warnings in effect, call nws_search_alerts with event ["Hurricane Watch", "Hurricane Warning", "Tropical Storm", "Typhoon"].',
      );
      expect(text).toContain(
        '`["Hurricane Watch", "Hurricane Warning", "Tropical Storm", "Typhoon"]`',
      );
      expect(`${message} ${hint}`).not.toMatch(/outage|unavailable|no storm is|all.clear/i);
    });

    it.each([
      ['SWO', 'SEL', ['D48', 'DY1', 'DY2', 'DY3', 'MCD'], '"D48", "DY1", "DY2", "DY3", or "MCD"'],
      ['QPF', 'DY1', ['ERD', 'HSD'], '"ERD" or "HSD"'],
      ['TWO', 'NHC', ['AT', 'SAT'], '"AT" or "SAT"'],
      ['TCP', 'AT', ['AT4', 'EP1'], '"AT4" or "EP1"'],
    ])('names the %s codes on file for %s, which is none', async (type, office, codes, named) => {
      route(listPath(type, office), { '@graph': [] });
      route(codesPath(type), locations(...codes));

      const { message, hint } = await fail(type, office);
      expect(message).toContain(`No ${type} is on file under location code "${office}". `);
      expect(hint).toBe(
        `Retry with product_type "${type}" and office ${named}, on file now${type === 'TCP' ? '; the text names the storm' : ''}.`,
      );
    });

    it.each([
      ['TWO', 'EP', ['AT', 'SAT'], 'other basins or in Spanish', '"AT" or "SAT"'],
      ['TWO', 'CP', ['AT'], 'other basins or in Spanish', '"AT"'],
      ['QPF', 'HSD', ['ERD'], 'the other subject', '"ERD"'],
      ['SWO', 'MCD', ['DY1', 'DY2'], 'other outlooks', '"DY1" or "DY2"'],
    ])(
      'does not offer what else is on file as the answer for a %s code in use, %s',
      async (type, office, codes, others, named) => {
        route(listPath(type, office), { '@graph': [] });
        route(codesPath(type), locations(...codes));

        const { message, hint } = await fail(type, office);
        expect(message).toContain(
          `No ${type} is on file under location code "${office}": NWS keeps about 7 days of products, so none was issued under it in that time. `,
        );
        expect(hint).toContain(
          `On file now for ${others}: product_type "${type}" with office ${named}.`,
        );
        expect(hint).not.toMatch(/^Retry/);
        expect(hint.includes('call nws_search_alerts with event')).toBe(type === 'TWO');
      },
    );

    it.each(['SWO', 'QPF', 'TWO'])(
      'has a next step when no %s is on file anywhere',
      async (type) => {
        route(listPath(type, 'AT'), { '@graph': [] });
        route(codesPath(type), locations());
        const { message, hint } = await fail(type, 'AT');
        expect(message).toContain('nor under any other: NWS keeps about 7 days of products');
        expect(hint).toContain('call nws_search_alerts');
      },
    );

    it.each(['KNHC', 'Isaias', 'Tropical Storm Isaias', 'MIATCPAT4', 'AT-4', '4', '../../alerts'])(
      'asks NWS only for the codes on file when office is %j',
      async (office) => {
        route(codesPath('TCP'), locations('AT4'));
        const { message, hint } = await fail('TCP', office);
        expect(message).toContain(`under location code "${office.toUpperCase()}"`);
        expect(hint).toContain('office "AT4", on file now');
        expect(requested()).toEqual([codesPath('TCP')]);
      },
    );

    it.each([
      ['a refused lookup', { status: 404 }, 404],
      ['an unusable lookup body', { locations: 'none' }, 200],
    ])('keeps the rest of the error after %s', async (_label, body, status) => {
      route(listPath('TCP', 'AT4'), { '@graph': [] });
      route(codesPath('TCP'), body, status);

      const { message, hint } = await fail('TCP', 'AT4');
      expect(message).toBe(
        `No TCP is on file under location code "AT4", and the codes that have one could not be read. ${STORM_CODES}`,
      );
      expect(hint).toBe(
        'Repeat the call in a few seconds to have the codes on file named, or retry with another code of the kind this error describes.',
      );
    });

    it('gives up on a lookup that hangs and still answers', async () => {
      vi.useRealTimers();
      vi.useFakeTimers();
      fakeTimeoutSignals();
      route(listPath('TCP', 'AT4'), { '@graph': [] });
      http.route({
        match: `${API}${codesPath('TCP')}`,
        respond: (request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => reject(request.signal.reason));
          }),
      });

      const pending = fail('TCP', 'AT4');
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await pending).message).toContain('the codes that have one could not be read');
    });
  });
});
