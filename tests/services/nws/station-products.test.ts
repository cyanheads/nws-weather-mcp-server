/**
 * @fileoverview Unit and service-layer tests for CLI and TAF station products
 * (issue #126) and issued_before product selection (issue #125): 4-character US
 * ICAO validation, the 19 non-CONUS CLI exceptions, @graph[].issuingOffice
 * region filtering, 3-letter TAF collision detection, no-probe no_products
 * handling, and region-first issued_before selection with same-minute ties.
 * @module tests/services/nws/station-products
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseDateTime } from '@/mcp-server/tools/date-time.js';
import { NwsService, type OfficeDiscussionResult } from '@/services/nws/nws-service.js';
import {
  detectTafCollision,
  isStationProductType,
  resolveStationCode,
  stationNotFiled,
} from '@/services/nws/station-products.js';

const API = 'https://api.weather.gov';

const loadProduct = (name: string): OfficeDiscussionResult =>
  JSON.parse(
    readFileSync(new URL(`../../fixtures/products/${name}.json`, import.meta.url), 'utf8'),
  ) as OfficeDiscussionResult;

const dt = (value: string) => {
  const parsed = parseDateTime(value);
  if (!parsed) throw new Error(`Invalid test timestamp: ${value}`);
  return parsed;
};

describe('station-products helpers', () => {
  it('identifies CLI and TAF as station product types and nothing else', () => {
    expect(isStationProductType('CLI')).toBe(true);
    expect(isStationProductType('TAF')).toBe(true);
    for (const other of ['AFD', 'HWO', 'ZFP', 'SPS', 'FWF', 'SRF', 'CWF', 'SWO', 'FOO']) {
      expect(isStationProductType(other), other).toBe(false);
    }
  });

  describe('CLI 4-character US ICAO resolution', () => {
    it.each([
      // Alaska (11)
      ['PABE', 'BET', 'PAFC', 'KPHI'],
      ['PABR', 'BRW', 'PAFG', 'KABR'],
      ['PACD', 'CDB', 'PAFC', 'KSEW'],
      ['PAFA', 'FAI', 'PAFG', 'KSEW'],
      ['PAJN', 'JNU', 'PAJK', 'KSEW'],
      ['PAKT', 'KTN', 'PAJK', 'KSEW'],
      ['PAMC', 'MCG', 'PAFG', 'KSEW'],
      ['PAOM', 'OME', 'PAFG', 'KSEW'],
      ['PAOT', 'OTZ', 'PAFG', 'KSEW'],
      ['PASN', 'SNP', 'PAFC', 'KSEW'],
      ['PAYA', 'YAK', 'PAJK', 'KSEW'],
      // Hawaii (3)
      ['PHLI', 'LIH', 'PHFO', 'KSEW'],
      ['PHOG', 'OGG', 'PHFO', 'PAFC'],
      ['PHTO', 'ITO', 'PHFO', 'TJSJ'],
      // Puerto Rico (1)
      ['TJSJ', 'SJU', 'TJSJ', 'KSEW'],
      // American Samoa (1)
      ['NSTU', 'PPG', 'NSTU', 'KSEW'],
      // Micronesia / Yap, Palau, Marshall Islands (3)
      ['PTYA', 'T11', 'PTYA', 'KSEW'],
      ['PTRO', 'TKR', 'PTKR', 'KSEW'],
      ['PKMJ', 'KMR', 'PKMR', 'KSEW'],
    ])(
      'maps exception %s -> %s and accepts %s while rejecting %s',
      (code, expectedLoc, goodOffice, badOffice) => {
        const resolved = resolveStationCode(code, 'CLI');
        expect(resolved).toBeDefined();
        expect(resolved?.location).toBe(expectedLoc);
        expect(resolved?.regionFilter?.(goodOffice)).toBe(true);
        expect(resolved?.regionFilter?.(badOffice)).toBe(false);
      },
    );

    it.each([
      ['KSEA', 'SEA', 'KSEW', 'PAFC'],
      ['K1V4', '1V4', 'KBTV', 'PAFC'],
      ['PANC', 'ANC', 'PAFC', 'KSEW'],
      ['PADQ', 'ADQ', 'PAFC', 'KSEW'],
      ['PAKN', 'AKN', 'PAFC', 'KSEW'],
      ['PASI', 'ASI', 'PAJK', 'KSEW'],
      ['PHNL', 'HNL', 'PHFO', 'KSEW'],
      ['TJNR', 'JNR', 'TJSJ', 'KSEW'],
      ['TIST', 'IST', 'TJSJ', 'KSEW'],
      ['TISX', 'ISX', 'TJSJ', 'KSEW'],
      ['PGUM', 'GUM', 'PGUM', 'KSEW'],
      ['PTKK', 'TKK', 'PTKK', 'KSEW'],
      ['PTKR', 'TKR', 'PTKR', 'KSEW'],
      ['PKMR', 'KMR', 'PKMR', 'KSEW'],
    ])(
      'maps slice(1) CLI site %s -> %s and enforces region (%s ok, %s blocked)',
      (code, expectedLoc, goodOffice, badOffice) => {
        const resolved = resolveStationCode(code, 'CLI');
        expect(resolved).toBeDefined();
        expect(resolved?.location).toBe(expectedLoc);
        expect(resolved?.regionFilter?.(goodOffice)).toBe(true);
        expect(resolved?.regionFilter?.(badOffice)).toBe(false);
      },
    );

    it('accepts PHFO backup office for American Samoa (NS) and PGUM/PT*/PK* for Pacific (PG/PK/PT)', () => {
      const nstu = resolveStationCode('NSTU', 'CLI');
      expect(nstu?.regionFilter?.('NSTU')).toBe(true);
      expect(nstu?.regionFilter?.('PHFO')).toBe(true);
      expect(nstu?.regionFilter?.('PGUM')).toBe(false);

      for (const code of ['PGUM', 'PKMJ', 'PTKK', 'PTYA']) {
        const resolved = resolveStationCode(code, 'TAF');
        expect(resolved?.regionFilter?.('PGUM'), code).toBe(true);
        expect(resolved?.regionFilter?.('PTKK'), code).toBe(true);
        expect(resolved?.regionFilter?.('PKMJ'), code).toBe(true);
        expect(resolved?.regionFilter?.('PHFO'), code).toBe(false);
        expect(resolved?.regionFilter?.('KSEW'), code).toBe(false);
      }
    });

    it('accepts PF/PO/PP Alaska prefixes and PM Midway prefix', () => {
      for (const code of ['PFYU', 'POBI', 'PPIT']) {
        const resolved = resolveStationCode(code, 'TAF');
        expect(resolved?.location).toBe(code.slice(1));
        expect(resolved?.regionFilter?.('PAFG')).toBe(true);
        expect(resolved?.regionFilter?.('KSEW')).toBe(false);
      }
      const pm = resolveStationCode('PMDY', 'TAF');
      expect(pm?.location).toBe('MDY');
      expect(pm?.regionFilter?.('PHFO')).toBe(true);
      expect(pm?.regionFilter?.('KSEW')).toBe(false);
    });
  });

  describe('TAF 4-character US ICAO resolution', () => {
    it.each([
      ['KSEA', 'SEA', 'KSEW', 'PAFC'],
      ['KABE', 'ABE', 'KPHI', 'PAFC'],
      ['PABE', 'ABE', 'PAFC', 'KPHI'],
      ['PAFA', 'AFA', 'PAFG', 'KSEW'],
      ['PHOG', 'HOG', 'PHFO', 'KSEW'],
      ['TJSJ', 'JSJ', 'TJSJ', 'KSEW'],
      ['NSTU', 'STU', 'NSTU', 'KSEW'],
    ])(
      'maps TAF %s via slice(1) -> %s with region filter (%s ok, %s blocked)',
      (code, expectedLoc, goodOffice, badOffice) => {
        const resolved = resolveStationCode(code, 'TAF');
        expect(resolved?.location).toBe(expectedLoc);
        expect(resolved?.regionFilter?.(goodOffice)).toBe(true);
        expect(resolved?.regionFilter?.(badOffice)).toBe(false);
      },
    );
  });

  describe('3-character codes and invalid codes', () => {
    it.each(['SEA', '1V4', 'BET', 'ABE', 'AFA', 'JSJ', 'STU'])(
      'passes 3-character code %s through without a region filter',
      (code) => {
        for (const type of ['CLI', 'TAF'] as const) {
          const resolved = resolveStationCode(code, type);
          expect(resolved).toEqual({ location: code });
        }
      },
    );

    it.each(['XSEA', 'EGLL', 'CYYZ', 'ZZZZ', 'P123', 'T123', 'N123', 'SE', 'PR', 'KSEAT', 'S.W'])(
      'rejects non-US or non-station code %s without stripping',
      (code) => {
        expect(resolveStationCode(code, 'CLI')).toBeUndefined();
        expect(resolveStationCode(code, 'TAF')).toBeUndefined();
      },
    );
  });

  describe('detectTafCollision', () => {
    it.each(['ABE', 'ABR', 'ACV', 'AGS', 'AHN', 'ASD'])(
      'detects mixed K* and PA* issuing offices on 3-letter TAF code %s',
      (code) => {
        expect(
          detectTafCollision(code, 'TAF', [{ issuingOffice: 'KPHI' }, { issuingOffice: 'PAFC' }]),
        ).toEqual([`K${code}`, `P${code}`]);
      },
    );

    it('returns undefined when only one region is present, for 4-letter codes, or for CLI', () => {
      expect(
        detectTafCollision('SEA', 'TAF', [{ issuingOffice: 'KSEW' }, { issuingOffice: 'KOTX' }]),
      ).toBeUndefined();
      expect(
        detectTafCollision('AFA', 'TAF', [{ issuingOffice: 'PAFG' }, { issuingOffice: 'PAFC' }]),
      ).toBeUndefined();
      expect(
        detectTafCollision('KABE', 'TAF', [{ issuingOffice: 'KPHI' }, { issuingOffice: 'PAFC' }]),
      ).toBeUndefined();
      expect(
        detectTafCollision('ABE', 'CLI', [{ issuingOffice: 'KPHI' }, { issuingOffice: 'PAFC' }]),
      ).toBeUndefined();
    });
  });

  describe('stationNotFiled', () => {
    it('explains CLI and TAF schemes and points to nws_find_stations without WFO wording', () => {
      const cli = stationNotFiled('ZZZ', 'CLI');
      expect(cli).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { office: 'ZZZ', productType: 'CLI', reason: 'no_products' },
      });
      expect(cli.message).toContain('CLI');
      expect(cli.message).not.toMatch(/WFO/);
      const cliHint = (cli.data as { recovery: { hint: string } }).recovery.hint;
      expect(cliHint).toContain('nws_find_stations');

      const taf = stationNotFiled('ZZZ', 'TAF');
      expect(taf).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { office: 'ZZZ', productType: 'TAF', reason: 'no_products' },
      });
      expect(taf.message).toContain('TAF');
      const tafHint = (taf.data as { recovery: { hint: string } }).recovery.hint;
      expect(tafHint).toContain('nws_find_stations');

      const nonUs = stationNotFiled('XSEA', 'CLI');
      expect(nonUs.message).toContain('not a US ICAO station ID');
    });
  });
});

describe('NwsService.getOfficeDiscussion — CLI, TAF, and issued_before', () => {
  const http = createFetchMock();
  const route = (path: string, body: unknown, status = 200) =>
    http.route({ match: `${API}${path}`, respond: () => Response.json(body, { status }) });
  const requested = () => http.calls.map((call) => call.request.url.replace(API, ''));

  beforeEach(() => {
    http.install();
  });
  afterEach(() => {
    http.restore();
    http.reset();
  });

  const seaCli = loadProduct('sea-cli');
  const faiCli = loadProduct('fai-cli');
  const betCli = loadProduct('bet-cli');
  const cli1v4 = loadProduct('1v4-cli');
  const seaTaf = loadProduct('sea-taf');
  const abeTafAk = loadProduct('abe-taf-ak');
  const abeTafPa: OfficeDiscussionResult = {
    issuanceTime: '2026-12-29T11:20:00+00:00',
    issuingOffice: 'KPHI',
    productCode: 'TAF',
    productName: 'Terminal Aerodrome Forecast',
    productText:
      '\n000\nFTUS41 KPHI 291120\nTAFABE\nTAF\nKABE 291120Z 2912/3012 27010KT P6SM FEW050=\n',
    wmoCollectiveId: 'FTUS41',
  };

  describe('CLI resolution and region filtering', () => {
    it('maps PAFA -> FAI and PABE -> BET with region filtering', async () => {
      route('/products/types/CLI/locations/FAI', {
        '@graph': [{ id: 'cli-fai-1', issuanceTime: faiCli.issuanceTime, issuingOffice: 'PAFG' }],
      });
      route('/products/cli-fai-1', faiCli);
      route('/products/types/CLI/locations/BET', {
        '@graph': [{ id: 'cli-bet-1', issuanceTime: betCli.issuanceTime, issuingOffice: 'PAFC' }],
      });
      route('/products/cli-bet-1', betCli);

      const service = new NwsService();
      const ctx = createMockContext({ tenantId: 'test' });
      const fai = await service.getOfficeDiscussion('PAFA', 'CLI', ctx);
      expect(fai.issuingOffice).toBe('PAFG');
      expect(fai.productText).toContain('FAIRBANKS');

      const bet = await service.getOfficeDiscussion('PABE', 'CLI', ctx);
      expect(bet.issuingOffice).toBe('PAFC');
      expect(bet.productText).toContain('BETHEL');
      expect(requested()).toEqual([
        '/products/types/CLI/locations/FAI',
        '/products/cli-fai-1',
        '/products/types/CLI/locations/BET',
        '/products/cli-bet-1',
      ]);
    });

    it('maps alphanumeric CONUS K1V4 -> 1V4 and KSEA -> SEA', async () => {
      route('/products/types/CLI/locations/1V4', {
        '@graph': [{ id: 'cli-1v4-1', issuanceTime: cli1v4.issuanceTime, issuingOffice: 'KBTV' }],
      });
      route('/products/cli-1v4-1', cli1v4);
      route('/products/types/CLI/locations/SEA', {
        '@graph': [{ id: 'cli-sea-1', issuanceTime: seaCli.issuanceTime, issuingOffice: 'KSEW' }],
      });
      route('/products/cli-sea-1', seaCli);

      const service = new NwsService();
      const ctx = createMockContext({ tenantId: 'test' });
      expect((await service.getOfficeDiscussion('K1V4', 'CLI', ctx)).productText).toContain(
        'SAINT JOHNSBURY',
      );
      expect((await service.getOfficeDiscussion('KSEA', 'CLI', ctx)).productText).toContain(
        'SEATTLE-TACOMA',
      );
    });

    it.each([
      ['PAGS', 'AGS', 'KCAE'],
      ['PAHN', 'AHN', 'KFFC'],
      ['PABI', 'ABI', 'KSJT'],
      ['KANC', 'ANC', 'PAFC'],
    ])(
      'rejects wrong-region CLI %s (list %s only has %s) without probing /offices',
      async (inputCode, loc, wrongOffice) => {
        route(`/products/types/CLI/locations/${loc}`, {
          '@graph': [
            {
              id: 'wrong-city',
              issuanceTime: '2026-12-29T09:00:00+00:00',
              issuingOffice: wrongOffice,
            },
          ],
        });

        const err = (await new NwsService()
          .getOfficeDiscussion(inputCode, 'CLI', createMockContext({ tenantId: 'test' }))
          .catch((e: unknown) => e)) as McpError;
        expect(err).toMatchObject({
          code: JsonRpcErrorCode.NotFound,
          data: { reason: 'no_products', office: inputCode, productType: 'CLI' },
        });
        expect(requested()).toEqual([`/products/types/CLI/locations/${loc}`]);
      },
    );

    it('rejects wrong-region CLI PAGS even when issued_before is set without leaking another city timestamp', async () => {
      route('/products/types/CLI/locations/AGS', {
        '@graph': [
          { id: 'augusta-ga', issuanceTime: '2026-12-29T09:00:00+00:00', issuingOffice: 'KCAE' },
        ],
      });

      const err = (await new NwsService()
        .getOfficeDiscussion('PAGS', 'CLI', createMockContext({ tenantId: 'test' }), {
          issuedBefore: dt('2026-12-20T00:00:00Z'),
        })
        .catch((e: unknown) => e)) as McpError;
      expect(err).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'no_products', office: 'PAGS', productType: 'CLI' },
      });
      expect(err.message).not.toContain('2026-12-29T09:00:00+00:00');
      expect(requested()).toEqual(['/products/types/CLI/locations/AGS']);
    });

    it.each(['XSEA', 'EGLL', 'WA', 'KSEAT'])(
      'rejects non-US or invalid-length %s on CLI and TAF with zero upstream requests',
      async (code) => {
        for (const type of ['CLI', 'TAF'] as const) {
          const err = (await new NwsService()
            .getOfficeDiscussion(code, type, createMockContext({ tenantId: 'test' }))
            .catch((e: unknown) => e)) as McpError;
          expect(err).toMatchObject({
            code: JsonRpcErrorCode.NotFound,
            data: { reason: 'no_products', office: code, productType: type },
          });
        }
        expect(requested()).toEqual([]);
      },
    );
  });

  describe('TAF multi-office collision disambiguation', () => {
    it.each([
      ['ABE', 'KPHI', 'PAFC'],
      ['ABR', 'KABR', 'PAFG'],
      ['ACV', 'KEKA', 'PAFC'],
      ['AGS', 'KCAE', 'PAJK'],
      ['AHN', 'KFFC', 'PAJK'],
      ['ASD', 'KLIX', 'PAFC'],
    ])(
      'disambiguates K%s and P%s from interleaved @graph for %s with 0 extra requests',
      async (loc, conusOffice, akOffice) => {
        route(`/products/types/TAF/locations/${loc}`, {
          '@graph': [
            { id: `ak-${loc}`, issuanceTime: '2026-12-29T11:28:00+00:00', issuingOffice: akOffice },
            {
              id: `us-${loc}`,
              issuanceTime: '2026-12-29T11:20:00+00:00',
              issuingOffice: conusOffice,
            },
          ],
        });
        route(`/products/ak-${loc}`, { ...abeTafAk, issuingOffice: akOffice });
        route(`/products/us-${loc}`, { ...abeTafPa, issuingOffice: conusOffice });

        const service = new NwsService();
        const ctx = createMockContext({ tenantId: 'test' });

        const conus = await service.getOfficeDiscussion(`K${loc}`, 'TAF', ctx);
        expect(conus.issuingOffice).toBe(conusOffice);
        expect(conus.tafCollision).toBeUndefined();
        expect(conus.olderProducts).toBeUndefined();

        const ak = await service.getOfficeDiscussion(`P${loc}`, 'TAF', ctx);
        expect(ak.issuingOffice).toBe(akOffice);
        expect(ak.tafCollision).toBeUndefined();
        expect(ak.olderProducts).toBeUndefined();

        const bare = await service.getOfficeDiscussion(loc, 'TAF', ctx);
        expect(bare.issuingOffice).toBe(akOffice);
        expect(bare.tafCollision).toEqual([`K${loc}`, `P${loc}`]);
        expect(bare.olderProducts).toEqual({
          count: 1,
          oldestIssuanceTime: '2026-12-29T11:20:00+00:00',
        });

        expect(requested()).toEqual([
          `/products/types/TAF/locations/${loc}`,
          `/products/us-${loc}`,
          `/products/types/TAF/locations/${loc}`,
          `/products/ak-${loc}`,
          `/products/types/TAF/locations/${loc}`,
          `/products/ak-${loc}`,
        ]);
      },
    );

    it('filters by region before applying issued_before and computing older counts', async () => {
      route('/products/types/TAF/locations/ABE', {
        '@graph': [
          { id: 'ak-2', issuanceTime: '2026-12-29T11:28:00+00:00', issuingOffice: 'PAFC' },
          { id: 'us-2', issuanceTime: '2026-12-29T11:20:00+00:00', issuingOffice: 'KPHI' },
          { id: 'ak-1', issuanceTime: '2026-12-29T05:28:00+00:00', issuingOffice: 'PAFC' },
          { id: 'us-1', issuanceTime: '2026-12-29T05:20:00+00:00', issuingOffice: 'KPHI' },
        ],
      });
      route('/products/us-2', abeTafPa);
      route('/products/us-1', { ...abeTafPa, issuanceTime: '2026-12-29T05:20:00+00:00' });

      const service = new NwsService();
      const ctx = createMockContext({ tenantId: 'test' });

      const first = await service.getOfficeDiscussion('KABE', 'TAF', ctx);
      expect(first.issuanceTime).toBe('2026-12-29T11:20:00+00:00');
      expect(first.olderProducts).toEqual({
        count: 1,
        oldestIssuanceTime: '2026-12-29T05:20:00+00:00',
      });

      const second = await service.getOfficeDiscussion('KABE', 'TAF', ctx, {
        issuedBefore: dt('2026-12-29T11:20:00+00:00'),
      });
      expect(second.issuanceTime).toBe('2026-12-29T05:20:00+00:00');
      expect(second.olderProducts).toBeUndefined();

      // Past oldest KABE (05:20Z) fails naming KABE's oldest (05:20Z), not PABE's (05:28Z).
      const past = (await service
        .getOfficeDiscussion('KABE', 'TAF', ctx, {
          issuedBefore: dt('2026-12-29T05:20:00+00:00'),
        })
        .catch((e: unknown) => e)) as McpError;
      expect(past).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'no_products', office: 'KABE', productType: 'TAF' },
      });
      expect(past.message).toContain('2026-12-29T05:20:00+00:00');
    });

    it('emits no tafCollision notice on single-region 3-letter TAF', async () => {
      route('/products/types/TAF/locations/SEA', {
        '@graph': [{ id: 'taf-sea-1', issuanceTime: seaTaf.issuanceTime, issuingOffice: 'KSEW' }],
      });
      route('/products/taf-sea-1', seaTaf);

      const res = await new NwsService().getOfficeDiscussion(
        'SEA',
        'TAF',
        createMockContext({ tenantId: 'test' }),
      );
      expect(res.tafCollision).toBeUndefined();
      expect(res.olderProducts).toBeUndefined();
    });
  });

  describe('issued_before selection, ties, offsets, and none-older errors', () => {
    const afd = (id: string, issuanceTime: string): OfficeDiscussionResult => ({
      issuanceTime,
      issuingOffice: 'KSEW',
      productCode: 'AFD',
      productName: 'Area Forecast Discussion',
      productText: `FXUS66 KSEW\nAFDSEW\n\nBody ${id}`,
      wmoCollectiveId: 'FXUS66',
    });

    it('compares parsed epoch ms across offsets, ignores list order, and preserves order on ties', async () => {
      // Deliberately out of order and with same-minute ties at 11:00Z and 05:00Z.
      route('/products/types/AFD/locations/SEW', {
        '@graph': [
          { id: 't05-first', issuanceTime: '2026-12-29T05:00:00+00:00', issuingOffice: 'KSEW' },
          { id: 't11-first', issuanceTime: '2026-12-29T11:00:00+00:00', issuingOffice: 'KSEW' },
          { id: 't11-second', issuanceTime: '2026-12-29T11:00:00+00:00', issuingOffice: 'KSEW' },
          { id: 't05-second', issuanceTime: '2026-12-29T05:00:00+00:00', issuingOffice: 'KSEW' },
          { id: 't00-oldest', issuanceTime: '2026-12-28T23:00:00+00:00', issuingOffice: 'KSEW' },
        ],
      });
      for (const [id, ts] of [
        ['t11-first', '2026-12-29T11:00:00+00:00'],
        ['t05-first', '2026-12-29T05:00:00+00:00'],
        ['t00-oldest', '2026-12-28T23:00:00+00:00'],
      ] as const) {
        route(`/products/${id}`, afd(id, ts));
      }

      const service = new NwsService();
      const ctx = createMockContext({ tenantId: 'test' });

      // Default picks newest (11:00Z), first in upstream order, and counts strictly older (3: two at 05:00Z + one at 23:00Z).
      const newest = await service.getOfficeDiscussion('SEW', 'AFD', ctx);
      expect(newest.productText).toContain('Body t11-first');
      expect(newest.olderProducts).toEqual({
        count: 3,
        oldestIssuanceTime: '2026-12-28T23:00:00+00:00',
      });

      // Same instant in -08:00 (03:00-08:00 == 11:00Z) is strictly excluded -> steps past BOTH 11:00Z ties to t05-first.
      const stepped = await service.getOfficeDiscussion('SEW', 'AFD', ctx, {
        issuedBefore: dt('2026-12-29T03:00:00-08:00'),
      });
      expect(stepped.productText).toContain('Body t05-first');
      expect(stepped.olderProducts).toEqual({
        count: 1,
        oldestIssuanceTime: '2026-12-28T23:00:00+00:00',
      });

      // 1 second later in -08:00 (03:00:01-08:00 == 11:00:01Z) includes t11-first.
      const oneSecondAfter = await service.getOfficeDiscussion('SEW', 'AFD', ctx, {
        issuedBefore: dt('2026-12-29T03:00:01-08:00'),
      });
      expect(oneSecondAfter.productText).toContain('Body t11-first');

      // Step to oldest: olderProducts is omitted.
      const oldest = await service.getOfficeDiscussion('SEW', 'AFD', ctx, {
        issuedBefore: dt('2026-12-29T05:00:00+00:00'),
      });
      expect(oldest.productText).toContain('Body t00-oldest');
      expect(oldest.olderProducts).toBeUndefined();
    });

    it('omits olderProducts when the only other entries share the chosen minute', async () => {
      route('/products/types/AFD/locations/SEW', {
        '@graph': [
          { id: 'tie-1', issuanceTime: '2026-12-29T11:00:00+00:00', issuingOffice: 'KSEW' },
          { id: 'tie-2', issuanceTime: '2026-12-29T11:00:00+00:00', issuingOffice: 'KSEW' },
        ],
      });
      route('/products/tie-1', afd('tie-1', '2026-12-29T11:00:00+00:00'));

      const res = await new NwsService().getOfficeDiscussion(
        'SEW',
        'AFD',
        createMockContext({ tenantId: 'test' }),
      );
      expect(res.productText).toContain('Body tie-1');
      expect(res.olderProducts).toBeUndefined();
    });

    it('fails directly as no_products naming oldest issuanceTime without probing /offices when nothing is strictly older', async () => {
      route('/products/types/AFD/locations/SEW', {
        '@graph': [
          { id: 'p2', issuanceTime: '2026-12-29T11:00:00+00:00', issuingOffice: 'KSEW' },
          { id: 'p1', issuanceTime: '2026-12-22T19:22:00+00:00', issuingOffice: 'KSEW' },
        ],
      });

      const err = (await new NwsService()
        .getOfficeDiscussion('SEW', 'AFD', createMockContext({ tenantId: 'test' }), {
          issuedBefore: dt('2026-12-22T19:22:00+00:00'),
        })
        .catch((e: unknown) => e)) as McpError;

      expect(err).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'no_products', office: 'SEW', productType: 'AFD' },
      });
      expect(err.message).toContain('2026-12-22T19:22:00+00:00');
      expect(err.message).not.toContain('none was issued');
      const hint = (err.data as { recovery: { hint: string } }).recovery.hint;
      expect(hint).toContain('2026-12-22T19:22:00+00:00');
      // Only the single list request — no /offices probe and no /products/{id} fetch.
      expect(requested()).toEqual(['/products/types/AFD/locations/SEW']);
    });

    it('keeps existing explainEmptyList branches when @graph is empty even with issued_before', async () => {
      route('/products/types/HWO/locations/SEW', { '@graph': [] });
      route('/offices/SEW', { id: 'SEW' });

      const err = (await new NwsService()
        .getOfficeDiscussion('SEW', 'HWO', createMockContext({ tenantId: 'test' }), {
          issuedBefore: dt('2026-12-28T00:00:00Z'),
        })
        .catch((e: unknown) => e)) as McpError;
      expect(err).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'no_products', office: 'SEW', productType: 'HWO' },
      });
      expect(err.message).toContain('issued only when conditions warrant');
      expect(requested()).toEqual(['/products/types/HWO/locations/SEW', '/offices/SEW']);
    });
  });
});
