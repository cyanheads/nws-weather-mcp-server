/**
 * @fileoverview Tests for nws_search_alerts tool.
 * @module tests/tools/search-alerts
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertMarkdownLines, toAlertOutput } from '@/mcp-server/tools/alert-output.js';
import { formatTimestamp } from '@/mcp-server/tools/format-utils.js';
import type { MutableAlertGeometry } from '@/services/nws/interior-point.js';
import type { AlertSearchResult, AlertTypeLookup } from '@/services/nws/nws-service.js';
import { alertTypesCatalogResponse } from '../fixtures/nws-responses.js';

const mockSearchAlerts = vi.fn<() => Promise<AlertSearchResult>>();
const mockSearchAlertWindow = vi.fn<() => Promise<AlertSearchResult>>();
const mockListAlertTypes = vi.fn<() => Promise<readonly string[]>>();
const mockLookUpAlertTypes = vi.fn<() => Promise<AlertTypeLookup>>();

vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => ({
    searchAlerts: mockSearchAlerts,
    searchAlertWindow: mockSearchAlertWindow,
    listAlertTypes: mockListAlertTypes,
    lookUpAlertTypes: mockLookUpAlertTypes,
  }),
}));

const { searchAlertsTool } = await import('@/mcp-server/tools/definitions/search-alerts.tool.js');

/**
 * CAP lifecycle defaults (issue #33). NWS populates all five on every active
 * alert, so every fixture below carries them; tests that assert on lifecycle
 * behavior override the fields they exercise.
 */
const lifecycle = {
  sent: '2026-04-03T05:00:00-07:00',
  effective: '2026-04-03T05:00:00-07:00',
  status: 'Actual',
  messageType: 'Alert',
  references: [] as { identifier: string; sent: string }[],
};

/**
 * CAP parameters fields (issue #66) as an alert with no `parameters` block reads;
 * tests that assert on them override the fields they exercise.
 */
const capParameters = {
  office: null as string | null,
  vtec: [] as string[],
  nwsHeadline: null as string | null,
  hazard: null as AlertOutput['hazard'],
  geometry: null as MutableAlertGeometry | null,
};

const alertResult: AlertSearchResult = {
  alerts: [
    {
      id: 'urn:oid:2.49.0.1.840.0.abc123',
      event: 'Wind Advisory',
      headline: 'Wind Advisory issued April 3',
      description: 'Strong winds expected.',
      instruction: 'Secure outdoor objects.',
      severity: 'Moderate',
      urgency: 'Expected',
      certainty: 'Likely',
      areaDesc: 'King County',
      ...lifecycle,
      ...capParameters,
      onset: '2026-04-03T12:00:00-07:00',
      ends: '2026-04-03T18:00:00-07:00',
      expires: '2026-04-04T00:00:00-07:00',
      senderName: 'NWS Seattle WA',
      affectedZones: [{ code: 'WAZ558', type: 'forecast' }],
    },
  ],
};

/**
 * The tool's `format()` alert element: the same fields as the service `Alert`,
 * with mutable arrays, so one fixture serves both the service mock and `format()`.
 */
type AlertOutput = Omit<
  Parameters<NonNullable<typeof searchAlertsTool.format>>[0]['alerts'][number],
  'geometry'
> & { geometry: MutableAlertGeometry | null };

/** The shared alert in the shape `format()` accepts, with per-test overrides. */
function formatAlert(overrides: Partial<AlertOutput> = {}): AlertOutput {
  const alert = alertResult.alerts[0]!;
  return {
    ...alert,
    affectedZones: [...alert.affectedZones],
    references: [...alert.references],
    vtec: [...alert.vtec],
    geometry: null,
    ...overrides,
  };
}

describe('nws_search_alerts', () => {
  beforeEach(() => {
    mockSearchAlerts.mockReset();
    mockSearchAlertWindow.mockReset();
    mockListAlertTypes.mockReset().mockResolvedValue(alertTypesCatalogResponse.eventTypes);
    mockLookUpAlertTypes
      .mockReset()
      .mockResolvedValue({ status: 'read', types: alertTypesCatalogResponse.eventTypes });
  });

  it('parses input with area filter', () => {
    const input = searchAlertsTool.input.parse({ area: 'WA' });
    expect(input.area).toBe('WA');
    expect(input.status).toBe('Actual');
  });

  it('returns alerts with enrichment counts and filters', async () => {
    mockSearchAlerts.mockResolvedValueOnce(alertResult);

    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({ area: 'WA' });
    const result = await searchAlertsTool.handler(input, ctx);

    expect(result.alerts[0]!.event).toBe('Wind Advisory');
    expect(result.alerts[0]!.instruction).toBe('Secure outdoor objects.');

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(1);
    expect(enrichment.shown).toBe(1);
    expect(enrichment.appliedFilters).toContain('area=WA');
    expect(enrichment.notice).toBeUndefined();
  });

  it('populates enrichment notice and zero counts for no alerts', async () => {
    mockSearchAlerts.mockResolvedValueOnce({ alerts: [] });

    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({});
    const result = await searchAlertsTool.handler(input, ctx);

    expect(result.alerts).toHaveLength(0);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.totalCount).toBe(0);
    expect(enrichment.shown).toBe(0);
    expect(enrichment.appliedFilters).toBe('national (no filters)');
    expect(enrichment.notice).toContain('No active alerts matched');
  });

  it('validates point format', async () => {
    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({ point: '999,999' });
    const result = searchAlertsTool.handler(input, ctx);

    await expect(result).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_point' },
    });
    await expect(result).rejects.toThrow('Invalid point');
  });

  it('validates area code', async () => {
    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({ area: 'zz' });
    const result = searchAlertsTool.handler(input, ctx);

    await expect(result).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_area_code' },
    });
    await expect(result).rejects.toThrow('Invalid area code');
  });

  it('treats blank location filters as unset, running the national search (issue #46)', async () => {
    // Form clients send every displayed optional field, blank ones as "". A blank
    // is omitted, and the filter echo names only what was applied, so the
    // national scope stays visible on both surfaces.
    mockSearchAlerts.mockResolvedValueOnce(alertResult);

    const result = await runToolContract(searchAlertsTool, { area: '', point: '', zone: '' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      appliedFilters: 'national (no filters)',
      totalCount: 1,
    });
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(text).toContain('**Filters:** `national (no filters)`');
    expect(text).toContain('Wind Advisory');
    expect(mockSearchAlerts).toHaveBeenCalledWith(
      expect.objectContaining({ area: undefined, point: undefined, zone: undefined }),
      expect.anything(),
    );
  });

  it('rejects mutually exclusive area and point filters before calling the service', async () => {
    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({ area: 'TX', point: '32.7767,-96.7970' });
    const result = searchAlertsTool.handler(input, ctx);

    await expect(result).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'mutually_exclusive_filters' },
    });
    await expect(result).rejects.toThrow(
      'only one of area, areas, point, zone, zones, region_type, or region is allowed',
    );
    expect(mockSearchAlerts).not.toHaveBeenCalled();
  });

  it('searches the real location filter when a whitespace-only one sits beside it', async () => {
    // The blank zone is unset, so it neither trips the mutual-exclusion check
    // nor reaches the service; the echo names the one filter applied.
    mockSearchAlerts.mockResolvedValueOnce({ alerts: [] });

    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({ area: 'TX', zone: '   ' });
    await searchAlertsTool.handler(input, ctx);

    expect(mockSearchAlerts).toHaveBeenCalledWith(
      expect.objectContaining({ area: 'TX', zone: undefined }),
      ctx,
    );
    expect(getEnrichment(ctx).appliedFilters).toBe('area=TX');
  });

  it('passes all filter params to service', async () => {
    mockSearchAlerts.mockResolvedValueOnce({ alerts: [] });

    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({
      area: 'OK',
      severity: ['Extreme'],
      urgency: ['Immediate'],
      event: ['tornado'],
    });
    await searchAlertsTool.handler(input, ctx);

    expect(mockSearchAlerts).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'OK',
        severity: ['Extreme'],
        urgency: ['Immediate'],
        event: ['tornado'],
        status: 'Actual',
      }),
      expect.anything(),
    );
  });

  it('trims and normalizes area before passing filters to the service', async () => {
    mockSearchAlerts.mockResolvedValueOnce({ alerts: [] });

    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({ area: ' wa ' });
    await searchAlertsTool.handler(input, ctx);

    expect(mockSearchAlerts).toHaveBeenCalledWith(
      expect.objectContaining({
        area: 'WA',
      }),
      ctx,
    );
  });

  it('includes certainty and non-default status in the enrichment filter summary', async () => {
    mockSearchAlerts.mockResolvedValueOnce({ alerts: [] });

    const ctx = createMockContext({ tenantId: 'test', errors: searchAlertsTool.errors });
    const input = searchAlertsTool.input.parse({
      certainty: ['Observed'],
      status: 'Test',
    });
    await searchAlertsTool.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.appliedFilters).toContain('certainty=Observed');
    expect(enrichment.appliedFilters).toContain('status=Test');
  });

  describe('format', () => {
    it('renders fallback message for empty results', () => {
      const blocks = searchAlertsTool.format!({ alerts: [] });
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      // format() cannot see whether the search named a zone NWS has no record of,
      // so it never says that nothing matched (issue #98).
      expect(text).toBe(
        'No active alerts were returned. See the notice below for what that means and what to try next.',
      );
    });

    it('renders alert details', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          {
            id: 'test',
            event: 'Tornado Warning',
            headline: 'Tornado Warning for King County',
            description: 'Take shelter immediately.',
            instruction: 'Move to interior room.',
            severity: 'Extreme',
            urgency: 'Immediate',
            certainty: 'Observed',
            areaDesc: 'King County',
            ...lifecycle,
            ...capParameters,
            onset: '2026-04-03T12:00:00Z',
            ends: '2026-04-03T13:00:00Z',
            expires: '2026-04-03T14:00:00Z',
            senderName: 'NWS Seattle',
            affectedZones: [],
          },
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('Tornado Warning');
      expect(text).toContain('Extreme');
      expect(text).toContain('Take shelter');
      expect(text).toContain('Move to interior room');
    });

    it('renders affected zones with their type so forecast-eligible codes are identifiable (issue #31)', () => {
      // Both codes still render; each now carries the zone type that decides
      // whether nws_get_zone_forecast will accept it.
      const blocks = searchAlertsTool.format!({
        alerts: [
          formatAlert({
            affectedZones: [
              { code: 'WAZ558', type: 'forecast' },
              { code: 'WAC033', type: 'county' },
            ],
          }),
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('**Zones:** WAZ558 (forecast), WAC033 (county)');
    });

    it('renders a county-only alert without implying any code is forecast-eligible (issue #31)', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          formatAlert({
            event: 'Severe Thunderstorm Warning',
            affectedZones: [{ code: 'WAC033', type: 'county' }],
          }),
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('**Zones:** WAC033 (county)');
      expect(text).not.toContain('(forecast)');
    });

    it('renders the CAP lifecycle fields alongside the hazard timing (issue #33)', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          formatAlert({
            sent: '2026-04-03T05:00:00-07:00',
            effective: '2026-04-03T05:30:00-07:00',
            status: 'Actual',
            messageType: 'Alert',
            references: [],
          }),
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).toContain('**Message type:** Alert');
      expect(text).toContain('**Status:** Actual');
      expect(text).toContain('**Message sent:**');
      expect(text).toContain('**Message effective:**');
      // An original issuance supersedes nothing — no fabricated reference line.
      expect(text).not.toContain('**Supersedes:**');
    });

    it('renders superseded prior alerts on an Update message (issue #33)', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          formatAlert({
            messageType: 'Update',
            references: [
              { identifier: 'urn:oid:prior.001.1', sent: '2026-04-03T04:00:00-07:00' },
              { identifier: 'urn:oid:prior.000.1', sent: '2026-04-03T03:00:00-07:00' },
            ],
          }),
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).toContain('**Message type:** Update');
      expect(text).toContain('**Supersedes:**');
      expect(text).toContain('urn:oid:prior.001.1');
      expect(text).toContain('urn:oid:prior.000.1');
    });

    it('renders a page of full and sparse alerts byte for byte', () => {
      // Pins the per-alert block and its separators across two alerts — one with
      // every optional line, one with every nullable field null and no zones.
      const blocks = searchAlertsTool.format!({
        alerts: [
          formatAlert({
            messageType: 'Update',
            references: [{ identifier: 'urn:oid:prior.001.1', sent: '2026-04-03T04:00:00-07:00' }],
          }),
          formatAlert({
            id: 'urn:oid:sparse',
            headline: null,
            description: null,
            instruction: null,
            onset: null,
            ends: null,
            expires: null,
            affectedZones: [],
          }),
        ],
      });

      // Timestamps go through the shared formatter, whose locale text differs by
      // runtime ICU; everything around them is pinned literally.
      const pdt = (iso: string) => formatTimestamp(iso, 'America/Los_Angeles');
      const offset = (iso: string) => formatTimestamp(iso);
      const sent = '2026-04-03T05:00:00-07:00';

      expect((blocks[0] as { type: 'text'; text: string }).text).toBe(
        [
          '## 2 Active Alerts\n',
          '### Wind Advisory',
          '_ID: urn:oid:2.49.0.1.840.0.abc123_',
          '**Wind Advisory issued April 3**',
          '**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely',
          '**Area:** King County',
          `**Hazard onset:** ${pdt('2026-04-03T12:00:00-07:00')}`,
          `**Hazard ends:** ${pdt('2026-04-03T18:00:00-07:00')}`,
          `**Message valid until:** ${pdt('2026-04-04T00:00:00-07:00')}`,
          '**Message type:** Update | **Status:** Actual',
          `**Message sent:** ${pdt(sent)} | **Message effective:** ${pdt(sent)}`,
          `**Supersedes:** urn:oid:prior.001.1 (sent ${pdt('2026-04-03T04:00:00-07:00')})`,
          '**From:** NWS Seattle WA',
          '**Zones:** WAZ558 (forecast)',
          '',
          '```text',
          'Strong winds expected.',
          '```',
          '',
          '**Recommended Actions:**',
          '```text',
          'Secure outdoor objects.',
          '```',
          '',
          '---',
          '',
          '### Wind Advisory',
          '_ID: urn:oid:sparse_',
          '**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely',
          '**Area:** King County',
          '**Message type:** Alert | **Status:** Actual',
          `**Message sent:** ${offset(sent)} | **Message effective:** ${offset(sent)}`,
          '**From:** NWS Seattle WA',
          '',
          '---',
          '',
        ].join('\n'),
      );
    });

    it('renders office, NWS headline, VTEC, and hazard tags around the unchanged lines (issue #66)', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          formatAlert({
            office: 'LOX',
            nwsHeadline: 'A SEVERE THUNDERSTORM WARNING REMAINS IN EFFECT UNTIL 1045 AM PDT',
            vtec: [
              '/O.CON.KLOX.SV.W.0012.000000T0000Z-261022T1745Z/',
              '/O.EXP.KLOX.SV.W.0011.000000T0000Z-261022T1730Z/',
            ],
            hazard: {
              maxHailSize: 'Up to .75',
              maxWindGust: '60 MPH',
              eventMotionDescription:
                '2026-10-22T17:17:00-00:00...storm...222DEG...11KT...34.0,-118.1',
            },
          }),
        ],
      });

      const pdt = (iso: string) => formatTimestamp(iso, 'America/Los_Angeles');
      const sent = '2026-04-03T05:00:00-07:00';
      expect((blocks[0] as { type: 'text'; text: string }).text).toBe(
        [
          '## 1 Active Alert\n',
          '### Wind Advisory',
          '_ID: urn:oid:2.49.0.1.840.0.abc123_',
          '**Wind Advisory issued April 3**',
          '**NWS headline:** A SEVERE THUNDERSTORM WARNING REMAINS IN EFFECT UNTIL 1045 AM PDT',
          '**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely',
          '**Area:** King County',
          `**Hazard onset:** ${pdt('2026-04-03T12:00:00-07:00')}`,
          `**Hazard ends:** ${pdt('2026-04-03T18:00:00-07:00')}`,
          `**Message valid until:** ${pdt('2026-04-04T00:00:00-07:00')}`,
          '**Message type:** Alert | **Status:** Actual',
          `**Message sent:** ${pdt(sent)} | **Message effective:** ${pdt(sent)}`,
          '**From:** NWS Seattle WA',
          '**Office:** LOX',
          '**Zones:** WAZ558 (forecast)',
          '**VTEC:** /O.CON.KLOX.SV.W.0012.000000T0000Z-261022T1745Z/, /O.EXP.KLOX.SV.W.0011.000000T0000Z-261022T1730Z/',
          '**Hazard tags:** maxHailSize: Up to .75; maxWindGust: 60 MPH; eventMotionDescription: 2026-10-22T17:17:00-00:00...storm...222DEG...11KT...34.0,-118.1',
          '',
          '```text',
          'Strong winds expected.',
          '```',
          '',
          '**Recommended Actions:**',
          '```text',
          'Secure outdoor objects.',
          '```',
          '',
          '---',
          '',
        ].join('\n'),
      );
    });

    describe('fenced NWS text (issue #71)', () => {
      // Hard-wrapped NWS text from a captured Severe Thunderstorm Warning: `HAZARD...`
      // paragraphs and an exclamation, which bare Markdown would re-wrap.
      const description =
        'At 1017 AM PDT, a severe thunderstorm was located near Whittier,\nmoving northeast at 15 mph.\n\nHAZARD...60 mph wind gusts.\n\nSOURCE...Radar indicated.';
      const instruction =
        'Remain alert for a possible tornado! Tornadoes can develop quickly\nfrom severe thunderstorms.\n\nFor your protection move to an interior room on the lowest floor of a\nbuilding.';
      // A bulleted NWS description, which bare Markdown reads as a list.
      const bulleted =
        '* WHAT...Visibility one quarter mile or less in dense fog.\n\n* WHERE...A portion of southeast Michigan.';

      const render = (overrides: Partial<AlertOutput>) =>
        (searchAlertsTool.format!({ alerts: [formatAlert(overrides)] })[0] as { text: string })
          .text;

      it('puts a multi-line description and instruction each in one fenced text block', () => {
        const text = render({ description, instruction });

        expect(text).toContain(
          `**Zones:** WAZ558 (forecast)\n\n\`\`\`text\n${description}\n\`\`\`\n\n`,
        );
        expect(text).toContain(
          `\n\n**Recommended Actions:**\n\`\`\`text\n${instruction}\n\`\`\`\n`,
        );
        expect(text.match(/^```/gm)).toHaveLength(4);
      });

      it('fences a bulleted description so no line reads as a list item', () => {
        const text = render({ description: bulleted, instruction: null });

        expect(text).toContain(`\n\`\`\`text\n${bulleted}\n\`\`\`\n`);
        expect(text.split('\n').filter((line) => line.startsWith('* WHAT'))).toHaveLength(1);
        expect(text.indexOf('```text')).toBeLessThan(text.indexOf('* WHAT'));
      });

      it('lengthens the fence past a backtick run in the value so it stays one block', () => {
        const withFence = 'Line one\n```\nLine three with a ```` run';
        const text = render({ description: withFence, instruction: null });

        expect(text).toContain(`\n\`\`\`\`\`text\n${withFence}\n\`\`\`\`\`\n`);
        // The value's own ``` line sits inside the five-backtick fence, which only a run of five or more closes.
        expect(text.match(/^`{5}/gm)).toHaveLength(2);
      });

      it('renders a null instruction as no label and no empty block', () => {
        const text = render({ description, instruction: null });

        expect(text).not.toContain('Recommended Actions');
        expect(text.match(/^```/gm)).toHaveLength(2);
        expect(text).not.toMatch(/```text\n```/);
      });

      it('leaves structuredContent carrying the text as NWS sent it', async () => {
        mockSearchAlerts.mockResolvedValueOnce({
          alerts: [{ ...alertResult.alerts[0]!, description, instruction }],
        });

        const result = await runToolContract(searchAlertsTool, {});
        const [alert] = (
          result.structuredContent as { alerts: { description: string; instruction: string }[] }
        ).alerts;

        expect(alert!.description).toBe(description);
        expect(alert!.instruction).toBe(instruction);
      });
    });

    it('keeps the lifecycle lines from displacing the hazard timing block (issues #7, #18, #33)', () => {
      const blocks = searchAlertsTool.format!({ alerts: [formatAlert()] });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      // onset → ends → message TTL stays intact, with the lifecycle block after it.
      expect(text.indexOf('**Hazard onset:**')).toBeLessThan(text.indexOf('**Hazard ends:**'));
      expect(text.indexOf('**Hazard ends:**')).toBeLessThan(
        text.indexOf('**Message valid until:**'),
      );
      expect(text.indexOf('**Message valid until:**')).toBeLessThan(
        text.indexOf('**Message type:**'),
      );
    });

    it('labels expires as "Message valid until" rather than "Expires" (regression: issue #7)', () => {
      // The CAP `expires` field is the message TTL, not the hazard end. Render
      // it with a label that reflects that — flat "Expires" misleads readers
      // when the message refreshes before the hazard begins.
      const blocks = searchAlertsTool.format!({
        alerts: [
          {
            id: 'urn:test:1',
            event: 'Flood Watch',
            headline: 'Flood Watch in effect from Monday morning through Tuesday afternoon',
            description: 'Heavy rain expected.',
            instruction: null,
            severity: 'Moderate',
            urgency: 'Future',
            certainty: 'Possible',
            areaDesc: 'Green Lake WI',
            ...lifecycle,
            ...capParameters,
            onset: '2026-04-20T07:00:00-05:00', // Mon 7 AM CDT — hazard begins later
            ends: '2026-04-21T15:00:00-05:00', // Tue 3 PM CDT — hazard ends
            expires: '2026-04-19T18:45:00-05:00', // Sun 6:45 PM CDT — message refreshes earlier
            senderName: 'NWS Milwaukee/Sullivan WI',
            affectedZones: [{ code: 'WIZ046', type: 'forecast' }],
          },
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).toContain('**Message valid until:**');
      expect(text).toContain('**Hazard onset:**');
      // Old, misleading labels should be gone
      expect(text).not.toMatch(/^\*\*Expires:\*\*/m);
      expect(text).not.toMatch(/^\*\*Onset:\*\*/m);
    });

    it('renders the hazard end from the structured ends field, distinct from expires (regression: issue #18)', () => {
      // ends (hazard end) and expires (message TTL) are separate fields with
      // separate labels. A pre-issued alert can have expires fall before onset,
      // so ends is the only structured end-of-hazard signal.
      const blocks = searchAlertsTool.format!({
        alerts: [
          {
            id: 'urn:test:ends',
            event: 'Heat Advisory',
            headline: 'Heat Advisory until Wednesday evening',
            description: 'Dangerous heat.',
            instruction: null,
            severity: 'Moderate',
            urgency: 'Expected',
            certainty: 'Likely',
            areaDesc: 'King County',
            ...lifecycle,
            ...capParameters,
            onset: '2026-06-22T11:00:00-07:00', // hazard begins Mon
            ends: '2026-06-24T23:00:00-07:00', // hazard ends Wed — after the message refresh
            expires: '2026-06-22T03:00:00-07:00', // message refresh, before onset
            senderName: 'NWS Seattle WA',
            affectedZones: [{ code: 'WAZ558', type: 'forecast' }],
          },
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).toContain('**Hazard ends:**');
      expect(text).toContain('**Message valid until:**');
      // Ordering: onset → ends → message TTL
      expect(text.indexOf('**Hazard onset:**')).toBeLessThan(text.indexOf('**Hazard ends:**'));
      expect(text.indexOf('**Hazard ends:**')).toBeLessThan(
        text.indexOf('**Message valid until:**'),
      );
    });

    it('renders alert times with a named US zone when affectedZones are present (regression: issue #8)', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          {
            id: 'urn:test:2',
            event: 'Wind Advisory',
            headline: 'Wind Advisory in effect',
            description: 'Strong winds.',
            instruction: null,
            severity: 'Moderate',
            urgency: 'Expected',
            certainty: 'Likely',
            areaDesc: 'King County',
            ...lifecycle,
            ...capParameters,
            onset: '2026-07-04T15:00:00Z', // 8:00 AM PDT
            ends: '2026-07-04T18:00:00Z', // 11:00 AM PDT
            expires: '2026-07-04T20:00:00Z', // 1:00 PM PDT
            senderName: 'NWS Seattle WA',
            affectedZones: [{ code: 'WAZ558', type: 'forecast' }],
          },
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).toContain('PDT');
      // The numeric-offset fallback should NOT be used when a state-derived TZ exists
      expect(text).not.toContain('UTC-07:00');
      expect(text).not.toContain('UTC-08:00');
    });

    it('falls back to numeric offset when affectedZones cannot be resolved to a TZ', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          {
            id: 'urn:test:3',
            event: 'Special Marine Warning',
            headline: 'Marine warning',
            description: 'Hazardous seas.',
            instruction: null,
            severity: 'Moderate',
            urgency: 'Expected',
            certainty: 'Likely',
            areaDesc: 'Open ocean',
            ...lifecycle,
            ...capParameters,
            onset: '2026-04-19T15:00:00-04:00',
            ends: '2026-04-19T21:00:00-04:00',
            expires: '2026-04-19T21:00:00-04:00',
            senderName: 'NWS Marine',
            affectedZones: [], // no zones → no derivable TZ
          },
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      // No state prefix to derive from → fall back to numeric offset
      expect(text).toContain('UTC-04:00');
    });

    it('uses CDT for central-zone state codes', () => {
      const blocks = searchAlertsTool.format!({
        alerts: [
          {
            id: 'urn:test:4',
            event: 'Tornado Warning',
            headline: 'Tornado',
            description: 'Take shelter.',
            instruction: null,
            severity: 'Extreme',
            urgency: 'Immediate',
            certainty: 'Observed',
            areaDesc: 'Cleveland County',
            ...lifecycle,
            ...capParameters,
            onset: '2026-07-04T19:00:00Z', // 2:00 PM CDT
            ends: '2026-07-04T19:30:00Z', // 2:30 PM CDT
            expires: '2026-07-04T20:00:00Z',
            senderName: 'NWS Norman OK',
            affectedZones: [{ code: 'OKC027', type: 'county' }],
          },
        ],
      });
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('CDT');
      expect(text).not.toContain('UTC-');
    });

    it('renders Geometry metadata inline code before description when non-null and clones geometry in toAlertOutput (issue #95)', () => {
      const polygon: MutableAlertGeometry = {
        type: 'Polygon',
        coordinates: [
          [
            [-122.4, 47.5],
            [-122.3, 47.5],
            [-122.3, 47.6],
            [-122.4, 47.5],
          ],
        ],
      };
      const serviceAlert = formatAlert({ geometry: polygon });
      const output = toAlertOutput(serviceAlert);

      expect(output.geometry).toEqual(polygon);
      // Mutating the output geometry must not mutate the service Alert.
      const outCoords = output.geometry!.coordinates as number[][][];
      outCoords[0]![0]![0] = 0;
      expect(polygon.coordinates[0]![0]![0]).toBe(-122.4);

      const lines = alertMarkdownLines(formatAlert({ geometry: polygon }));
      const text = lines.join('\n');
      expect(text).toContain(`**Geometry:** \`${JSON.stringify(polygon)}\``);
      expect(text.indexOf('**Geometry:**')).toBeLessThan(text.indexOf('```text'));
      expect(alertMarkdownLines(formatAlert({ geometry: null })).join('\n')).not.toContain(
        '**Geometry:**',
      );
    });
  });

  describe('window mode (issue #81)', () => {
    const WINDOW = { start: '2026-11-11T02:00:00Z', end: '2026-11-11T03:00:00Z' };
    const WINDOWS = [
      ['start and end', WINDOW, 'between 2026-11-11T02:00:00Z and 2026-11-11T03:00:00Z'],
      ['start alone', { start: WINDOW.start }, 'since 2026-11-11T02:00:00Z'],
      ['end alone', { end: WINDOW.end }, 'at or before 2026-11-11T03:00:00Z'],
    ] as const;

    const render = (result: Parameters<NonNullable<typeof searchAlertsTool.format>>[0]) =>
      (searchAlertsTool.format!(result)[0] as { type: 'text'; text: string }).text;
    const joined = (result: { content: unknown[] }) =>
      result.content.map((block) => (block as { text: string }).text).join('\n');

    beforeEach(() => {
      // The retention notice reads the clock; hold it a few hours past the window.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-11T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(WINDOWS)(
      'heads a page searched with %s as the messages issued in the window',
      (_label, window, words) => {
        const two = render({ alerts: [formatAlert(), formatAlert({ id: 'urn:test:2' })], window });
        const one = render({ alerts: [formatAlert()], window });

        expect(two.split('\n')[0]).toBe(`## 2 Alert Messages Issued ${words}`);
        expect(one.split('\n')[0]).toBe(`## 1 Alert Message Issued ${words}`);
        expect(two).not.toContain('Active Alert');
        expect(render({ alerts: [formatAlert()] }).split('\n')[0]).toBe('## 1 Active Alert');
      },
    );

    it.each(WINDOWS)(
      'says no message issued in a window searched with %s was returned, never that no active alert was',
      (_label, window, words) => {
        expect(render({ alerts: [], window })).toBe(
          `No alert messages issued ${words} were returned. See the notice below for what that means and what to try next.`,
        );
        expect(render({ alerts: [], window })).not.toContain('active');
      },
    );

    it('returns the window as sent to NWS in structuredContent, and none on an active search', async () => {
      mockSearchAlertWindow.mockResolvedValue(alertResult);
      mockSearchAlerts.mockResolvedValueOnce(alertResult);

      const both = await runToolContract(searchAlertsTool, {
        start: ' 2026-11-10t20:00:00-0600 ',
        end: WINDOW.end,
      });
      const endOnly = await runToolContract(searchAlertsTool, { end: WINDOW.end });
      const active = await runToolContract(searchAlertsTool, {});

      expect(both.structuredContent).toMatchObject({
        window: { start: '2026-11-10T20:00:00-06:00', end: WINDOW.end },
      });
      expect(mockSearchAlertWindow).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ start: '2026-11-10T20:00:00-06:00', end: WINDOW.end }),
        expect.anything(),
      );
      expect((endOnly.structuredContent as { window: object }).window).toEqual({
        end: WINDOW.end,
      });
      expect(active.structuredContent).not.toHaveProperty('window');
      expect(joined(active).split('\n')[0]).toBe('## 1 Active Alert');
    });

    it('carries the same window, messages, and paging fields on both surfaces', async () => {
      const messages = [1, 2, 3].map((n) =>
        formatAlert({
          id: `urn:test:window:${n}`,
          headline: `Small Craft Advisory number ${n}`,
          sent: `2026-11-11T02:${50 - n}:00Z`,
        }),
      );
      mockSearchAlertWindow.mockResolvedValueOnce({ alerts: messages });

      const result = await runToolContract(searchAlertsTool, { ...WINDOW, limit: 2 });
      const data = result.structuredContent as {
        alerts: { id: string; headline: string }[];
        window: { start: string; end: string };
        shown: number;
        appliedFilters: string;
        nextCursor: string;
        notice: string;
      };
      const text = joined(result);

      expect(result.isError).toBeFalsy();
      expect(data.window).toEqual(WINDOW);
      expect(text.split('\n')[0]).toBe(
        `## 2 Alert Messages Issued between ${data.window.start} and ${data.window.end}`,
      );
      expect(data.alerts.map((alert) => alert.id)).toEqual([messages[0]!.id, messages[1]!.id]);
      for (const alert of data.alerts) {
        expect(text).toContain(`_ID: ${alert.id}_`);
        expect(text).toContain(`**${alert.headline}**`);
      }
      // The extra message that signals more remain reaches neither surface.
      expect(text).not.toContain(messages[2]!.id);
      expect(data.shown).toBe(2);
      expect(data).not.toHaveProperty('totalCount');
      expect(text).toContain(`**Filters:** \`${data.appliedFilters}\``);
      expect(data.appliedFilters).toBe(`start=${WINDOW.start}, end=${WINDOW.end}`);
      expect(text).toContain(data.nextCursor);
      expect(text).toContain(`> ${data.notice}`);
    });
  });
});
