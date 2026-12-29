/**
 * @fileoverview Tests for nws_get_office_discussion tool.
 * @module tests/tools/get-office-discussion
 */

import { readFileSync } from 'node:fs';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NwsService, OfficeDiscussionResult } from '@/services/nws/nws-service.js';
import { partitionProduct } from '@/services/nws/product-sections.js';

const mockGetOfficeDiscussion = vi.fn<NwsService['getOfficeDiscussion']>();
/** The lookup behind an FWF's unmatched zones; no neighbor here (fwf-neighbor-office.test.ts has them). */
const findFireZoneOffices: NwsService['findFireZoneOffices'] = async () => [];

vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => ({ getOfficeDiscussion: mockGetOfficeDiscussion, findFireZoneOffices }),
}));

const { getOfficeDiscussionTool } = await import(
  '@/mcp-server/tools/definitions/get-office-discussion.tool.js'
);

const discussionResult: OfficeDiscussionResult = {
  issuanceTime: '2026-05-30T10:33:00+00:00',
  issuingOffice: 'KSEW',
  productCode: 'AFD',
  productName: 'Area Forecast Discussion',
  productText:
    'FXUS66 KSEW 301033\nAFDSEW\n\nArea Forecast Discussion\nNational Weather Service Seattle WA\n...\n.SYNOPSIS...\nA warm and dry pattern moves in Monday.',
  wmoCollectiveId: 'FXUS66',
};

describe('nws_get_office_discussion', () => {
  beforeEach(() => {
    mockGetOfficeDiscussion.mockReset();
  });

  it('parses input with default product_type', () => {
    const input = getOfficeDiscussionTool.input.parse({ office: 'SEW' });
    expect(input.office).toBe('SEW');
    expect(input.product_type).toBe('AFD');
  });

  it('accepts valid product_type values', () => {
    for (const type of [
      'AFD',
      'HWO',
      'ZFP',
      'SPS',
      'FWF',
      'SRF',
      'CWF',
      'NSH',
      'GLF',
      'OFF',
      'SWO',
      'QPF',
      'TWO',
      'TCP',
      'TCD',
      'CLI',
      'TAF',
    ] as const) {
      const input = getOfficeDiscussionTool.input.parse({ office: 'SEW', product_type: type });
      expect(input.product_type).toBe(type);
    }
  });

  it('rejects empty office', () => {
    expect(() => getOfficeDiscussionTool.input.parse({ office: '' })).toThrow();
  });

  it('rejects whitespace-only office', () => {
    expect(() => getOfficeDiscussionTool.input.parse({ office: '   ' })).toThrow();
  });

  it('rejects invalid product_type', () => {
    expect(() =>
      getOfficeDiscussionTool.input.parse({ office: 'SEW', product_type: 'FOO' }),
    ).toThrow();
  });

  it('returns discussion with all fields', async () => {
    mockGetOfficeDiscussion.mockResolvedValueOnce(discussionResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
    const input = getOfficeDiscussionTool.input.parse({ office: 'SEW' });
    const result = await getOfficeDiscussionTool.handler(input, ctx);

    expect(result.issuanceTime).toBe('2026-05-30T10:33:00+00:00');
    expect(result.issuingOffice).toBe('KSEW');
    expect(result.productCode).toBe('AFD');
    expect(result.productName).toBe('Area Forecast Discussion');
    expect(result.productText).toContain('SYNOPSIS');
    expect(result.wmoCollectiveId).toBe('FXUS66');
  });

  it('uppercases office before passing to service', async () => {
    mockGetOfficeDiscussion.mockResolvedValueOnce(discussionResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
    const input = getOfficeDiscussionTool.input.parse({ office: 'sew', product_type: 'AFD' });
    await getOfficeDiscussionTool.handler(input, ctx);

    expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('SEW', 'AFD', ctx);
  });

  it('propagates the unknown-office no_products error', async () => {
    mockGetOfficeDiscussion.mockRejectedValueOnce(
      new Error('No AFD products found for office "BOGUS". Verify the 3-letter WFO code'),
    );

    const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
    const input = getOfficeDiscussionTool.input.parse({ office: 'BOGUS' });
    await expect(getOfficeDiscussionTool.handler(input, ctx)).rejects.toThrow(
      'Verify the 3-letter WFO code',
    );
  });

  it('propagates the valid-office no-current-product error for episodic types', async () => {
    mockGetOfficeDiscussion.mockRejectedValueOnce(
      new Error(
        'No SPS products are on file for office "SEW". SPS products are issued only when conditions warrant',
      ),
    );

    const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
    const input = getOfficeDiscussionTool.input.parse({ office: 'SEW', product_type: 'SPS' });
    await expect(getOfficeDiscussionTool.handler(input, ctx)).rejects.toThrow('on file');
  });

  describe('format', () => {
    it('renders header and product text', () => {
      const blocks = getOfficeDiscussionTool.format!(discussionResult);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Area Forecast Discussion');
      expect(text).toContain('AFD');
      expect(text).toContain('KSEW');
      expect(text).toContain('FXUS66');
      expect(text).toContain('SYNOPSIS');
    });
  });
});

describe('nws_get_office_discussion — text product body', () => {
  const API = 'https://api.weather.gov';
  const listUrl = `${API}/products/types/AFD/locations/SEW`;
  const productUrl = `${API}/products/abc123`;
  const http = createFetchMock();

  /** The product list and this product body, served to the real NWS service. */
  const serve = (product: Record<string, unknown>) =>
    http.route(
      {
        match: listUrl,
        respond: () =>
          Response.json({
            '@graph': [
              {
                id: 'abc123',
                productCode: 'AFD',
                issuingOffice: 'KSEW',
                issuanceTime: discussionResult.issuanceTime,
              },
            ],
          }),
      },
      { match: productUrl, respond: () => Response.json(product) },
    );

  beforeEach(async () => {
    http.install();
    const real = await vi.importActual<typeof import('@/services/nws/nws-service.js')>(
      '@/services/nws/nws-service.js',
    );
    real.initNwsService();
    mockGetOfficeDiscussion.mockReset();
    mockGetOfficeDiscussion.mockImplementation((office, productType, ctx, options) =>
      real.getNwsService().getOfficeDiscussion(office, productType, ctx, options),
    );
  });
  afterEach(() => {
    mockGetOfficeDiscussion.mockReset();
    http.restore();
    http.reset();
  });

  it('serves a product body carrying all six fields', async () => {
    serve(discussionResult);

    const result = await runToolContract(getOfficeDiscussionTool, { office: 'SEW' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject(discussionResult);
  });

  it.each([
    'issuanceTime',
    'issuingOffice',
    'productCode',
    'productName',
    'productText',
    'wmoCollectiveId',
  ] as const)('fails a product body missing %s as SerializationError', async (key) => {
    const { [key]: _omitted, ...body } = discussionResult;
    serve(body);

    const result = await runToolContract(getOfficeDiscussionTool, { office: 'SEW' });

    expect(result.isError).toBe(true);
    expect(
      (result.structuredContent as { error: { code: number; message: string } }).error,
    ).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      message: 'NWS text product response is missing product fields.',
    });
  });
});

describe('nws_get_office_discussion — bounded output and sections (issue #50)', () => {
  const BUDGET = 24_000;
  const loadProduct = (name: string): OfficeDiscussionResult =>
    JSON.parse(
      readFileSync(new URL(`../fixtures/products/${name}.json`, import.meta.url), 'utf8'),
    ) as OfficeDiscussionResult;
  const bytes = (value: string) => Buffer.byteLength(value, 'utf8');
  const textOf = (result: { content: unknown[] }) =>
    (result.content as { type: string; text?: string }[])
      .map((block) => block.text ?? '')
      .join('\n');
  /**
   * Runs the tool on `product` with the clock at `now`: by default the product's own
   * issuance time, before any of its zone segments has expired (issue #79).
   */
  const call = async (
    product: OfficeDiscussionResult,
    args: Record<string, unknown>,
    now: string = product.issuanceTime,
  ) => {
    vi.setSystemTime(new Date(now));
    mockGetOfficeDiscussion.mockResolvedValueOnce(product);
    const result = await runToolContract(getOfficeDiscussionTool, {
      office: product.issuingOffice.slice(1),
      product_type: product.productCode,
      ...args,
    } as never);
    return {
      result,
      structured: result.structuredContent as Record<string, unknown>,
      text: textOf(result),
    };
  };
  /** The product's lines that start a UGC segment (`WAZ315-162300-`). */
  const ugcLines = (text: string) =>
    text.split('\n').filter((line) => /^[A-Z]{2}Z\d{3}[->]/.test(line));
  /** A notice as the trailer renders it in `content[]`: brackets escaped. */
  const rendered = (notice: unknown) =>
    (notice as string).replaceAll('[', '\\[').replaceAll(']', '\\]');

  beforeEach(() => {
    mockGetOfficeDiscussion.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('outlines an over-budget ZFP instead of returning its text', async () => {
    const sewZfp = loadProduct('sew-zfp');
    const { result, structured, text } = await call(sewZfp, {});

    expect(result.isError).toBeFalsy();
    expect(structured.productText).toBeUndefined();
    const outline = structured.outline as { name: string; label?: string; bytes: number }[];
    expect(outline).toHaveLength(34);
    expect(outline).toContainEqual({ name: 'WAZ315', label: 'City of Seattle', bytes: 1508 });
    // Largest first.
    const sizes = outline.map((row) => row.bytes);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    expect(structured).toMatchObject({
      issuanceTime: '2026-10-16T09:37:00+00:00',
      issuingOffice: 'KSEW',
      productCode: 'ZFP',
      wmoCollectiveId: 'FPUS56',
    });
    // The worked re-call names the largest section that fits the budget with the header.
    expect(structured.notice).toBe(
      'This ZFP is 55764 bytes, over the 24000-byte response budget, so its 34 sections are outlined instead of returned. Re-call with the same office and product_type plus sections:["WAZ302"] to get that section (2106 bytes) with the product header. A selection returns the 244-byte product header and closing lines plus every section it names whole, so add up the listed sizes before naming several.',
    );
    expect(outline[0]).toMatchObject({ name: 'WAZ302', bytes: 2106 });

    // Both surfaces carry the outline and the notice, and each fits the budget.
    expect(text).toContain('**34 sections** (largest first):');
    expect(text).toContain('- `WAZ315` — City of Seattle — 1508 bytes\n');
    expect(text).toContain(
      (structured.notice as string).replaceAll('[', '\\[').replaceAll(']', '\\]'),
    );
    expect(text).not.toContain('.TODAY...');
    expect(bytes(JSON.stringify(structured))).toBeLessThanOrEqual(BUDGET);
    expect(bytes(text)).toBeLessThanOrEqual(BUDGET);
  });

  it('keeps the outline of the largest sampled ZFP under budget on both surfaces', async () => {
    const { structured, text } = await call(loadProduct('akq-zfp'), {});
    expect((structured.outline as unknown[]).length).toBe(67);
    expect(bytes(JSON.stringify(structured))).toBeLessThanOrEqual(BUDGET);
    expect(bytes(text)).toBeLessThanOrEqual(BUDGET);
  });

  it("returns exactly the section the outline notice's worked re-call names", async () => {
    const sewZfp = loadProduct('sew-zfp');
    const outlined = await call(sewZfp, {});
    const named = /sections:\["([^"]+)"\]/.exec(outlined.structured.notice as string)?.[1];
    expect(named).toBe('WAZ302');
    const row = (outlined.structured.outline as { name: string; bytes: number }[]).find(
      (entry) => entry.name === named,
    );
    expect(row).toBeDefined();
    expect(outlined.structured.notice).toContain(`(${row?.bytes} bytes)`);
    const frame = /returns the (\d+)-byte product header and closing lines/.exec(
      outlined.structured.notice as string,
    )?.[1];
    expect(frame).toBe('244');

    const selected = await call(sewZfp, { sections: [named] });
    const productText = selected.structured.productText as string;
    // The notice's sizes add up to what a selection returns.
    expect(bytes(productText)).toBe(Number(frame) + (row?.bytes ?? 0));
    expect(ugcLines(productText)).toEqual([`${named}-162300-`]);
    expect(selected.structured.outline).toBeUndefined();
    expect(selected.text).toContain(productText);
    expect(selected.structured.notice).toBe(
      `Returned 1 of 34 sections with the product header: ${named}. Omit sections for the whole product.`,
    );
    expect(selected.text).toContain(selected.structured.notice as string);
  });

  it('selects one zone segment, UGC line through $$, after the product header', async () => {
    const sewZfp = loadProduct('sew-zfp');
    const { structured } = await call(sewZfp, { sections: ['waz315'] });
    const productText = structured.productText as string;

    expect(
      productText.startsWith(
        sewZfp.productText.slice(0, sewZfp.productText.indexOf('WAZ315-')).trimEnd(),
      ),
    ).toBe(true);
    const segmentStart = sewZfp.productText.indexOf('WAZ315-162300-');
    const segmentEnd = sewZfp.productText.indexOf('$$', segmentStart) + 2;
    expect(productText.endsWith(sewZfp.productText.slice(segmentStart, segmentEnd))).toBe(true);
    expect(ugcLines(productText)).toEqual(['WAZ315-162300-']);
  });

  it('selects a segment by a zone inside a UGC range or a multi-prefix UGC line', async () => {
    const key = await call(loadProduct('key-zfp'), { sections: ['FLZ077'] });
    expect(ugcLines(key.structured.productText as string)).toEqual(['FLZ076>078-162145-']);
    expect(key.structured.notice).toBe(
      'Returned 1 of 1 sections with the product header: FLZ076>078. Omit sections for the whole product.',
    );

    const otx = await call(loadProduct('otx-zfp'), { sections: ['WAZ037'] });
    expect(ugcLines(otx.structured.productText as string)).toEqual(['IDZ001-WAZ037-162300-']);
    expect(otx.structured.notice).toBe(
      'Returned 1 of 14 sections with the product header: IDZ001, WAZ037. Omit sections for the whole product.',
    );
  });

  it('selects a segment by a zone on the wrapped second line of a UGC line', async () => {
    const { structured } = await call(loadProduct('lot-hwo'), { sections: ['INZ019'] });
    const productText = structured.productText as string;
    expect(productText).toContain(
      'ILZ003>006-008-010>013-019>021-023-032-033-039-103>108-INZ001-002-\n010-011-019-170800-',
    );
    expect(productText).not.toContain('LMZ740>745');
    // Every zone of both UGC lines is parsed into the segment's name.
    expect(structured.notice).toBe(
      'Returned 1 of 2 sections with the product header: ILZ003>006, ILZ008, ILZ010>013, ILZ019>021, ILZ023, ILZ032, ILZ033, ILZ039, ILZ103>108, INZ001, INZ002, INZ010, INZ011, INZ019. Omit sections for the whole product.',
    );
  });

  it('returns the header and the whole named AFD section, case-insensitively', async () => {
    const boxAfd = loadProduct('box-afd');
    const { structured, text } = await call(boxAfd, { sections: ['discussion'] });
    const productText = structured.productText as string;

    const start = boxAfd.productText.indexOf('.DISCUSSION...');
    const end = boxAfd.productText.indexOf('.AVIATION /12Z');
    expect(productText).toContain(boxAfd.productText.slice(start, end).trimEnd());
    // The product's closing lines (here the per-section forecaster credits) follow the selection.
    expect(
      productText.endsWith('$$\n\nDISCUSSION...Hrencecin\nAVIATION...Frank\nMARINE...Hrencecin'),
    ).toBe(true);
    // The product header, verbatim, opens the selection.
    const header = boxAfd.productText
      .slice(0, boxAfd.productText.indexOf('.WHAT HAS CHANGED'))
      .trimEnd();
    expect(header.endsWith('759 AM EDT Fri Oct 16 2026')).toBe(true);
    expect(productText.startsWith(`${header}\n\n.DISCUSSION...`)).toBe(true);
    expect(productText).not.toContain('.KEY MESSAGES...');
    expect(productText).not.toContain('.AVIATION');
    expect(structured.notice).toBe(
      'Returned 1 of 6 sections with the product header: DISCUSSION. Omit sections for the whole product.',
    );
    expect(text).toContain(
      (structured.notice as string).replaceAll('[', '\\[').replaceAll(']', '\\]'),
    );
  });

  it('returns several named sections in product order', async () => {
    const { structured } = await call(loadProduct('box-afd'), {
      sections: ['MARINE', 'key messages'],
    });
    const productText = structured.productText as string;
    expect(productText.indexOf('.KEY MESSAGES...')).toBeGreaterThan(-1);
    expect(productText.indexOf('.KEY MESSAGES...')).toBeLessThan(productText.indexOf('.MARINE...'));
    expect(structured.notice).toBe(
      'Returned 2 of 6 sections with the product header: KEY MESSAGES; MARINE. Omit sections for the whole product.',
    );
  });

  it('fails with unknown_section naming the available sections', async () => {
    const { result, text } = await call(loadProduct('box-afd'), { sections: ['NOPE', 'AVIATION'] });
    const message =
      'No section of the BOX AFD matches "NOPE". Available sections: "WHAT HAS CHANGED", "KEY MESSAGES", "DISCUSSION", "AVIATION", "MARINE", "BOX WATCHES/WARNINGS/ADVISORIES".';
    const hint =
      'Re-call with names from the available sections this error lists, or omit sections to get the whole product (or its outline when it is too large).';

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        message,
        data: {
          reason: 'unknown_section',
          unmatched: ['NOPE'],
          available: [
            'WHAT HAS CHANGED',
            'KEY MESSAGES',
            'DISCUSSION',
            'AVIATION',
            'MARINE',
            'BOX WATCHES/WARNINGS/ADVISORIES',
          ],
          recovery: { hint },
        },
      },
    });
    expect(text).toContain(message);
    expect(text).toContain(`Recovery: ${hint}`);
  });

  it('lists each zone segment with its area name when unknown_section fails on a ZFP', async () => {
    const { result, text } = await call(loadProduct('sew-zfp'), { sections: ['Seattle'] });
    expect(result.isError).toBe(true);
    expect(text).toContain('"WAZ315" (City of Seattle)');
    const { data } = (
      result.structuredContent as {
        error: { data: { reason: string; unmatched: string[]; available: string[] } };
      }
    ).error;
    expect(data.reason).toBe('unknown_section');
    expect(data.unmatched).toEqual(['Seattle']);
    expect(data.available).toHaveLength(34);
    expect(data.available).toContain('WAZ315');
  });

  it('says a neighboring office can file a fire zone when unknown_section fails on an FWF, and only then (issue #103)', async () => {
    const neighbor =
      "A few fire weather zones have their forecast in a neighboring office's FWF instead.";
    const zfp = loadProduct('sew-zfp');
    const mocked = { ...zfp, productCode: 'FWF' };

    const fwf = await call(mocked, { product_type: 'FWF', sections: ['WAZ999'] });
    expect(fwf.result.isError).toBe(true);
    expect(fwf.text).toContain('FWF matches "WAZ999". Available sections: "WAZ');
    expect(fwf.text).toContain(`). ${neighbor}`);

    const other = await call(zfp, { product_type: 'ZFP', sections: ['WAZ999'] });
    expect(other.result.isError).toBe(true);
    expect(other.text).not.toContain('neighboring');
  });

  it('fails with unknown_section when the product has no sections at all', async () => {
    const flat: OfficeDiscussionResult = {
      ...loadProduct('box-afd'),
      productText: 'FXUS61 KBOX 161159\nAFDBOX\n\nNo headers in this product.',
    };
    const { result, text } = await call(flat, { sections: ['DISCUSSION'] });
    const message =
      'No section of the BOX AFD matches "DISCUSSION". This product has no sections to select; omit sections to get it whole.';
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        message,
        data: { reason: 'unknown_section', unmatched: ['DISCUSSION'], available: [] },
      },
    });
    expect(text).toContain(message);
  });

  it('returns an under-budget AFD matching the wire fixture on both surfaces', async () => {
    const wire = JSON.parse(
      readFileSync(new URL('../fixtures/products/sew-afd.wire.json', import.meta.url), 'utf8'),
    ) as { structuredContent: OfficeDiscussionResult; content: unknown[] };
    const { result } = await call(wire.structuredContent, {});
    expect(result.structuredContent).toEqual(wire.structuredContent);
    expect(result.content).toEqual(wire.content);
  });

  it.each([[[]], [['']], [['   ', '']]])('treats sections %j as omitted', async (sections) => {
    const wire = JSON.parse(
      readFileSync(new URL('../fixtures/products/sew-afd.wire.json', import.meta.url), 'utf8'),
    ) as { structuredContent: OfficeDiscussionResult; content: unknown[] };
    const afd = await call(wire.structuredContent, { sections });
    expect(afd.result.structuredContent).toEqual(wire.structuredContent);
    expect(afd.result.content).toEqual(wire.content);

    const zfp = await call(loadProduct('sew-zfp'), { sections });
    expect(zfp.structured.outline).toHaveLength(34);
    expect(zfp.structured.productText).toBeUndefined();
  });

  it.each([
    ['afc-afd', 'whole'],
    ['akq-zfp', 'outline'],
    ['box-afd', 'whole'],
    ['key-zfp', 'whole'],
    ['lot-hwo', 'whole'],
    ['lox-afd', 'whole'],
    ['otx-zfp', 'whole'],
    ['sew-zfp', 'outline'],
    ['slc-afd', 'whole'],
    ['bis-fwf', 'outline'],
    ['riw-fwf', 'outline'],
    ['twc-fwf', 'whole'],
    ['oun-sps', 'whole'],
    ['dvn-sps', 'whole'],
  ])('serves fixture %s as %s', async (name, arm) => {
    const product = loadProduct(name);
    const { structured, text } = await call(product, {});
    if (arm === 'whole') {
      expect(structured.productText).toBe(product.productText);
      expect(structured.outline).toBeUndefined();
      expect(structured.notice).toBeUndefined();
    } else {
      expect(structured.productText).toBeUndefined();
      expect((structured.outline as unknown[]).length).toBeGreaterThan(1);
      expect(text).toContain(
        (structured.notice as string).replaceAll('[', '\\[').replaceAll(']', '\\]'),
      );
    }
  });

  describe('FWF — fire weather zone segments (issue #67)', () => {
    it('outlines an over-budget FWF with a row per fire weather zone line', async () => {
      const riw = loadProduct('riw-fwf');
      const { structured, text } = await call(riw, {});

      expect(structured.productText).toBeUndefined();
      expect(structured).toMatchObject({ productCode: 'FWF', issuingOffice: 'KRIW' });
      const outline = structured.outline as { name: string; label?: string; bytes: number }[];
      expect(outline).toHaveLength(19);
      // A segment's size is its UGC line through its closing $$, measured from the fixture.
      const start = riw.productText.indexOf('WYZ281-240945-');
      const segmentBytes = bytes(
        riw.productText.slice(start, riw.productText.indexOf('$$', start) + 2),
      );
      expect(outline).toContainEqual({
        name: 'WYZ281',
        label: 'Johnson County/Casper BLM',
        bytes: segmentBytes,
      });
      expect(outline[0]).toEqual({
        name: 'WYZ416',
        label: 'West Wind River Mountains/East Zone Bridger Teton NF',
        bytes: 3459,
      });
      expect(structured.notice).toBe(
        'This FWF is 61685 bytes, over the 24000-byte response budget, so its 19 sections are outlined instead of returned. Re-call with the same office and product_type plus sections:["WYZ416"] to get that section (3459 bytes) with the product header. A selection returns the 1968-byte product header and closing lines plus every section it names whole, so add up the listed sizes before naming several.',
      );
      expect(text).toContain(
        (structured.notice as string).replaceAll('[', '\\[').replaceAll(']', '\\]'),
      );
      expect(text).toContain(`- \`WYZ281\` — Johnson County/Casper BLM — ${segmentBytes} bytes\n`);
      expect(bytes(JSON.stringify(structured))).toBeLessThanOrEqual(BUDGET);
      expect(bytes(text)).toBeLessThanOrEqual(BUDGET);
    });

    it("returns exactly the segment the FWF outline notice's worked re-call names", async () => {
      const riw = loadProduct('riw-fwf');
      const outlined = await call(riw, {});
      const notice = outlined.structured.notice as string;
      const named = /sections:\["([^"]+)"\]/.exec(notice)?.[1] as string;
      const row = (outlined.structured.outline as { name: string; bytes: number }[]).find(
        (entry) => entry.name === named,
      );
      const frame = Number(/returns the (\d+)-byte product header/.exec(notice)?.[1]);

      const selected = await call(riw, { sections: [named] });
      const productText = selected.structured.productText as string;
      expect(bytes(productText)).toBe(frame + (row?.bytes ?? Number.NaN));
      expect(ugcLines(productText)).toEqual([`${named}-240945-`]);
      expect(bytes(JSON.stringify(selected.structured))).toBeLessThanOrEqual(BUDGET);
    });

    it('selects the Red Flag zone: header with its discussion, then that segment through $$', async () => {
      const riw = loadProduct('riw-fwf');
      const { structured, text } = await call(riw, { sections: ['wyz281'] });
      const productText = structured.productText as string;

      const header = riw.productText.slice(0, riw.productText.indexOf('WYZ280-240945-')).trimEnd();
      expect(header).toContain('.DISCUSSION...');
      expect(header).toContain('RED FLAG WARNING FOR ZONE 281');
      const start = riw.productText.indexOf('WYZ281-240945-');
      const segment = riw.productText.slice(start, riw.productText.indexOf('$$', start) + 2);
      expect(productText).toBe(`${header}\n\n${segment}`);
      expect(ugcLines(productText)).toEqual(['WYZ281-240945-']);
      expect(structured.outline).toBeUndefined();
      expect(structured.notice).toBe(
        'Returned 1 of 19 sections with the product header: WYZ281. Omit sections for the whole product.',
      );
      expect(text).toContain(`\`\`\`text\n${productText}\n\`\`\``);
    });

    it('selects an FWF segment by a zone inside a UGC range', async () => {
      const { structured } = await call(loadProduct('bis-fwf'), { sections: ['NDZ012'] });
      expect(ugcLines(structured.productText as string)).toEqual(['NDZ003>005-011>013-231015-']);
      expect(structured.notice).toBe(
        'Returned 1 of 14 sections with the product header: NDZ003>005, NDZ011>013. Omit sections for the whole product.',
      );
    });

    it('returns an under-budget FWF whole', async () => {
      const twc = loadProduct('twc-fwf');
      const { structured, text } = await call(twc, {});
      expect(structured.productText).toBe(twc.productText);
      expect(structured.outline).toBeUndefined();
      expect(structured.notice).toBeUndefined();
      expect(text).toContain(`\`\`\`text\n${twc.productText}\n\`\`\``);
    });
  });

  it('measures the fenced content[0] against the budget, not just the JSON', async () => {
    // A long backtick run lengthens both fences but costs the JSON nothing, so only
    // the rendered surface (fence included) crosses the budget here.
    const box = loadProduct('box-afd');
    const run = '`'.repeat(3_000);
    const productText = `FXUS61 KBOX 161159\nAFDBOX\n\n.DISCUSSION...\n${run}\n\n&&\n\n.AVIATION...\n${'Forecast reasoning text. '.repeat(800)}\n\n$$`;
    const product: OfficeDiscussionResult = { ...box, productText };
    const fence = '`'.repeat(3_001);
    const rendered = `## ${box.productName} (AFD)\n**Office:** ${box.issuingOffice} | **Issued:** ${box.issuanceTime} | **WMO ID:** ${box.wmoCollectiveId}\n\n${fence}text\n${productText}\n${fence}`;
    expect(bytes(JSON.stringify(product))).toBeLessThanOrEqual(BUDGET);
    expect(bytes(rendered)).toBeGreaterThan(BUDGET);

    const { structured, text } = await call(product, {});
    expect(structured.productText).toBeUndefined();
    expect(structured.outline).toEqual([
      { name: 'AVIATION', bytes: 20_013 },
      { name: 'DISCUSSION', bytes: 3_019 },
    ]);
    expect(structured.notice).toContain(
      `This AFD is ${bytes(rendered)} bytes, over the 24000-byte`,
    );
    // The outline arm renders no fence.
    expect(text).not.toContain('```');
  });

  it('returns a product with fewer than two sections whole at any size', async () => {
    const key = loadProduct('key-zfp');
    const body = `${'.TODAY...Sunny and warm. '.repeat(1_200)}\n$$`;
    const oversized: OfficeDiscussionResult = {
      ...key,
      productText: `${key.productText.slice(0, key.productText.indexOf('$$'))}${body}`,
    };
    expect(bytes(oversized.productText)).toBeGreaterThan(BUDGET);

    const { structured, text } = await call(oversized, {});
    expect(structured.productText).toBe(oversized.productText);
    expect(structured.outline).toBeUndefined();
    expect(structured.notice).toBeUndefined();
    expect(text).toContain(oversized.productText);
  });

  it('bounds sections at 100 entries of up to 200 characters', () => {
    const parse = (sections: string[]) =>
      getOfficeDiscussionTool.input.safeParse({ office: 'SEW', sections }).success;
    expect(parse(Array.from({ length: 100 }, () => 'WAZ315'))).toBe(true);
    expect(parse(Array.from({ length: 101 }, () => 'WAZ315'))).toBe(false);
    expect(parse(['A'.repeat(200)])).toBe(true);
    expect(parse(['A'.repeat(201)])).toBe(false);
  });

  it('names no section in the notice when none fits the budget', async () => {
    const hugeSection = (name: string) =>
      `.${name}...\n${'Forecast reasoning text. '.repeat(1_100)}\n\n&&`;
    const product: OfficeDiscussionResult = {
      ...loadProduct('box-afd'),
      productText: `FXUS61 KBOX 161159\nAFDBOX\n\n${hugeSection('DISCUSSION')}\n\n${hugeSection('AVIATION')}\n\n$$`,
    };
    const { structured } = await call(product, {});
    expect(structured.outline).toEqual([
      { name: 'DISCUSSION', bytes: 27519 },
      { name: 'AVIATION', bytes: 27517 },
    ]);
    expect(structured.notice).toBe(
      'This AFD is 55254 bytes, over the 24000-byte response budget, so its 2 sections are outlined instead of returned. No single section fits the budget (the smallest is 27517 bytes); a sections:[...] selection still returns whole at any size.',
    );
  });

  describe('marine text forecasts (issue #86)', () => {
    it.each([
      ['lot-nsh', 'LMZ742', 'LMZ740>743-280415-'],
      ['ls-glf', 'LSZ162', 'LSZ162-280900-'],
      ['alu-cwf', 'PKZ750', 'PKZ750-281445-'],
      ['gum-cwf', 'PMZ153', 'PMZ151>154-280900-'],
      ['ppg-cwf', 'PSZ157', 'PSZ152-154>159-281415-'],
      ['nt4-off', 'GMZ040', 'GMZ040-280715-'],
    ])('%s: sections [%s] returns the segment %s', async (name, zone, ugc) => {
      const { structured, text } = await call(loadProduct(name), { sections: [zone] });
      const productText = structured.productText as string;
      expect(ugcLines(productText)).toEqual([ugc]);
      expect(text).toContain(productText);
    });

    it('outlines an over-budget OFF with a row for every segment, on both surfaces', async () => {
      const nt5 = loadProduct('nt5-off');
      const { structured, text } = await call(nt5, {});
      const outline = structured.outline as { name: string; label?: string; bytes: number }[];

      expect(structured.productText).toBeUndefined();
      expect(outline).toHaveLength(27);
      expect(outline.map((row) => row.name).sort()).toEqual(
        partitionProduct(nt5.productText, 'OFF')
          .parts.map((part) => part.name)
          .sort(),
      );
      expect(structured.notice).toContain('This OFF is ');
      expect(text).toContain(
        `- \`AMZ075\` — ${outline.find((row) => row.name === 'AMZ075')?.label}`,
      );
      const textRows = text.split('\n').flatMap((line) => /^- `([^`]+)`/.exec(line)?.[1] ?? []);
      expect(textRows).toEqual(outline.map((row) => row.name));
      expect(bytes(JSON.stringify(structured))).toBeLessThanOrEqual(BUDGET);
      expect(bytes(text)).toBeLessThanOrEqual(BUDGET);
    });

    it('gives a synopsis segment no label in the outline or the unknown_section list', async () => {
      const alu = loadProduct('alu-cwf');
      const oversized: OfficeDiscussionResult = {
        ...alu,
        productText: `${alu.productText}\n${'PKZ999-281445-\nPadding waters-\n.TONIGHT...Calm.\n$$\n'.repeat(300)}`,
      };
      const outline = (await call(oversized, {})).structured.outline as {
        name: string;
        label?: string;
      }[];
      expect(outline.find((row) => row.name === 'PKZ199')).not.toHaveProperty('label');
      expect(outline.find((row) => row.name === 'PKZ750')?.label).toBe(
        'Sitkinak to Castle Cape out to 15 NM',
      );

      const { text } = await call(alu, { sections: ['NOPE'] });
      expect(text).toContain('"PKZ199", "PKZ750" (Sitkinak to Castle Cape out to 15 NM)');
    });

    it('names the expiry of a marine segment past its UGC expiry', async () => {
      const { structured } = await call(
        loadProduct('lot-nsh'),
        { sections: ['LMZ742'] },
        '2026-11-28T05:00:00Z',
      );
      expect(structured.notice).toBe(
        'The selected sections of this NSH expired at 2026-11-28T04:15Z and are no longer in effect; it is the newest NSH on file for LOT. Returned 1 of 2 sections with the product header: LMZ740>743. Omit sections for the whole product.',
      );
    });
  });

  describe('expired products (issue #79)', () => {
    const SPS_ALERTS =
      ' For Special Weather Statements in effect now, call nws_search_alerts with event ["Special Weather Statement"].';
    /** A two-segment ZFP: FLZ076 expires 2026-10-16T12:00Z, FLZ077 at 21:45Z. */
    const twoSegments: OfficeDiscussionResult = {
      ...loadProduct('key-zfp'),
      productText:
        'FPUS52 KKEY 160800\nZFPKEY\n\nZone Forecast Product\n\nFLZ076-161200-\nMonroe Upper Keys-\n.TODAY...Sunny.\n\n$$\n\nFLZ077-162145-\nMonroe Middle Keys-\n.TODAY...Sunny.\n\n$$\n',
    };

    it('names the expiry and the alert search for an expired SPS on both surfaces', async () => {
      const oun = loadProduct('oun-sps');
      const { result, structured, text } = await call(oun, {}, '2026-11-11T13:40:00Z');

      expect(result.isError).toBeFalsy();
      expect(structured.productText).toBe(oun.productText);
      expect(structured.notice).toBe(
        `This SPS expired at 2026-11-06T00:00Z and is no longer in effect; it is the newest SPS on file for OUN.${SPS_ALERTS}`,
      );
      expect(text).toContain(`> ${rendered(structured.notice)}`);
    });

    it('owes no notice for an SPS still in effect, up to its expiry minute', async () => {
      const dvn = loadProduct('dvn-sps');
      for (const now of ['2026-11-11T13:40:00Z', '2026-11-11T14:14:59.999Z']) {
        const { structured } = await call(dvn, {}, now);
        expect(structured.productText).toBe(dvn.productText);
        expect(structured.notice, now).toBeUndefined();
      }
      const { structured } = await call(dvn, {}, '2026-11-11T14:15:00Z');
      expect(structured.notice).toBe(
        `This SPS expired at 2026-11-11T14:15Z and is no longer in effect; it is the newest SPS on file for DVN.${SPS_ALERTS}`,
      );
    });

    it.each([
      ['lot-hwo', 'HWO', 'LOT', '2026-10-17T08:00Z'],
      ['key-zfp', 'ZFP', 'KEY', '2026-10-16T21:45Z'],
      ['twc-fwf', 'FWF', 'TWC', '2026-10-23T14:15Z'],
    ])(
      'names the expiry of an expired %s with no alert-search sentence',
      async (name, code, office, expiry) => {
        const product = loadProduct(name);
        const { structured, text } = await call(product, {}, '2026-11-11T13:40:00Z');

        expect(structured.productText).toBe(product.productText);
        expect(structured.notice).toBe(
          `This ${code} expired at ${expiry} and is no longer in effect; it is the newest ${code} on file for ${office}.`,
        );
        expect(text).toContain(`> ${rendered(structured.notice)}`);
        expect(text).not.toContain('nws_search_alerts');
      },
    );

    it('carries the expiry and the outline re-call in one notice for an expired over-budget ZFP', async () => {
      const sew = loadProduct('sew-zfp');
      const { structured, text } = await call(sew, {}, '2026-10-17T00:00:00Z');

      expect(structured.productText).toBeUndefined();
      expect(structured.outline as unknown[]).toHaveLength(34);
      expect(structured.notice).toBe(
        'This ZFP expired at 2026-10-16T23:00Z and is no longer in effect; it is the newest ZFP on file for SEW. This ZFP is 55764 bytes, over the 24000-byte response budget, so its 34 sections are outlined instead of returned. Re-call with the same office and product_type plus sections:["WAZ302"] to get that section (2106 bytes) with the product header. A selection returns the 244-byte product header and closing lines plus every section it names whole, so add up the listed sizes before naming several.',
      );
      expect(text).toContain(`> ${rendered(structured.notice)}`);
    });

    it('keeps the count notice beside the expiry for an expired selection', async () => {
      const { structured, text } = await call(
        loadProduct('sew-zfp'),
        { sections: ['WAZ315'] },
        '2026-10-17T00:00:00Z',
      );
      expect(ugcLines(structured.productText as string)).toEqual(['WAZ315-162300-']);
      expect(structured.notice).toBe(
        'The selected sections of this ZFP expired at 2026-10-16T23:00Z and are no longer in effect; it is the newest ZFP on file for SEW. Returned 1 of 34 sections with the product header: WAZ315. Omit sections for the whole product.',
      );
      expect(text).toContain(`> ${rendered(structured.notice)}`);
    });

    it('names the expiry of an over-budget product with one section, served whole', async () => {
      const key = loadProduct('key-zfp');
      const oversized: OfficeDiscussionResult = {
        ...key,
        productText: `${key.productText.slice(0, key.productText.indexOf('$$'))}${'.TODAY...Sunny and warm. '.repeat(1_200)}\n$$`,
      };
      const { structured } = await call(oversized, {}, '2026-10-16T21:45:00Z');
      expect(structured.productText).toBe(oversized.productText);
      expect(structured.notice).toBe(
        'This ZFP expired at 2026-10-16T21:45Z and is no longer in effect; it is the newest ZFP on file for KEY.',
      );
    });

    it('judges a selection on the selected segments only', async () => {
      const now = '2026-10-16T13:00:00Z';
      const count = (n: number, names: string) =>
        `Returned ${n} of 2 sections with the product header: ${names}. Omit sections for the whole product.`;

      // The whole product carries FLZ077, still in effect.
      expect((await call(twoSegments, {}, now)).structured.notice).toBeUndefined();
      expect((await call(twoSegments, { sections: ['FLZ076'] }, now)).structured.notice).toBe(
        `The selected sections of this ZFP expired at 2026-10-16T12:00Z and are no longer in effect; it is the newest ZFP on file for KEY. ${count(1, 'FLZ076')}`,
      );
      expect((await call(twoSegments, { sections: ['FLZ077'] }, now)).structured.notice).toBe(
        count(1, 'FLZ077'),
      );
      // The latest expiry among the selected segments decides.
      expect(
        (await call(twoSegments, { sections: ['FLZ076', 'FLZ077'] }, now)).structured.notice,
      ).toBe(count(2, 'FLZ076; FLZ077'));
      // Past both, the whole product has expired at the later one.
      expect((await call(twoSegments, {}, '2026-10-16T21:45:00Z')).structured.notice).toBe(
        'This ZFP expired at 2026-10-16T21:45Z and is no longer in effect; it is the newest ZFP on file for KEY.',
      );
    });

    it('resolves an expiry day across the year boundary against the issuance time', async () => {
      const newYear: OfficeDiscussionResult = {
        ...loadProduct('oun-sps'),
        issuanceTime: '2026-12-31T22:00:00+00:00',
        productText:
          'WWUS84 KOUN 312200\nSPSOUN\n\nSpecial Weather Statement\n\nOKZ025-010400-\nOklahoma OK-\n\nA strong thunderstorm.\n\n$$\n',
      };
      expect((await call(newYear, {}, '2027-01-01T03:59:00Z')).structured.notice).toBeUndefined();
      expect((await call(newYear, {}, '2027-01-01T04:00:00Z')).structured.notice).toBe(
        `This SPS expired at 2027-01-01T04:00Z and is no longer in effect; it is the newest SPS on file for OUN.${SPS_ALERTS}`,
      );
    });

    it('reads the expiry token on the wrapped second line of a UGC line', async () => {
      const { structured } = await call(
        loadProduct('lot-hwo'),
        { sections: ['INZ019'] },
        '2026-10-17T08:00:00Z',
      );
      expect(structured.notice).toMatch(
        /^The selected sections of this HWO expired at 2026-10-17T08:00Z and are no longer in effect; /,
      );
    });

    it('owes no expiry notice for an AFD or a product with no UGC line', async () => {
      const box = loadProduct('box-afd');
      const afd = await call(box, {}, '2027-06-01T00:00:00Z');
      expect(afd.structured.productText).toBe(box.productText);
      expect(afd.structured.notice).toBeUndefined();
      expect(
        (await call(box, { sections: ['DISCUSSION'] }, '2027-06-01T00:00:00Z')).structured.notice,
      ).toBe(
        'Returned 1 of 6 sections with the product header: DISCUSSION. Omit sections for the whole product.',
      );

      const noUgc: OfficeDiscussionResult = {
        ...loadProduct('oun-sps'),
        productText:
          'WWUS84 KOUN 052328\nSPSOUN\n\nSpecial Weather Statement\n\nNo zone line here.\n\n$$\n',
      };
      const sps = await call(noUgc, {}, '2027-06-01T00:00:00Z');
      expect(sps.structured.productText).toBe(noUgc.productText);
      expect(sps.structured.notice).toBeUndefined();
    });
  });

  describe('CLI, SRF, and TAF products (issue #126)', () => {
    it.each([
      ['sea-cli', 'KSEA', 'CLI', 'SEATTLE-TACOMA'],
      ['fai-cli', 'PAFA', 'CLI', 'FAIRBANKS'],
      ['bet-cli', 'PABE', 'CLI', 'BETHEL'],
      ['1v4-cli', 'K1V4', 'CLI', 'SAINT JOHNSBURY'],
      ['sea-taf', 'KSEA', 'TAF', 'KSEA 291124Z'],
      ['abe-taf-ak', 'PABE', 'TAF', 'PABE 291128Z'],
    ])('serves %s (%s %s) whole on both surfaces', async (fixture, office, type, snippet) => {
      const product = loadProduct(fixture);
      const { result, structured, text } = await call(product, { office, product_type: type });

      expect(result.isError).toBeFalsy();
      expect(structured.productText).toBe(product.productText);
      expect(structured.productText).toContain(snippet);
      expect(text).toContain(`\`\`\`text\n${product.productText}\n\`\`\``);
    });

    it.each([
      ['sea-cli', 'KSEA', 'CLI', 'TEMPERATURE'],
      ['sea-taf', 'KSEA', 'TAF', 'FM291900'],
    ])(
      'fails %s with sections as unknown_section stating no sections',
      async (fixture, office, type, section) => {
        const { result, text } = await call(loadProduct(fixture), {
          office,
          product_type: type,
          sections: [section],
        });
        const message = `No section of the ${office} ${type} matches "${section}". This product has no sections to select; omit sections to get it whole.`;
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.ValidationError,
            message,
            data: { reason: 'unknown_section', unmatched: [section], available: [] },
          },
        });
        expect(text).toContain(message);
      },
    );

    it('surfaces the 3-letter TAF collision disambiguation notice on both surfaces', async () => {
      const akTaf: OfficeDiscussionResult = {
        ...loadProduct('abe-taf-ak'),
        tafCollision: ['KABE', 'PABE'],
        olderProducts: { count: 73, oldestIssuanceTime: '2026-12-22T14:20:00+00:00' },
      };
      const { result, structured, text } = await call(akTaf, {
        office: 'ABE',
        product_type: 'TAF',
      });
      expect(result.isError).toBeFalsy();
      expect(structured.notice).toBe(
        '3-letter TAF code "ABE" carries forecasts for both KABE and PABE; pass the 4-character ICAO code (KABE or PABE) as office to select one. 73 older TAF products are on file (oldest issued 2026-12-22T14:20:00+00:00); pass issued_before "2026-12-29T11:28:00+00:00" to step back.',
      );
      expect(text).toContain(`> ${rendered(structured.notice)}`);
    });

    it('supports sections, expiry notices, and outline-on-overflow for SRF', async () => {
      const mlb = loadProduct('mlb-srf');
      const whole = await call(mlb, { office: 'MLB', product_type: 'SRF' });
      expect(whole.structured.productText).toBe(mlb.productText);
      expect(whole.structured.notice).toBeUndefined();

      const selected = await call(mlb, {
        office: 'MLB',
        product_type: 'SRF',
        sections: ['FLZ141'],
      });
      expect(ugcLines(selected.structured.productText as string)).toEqual([
        'FLZ141-347-447-292100-',
      ]);
      expect(selected.structured.notice).toBe(
        'Returned 1 of 3 sections with the product header: FLZ141, FLZ347, FLZ447. Omit sections for the whole product.',
      );

      const expired = await call(
        mlb,
        { office: 'MLB', product_type: 'SRF', sections: ['FLZ141'] },
        '2026-12-29T22:00:00Z',
      );
      expect(expired.structured.notice).toBe(
        'The selected sections of this SRF expired at 2026-12-29T21:00Z and are no longer in effect; it is the newest SRF on file for MLB. Returned 1 of 3 sections with the product header: FLZ141, FLZ347, FLZ447. Omit sections for the whole product.',
      );

      // BOX winter SRF is 21.4 KB; adding padding pushes it over the 24 KB outline budget.
      const box = loadProduct('box-srf');
      const oversizedBox: OfficeDiscussionResult = {
        ...box,
        productText: `${box.productText}\nMAZ099-292300-\nPadding Beaches MA-\n${'.TODAY...High surf. '.repeat(250)}\n$$\n`,
      };
      const outlined = await call(oversizedBox, { office: 'BOX', product_type: 'SRF' });
      expect(outlined.structured.productText).toBeUndefined();
      expect((outlined.structured.outline as unknown[]).length).toBeGreaterThan(10);
      expect(outlined.structured.notice).toContain('This SRF is ');
    });
  });

  describe('issued_before historical step-back (issue #125)', () => {
    it.each(['', '   '])('treats blank issued_before %j as omitted', async (blank) => {
      const box = loadProduct('box-afd');
      const { result } = await call(box, { office: 'BOX', issued_before: blank });
      expect(result.isError).toBeFalsy();
      expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('BOX', 'AFD', expect.anything());
    });

    it.each([
      '2026-12-29',
      '2026-12-29T11:00Z',
      '2026-12-29T11:00:00',
      '2026-12-29T11:00:00.1234567Z',
      '2026-02-30T12:00:00Z',
      '2026-12-29T12:00:00+25:00',
      'yesterday',
    ])(
      'rejects malformed or invalid issued_before %j as invalid_timestamp without calling service',
      async (bad) => {
        const result = await runToolContract(getOfficeDiscussionTool, {
          office: 'SEW',
          issued_before: bad,
        } as never);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.ValidationError,
            data: { reason: 'invalid_timestamp', issued_before: bad },
          },
        });
        expect(mockGetOfficeDiscussion).not.toHaveBeenCalled();
      },
    );

    it('parses valid issued_before forms (offsets, whitespace, lowercase) and forwards to service', async () => {
      const box = loadProduct('box-afd');
      await call(box, { office: 'BOX', issued_before: ' 2026-12-29t03:00:00-0800 ' });
      expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('BOX', 'AFD', expect.anything(), {
        issuedBefore: {
          epochMs: Date.parse('2026-12-29T11:00:00Z'),
          text: '2026-12-29T03:00:00-08:00',
        },
      });
    });

    it('includes older-products count and oldest issuanceTime in notice (singular & plural)', async () => {
      const box = loadProduct('box-afd');
      const oneOlder = await call(
        { ...box, olderProducts: { count: 1, oldestIssuanceTime: '2026-10-15T10:00:00+00:00' } },
        {},
      );
      expect(oneOlder.structured.notice).toBe(
        `1 older AFD is on file (oldest issued 2026-10-15T10:00:00+00:00); pass issued_before "${box.issuanceTime}" to read it.`,
      );
      expect(oneOlder.text).toContain(`> ${rendered(oneOlder.structured.notice)}`);

      const manyOlder = await call(
        { ...box, olderProducts: { count: 27, oldestIssuanceTime: '2026-10-09T10:00:00+00:00' } },
        {},
      );
      expect(manyOlder.structured.notice).toBe(
        `27 older AFD products are on file (oldest issued 2026-10-09T10:00:00+00:00); pass issued_before "${box.issuanceTime}" to step back.`,
      );
    });

    it('drops "newest" wording from expiryNotice when issued_before is set (whole and sections)', async () => {
      const oun = loadProduct('oun-sps');
      const whole = await call(
        oun,
        { issued_before: '2026-11-10T00:00:00Z' },
        '2026-11-11T13:40:00Z',
      );
      expect(whole.structured.notice).toBe(
        'This SPS expired at 2026-11-06T00:00Z and is no longer in effect.',
      );

      const sew = loadProduct('sew-zfp');
      const sel = await call(
        sew,
        { sections: ['WAZ315'], issued_before: '2026-10-17T00:00:00Z' },
        '2026-10-17T00:00:00Z',
      );
      expect(sel.structured.notice).toBe(
        'The selected sections of this ZFP expired at 2026-10-16T23:00Z and are no longer in effect. Returned 1 of 34 sections with the product header: WAZ315. Omit sections for the whole product.',
      );
      expect(sel.structured.notice).not.toContain('newest');
    });

    it('preserves issued_before in the outline re-call notice', async () => {
      const sew = loadProduct('sew-zfp');
      const outlined = await call(sew, { issued_before: '2026-10-16T12:00:00Z' });
      expect(outlined.structured.productText).toBeUndefined();
      expect(outlined.structured.notice).toBe(
        'This ZFP is 55764 bytes, over the 24000-byte response budget, so its 34 sections are outlined instead of returned. Re-call with the same office, product_type, and issued_before ("2026-10-16T12:00:00Z") plus sections:["WAZ302"] to get that section (2106 bytes) with the product header. A selection returns the 244-byte product header and closing lines plus every section it names whole, so add up the listed sizes before naming several.',
      );

      // Also preserves issued_before when no single section fits the budget.
      const hugeSection = (name: string) =>
        `.${name}...\n${'Forecast reasoning text. '.repeat(1_100)}\n\n&&`;
      const huge: OfficeDiscussionResult = {
        ...loadProduct('box-afd'),
        productText: `FXUS61 KBOX 161159\nAFDBOX\n\n${hugeSection('DISCUSSION')}\n\n${hugeSection('AVIATION')}\n\n$$`,
      };
      const hugeOut = await call(huge, { issued_before: '2026-10-17T00:00:00Z' });
      expect(hugeOut.structured.notice).toContain('issued_before ("2026-10-17T00:00:00Z")');
    });
  });
});
