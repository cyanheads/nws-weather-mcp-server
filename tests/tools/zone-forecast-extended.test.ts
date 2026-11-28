/**
 * @fileoverview Extended tests for nws_get_zone_forecast: edge cases, sparse payloads, format.
 * @module tests/tools/zone-forecast-extended
 */

import { createMockContext, getEnrichment } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZoneForecastResult } from '@/services/nws/nws-service.js';
import { zoneSourceInEffect } from '../fixtures/nws-responses.js';

const mockGetZoneForecast = vi.fn<() => Promise<ZoneForecastResult>>();

vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => ({ getZoneForecast: mockGetZoneForecast }),
}));

const { getZoneForecastTool } = await import(
  '@/mcp-server/tools/definitions/get-zone-forecast.tool.js'
);

/**
 * The tool's `format()` parameter: the same fields as `ZoneForecastResult` but with a
 * mutable `periods` array, so one fixture serves both the service mock and `format()`.
 */
type ZoneForecastOutput = Parameters<NonNullable<typeof getZoneForecastTool.format>>[0];

const baseResult: ZoneForecastOutput = {
  zoneId: 'WAZ315',
  updated: '2026-05-30T02:36:00-07:00',
  periods: [
    {
      number: 1,
      name: 'Today',
      detailedForecast: 'Mostly cloudy. Highs in the lower to mid 60s. Light wind.',
    },
    {
      number: 2,
      name: 'Tonight',
      detailedForecast: 'Mostly cloudy. Lows in the upper 40s. South wind 5 to 10 mph.',
    },
  ],
};

describe('nws_get_zone_forecast extended', () => {
  beforeEach(() => {
    mockGetZoneForecast.mockReset();
  });

  describe('input validation', () => {
    it('rejects whitespace-only zone_id', () => {
      // .trim() runs before .min(1), so "   " trims to "" and fails the length
      // check at parse time — blank input never reaches the upstream lookup.
      expect(() => getZoneForecastTool.input.parse({ zone_id: '   ' })).toThrow();
    });

    it('accepts lower-case zone_id input without schema error', () => {
      const input = getZoneForecastTool.input.parse({ zone_id: 'waz315' });
      expect(input.zone_id).toBe('waz315');
    });
  });

  describe('handler — normalization', () => {
    it('trims and uppercases zone_id before calling service', async () => {
      mockGetZoneForecast.mockResolvedValueOnce({ ...baseResult, sourceCheck: zoneSourceInEffect });

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: '  waz315  ' });
      await getZoneForecastTool.handler(input, ctx);

      expect(mockGetZoneForecast).toHaveBeenCalledWith('WAZ315', ctx);
    });
  });

  describe('handler — enrichment', () => {
    it('sets periodCount to 0 for empty periods result', async () => {
      mockGetZoneForecast.mockResolvedValueOnce({
        ...baseResult,
        periods: [],
        sourceCheck: zoneSourceInEffect,
      });

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
      await getZoneForecastTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment.periodCount).toBe(0);
    });

    it('sets periodCount to match returned periods', async () => {
      const manyPeriods: ZoneForecastResult = {
        ...baseResult,
        sourceCheck: zoneSourceInEffect,
        periods: Array.from({ length: 14 }, (_, i) => ({
          number: i + 1,
          name: `Period ${i + 1}`,
          detailedForecast: 'Sunny.',
        })),
      };
      mockGetZoneForecast.mockResolvedValueOnce(manyPeriods);

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
      await getZoneForecastTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment.periodCount).toBe(14);
    });
  });

  describe('handler — output shape', () => {
    it('preserves zoneId as supplied (after normalization)', async () => {
      mockGetZoneForecast.mockResolvedValueOnce({ ...baseResult, sourceCheck: zoneSourceInEffect });

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
      const result = await getZoneForecastTool.handler(input, ctx);

      expect(result.zoneId).toBe('WAZ315');
      expect(result.updated).toBe('2026-05-30T02:36:00-07:00');
    });

    it('returns empty periods array when upstream has none', async () => {
      mockGetZoneForecast.mockResolvedValueOnce({
        ...baseResult,
        periods: [],
        sourceCheck: zoneSourceInEffect,
      });

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
      const result = await getZoneForecastTool.handler(input, ctx);

      expect(result.periods).toHaveLength(0);
    });

    it('maps period number, name, and detailedForecast correctly', async () => {
      mockGetZoneForecast.mockResolvedValueOnce({ ...baseResult, sourceCheck: zoneSourceInEffect });

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
      const result = await getZoneForecastTool.handler(input, ctx);

      expect(result.periods[0]).toMatchObject({
        number: 1,
        name: 'Today',
        detailedForecast: expect.stringContaining('Highs in the lower to mid 60s'),
      });
    });
  });

  describe('format — empty periods', () => {
    it('renders zone header even with zero periods', () => {
      const blocks = getZoneForecastTool.format!({ ...baseResult, periods: [] });
      const t = (blocks[0] as { type: 'text'; text: string }).text;
      expect(t).toContain('WAZ315');
      expect(t).toContain('2026-05-30T02:36:00-07:00');
    });
  });

  describe('format — period numbering', () => {
    it('renders period sequence numbers in order', () => {
      const result: ZoneForecastOutput = {
        zoneId: 'NYZ072',
        updated: '2026-04-03T06:00:00-04:00',
        periods: [
          { number: 1, name: 'Today', detailedForecast: 'Sunny.' },
          { number: 2, name: 'Tonight', detailedForecast: 'Cloudy.' },
          { number: 3, name: 'Monday', detailedForecast: 'Rain.' },
        ],
      };
      const blocks = getZoneForecastTool.format!(result);
      const t = (blocks[0] as { type: 'text'; text: string }).text;

      expect(t).toContain('1. Today');
      expect(t).toContain('2. Tonight');
      expect(t).toContain('3. Monday');
    });

    it('renders detailed forecast text for each period', () => {
      const blocks = getZoneForecastTool.format!(baseResult);
      const t = (blocks[0] as { type: 'text'; text: string }).text;

      expect(t).toContain('Highs in the lower to mid 60s');
      expect(t).toContain('Lows in the upper 40s');
    });
  });

  describe('error propagation', () => {
    it('propagates zone_not_found error when service throws', async () => {
      const err = new Error('Zone "WAZ999" not found or has no forecast');
      mockGetZoneForecast.mockRejectedValueOnce(err);

      const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
      const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ999' });
      await expect(getZoneForecastTool.handler(input, ctx)).rejects.toThrow('WAZ999');
    });
  });
});
