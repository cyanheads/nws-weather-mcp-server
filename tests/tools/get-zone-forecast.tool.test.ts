/**
 * @fileoverview Tests for nws_get_zone_forecast tool.
 * @module tests/tools/get-zone-forecast
 */

import { readFileSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZoneForecastResult, ZoneSourceCheck } from '@/services/nws/nws-service.js';
import {
  lateEveningZoneForecastResponse,
  midnightHourZoneForecastResponse,
  noonHourZoneForecastResponse,
  zoneSourceInEffect,
} from '../fixtures/nws-responses.js';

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

/** The service result serving `output`, its source check owing no notice. */
const served = (output: ZoneForecastOutput): ZoneForecastResult => ({
  ...output,
  sourceCheck: zoneSourceInEffect,
});

const zoneForecastResult: ZoneForecastOutput = {
  zoneId: 'WAZ315',
  updated: '2026-05-30T02:36:00-07:00',
  periods: [
    {
      number: 1,
      name: 'Today',
      detailedForecast:
        'Mostly cloudy in the morning then becoming mostly sunny. Highs in the lower to mid 60s. Light wind.',
    },
    {
      number: 2,
      name: 'Tonight',
      detailedForecast: 'Mostly cloudy. Lows in the upper 40s. South wind 5 to 10 mph.',
    },
  ],
};

describe('nws_get_zone_forecast', () => {
  beforeEach(() => {
    mockGetZoneForecast.mockReset();
  });

  it('parses valid zone_id input', () => {
    const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
    expect(input.zone_id).toBe('WAZ315');
  });

  it('rejects empty zone_id', () => {
    expect(() => getZoneForecastTool.input.parse({ zone_id: '' })).toThrow();
  });

  it('rejects whitespace-only zone_id', () => {
    expect(() => getZoneForecastTool.input.parse({ zone_id: '   ' })).toThrow();
  });

  it('returns zone forecast with periods', async () => {
    mockGetZoneForecast.mockResolvedValueOnce(served(zoneForecastResult));

    const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
    const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
    const result = await getZoneForecastTool.handler(input, ctx);

    expect(result.zoneId).toBe('WAZ315');
    expect(result.updated).toBe('2026-05-30T02:36:00-07:00');
    expect(result.periods).toHaveLength(2);
    expect(result.periods[0]!.name).toBe('Today');
    expect(result.periods[0]!.number).toBe(1);
    expect(result.periods[0]!.detailedForecast).toContain('Highs in the lower to mid 60s');
    expect(result.periods[1]!.name).toBe('Tonight');
  });

  it('sets enrichment periodCount', async () => {
    mockGetZoneForecast.mockResolvedValueOnce(served(zoneForecastResult));

    const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
    const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ315' });
    await getZoneForecastTool.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.periodCount).toBe(2);
  });

  it('uppercases zone_id before passing to service', async () => {
    mockGetZoneForecast.mockResolvedValueOnce(served(zoneForecastResult));

    const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
    const input = getZoneForecastTool.input.parse({ zone_id: 'waz315' });
    await getZoneForecastTool.handler(input, ctx);

    expect(mockGetZoneForecast).toHaveBeenCalledWith('WAZ315', ctx);
  });

  it('points zone-code discovery at the forecast-typed affectedZones entries (issue #31)', () => {
    // The old text named affectedZones wholesale, so a caller following it could
    // pick a county entry that this tool categorically cannot serve.
    const zoneNotFound = getZoneForecastTool.errors!.find((e) => e.reason === 'zone_not_found')!;

    expect(zoneNotFound.recovery).toContain('affectedZones');
    expect(zoneNotFound.recovery).toMatch(/type.*forecast/i);
    expect(getZoneForecastTool.description).toMatch(/type.*forecast/i);
  });

  it('routes fire-typed affectedZones entries to the office FWF (issue #67)', () => {
    const zoneNotFound = getZoneForecastTool.errors!.find((e) => e.reason === 'zone_not_found')!;

    for (const text of [zoneNotFound.recovery, getZoneForecastTool.description]) {
      expect(text).toContain('nws_get_office_discussion');
      expect(text).toContain('product_type "FWF"');
      expect(text).toContain('the alert\'s "office" field');
      // The other source of a fire zone code, for a place with no alert (issue #103).
      expect(text).toContain('"fireWeatherZone"');
      // County entries still have no zone forecast; fire entries are no longer called product-less.
      expect(text).toMatch(/"county" have no (text )?forecast/);
      expect(text).not.toMatch(/"fire" have no/);
      expect(text).not.toContain('cwa');
    }
  });

  it('names the marine zone families with a zone forecast and sends the rest to their marine product (issues #82, #86)', () => {
    const marine = getZoneForecastTool.errors!.find(
      (e) => e.reason === 'marine_forecast_unsupported',
    )!;

    expect(marine.when).toBe(
      'Zone is a marine forecast zone NWS serves no zone forecast for; its text forecast is usually a segment of a marine product (CWF, NSH, GLF, or OFF)',
    );
    expect(marine.recovery).toBe(
      'Call nws_get_office_discussion with sections set to this zone code: product_type "CWF" with the coastal office\'s code for coastal waters, "NSH" with the office\'s code or "GLF" with the lake code for the Great Lakes, or "OFF" with a marine center code for offshore waters; a no_products error lists the codes each type is filed under. For marine hazards, use nws_search_alerts with this zone code.',
    );
    expect(getZoneForecastTool.description).toContain(
      'Marine zones vary by family: coastal zones on an ocean coast, bay, or sound (codes starting AMZ, ANZ, GMZ, PHZ, or PZZ, e.g., "PZZ251") usually serve a text forecast of wind and seas here, while Great Lakes, most Alaska, Guam, American Samoa, and offshore zones (e.g., "GMZ056") have no zone forecast: their text forecast is usually a segment of a marine product (CWF, NSH, GLF, or OFF), and the error names the nws_get_office_discussion call that returns it.',
    );
    expect(getZoneForecastTool.description).not.toContain('many coastal zones');
    for (const text of [marine.when, marine.recovery, getZoneForecastTool.description]) {
      expect(text).not.toMatch(/have none|no text forecast for/);
    }
  });

  it('propagates zone_not_found error for invalid zone', async () => {
    mockGetZoneForecast.mockRejectedValueOnce(
      new Error('Zone "WAZ999" not found or has no forecast'),
    );

    const ctx = createMockContext({ tenantId: 'test', errors: getZoneForecastTool.errors });
    const input = getZoneForecastTool.input.parse({ zone_id: 'WAZ999' });
    await expect(getZoneForecastTool.handler(input, ctx)).rejects.toThrow('WAZ999');
  });

  describe('format', () => {
    it('renders zone ID, updated, and period forecasts with number', () => {
      const blocks = getZoneForecastTool.format!(zoneForecastResult);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('WAZ315');
      expect(text).toContain('2026-05-30T02:36:00-07:00');
      expect(text).toContain('Today');
      expect(text).toContain('Tonight');
      // period number must appear (format-parity)
      expect(text).toContain('1.');
      expect(text).toContain('2.');
      expect(text).toContain('Highs in the lower to mid 60s');
    });

    it('renders all periods for sparse payload (single period)', () => {
      const sparse: ZoneForecastOutput = {
        zoneId: 'WAZ315',
        updated: '2026-05-30T00:00:00-07:00',
        periods: [{ number: 1, name: 'Today', detailedForecast: 'Sunny.' }],
      };
      const blocks = getZoneForecastTool.format!(sparse);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Sunny.');
    });
  });
});

describe('nws_get_zone_forecast — updated read 12 hours off (issue #78)', () => {
  const { periods } = midnightHourZoneForecastResponse.properties;
  const moved = (sent: string, direction: 'back' | 'forward', updated: string) =>
    `NWS sent updated as ${sent}, 12 hours off: NWS misreads the 12 o'clock hour of the issuance time it takes updated from. Moved ${direction} 12 hours to ${updated}.`;
  const untrusted = (sent: string) =>
    `NWS sent updated as ${sent}, later than this response, so it cannot be trusted as the forecast's update time; it is returned as sent.`;

  /** Runs the tool with the clock at `now` on a forecast whose `updated` NWS sent as `sent`. */
  const callAt = async (now: string, sent: string) => {
    vi.setSystemTime(new Date(now));
    mockGetZoneForecast.mockResolvedValueOnce({
      zoneId: 'TXZ211',
      updated: sent,
      periods,
      sourceCheck: zoneSourceInEffect,
    });
    const result = await runToolContract(getZoneForecastTool, { zone_id: 'TXZ211' });
    expect(result.isError).toBeFalsy();
    return {
      structured: result.structuredContent as { notice?: string; updated: string },
      text: result.content.map((block) => ('text' in block ? block.text : '')).join('\n'),
    };
  };

  /** `updated` and the notice on both surfaces. */
  const expectServed = async (
    now: string,
    sent: string,
    updated: string,
    notice: string | undefined,
  ) => {
    const { structured, text } = await callAt(now, sent);
    expect(structured.updated).toBe(updated);
    expect(structured.notice).toBe(notice);
    expect(text).toContain(`**Updated:** ${updated}\n`);
    if (notice) expect(text).toContain(`> ${notice}`);
    else expect(text).not.toContain('NWS sent updated');
  };

  beforeEach(() => {
    mockGetZoneForecast.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([
    // A future value at hour 12 or 00 moves back 12 hours.
    [
      '2026-11-11T13:40:00Z',
      '2026-11-11T12:22:00-06:00',
      '2026-11-11T00:22:00-06:00',
      moved('2026-11-11T12:22:00-06:00', 'back', '2026-11-11T00:22:00-06:00'),
    ],
    [
      '2026-11-11T19:00:00Z',
      '2026-11-12T00:22:00-06:00',
      '2026-11-11T12:22:00-06:00',
      moved('2026-11-12T00:22:00-06:00', 'back', '2026-11-11T12:22:00-06:00'),
    ],
    // A past hour-00 value moves forward 12 hours when that is not after now.
    [
      '2026-11-11T19:00:00Z',
      '2026-11-11T00:22:00-06:00',
      '2026-11-11T12:22:00-06:00',
      moved('2026-11-11T00:22:00-06:00', 'forward', '2026-11-11T12:22:00-06:00'),
    ],
    ['2026-11-11T07:00:00Z', '2026-11-11T00:22:00-06:00', '2026-11-11T00:22:00-06:00', undefined],
    // A past hour-12 value is a faithful reading.
    ['2026-11-11T19:00:00Z', '2026-11-11T12:22:00-06:00', '2026-11-11T12:22:00-06:00', undefined],
    // Any other future value stays, flagged; any other past one stays.
    [
      '2026-11-11T13:40:00Z',
      '2026-11-11T15:10:00-06:00',
      '2026-11-11T15:10:00-06:00',
      untrusted('2026-11-11T15:10:00-06:00'),
    ],
    ['2026-11-11T13:40:00Z', '2026-11-11T05:47:00-06:00', '2026-11-11T05:47:00-06:00', undefined],
  ])('at %s serves NWS updated %s as %s', expectServed);

  it.each([
    // The future side ends at now: an hour-12 value at now is past, and a faithful reading.
    ['2026-11-11T18:21:59.999Z', '2026-11-11T00:22:00-06:00'],
    ['2026-11-11T18:22:00.000Z', '2026-11-11T12:22:00-06:00'],
  ])('at %s serves NWS updated 2026-11-11T12:22:00-06:00 as %s', async (now, updated) => {
    const sent = '2026-11-11T12:22:00-06:00';
    await expectServed(
      now,
      sent,
      updated,
      updated === sent ? undefined : moved(sent, 'back', updated),
    );
  });

  it.each([
    // The forward move holds once the moved time is not after now.
    ['2026-11-11T18:21:59.999Z', '2026-11-11T00:22:00-06:00'],
    ['2026-11-11T18:22:00.000Z', '2026-11-11T12:22:00-06:00'],
  ])('at %s serves NWS updated 2026-11-11T00:22:00-06:00 as %s', async (now, updated) => {
    const sent = '2026-11-11T00:22:00-06:00';
    await expectServed(
      now,
      sent,
      updated,
      updated === sent ? undefined : moved(sent, 'forward', updated),
    );
  });

  it.each([
    // Across a year boundary, in a positive offset, and with fractional seconds kept.
    ['2026-12-31T20:00:00Z', '2027-01-01T00:05:00-10:00', '2026-12-31T12:05:00-10:00'],
    ['2026-11-11T01:00:00Z', '2026-11-11T12:31:00+10:00', '2026-11-11T00:31:00+10:00'],
    ['2026-11-11T13:40:00Z', '2026-11-11T12:22:00.000-06:00', '2026-11-11T00:22:00.000-06:00'],
    ['2026-11-11T08:00:00Z', '2026-11-11T12:22:00Z', '2026-11-11T00:22:00Z'],
  ])('at %s moves NWS updated %s back to %s in its own offset', async (now, sent, updated) => {
    await expectServed(now, sent, updated, moved(sent, 'back', updated));
  });

  it('passes an unparseable updated through, with the expiry check left unanswered (issue #84)', async () => {
    await expectServed(
      '2026-11-11T13:40:00Z',
      'not a time',
      'not a time',
      'Could not check whether the product this forecast comes from has expired: updated (not a time) is not a readable time.',
    );
  });

  it.each(['Asia/Tokyo', 'America/Anchorage'])(
    'corrects the same way with the host clock in %s',
    async (zone) => {
      vi.stubEnv('TZ', zone);
      // The switch took effect: the host's local hour of 13:40Z differs by zone.
      expect(new Date('2026-11-11T13:40:00Z').getHours()).toBe(zone === 'Asia/Tokyo' ? 22 : 4);
      await expectServed(
        '2026-11-11T13:40:00Z',
        '2026-11-11T12:22:00-06:00',
        '2026-11-11T00:22:00-06:00',
        moved('2026-11-11T12:22:00-06:00', 'back', '2026-11-11T00:22:00-06:00'),
      );
    },
  );

  it('corrects the captured TXZ211 midnight-hour forecast to its header instant', async () => {
    vi.setSystemTime(new Date('2026-11-11T13:40:00Z'));
    const { updated: sent, periods: captured } = midnightHourZoneForecastResponse.properties;
    mockGetZoneForecast.mockResolvedValueOnce({
      zoneId: 'TXZ211',
      updated: sent,
      periods: captured,
      sourceCheck: zoneSourceInEffect,
    });
    const result = await runToolContract(getZoneForecastTool, { zone_id: 'TXZ211' });

    // Header "1222 AM CST Wed Nov 11 2026".
    expect(result.structuredContent).toEqual({
      zoneId: 'TXZ211',
      updated: '2026-11-11T00:22:00-06:00',
      periods: captured,
      periodCount: 2,
      notice: moved(sent, 'back', '2026-11-11T00:22:00-06:00'),
    });
  });

  it('leaves the captured WYZ118 late-evening forecast as sent', async () => {
    vi.setSystemTime(new Date('2026-11-11T13:40:00Z'));
    const { updated: sent, periods: captured } = lateEveningZoneForecastResponse.properties;
    mockGetZoneForecast.mockResolvedValueOnce({
      zoneId: 'WYZ118',
      updated: sent,
      periods: captured,
      sourceCheck: zoneSourceInEffect,
    });
    const result = await runToolContract(getZoneForecastTool, { zone_id: 'WYZ118' });

    // Header "1132 PM MST Tue Nov 10 2026".
    expect(result.structuredContent).toEqual({
      zoneId: 'WYZ118',
      updated: '2026-11-10T23:32:00-07:00',
      periods: captured,
      periodCount: 2,
    });
  });

  it('leaves the captured PAZ064 noon-hour forecast at its header instant', async () => {
    // Captured three minutes after issuance: a past hour-12 value is a correct reading.
    vi.setSystemTime(new Date('2026-11-11T17:03:30Z'));
    const { updated: sent, periods: captured } = noonHourZoneForecastResponse.properties;
    mockGetZoneForecast.mockResolvedValueOnce({
      zoneId: 'PAZ064',
      updated: sent,
      periods: captured,
      sourceCheck: zoneSourceInEffect,
    });
    const result = await runToolContract(getZoneForecastTool, { zone_id: 'PAZ064' });

    // Header "1200 PM EST Wed Nov 11 2026".
    expect(result.structuredContent).toEqual({
      zoneId: 'PAZ064',
      updated: '2026-11-11T12:00:00-05:00',
      periods: captured,
      periodCount: 2,
    });
  });
});

describe('nws_get_zone_forecast — source product expiry (issue #84)', () => {
  const periods = [{ number: 1, name: 'Today', detailedForecast: 'Mostly cloudy.' }];
  const unchecked = (why: string) =>
    `Could not check whether the product this forecast comes from has expired: ${why}.`;
  /** STO's ZFP issued 21:02Z, whose CAZ121 segment expires at 00:00Z. */
  const stoZfp: ZoneSourceCheck = {
    status: 'read',
    productType: 'ZFP',
    location: 'STO',
    issuanceTime: '2026-11-27T21:02:00+00:00',
    expiresAt: Date.UTC(2026, 10, 28, 0, 0),
  };

  /** The tool at `now` serving CAZ121 updated `updated`, with the service's `check`. */
  const callAt = async (
    now: string,
    check: ZoneSourceCheck,
    updated = '2026-11-27T13:01:00-08:00',
  ) => {
    vi.setSystemTime(new Date(now));
    mockGetZoneForecast.mockResolvedValueOnce({
      zoneId: 'CAZ121',
      updated,
      periods,
      sourceCheck: check,
    });
    const result = await runToolContract(getZoneForecastTool, { zone_id: 'CAZ121' });
    expect(result.isError).toBeFalsy();
    return {
      structured: result.structuredContent as Record<string, unknown>,
      text: result.content.map((block) => ('text' in block ? block.text : '')).join('\n'),
    };
  };

  /** The notice on both surfaces, and the forecast served unchanged. */
  const expectNotice = async (now: string, check: ZoneSourceCheck, notice: string | undefined) => {
    const { structured, text } = await callAt(now, check);
    expect(structured).toEqual({
      zoneId: 'CAZ121',
      updated: '2026-11-27T13:01:00-08:00',
      periods,
      periodCount: 1,
      ...(notice === undefined ? {} : { notice }),
    });
    if (notice) expect(text).toContain(`> ${notice}`);
    else expect(text).not.toContain('> ');
  };

  beforeEach(() => {
    mockGetZoneForecast.mockReset();
    vi.useFakeTimers({ toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    // Past the segment's expiry: the verdict names the product, its issuance, and the expiry.
    [
      '2026-11-28T01:40:00Z',
      "The newest ZFP on file for STO, issued 2026-11-27T21:02Z, expired for CAZ121 at 2026-11-28T00:00Z; this forecast's first periods may already have elapsed.",
    ],
    // At the expiry instant the segment is no longer in effect, as nws_get_office_discussion reads it.
    [
      '2026-11-28T00:00:00Z',
      "The newest ZFP on file for STO, issued 2026-11-27T21:02Z, expired for CAZ121 at 2026-11-28T00:00Z; this forecast's first periods may already have elapsed.",
    ],
    ['2026-11-27T23:59:59.999Z', undefined],
    ['2026-11-27T23:00:00Z', undefined],
  ])('at %s owes %s', async (now, notice) => {
    await expectNotice(now, stoZfp, notice);
  });

  it.each<[string, ZoneSourceCheck, string]>([
    ['the record unread', { status: 'record_unread' }, 'NWS did not return the zone record'],
    [
      'a record with no location',
      { status: 'unlocated' },
      'the zone record names no ZFP or CWF location to read',
    ],
    [
      'the product unread',
      { status: 'product_unread', productType: 'CWF', location: 'SEW' },
      'NWS did not return the newest CWF on file for SEW',
    ],
    [
      'a product issued before updated',
      { ...stoZfp, issuanceTime: '2026-11-27T18:33:00+00:00' } as ZoneSourceCheck,
      "the newest ZFP on file for STO, issued 2026-11-27T18:33Z, predates this forecast's updated time 2026-11-27T13:01:00-08:00",
    ],
    [
      'a product without the zone',
      { ...stoZfp, expiresAt: undefined } as ZoneSourceCheck,
      'the newest ZFP on file for STO, issued 2026-11-27T21:02Z, carries no expiry time for CAZ121',
    ],
  ])('discloses %s as unchecked, never expired', async (_, check, why) => {
    // Past the expiry, so only the guard stands between these and a false "expired".
    await expectNotice('2026-11-28T01:40:00Z', check, unchecked(why));
  });

  it('accepts a product issued at updated to the minute', async () => {
    await expectNotice(
      '2026-11-28T01:40:00Z',
      { ...stoZfp, issuanceTime: '2026-11-27T21:01:00+00:00' } as ZoneSourceCheck,
      "The newest ZFP on file for STO, issued 2026-11-27T21:01Z, expired for CAZ121 at 2026-11-28T00:00Z; this forecast's first periods may already have elapsed.",
    );
  });

  it('compares against updated as corrected: a midnight-hour misread joins the expiry verdict in one notice', async () => {
    // HGX's 1222 AM CST ZFP (06:22Z), which NWS sent as 12:22 PM: uncorrected, the product would predate it.
    const check: ZoneSourceCheck = {
      status: 'read',
      productType: 'ZFP',
      location: 'HGX',
      issuanceTime: '2026-11-11T06:23:00+00:00',
      expiresAt: Date.UTC(2026, 10, 11, 10, 0),
    };
    const { structured, text } = await callAt(
      '2026-11-11T13:40:00Z',
      check,
      '2026-11-11T12:22:00-06:00',
    );
    const notice =
      "NWS sent updated as 2026-11-11T12:22:00-06:00, 12 hours off: NWS misreads the 12 o'clock hour of the issuance time it takes updated from. Moved back 12 hours to 2026-11-11T00:22:00-06:00. The newest ZFP on file for HGX, issued 2026-11-11T06:23Z, expired for CAZ121 at 2026-11-11T10:00Z; this forecast's first periods may already have elapsed.";
    expect(structured.updated).toBe('2026-11-11T00:22:00-06:00');
    expect(structured.notice).toBe(notice);
    expect(text).toContain(`> ${notice}`);
  });
});

/**
 * Issue #86: no tool description, recovery, instruction, or doc says marine zones "have
 * none". The definitions load over the real service module, so this block runs last.
 */
describe('no caller-facing surface says marine zones "have none" (issue #86)', () => {
  const HAVE_NONE = /have none/i;

  it('holds for every tool description, advertised schema, and error when and recovery', async () => {
    vi.doUnmock('@/services/nws/nws-service.js');
    vi.resetModules();
    const definitions = Object.values(await import('@/mcp-server/tools/definitions/index.js'));

    expect(definitions).toHaveLength(10);
    for (const definition of definitions) {
      const advertised = JSON.stringify({
        description: definition.description,
        input: z.toJSONSchema(definition.input, { io: 'input' }),
        output: z.toJSONSchema(definition.output),
        errors: definition.errors,
      });
      expect(advertised, definition.name).not.toMatch(HAVE_NONE);
    }
  });

  it.each([
    // The server instructions, and the service code that writes the marine errors and hints.
    'src/index.ts',
    'src/services/nws/nws-service.ts',
    'src/services/nws/zone-products.ts',
    'README.md',
    'docs/design.md',
    'CLAUDE.md',
    'AGENTS.md',
    'skills/nws-weather-guide/SKILL.md',
    '.codex-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    'server.json',
    'manifest.json',
  ])('holds for %s', (path) => {
    expect(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')).not.toMatch(HAVE_NONE);
  });
});
