/**
 * @fileoverview Extended tests for nws_get_office_discussion: enrichment, edge cases, format.
 * @module tests/tools/office-discussion-extended
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfficeDiscussionResult } from '@/services/nws/nws-service.js';

const mockGetOfficeDiscussion = vi.fn<() => Promise<OfficeDiscussionResult>>();

vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => ({ getOfficeDiscussion: mockGetOfficeDiscussion }),
}));

const { getOfficeDiscussionTool } = await import(
  '@/mcp-server/tools/definitions/get-office-discussion.tool.js'
);

const baseResult: OfficeDiscussionResult = {
  issuanceTime: '2026-05-30T10:33:00+00:00',
  issuingOffice: 'KSEW',
  productCode: 'AFD',
  productName: 'Area Forecast Discussion',
  productText:
    'FXUS66 KSEW 301033\nAFDSEW\n\nArea Forecast Discussion\nNWS Seattle WA\n.SYNOPSIS...\nDry pattern continues.',
  wmoCollectiveId: 'FXUS66',
};

describe('nws_get_office_discussion extended', () => {
  beforeEach(() => {
    mockGetOfficeDiscussion.mockReset();
  });

  describe('handler — normalization', () => {
    it('trims whitespace from office before calling service', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
      const input = getOfficeDiscussionTool.input.parse({ office: '  sew  ' });
      await getOfficeDiscussionTool.handler(input, ctx);

      expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('SEW', 'AFD', ctx);
    });

    it('falls back to the AFD default for a blank product_type (issue #46)', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);

      const result = await runToolContract(getOfficeDiscussionTool, {
        office: 'SEW',
        product_type: '',
      } as never);

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ productCode: 'AFD' });
      const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
      expect(text).toContain('Area Forecast Discussion (AFD)');
      expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('SEW', 'AFD', expect.anything());
    });

    it('still rejects an unknown product_type at the schema', () => {
      expect(() =>
        getOfficeDiscussionTool.input.parse({ office: 'SEW', product_type: 'RFD' }),
      ).toThrow();
    });

    it('reads a product_type in lower case as the type it names', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);

      const result = await runToolContract(getOfficeDiscussionTool, {
        office: 'SEW',
        product_type: 'afd',
      } as never);

      expect(result.isError).toBeFalsy();
      expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('SEW', 'AFD', expect.anything());
    });

    it('passes all valid product_type values to service', async () => {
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
        mockGetOfficeDiscussion.mockResolvedValueOnce({ ...baseResult, productCode: type });

        const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
        const input = getOfficeDiscussionTool.input.parse({ office: 'SEW', product_type: type });
        const result = await getOfficeDiscussionTool.handler(input, ctx);

        expect(mockGetOfficeDiscussion).toHaveBeenCalledWith('SEW', type, ctx);
        expect(result.productCode).toBe(type);
      }
    });
  });

  describe('handler — output shape', () => {
    it('returns all required fields', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
      const input = getOfficeDiscussionTool.input.parse({ office: 'SEW' });
      const result = await getOfficeDiscussionTool.handler(input, ctx);

      expect(result).toMatchObject({
        issuanceTime: '2026-05-30T10:33:00+00:00',
        issuingOffice: 'KSEW',
        productCode: 'AFD',
        productName: 'Area Forecast Discussion',
        wmoCollectiveId: 'FXUS66',
      });
      expect(result.productText).toContain('SYNOPSIS');
    });

    it('logs at info level on success (no crash)', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);
      const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
      const input = getOfficeDiscussionTool.input.parse({ office: 'BOU' });
      await expect(getOfficeDiscussionTool.handler(input, ctx)).resolves.toBeDefined();
    });
  });

  describe('wire output — under budget, no sections', () => {
    it('returns the whole product on both surfaces with no outline or notice', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);

      const result = await runToolContract(getOfficeDiscussionTool, { office: 'SEW' });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        issuanceTime: '2026-05-30T10:33:00+00:00',
        issuingOffice: 'KSEW',
        productCode: 'AFD',
        productName: 'Area Forecast Discussion',
        productText:
          'FXUS66 KSEW 301033\nAFDSEW\n\nArea Forecast Discussion\nNWS Seattle WA\n.SYNOPSIS...\nDry pattern continues.',
        wmoCollectiveId: 'FXUS66',
      });
      // The product text sits in one fenced block after the heading and metadata
      // lines, so a CommonMark client renders it verbatim (issue #62).
      expect(result.content).toEqual([
        {
          type: 'text',
          text: '## Area Forecast Discussion (AFD)\n**Office:** KSEW | **Issued:** 2026-05-30T10:33:00+00:00 | **WMO ID:** FXUS66\n\n```text\nFXUS66 KSEW 301033\nAFDSEW\n\nArea Forecast Discussion\nNWS Seattle WA\n.SYNOPSIS...\nDry pattern continues.\n```',
        },
      ]);
    });
  });

  describe('wire output — sections selection', () => {
    it('fences the selected text and keeps the notice as its own block', async () => {
      mockGetOfficeDiscussion.mockResolvedValueOnce(baseResult);

      const result = await runToolContract(getOfficeDiscussionTool, {
        office: 'SEW',
        sections: ['synopsis'],
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        issuanceTime: '2026-05-30T10:33:00+00:00',
        issuingOffice: 'KSEW',
        productCode: 'AFD',
        productName: 'Area Forecast Discussion',
        productText:
          'FXUS66 KSEW 301033\nAFDSEW\n\nArea Forecast Discussion\nNWS Seattle WA\n\n.SYNOPSIS...\nDry pattern continues.',
        wmoCollectiveId: 'FXUS66',
        notice:
          'Returned 1 of 1 sections with the product header: SYNOPSIS. Omit sections for the whole product.',
      });
      expect(result.content).toEqual([
        {
          type: 'text',
          text: '## Area Forecast Discussion (AFD)\n**Office:** KSEW | **Issued:** 2026-05-30T10:33:00+00:00 | **WMO ID:** FXUS66\n\n```text\nFXUS66 KSEW 301033\nAFDSEW\n\nArea Forecast Discussion\nNWS Seattle WA\n\n.SYNOPSIS...\nDry pattern continues.\n```',
        },
        // The enrichment notice block is the framework's, unchanged by the fence.
        {
          type: 'text',
          text: '\n\n> Returned 1 of 1 sections with the product header: SYNOPSIS. Omit sections for the whole product.',
        },
      ]);
    });
  });

  describe('format', () => {
    it('renders product name, code, issuing office, and WMO ID in header', () => {
      const blocks = getOfficeDiscussionTool.format!(baseResult);
      const t = (blocks[0] as { type: 'text'; text: string }).text;

      expect(t).toContain('## Area Forecast Discussion (AFD)');
      expect(t).toContain('KSEW');
      expect(t).toContain('FXUS66');
      expect(t).toContain('2026-05-30T10:33:00+00:00');
    });

    it('renders full product text verbatim', () => {
      const blocks = getOfficeDiscussionTool.format!(baseResult);
      const t = (blocks[0] as { type: 'text'; text: string }).text;

      expect(t).toContain('SYNOPSIS');
      expect(t).toContain('Dry pattern continues');
    });

    it('renders HWO product name correctly', () => {
      const hwoResult: OfficeDiscussionResult = {
        ...baseResult,
        productCode: 'HWO',
        productName: 'Hazardous Weather Outlook',
        wmoCollectiveId: 'FLUS44',
      };
      const blocks = getOfficeDiscussionTool.format!(hwoResult);
      const t = (blocks[0] as { type: 'text'; text: string }).text;
      expect(t).toContain('## Hazardous Weather Outlook (HWO)');
      expect(t).toContain('FLUS44');
    });

    it('renders outline rows, labelled and unlabelled, in place of product text', () => {
      const { productText: _text, ...metadata } = baseResult;
      const blocks = getOfficeDiscussionTool.format!({
        ...metadata,
        productCode: 'ZFP',
        productName: 'Zone Forecast Product',
        outline: [
          { name: 'WAZ315', label: 'City of Seattle', bytes: 2106 },
          { name: 'FLZ076>078, IDZ001', bytes: 1869 },
        ],
      });
      const t = (blocks[0] as { type: 'text'; text: string }).text;
      expect(t).toBe(
        '## Zone Forecast Product (ZFP)\n**Office:** KSEW | **Issued:** 2026-05-30T10:33:00+00:00 | **WMO ID:** FXUS66\n\n**2 sections** (largest first):\n\n- `WAZ315` — City of Seattle — 2106 bytes\n- `FLZ076>078, IDZ001` — 1869 bytes',
      );
    });

    it('renders a selection exactly like a whole product', () => {
      const selection = {
        ...baseResult,
        productText: 'AFDSEW\n\n.SYNOPSIS...\nDry pattern continues.',
      };
      const t = (getOfficeDiscussionTool.format!(selection)[0] as { type: 'text'; text: string })
        .text;
      expect(t).toBe(
        '## Area Forecast Discussion (AFD)\n**Office:** KSEW | **Issued:** 2026-05-30T10:33:00+00:00 | **WMO ID:** FXUS66\n\n```text\nAFDSEW\n\n.SYNOPSIS...\nDry pattern continues.\n```',
      );
    });

    it('sizes the fence one past the longest backtick run, so nothing inside closes it', () => {
      const productText =
        'AFDSEW\n```\n.SYNOPSIS...\nRun of seven: ```````.\n~~~\n   ```\nDry pattern continues.';
      const t = (
        getOfficeDiscussionTool.format!({ ...baseResult, productText })[0] as {
          type: 'text';
          text: string;
        }
      ).text;
      const fence = '`'.repeat(8);
      expect(t).toBe(
        `## Area Forecast Discussion (AFD)\n**Office:** KSEW | **Issued:** 2026-05-30T10:33:00+00:00 | **WMO ID:** FXUS66\n\n${fence}text\n${productText}\n${fence}`,
      );
      // Only the opening and closing lines are fences of that length.
      expect(t.split('\n').filter((line) => line.startsWith(fence))).toEqual([
        `${fence}text`,
        fence,
      ]);
    });

    it('renders empty product text as an empty fenced block', () => {
      const emptyText: OfficeDiscussionResult = { ...baseResult, productText: '' };
      const blocks = getOfficeDiscussionTool.format!(emptyText);
      const t = (blocks[0] as { type: 'text'; text: string }).text;
      expect(t).toBe(
        '## Area Forecast Discussion (AFD)\n**Office:** KSEW | **Issued:** 2026-05-30T10:33:00+00:00 | **WMO ID:** FXUS66\n\n```text\n\n```',
      );
    });

    it('keeps NWS "$$" and "&&" terminators verbatim inside the fence', () => {
      const productText = 'AFDSEW\n.SYNOPSIS...\nDry.\n\n&&\n\n$$\n\n$&$1';
      const t = (
        getOfficeDiscussionTool.format!({ ...baseResult, productText })[0] as {
          type: 'text';
          text: string;
        }
      ).text;
      expect(t.endsWith(`\`\`\`text\n${productText}\n\`\`\``)).toBe(true);
    });
  });

  describe('error propagation', () => {
    it('propagates no_products error when service throws', async () => {
      const err = new Error('No HWO products found for office "KSEW"');
      mockGetOfficeDiscussion.mockRejectedValueOnce(err);

      const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
      const input = getOfficeDiscussionTool.input.parse({ office: 'SEW', product_type: 'HWO' });
      await expect(getOfficeDiscussionTool.handler(input, ctx)).rejects.toThrow('No HWO products');
    });

    it('propagates service-level errors from unexpected upstream failures', async () => {
      const err = new Error('Unexpected failure');
      mockGetOfficeDiscussion.mockRejectedValueOnce(err);

      const ctx = createMockContext({ tenantId: 'test', errors: getOfficeDiscussionTool.errors });
      const input = getOfficeDiscussionTool.input.parse({ office: 'SEW' });
      await expect(getOfficeDiscussionTool.handler(input, ctx)).rejects.toThrow(
        'Unexpected failure',
      );
    });
  });
});
