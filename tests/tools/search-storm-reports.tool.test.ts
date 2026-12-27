/**
 * @fileoverview Tests for nws_search_storm_reports through its public contract, over the real
 * storm report and NWS services and a stand-in upstream.
 * @module tests/tools/search-storm-reports
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { decodeCursor, encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchStormReportsTool } from '@/mcp-server/tools/definitions/search-storm-reports.tool.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import { initStormReportService } from '@/services/storm-reports/storm-report-service.js';
import {
  type CapturedProduct,
  injuryProduct,
  keyWestProduct,
  sacramentoProduct,
  traceProduct,
  zeroVisibilityProduct,
} from '../fixtures/storm-report-products.js';
import {
  type FakeEntry,
  type FakeProduct,
  hang,
  jsonResponse,
  productText,
  type StormReportUpstream,
  stubStormReportUpstream,
} from '../fixtures/storm-report-upstream.js';
import { fakeTimeoutSignals } from '../helpers/fake-timeout-signals.js';

const NOW = Date.parse('2026-12-27T18:00:00Z');
const TRUCKEE = { latitude: 39.33, longitude: -120.18 };

const captured = (id: string, product: CapturedProduct): FakeProduct => ({ id, ...product });

/** One product holding `entries`, issued at 13:12 UTC unless told otherwise. */
const filed = (
  id: string,
  entries: readonly FakeEntry[],
  issuanceTime = '2026-12-27T13:12:00+00:00',
): FakeProduct => ({ id, issuanceTime, productText: productText({ entries }) });

/** Entries a minute apart, newest first: `r0` at 4:57 AM, `r1` at 4:56 AM. */
const minuteApart = (count: number): FakeEntry[] =>
  Array.from({ length: count }, (_, index) => {
    const minutes = 4 * 60 + 57 - index;
    const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')} AM`;
    return { time, place: `r${index}` };
  });

interface StructuredReport {
  readonly place: string;
  readonly [field: string]: unknown;
}
interface Structured {
  readonly nextCursor?: string;
  readonly notice?: string;
  readonly reports: readonly StructuredReport[];
  readonly [field: string]: unknown;
}

async function call(args: Record<string, unknown>) {
  const pending = runToolContract(searchStormReportsTool, args as never);
  await vi.advanceTimersByTimeAsync(60_000);
  const result = await pending;
  const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  return { result, text, structured: result.structuredContent as unknown as Structured };
}

/** A failed call's error envelope. */
async function callError(args: Record<string, unknown>) {
  const { result, text } = await call(args);
  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as {
    error: { code: number; data: Record<string, unknown>; message: string };
  };
  return { ...error, text };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  fakeTimeoutSignals();
  initNwsService();
  initStormReportService();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('one answer on both surfaces', () => {
  it('returns the reports of a real product, times in UTC with local time in the text', async () => {
    stubStormReportUpstream({ products: [captured('sto', sacramentoProduct)] });
    const { structured, text } = await call({ latitude: 38.7, longitude: -121.35, radius_km: 20 });

    expect(structured).toEqual({
      reports: [
        {
          eventType: 'Flood',
          time: '2026-12-27T00:57:00Z',
          place: '2 S North Highlands',
          county: 'Sacramento',
          state: 'CA',
          latitude: 38.64,
          longitude: -121.39,
          distanceKm: 7.5,
          bearing: 'SSW',
          magnitude: null,
          magnitudeUnit: null,
          magnitudeBasis: null,
          source: 'Law Enforcement',
          remarks:
            'CHP reported water had accumulated up to the fog line between Auburn Blvd Offramp and Business 80 Offramp on Eastbound I-80.',
          office: 'STO',
          issuedAt: '2026-12-27T01:12:00Z',
          correction: false,
        },
        expect.objectContaining({ place: '4 S Lincoln', time: '2026-12-27T00:51:00Z' }),
      ],
      typeCounts: [{ eventType: 'Flood', count: 2 }],
      timeZone: 'America/Los_Angeles',
      windowStart: '2026-12-26T18:00:00Z',
      offices: ['STO'],
      totalCount: 2,
      shown: 2,
      appliedFilters: 'within 20 km of (38.7, -121.35), events since 2026-12-26T18:00:00Z',
    });
    expect(text).toContain('## 2 Preliminary Storm Reports');
    expect(text).toContain('**Time zone:** America/Los_Angeles');
    expect(text).toContain('**All matches by type:** Flood 2');
    expect(text).toContain('**Offices searched:** STO');
    expect(text).toMatch(
      /\*\*Events since:\*\* Sat, Dec 26.* 10:00 AM PST \(2026-12-26T18:00:00Z\)/,
    );
    expect(text).toContain('### Flood: 2 S North Highlands');
    expect(text).toMatch(/\*\*Time:\*\* Sat, Dec 26.* 4:57 PM PST \(2026-12-27T00:57:00Z\)/);
    expect(text).toContain('**County or zone:** Sacramento, CA');
    expect(text).toContain(
      '**Position:** 38.64, -121.39; 7.5 km (4.7 mi) SSW from the search point',
    );
    expect(text).toContain('**Amount:** none given');
    expect(text).toContain('**Reported by:** Law Enforcement');
    expect(text).toMatch(
      /\*\*Filed:\*\* STO, Sat, Dec 26.* 5:12 PM PST \(2026-12-27T01:12:00Z\)\n/,
    );
    expect(text).toContain('**Remarks:** CHP reported water had accumulated');
  });

  it('returns the Key West reports, marine zones included', async () => {
    stubStormReportUpstream({
      land: ['KEY'],
      timeZone: 'America/New_York',
      products: [captured('key', keyWestProduct)],
    });
    const { structured, text } = await call({ latitude: 24.55, longitude: -81.78, hours: 168 });
    expect(structured.reports.map(({ county, place }) => `${place} / ${county}`)).toEqual([
      '9 S Sugarloaf Key / GMZ054',
      '9 SW Key West / GMZ044',
      '14 NW Key West / GMZ033',
      'Boca Chica (KNQX) / FLC087',
      'Key West International / FLC087',
      'Harbor Key Bank Light / GMZ035',
    ]);
    expect(text).toContain('**County or zone:** GMZ054, GM');
    expect(text).toContain('**Amount:** 43 mph (69 km/h), measured');
  });

  it('reads a trace as a trace and a zero as a zero', async () => {
    stubStormReportUpstream({
      products: [captured('phi', traceProduct), captured('hnx', zeroVisibilityProduct)],
    });
    const trace = await call({ latitude: 39.68, longitude: -75.61, hours: 168 });
    expect(trace.structured.reports).toMatchObject([
      { magnitude: 'T', magnitudeUnit: 'inch', magnitudeBasis: 'measured' },
    ]);
    expect(trace.text).toContain('**Amount:** trace (T inch), measured');
    const zero = await call({ latitude: 37.11, longitude: -120.27 });
    expect(zero.structured.reports).toMatchObject([{ magnitude: '0.00', magnitudeUnit: 'mile' }]);
    expect(zero.text).toContain('**Amount:** 0.00 mile (0 km), estimated');
  });

  it.each([
    ['M10.2 inch', '10.2 inch (259.1 mm), measured'],
    ['E0.75 INCH', '0.75 INCH (19.1 mm), estimated'],
    ['U58 MPH', '58 MPH (93 km/h), basis unknown'],
    ['E0.25 mile', '0.25 mile (0.4 km), estimated'],
    ['M-20 F', '-20 F (-29°C), measured'],
    ['E80+ MPH', '80+ MPH, estimated'],
    ['M12 ft', '12 ft, measured'],
    ['EF4', 'EF4'],
    ['', 'none given'],
  ])('shows the amount %j as %j', async (magnitude, expected) => {
    stubStormReportUpstream({ products: [filed('a', [{ time: '0457 AM', magnitude }])] });
    const { text } = await call(TRUCKEE);
    expect(text).toContain(`**Amount:** ${expected}\n`);
  });

  it('keeps line breaks and markup in remarks, and marks a correction', async () => {
    stubStormReportUpstream({
      land: ['OKX'],
      products: [
        captured('okx', injuryProduct),
        {
          id: 'fix',
          issuanceTime: '2026-12-27T13:12:00+00:00',
          productText: productText({
            title: 'Preliminary Local Storm Report...Corrected',
            entries: [{ time: '0457 AM', remarks: ['Gauge *read* [twice](x).'] }],
          }),
        },
      ],
    });
    const injury = await call({ latitude: 40.71, longitude: -73.96, hours: 168 });
    expect(injury.structured.reports[0]?.remarks).toMatch(
      /^\*\*\* 1 INJ \*\*\*\nA woman sustained/,
    );
    expect(injury.text).toContain('**Remarks:** \\*\\*\\* 1 INJ \\*\\*\\*\\\nA woman sustained');
    const corrected = await call(TRUCKEE);
    expect(corrected.structured.reports[0]).toMatchObject({
      correction: true,
      remarks: 'Gauge *read* [twice](x).',
    });
    expect(corrected.text).toMatch(/\*\*Filed:\*\* .*\), in a correction\n/);
    expect(corrected.text).not.toContain('Gauge *read* [twice](x)');
  });

  it('gives UTC alone, and says so, where NWS has no time zone', async () => {
    stubStormReportUpstream({ timeZone: null, products: [filed('a', [{ time: '0457 AM' }])] });
    const { structured, text } = await call(TRUCKEE);
    expect(structured.timeZone).toBeNull();
    expect(structured.notice).toBe(
      'NWS gave no time zone for this point, so times are in UTC only.',
    );
    expect(text).toMatch(/\*\*Time:\*\* Sun, Dec 27.* 12:57 PM UTC \(2026-12-27T12:57:00Z\)/);
  });
});

describe('event types', () => {
  const MIXED: FakeEntry[] = [
    { time: '0457 AM', eventType: 'Snow', place: 'snow' },
    { time: '0456 AM', eventType: 'TSTM WND GST', place: 'thunderstorm gust' },
    { time: '0455 AM', eventType: 'Non-Tstm Wnd Gst', place: 'other gust' },
    { time: '0454 AM', eventType: 'Flash Flood', place: 'flash flood' },
    { time: '0453 AM', eventType: 'Coastal Flood', place: 'coastal flood' },
    { time: '0452 AM', eventType: 'ICE SHOVE', place: 'ice shove' },
  ];

  it.each([
    [['flood'], ['flash flood', 'coastal flood']],
    [['Heavy Snow'], ['snow']],
    [['thunderstorm wind'], ['thunderstorm gust']],
    // One matches by word, one by abbreviation, one by a type NWS doesn't list.
    [
      ['snow', 'Non-Tstm Wnd Gst', 'ice'],
      ['snow', 'other gust', 'ice shove'],
    ],
    [
      ['wind', 'WND GST', 'wind'],
      ['thunderstorm gust', 'other gust'],
    ],
    [['  snow ', '', ' '], ['snow']],
  ])('keeps the types %j selects', async (event_types, expected) => {
    stubStormReportUpstream({ products: [filed('a', MIXED)] });
    const { structured } = await call({ ...TRUCKEE, event_types });
    expect(structured.reports.map(({ place }) => place)).toEqual(expected);
    expect(structured.totalCount).toBe(expected.length);
  });

  it('lists what the terms selected, a type found outside the known ones included', async () => {
    stubStormReportUpstream({ products: [filed('a', MIXED)] });
    const { structured, text } = await call({ ...TRUCKEE, event_types: ['ice', 'tstm wnd gst'] });
    expect(structured).toMatchObject({
      matchedEventTypes: [
        'Ice Jam',
        'Ice Jam Flooding',
        'ICE SHOVE',
        'Ice Storm',
        'Snow/Ice Dmg',
        'Tstm Wnd Gst',
      ],
      typeCounts: [
        { eventType: 'ICE SHOVE', count: 1 },
        { eventType: 'Tstm Wnd Gst', count: 1 },
      ],
      appliedFilters:
        'within 50 km of (39.33, -120.18), events since 2026-12-26T18:00:00Z, event_types=ice, tstm wnd gst',
    });
    expect(text).toContain(
      '**Matched Types:** Ice Jam, Ice Jam Flooding, ICE SHOVE, Ice Storm, Snow/Ice Dmg, Tstm Wnd Gst',
    );
  });

  it.each([[[]], [['']], [['  ', '']]])('reads %j as no filter', async (event_types) => {
    stubStormReportUpstream({ products: [filed('a', MIXED)] });
    const { structured } = await call({ ...TRUCKEE, event_types });
    expect(structured.totalCount).toBe(6);
    expect(structured).not.toHaveProperty('matchedEventTypes');
  });

  it('fails on a term that is no type, naming it and the types, before any request', async () => {
    const upstream = stubStormReportUpstream({ products: [filed('a', MIXED)] });
    const error = await callError({
      ...TRUCKEE,
      event_types: ['snow', 'mudslide', 'power outage'],
    });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: expect.stringContaining(
        'No NWS storm report type matches "mudslide", "power outage". The types are: Avalanche, Blizzard,',
      ),
      data: {
        reason: 'unknown_event_type',
        unknown: ['mudslide', 'power outage'],
        eventTypes: expect.arrayContaining(['Landslide', 'High Surf']),
        recovery: { hint: expect.stringContaining('omit event_types for every type') },
      },
    });
    expect(error.text).toContain('Landslide');
    expect(upstream.count()).toBe(0);
  });
});

describe('an answer with nothing in it', () => {
  it('says what was searched and that late reports are normal', async () => {
    stubStormReportUpstream({ products: [] });
    const { structured, text } = await call({ ...TRUCKEE, hours: 48 });
    expect(structured).toMatchObject({
      reports: [],
      typeCounts: [],
      totalCount: 0,
      shown: 0,
      offices: ['STO'],
      notice:
        'No storm reports were found within 50 km of (39.33, -120.18) for events since 2026-12-25T18:00:00Z. Reports are preliminary and often filed hours after the event, so this does not show that nothing happened.',
    });
    expect(text).toContain('so this does not show that nothing happened');
    expect(text).toContain('**Offices searched:** STO');
  });

  it('counts the other types a filter removed', async () => {
    stubStormReportUpstream({
      products: [
        filed('a', [
          { time: '0457 AM', eventType: 'Flood' },
          { time: '0456 AM', eventType: 'Landslide' },
          { time: '0455 AM', eventType: 'Flood' },
        ]),
      ],
    });
    const { structured } = await call({ ...TRUCKEE, event_types: ['hail'] });
    expect(structured.notice).toBe(
      'No matching storm reports were found within 50 km of (39.33, -120.18) for events since 2026-12-26T18:00:00Z. Reports of other types there: Flood 2, Landslide 1. Reports are preliminary and often filed hours after the event, so this does not show that nothing happened.',
    );
    expect(structured.matchedEventTypes).toEqual(['Hail', 'Marine Hail']);
  });

  it('says beside its matches what a filter left out, on the first page alone', async () => {
    stubStormReportUpstream({
      products: [
        filed('a', [
          { time: '0457 AM', eventType: 'Flood' },
          { time: '0456 AM', eventType: 'Tstm Wnd Dmg' },
          { time: '0455 AM', eventType: 'Flood' },
          { time: '0454 AM', eventType: 'Hail' },
        ]),
      ],
    });
    const LEFT_OUT = 'Other reports in the area, left out by event_types: Hail 1, Tstm Wnd Dmg 1.';

    const first = await call({ ...TRUCKEE, event_types: ['flood'], limit: 1 });
    expect(first.structured).toMatchObject({ totalCount: 2, shown: 1 });
    expect(first.structured.notice).toContain(LEFT_OUT);
    expect(first.text).toContain(LEFT_OUT);

    const second = await call({ ...TRUCKEE, cursor: first.structured.nextCursor });
    expect(second.structured.shown).toBe(1);
    expect(second.structured.notice ?? '').not.toContain('left out by');

    const everyType = await call({ ...TRUCKEE });
    expect(everyType.structured.notice ?? '').not.toContain('left out by');
  });

  it('fails as out_of_scope where no office covers the circle, with a way out', async () => {
    stubStormReportUpstream({ land: [], timeZone: null, products: [] });
    expect(await callError({ latitude: 51.5, longitude: -0.12 })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'No NWS forecast office covers any place within 50 km of (51.5, -0.12).',
      data: {
        reason: 'out_of_scope',
        recovery: { hint: expect.stringContaining('raise radius_km') },
      },
    });
  });

  it('answers a point outside the US with an office in reach', async () => {
    stubStormReportUpstream({ land: ['DTX', 'CLE'], timeZone: null, products: [] });
    const { structured } = await call({ latitude: 42.3, longitude: -83.05 });
    expect(structured).toMatchObject({ offices: ['CLE', 'DTX'], totalCount: 0 });
  });
});

describe('an answer that may be incomplete', () => {
  const NOT_COMPLETE = 'Reports may be missing and totalCount is not complete: ';
  const three = () => [
    filed('a', [{ time: '0457 AM', place: 'a' }]),
    filed('b', [{ time: '0456 AM', place: 'b' }], '2026-12-27T13:00:00+00:00'),
    filed('c', [{ time: '0455 AM', place: 'c' }], '2026-12-27T12:59:00+00:00'),
  ];
  const isProduct = (id: string) => (url: URL) => url.pathname === `/products/${id}`;

  it('says how many products could not be read', async () => {
    stubStormReportUpstream({
      products: three(),
      override: (url) => (isProduct('b')(url) ? Promise.resolve(jsonResponse({}, 500)) : undefined),
    });
    const { structured, text } = await call(TRUCKEE);
    expect(structured.totalCount).toBe(2);
    expect(structured.notice).toBe(
      `${NOT_COMPLETE}1 of 3 storm report products could not be read. Call again with the same inputs to try for the rest; products already read are kept.`,
    );
    expect(text).toContain('1 of 3 storm report products could not be read');
  });

  it('says when it ran out of time, and warns before paging on', async () => {
    let reads = 0;
    const many = Array.from({ length: 30 }, (_, index) =>
      filed(
        `p${index}`,
        [{ time: '0457 AM', place: `p${index}` }],
        `2026-12-27T13:${59 - index}:00+00:00`,
      ),
    );
    stubStormReportUpstream({
      products: many,
      // Two answer; the rest hang until the call's time is up.
      override: (url, signal) =>
        url.pathname.startsWith('/products/') && ++reads > 2 ? hang(signal) : undefined,
    });
    const { structured } = await call({ ...TRUCKEE, limit: 1 });
    expect(structured).toMatchObject({ totalCount: 2, shown: 1 });
    expect(structured.notice).toMatch(
      /^Reports may be missing and totalCount is not complete: 8 of 30 storm report products could not be read; this call ran out of time before reading 20 of 30 storm report products, issued at or before 2026-12-27T13:49:00Z\. Call again with the same inputs before paging on to try for the rest; products already read are kept\. This page holds 1 of 2 reports\./,
    );
  });

  it('says how far back the product list goes', async () => {
    const many = Array.from({ length: 501 }, (_, index) => ({
      ...filed(`p${index}`, [{ time: '0457 AM', place: 'one' }]),
      issuanceTime: new Date(NOW - index * 60_000).toISOString(),
    }));
    stubStormReportUpstream({
      products: many,
      override: (url) =>
        url.searchParams.has('end') ? Promise.resolve(jsonResponse({}, 503)) : undefined,
    });
    expect((await call(TRUCKEE)).structured.notice).toBe(
      `${NOT_COMPLETE}the NWS product list could be read only back to 2026-12-27T09:41:00Z, so products issued before then are not in it. Call again with the same inputs to try for the rest; products already read are kept.`,
    );
  });

  it('says how many entries it left out, and where to read them', async () => {
    const good = productText({ entries: [{ time: '0457 AM' }, { time: '0456 AM' }] });
    const state: StormReportUpstream = {
      products: [
        {
          id: 'a',
          issuanceTime: '2026-12-27T13:12:00+00:00',
          productText: good.replace('39.30N', '39.3ON'),
        },
      ],
    };
    stubStormReportUpstream(state);
    const { structured } = await call(TRUCKEE);
    expect(structured.totalCount).toBe(1);
    expect(structured.notice).toBe(
      '1 report entry is left out for want of a readable time, position, or type, and may belong to this search. The products are at https://api.weather.gov/products/types/LSR/locations/STO.',
    );
  });

  it('points to the whole product list for a product that names no office', async () => {
    const text = productText({ entries: [{ time: '0457 AM' }] });
    stubStormReportUpstream({
      products: [
        {
          id: 'a',
          issuanceTime: '2026-12-27T13:12:00+00:00',
          productText: text.replace('LSRSTO', ''),
        },
        {
          id: 'b',
          issuanceTime: '2026-12-27T13:10:00+00:00',
          productText: text.replace('39.30N', '39.3ON'),
        },
      ],
    });
    expect((await call(TRUCKEE)).structured.notice).toContain(
      'The products are at https://api.weather.gov/products/types/LSR and https://api.weather.gov/products/types/LSR/locations/STO.',
    );
  });
});

describe('paging', () => {
  /** Walk every page, handing each cursor on with `extra` inputs. */
  async function walk(first: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const pages: Structured[] = [];
    let args: Record<string, unknown> = first;
    for (;;) {
      const { structured } = await call(args);
      pages.push(structured);
      if (!structured.nextCursor || pages.length > 20) return pages;
      args = { ...TRUCKEE, ...extra, cursor: structured.nextCursor };
    }
  }
  const placesOf = (pages: readonly Structured[]) =>
    pages.map(({ reports }) => reports.map(({ place }) => place));

  it('walks a filtered search whole, page size and query carried by the cursor', async () => {
    const entries = minuteApart(7).map((entry, index) => ({
      ...entry,
      eventType: index % 2 === 0 ? 'Snow' : 'Hail',
    }));
    stubStormReportUpstream({ products: [filed('a', entries)] });
    // Everything but the coordinates is the cursor's to say.
    const pages = await walk(
      { ...TRUCKEE, event_types: ['snow'], limit: 2, radius_km: 60, hours: 48 },
      { event_types: ['hail'], limit: 50, radius_km: 1, hours: 1 },
    );
    expect(placesOf(pages)).toEqual([
      ['r0', 'r2'],
      ['r4', 'r6'],
    ]);
    for (const page of pages) {
      expect(page).toMatchObject({
        totalCount: 4,
        windowStart: '2026-12-25T18:00:00Z',
        appliedFilters:
          'within 60 km of (39.33, -120.18), events since 2026-12-25T18:00:00Z, event_types=snow',
      });
    }
    expect(pages[0]?.notice).toBe(
      'Other reports in the area, left out by event_types: Hail 3. This page holds 2 of 4 reports. Pass nextCursor back as cursor, with the same latitude and longitude, for the next page.',
    );
    expect(pages[1]).not.toHaveProperty('nextCursor');
    expect(pages[1]).not.toHaveProperty('notice');
  });

  it('neither repeats nor skips a report among many at one time and place', async () => {
    const tied = Array.from({ length: 11 }, (_, index) => ({
      time: '0457 AM',
      place: `t${index}`,
    }));
    stubStormReportUpstream({ products: [filed('a', tied)] });
    const seen = placesOf(await walk({ ...TRUCKEE, limit: 3 })).flat();
    expect(seen).toHaveLength(11);
    expect(new Set(seen).size).toBe(11);
  });

  it('keeps its place when reports are filed between pages', async () => {
    const state: StormReportUpstream = { products: [filed('a', minuteApart(5))] };
    stubStormReportUpstream(state);
    const first = await call({ ...TRUCKEE, limit: 2 });
    expect(placesOf([first.structured])).toEqual([['r0', 'r1']]);

    state.products = [
      ...state.products,
      filed(
        'later',
        [
          { time: '0930 AM', place: 'newer event' },
          { time: '0454 AM', place: 'late report', position: '39.33N 120.18W' },
        ],
        '2026-12-27T18:00:30+00:00',
      ),
    ];
    const second = await call({ ...TRUCKEE, cursor: first.structured.nextCursor });
    const third = await call({ ...TRUCKEE, cursor: second.structured.nextCursor });
    expect(placesOf([second.structured, third.structured])).toEqual([
      ['r2', 'late report'],
      ['r3', 'r4'],
    ]);
    expect(second.structured.totalCount).toBe(7);
  });

  it('says when nothing remains past the last page', async () => {
    const state: StormReportUpstream = { products: [filed('a', minuteApart(3))] };
    stubStormReportUpstream(state);
    const first = await call({ ...TRUCKEE, limit: 2 });
    state.products = [filed('b', minuteApart(2))];
    const { structured } = await call({ ...TRUCKEE, cursor: first.structured.nextCursor });
    expect(structured).toMatchObject({
      reports: [],
      totalCount: 2,
      notice: 'No reports remain past the previous page.',
    });
  });

  it('serves a limit past the cap as the cap, on every page', async () => {
    // 501 reports, one a minute.
    const start = Date.parse('2026-12-27T17:59:00Z');
    const entries = Array.from({ length: 501 }, (_, index): FakeEntry => {
      const pacific = new Date(start - index * 60_000 - 8 * 3_600_000);
      const hour = pacific.getUTCHours();
      return {
        time: `${String(hour % 12 || 12).padStart(2, '0')}${String(pacific.getUTCMinutes()).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`,
        place: `r${index}`,
      };
    });
    stubStormReportUpstream({ products: [filed('a', entries)] });
    const first = await call({ ...TRUCKEE, limit: 900 });
    expect(first.structured).toMatchObject({
      shown: 500,
      totalCount: 501,
      requestedLimit: 900,
      effectiveLimit: 500,
      notice: expect.stringMatching(/^Requested limit 900 exceeds the per-page cap of 500/),
    });
    const second = await call({ ...TRUCKEE, cursor: first.structured.nextCursor });
    expect(second.structured.reports.map(({ place }) => place)).toEqual(['r500']);
    expect(second.structured).not.toHaveProperty('requestedLimit');
  });

  it('reads a blank cursor as the first page', async () => {
    stubStormReportUpstream({ products: [filed('a', minuteApart(3))] });
    expect((await call({ ...TRUCKEE, cursor: '  ' })).structured.shown).toBe(3);
  });

  describe('a cursor it did not mint', () => {
    const minted = {
      offset: 0,
      limit: 2,
      query: { ...TRUCKEE, radiusKm: 50, since: '2026-12-26T18:00:00Z' },
      after: { timeMs: NOW, metres: 10, hash: 'abc' },
    };

    it.each<[string, string]>([
      ['garbled', 'not-a-cursor'],
      ["another tool's", encodeCursor({ offset: 25, limit: 25 })],
      ['with no position', encodeCursor({ ...minted, after: undefined })],
      ['with an extra key', encodeCursor({ ...minted, query: { ...minted.query, office: 'STO' } })],
      [
        'with too wide a circle',
        encodeCursor({ ...minted, query: { ...minted.query, radiusKm: 9_000 } }),
      ],
      [
        'with no such date',
        encodeCursor({ ...minted, query: { ...minted.query, since: '2026-02-30T00:00:00Z' } }),
      ],
      [
        'with a term that is no type',
        encodeCursor({ ...minted, query: { ...minted.query, eventTypes: ['mudslide'] } }),
      ],
    ])('is refused before any request: %s', async (_, cursor) => {
      const upstream = stubStormReportUpstream({ products: [] });
      expect(await callError({ ...TRUCKEE, cursor })).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_cursor' },
      });
      expect(upstream.count()).toBe(0);
    });

    it('is refused with other coordinates, naming its own', async () => {
      stubStormReportUpstream({ products: [filed('a', minuteApart(3))] });
      const { structured } = await call({ ...TRUCKEE, limit: 1 });
      const error = await callError({
        latitude: 40,
        longitude: -120.18,
        cursor: structured.nextCursor,
      });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: {
          reason: 'invalid_cursor',
          recovery: { hint: expect.stringContaining('latitude 39.33, longitude -120.18') },
        },
      });
    });

    it('is the shape it mints', async () => {
      stubStormReportUpstream({ products: [filed('a', minuteApart(3))] });
      const { structured } = await call({ ...TRUCKEE, limit: 1 });
      expect(decodeCursor(structured.nextCursor ?? '', {} as never)).toEqual({
        offset: 0,
        limit: 1,
        query: minted.query,
        after: {
          timeMs: Date.parse('2026-12-27T12:57:00Z'),
          metres: 3753,
          hash: expect.any(String),
        },
      });
    });
  });
});

describe('inputs', () => {
  it.each([
    [{ lat: 39.33, lon: -120.18 }],
    [{ latitude: 39.33, lng: -120.18, radius_km: 50, event: 'snow' }],
    [{ ...TRUCKEE, radiusKm: 50, event_type: ['snow'], hours: '24' }],
  ])('takes the names and forms of its siblings: %j', async (args) => {
    stubStormReportUpstream({ products: [filed('a', minuteApart(2))] });
    expect((await call(args)).structured).toMatchObject({ totalCount: 2 });
  });

  it.each([
    [{ ...TRUCKEE, radius_km: 0 }],
    [{ ...TRUCKEE, radius_km: 501 }],
    [{ ...TRUCKEE, hours: 0 }],
    [{ ...TRUCKEE, hours: 169 }],
    [{ ...TRUCKEE, hours: 1.5 }],
    [{ ...TRUCKEE, limit: 0 }],
    [{ latitude: 91, longitude: 0 }],
    [{ latitude: 39.33 }],
    // Without its unit, a radius could be miles.
    [{ ...TRUCKEE, radius: 50 }],
  ])('refuses %j before any request', async (args) => {
    const upstream = stubStormReportUpstream({ products: [] });
    expect((await callError(args)).code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream.count()).toBe(0);
  });

  it('answers a caller that leaves with a cancellation', async () => {
    stubStormReportUpstream({
      products: [filed('a', minuteApart(2))],
      override: (url, signal) => (url.pathname === '/products/a' ? hang(signal) : undefined),
    });
    const leaving = new AbortController();
    const pending = runToolContract(searchStormReportsTool, TRUCKEE as never, {
      context: { signal: leaving.signal },
    });
    await vi.advanceTimersByTimeAsync(1_000);
    leaving.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});
