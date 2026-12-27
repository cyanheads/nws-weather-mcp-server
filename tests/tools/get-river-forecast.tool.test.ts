/**
 * @fileoverview Tests for nws_get_river_forecast, through the real service over captured
 * answers of both sources: a search and its pages, one gauge, the notices that keep an
 * answer from reading as an all-clear, and the declared failures, on both client surfaces.
 * @module tests/tools/get-river-forecast
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { decodeCursor, encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GAUGE_ID_INPUT_PATTERN,
  getRiverForecastTool,
} from '@/mcp-server/tools/definitions/get-river-forecast.tool.js';
import { getNwpsService, initNwpsService } from '@/services/nwps/nwps-service.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import {
  CAPTURED_AT,
  forecastSeries,
  gaugeRecord,
  json,
  type MapRow,
  mapRow,
  RATE_LIMITED,
  riverUpstream,
  UNKNOWN_GAUGE,
} from '../fixtures/river-upstream.js';

const MIRABEL = { latitude: 38.4941, longitude: -122.8533 };
const GUAM = { latitude: 13.45, longitude: 144.78 };

let upstream: ReturnType<typeof riverUpstream>;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(CAPTURED_AT) });
  upstream = riverUpstream();
  vi.stubGlobal('fetch', upstream.fetch);
  initNwsService();
  initNwpsService();
});

afterEach(() => {
  getNwpsService().dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Input = z.input<typeof getRiverForecastTool.input>;

/** Runs a call and returns both surfaces: the structured answer or error, and the text. */
async function run(args: Input | Record<string, unknown>) {
  const pending = runToolContract(getRiverForecastTool, args as Input);
  await vi.advanceTimersByTimeAsync(30_000);
  const result = await pending;
  const text = result.content
    .map((block) => ('text' in block ? block.text : ''))
    .join('\n')
    // Bun writes "Dec 27 at 7:45 AM" where Node writes "Dec 27, 7:45 AM".
    .replace(/(\w{3} \d{1,2}) at (\d)/g, '$1, $2');
  return { isError: result.isError === true, data: result.structuredContent as any, text };
}

const nwpsPaths = () =>
  upstream.urls('nwps').map(({ pathname }) => pathname.replace('/nwps/v1/gauges/', ''));
const idsOf = (data: { gauges: { gaugeId: string }[] }) => data.gauges.map((g) => g.gaugeId);

/** `count` gauges in a line north of Mirabel, 1 km apart, those named in `forecast` with one. */
function lineOfGauges(count: number, forecast: readonly number[] = []) {
  const place = (row: MapRow, i: number): MapRow => ({
    ...row,
    gaugelid: `L${String(i).padStart(4, '0')}`,
    latitude: MIRABEL.latitude + i / 111.195,
    longitude: MIRABEL.longitude,
  });
  const numbers = Array.from({ length: count }, (_, i) => i);
  upstream.observed = numbers.map((i) => place(mapRow('observed', 'WDSC1'), i));
  upstream.forecast = numbers.map((i) =>
    place(mapRow('forecast', forecast.includes(i) ? 'MWEC1' : 'WDSC1'), i),
  );
}

describe('a search', () => {
  it('lists gauges nearest first on both surfaces, with counts and no NWPS request', async () => {
    const { data, text } = await run(MIRABEL);

    expect(data).toMatchObject({
      searchedArea: 'within 50 km of (38.4941, -122.8533)',
      totalCount: 3,
      withForecastCount: 1,
      shown: 3,
      timeZone: 'America/Los_Angeles',
    });
    expect(data).not.toHaveProperty('nextCursor');
    expect(data).not.toHaveProperty('detail');
    expect(data).not.toHaveProperty('notice');
    expect(data.gauges[1]).toEqual({
      gaugeId: 'WDSC1',
      name: 'Russian River, Windsor',
      state: 'CA',
      latitude: 38.515745,
      longitude: -122.864715,
      distanceKm: 2.6,
      bearing: 'NNW',
      office: 'MTR',
      observed: {
        measure: 'river stage',
        level: 18.25,
        levelUnit: 'ft',
        flow: null,
        flowUnit: null,
        floodCategory: 'not_defined',
        validTime: '2026-12-27T16:00:00Z',
      },
      highestForecast: {
        measure: null,
        level: null,
        levelUnit: null,
        flow: null,
        flowUnit: null,
        floodCategory: 'fcst_not_current',
        validTime: null,
        issuedTime: null,
      },
      floodStages: null,
      lowWaterThreshold: null,
    });

    expect(text).toContain(
      [
        '### MWEC1: Mark West Creek, Mirabel Heights (CA)',
        '0 km (0 mi) SW | 38.494078, -122.853326 | Office: MTR',
        '- **Observed:** 53.56 ft, 3.83 kcfs (3830 cfs) | river stage | action stage (below flood stage) | Sun, Dec 27, 7:45 AM PST (2026-12-27T15:45:00Z)',
        '- **Highest forecast:** 60.61 ft | river stage | moderate flooding | Wed, Dec 30, 7:00 PM PST (2026-12-31T03:00:00Z) | issued Sat, Dec 26, 8:23 AM PST (2026-12-26T16:23:00Z)',
        '- **Flood stages:** action 50.5, minor 55, moderate 59, major 65 (ft)',
      ].join('\n'),
    );
    expect(text).toContain('- **Observed:** none, NWS has no current observation for this gauge');
    expect(text).toContain('**Gauges In Range:** 3');
    expect(nwpsPaths()).toEqual([]);
  });

  it('never shows a missing-value code, and says "no flooding" only where NWS does', async () => {
    const { data, text } = await run({ latitude: 39, longitude: -100, radius_km: 500, limit: 500 });
    expect(data.totalCount).toBe(0);

    // Every captured gauge, all placed in the circle.
    const here = (row: MapRow) => ({ ...row, latitude: 39, longitude: -100 });
    upstream.observed = upstream.observed.map(here);
    upstream.forecast = upstream.forecast.map(here);
    const all = await run({ latitude: 39, longitude: -100, limit: 500 });
    expect(all.data.totalCount).toBe(20);
    for (const surface of [JSON.stringify(all.data), all.text, text]) {
      expect(surface).not.toMatch(/-999\b|-9999|0001-01-01|N\/A|NaN|undefined/);
    }
    const sides = all.data.gauges.flatMap(
      (g: { observed: { floodCategory: string }; highestForecast: { floodCategory: string } }) => [
        g.observed,
        g.highestForecast,
      ],
    );
    const calm = sides.filter((s: { floodCategory: string }) => s.floodCategory === 'no_flooding');
    expect(all.text.match(/\| no flooding \|/g)).toHaveLength(calm.length);
    expect(calm.length).toBeGreaterThan(5);
  });

  it.each([
    ['WCLA3', '-1.47 ft | river stage | not current |'],
    ['EWFA3', '2.11 ft, 0.229 kcfs (229 cfs) | river stage | gauge out of service |'],
    ['DNZM7', '-0.4 ft | river stage | at or below the low-water threshold |'],
    ['ALFW1', '2032.3 ft, 9.2 kcfs (9200 cfs) | river discharge | no flooding |'],
    ['BLBA1', '-1.83 ft | water level | at or below the low-water threshold |'],
    ['ESLN8', '49.7 ft | pool elevation | major flooding |'],
    ['ADKA2', '2.14 ft | tide height | flooding unknown: NWS defines no flood category here |'],
  ])('renders %s by its unit and category', async (id, line) => {
    const { latitude, longitude } = mapRow('observed', id);
    const { text } = await run({ latitude, longitude, radius_km: 1 });
    expect(text).toContain(line);
  });

  it('names the gauges whose flood stages have no known unit', async () => {
    const { latitude, longitude } = mapRow('observed', 'ALFW1');
    const { data, text } = await run({ latitude, longitude });
    expect(data.gauges[0].floodStages).toBeNull();
    expect(data.notice).toBe(
      'NWS defines flood stages for ALFW1, but this source does not say whether they are levels or flows, so floodStages is null. Pass one as gauge_id to get its stages.',
    );
    expect(text).toContain('**Flood stages:** none given');
    expect(JSON.stringify(data)).not.toContain('85000');
  });

  it('flags an observation a day old that NWS still gives a category', async () => {
    const { latitude, longitude } = mapRow('observed', 'SGDU1');
    expect((await run({ latitude, longitude })).data.notice).toContain(
      'The observation at SGDU1 is more than 24 hours old, though NWS has not marked it as not current.',
    );
    const twin = { ...mapRow('observed', 'SGDU1'), gaugelid: 'SGDU2' };
    upstream.observed = [...upstream.observed, twin];
    expect((await run({ latitude, longitude })).data.notice).toContain(
      'The observations at SGDU1 and SGDU2 are more than 24 hours old, though NWS has not marked them as not current.',
    );
    // An hour on the other side of the line, and a stale one NWS did mark, are both left alone.
    const row = mapRow('observed', 'SGDU1');
    for (const over of [{ obstime: '2026-12-26 18:41:00' }, { status: 'obs_not_current' }]) {
      upstream.observed = [{ ...row, ...over }];
      expect((await run({ latitude, longitude })).data.notice).not.toContain('24 hours');
    }
  });

  it.each([
    [{}, ' A larger radius_km, up to 500, may reach a gauge.'],
    [{ radius_km: 500 }, ''],
    [{ forecast_only: true }, ' A larger radius_km, up to 500, may reach a gauge.'],
  ])('answers an empty circle with %o without implying safety', async (args, ending) => {
    const { data, isError, text } = await run({ ...GUAM, ...args });
    const radius = 'radius_km' in args ? args.radius_km : 50;
    expect(isError).toBe(false);
    expect(data).toMatchObject({ gauges: [], totalCount: 0, withForecastCount: 0, shown: 0 });
    expect(data.notice).toBe(
      `No NWS river gauges within ${radius} km of (13.45, 144.78). NWS lists river gauges in the 50 states, DC, Puerto Rico, and the US Virgin Islands. This says nothing about flood risk here: check nws_search_alerts for active flood alerts.${ending}`,
    );
    expect(text).toContain('This says nothing about flood risk here');
  });

  it('says so when no gauge in range has a forecast, whatever was asked', async () => {
    lineOfGauges(3);
    expect((await run(MIRABEL)).data.notice).toBe(
      'None of the 3 gauges in range has a current NWS forecast. That is not a forecast of no flooding.',
    );
    const only = await run({ ...MIRABEL, forecast_only: true });
    expect(only.data).toMatchObject({ gauges: [], totalCount: 0, withForecastCount: 0 });
    expect(only.data.notice).toBe(
      'None of the 3 gauges within 50 km has a current NWS forecast. That is not a forecast of no flooding. Call again without forecast_only for observed levels.',
    );
  });

  it('counts no forecast NWS marks not current or out of service', async () => {
    for (const id of ['WCLA3', 'EWFA3']) {
      const { latitude, longitude } = mapRow('observed', id);
      const { data } = await run({ latitude, longitude, radius_km: 5 });
      expect(data.gauges[0].highestForecast.level).not.toBeNull();
      expect(data).toMatchObject({ totalCount: 1, withForecastCount: 0 });
    }
  });
});

describe('paging a search', () => {
  it('walks every gauge once on the cursor alone', async () => {
    lineOfGauges(7, [2]);
    const seen: string[] = [];
    let args: Record<string, unknown> = { ...MIRABEL, radius_km: 20, limit: 3 };
    const notices: string[] = [];
    for (let page = 0; page < 3; page++) {
      const { data } = await run(args);
      expect(data).toMatchObject({ totalCount: 7, withForecastCount: 1 });
      expect(data.searchedArea).toBe('within 20 km of (38.4941, -122.8533)');
      seen.push(...idsOf(data));
      notices.push(data.notice);
      args = { cursor: data.nextCursor };
    }
    expect(seen).toEqual(['L0000', 'L0001', 'L0002', 'L0003', 'L0004', 'L0005', 'L0006']);
    expect(args.cursor).toBeUndefined();
    expect(notices[0]).toBe(
      'Returning 3 of 7 gauges, nearest first. Pass nextCursor back as cursor for the next page.',
    );
    expect(notices[1]).toBe(
      'None of the gauges on this page has a current forecast; 1 of the 7 in range do. Set forecast_only to true, without a cursor, to list only those. Returning 3 of 7 gauges, nearest first, from number 4. Pass nextCursor back as cursor for the next page.',
    );
  });

  it('pages the gauges with a forecast when only those are asked for', async () => {
    lineOfGauges(9, [1, 4, 8]);
    const first = await run({ ...MIRABEL, forecast_only: true, limit: 2 });
    expect(idsOf(first.data)).toEqual(['L0001', 'L0004']);
    expect(first.data).toMatchObject({
      totalCount: 3,
      withForecastCount: 3,
      searchedArea: 'within 50 km of (38.4941, -122.8533), gauges with a current forecast only',
    });
    // The token carries forecast_only, so the default beside it changes nothing.
    const second = await run({ cursor: first.data.nextCursor, forecast_only: false });
    expect(idsOf(second.data)).toEqual(['L0008']);
    expect(second.data).not.toHaveProperty('nextCursor');
  });

  it('goes by the cursor over every other search input', async () => {
    lineOfGauges(4);
    const { data } = await run({ ...MIRABEL, limit: 2 });
    const next = await run({ cursor: data.nextCursor, ...GUAM, radius_km: 1, limit: 400 });
    expect(idsOf(next.data)).toEqual(['L0002', 'L0003']);
    expect(await run({ cursor: data.nextCursor, latitude: 5 })).toEqual(
      await run({ cursor: data.nextCursor }),
    );
  });

  it('treats a blank cursor as none', async () => {
    expect(await run({ ...MIRABEL, cursor: '  ' })).toEqual(await run(MIRABEL));
  });

  it('says a cursor points past the end', async () => {
    lineOfGauges(4);
    const { data } = await run({ ...MIRABEL, limit: 2 });
    lineOfGauges(2);
    const past = await run({ cursor: data.nextCursor });
    expect(past.data).toMatchObject({ gauges: [], totalCount: 2, shown: 0 });
    expect(past.data.notice).toBe(
      'The cursor points past the end of the 2 gauges in range. Call again without a cursor to restart from the nearest gauge.',
    );
  });

  it('serves a limit past the cap as the cap, and keeps it on later pages', async () => {
    lineOfGauges(501);
    const capped = await run({ ...MIRABEL, radius_km: 500, limit: 900 });
    expect(capped.data).toMatchObject({
      shown: 500,
      totalCount: 501,
      requestedLimit: 900,
      effectiveLimit: 500,
    });
    expect(capped.data.notice).toMatch(
      /^Requested limit 900 exceeds the per-page cap of 500; this page holds up to 500\. /,
    );
    const { data: rest } = await run({ cursor: capped.data.nextCursor });
    expect(rest).toMatchObject({ shown: 1 });
    expect(rest).not.toHaveProperty('requestedLimit');
  });

  it('mints a token carrying its query', async () => {
    lineOfGauges(3);
    const { data } = await run({ ...MIRABEL, radius_km: 12.5, limit: 1 });
    expect(decodeCursor(data.nextCursor, createMockContext())).toEqual({
      offset: 1,
      limit: 1,
      query: { ...MIRABEL, radiusKm: 12.5, forecastOnly: false },
    });
  });

  const query = { ...MIRABEL, radiusKm: 50, forecastOnly: false };
  it.each([
    ['of another tool', { offset: 10, limit: 10 }],
    ['with a query past its bounds', { offset: 0, limit: 10, query: { ...query, latitude: 91 } }],
    [
      'with a radius past the maximum',
      { offset: 0, limit: 10, query: { ...query, radiusKm: 501 } },
    ],
    ['with an unknown field', { offset: 0, limit: 10, query: { ...query, state: 'CA' } }],
    ['with half a query', { offset: 0, limit: 10, query: { latitude: 1 } }],
    ['past the page cap', { offset: 0, limit: 501, query }],
  ])('refuses a token %s before any request', async (_label, state) => {
    const { data, isError, text } = await run({ ...MIRABEL, cursor: encodeCursor(state) });
    expect(isError).toBe(true);
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'invalid_cursor' },
    });
    expect(text).toContain('send latitude and longitude to start from the nearest gauge');
    expect(upstream.fetch).not.toHaveBeenCalled();
  });

  it('refuses text that is no token', async () => {
    const { data } = await run({ cursor: 'next page please' });
    expect(data.error.data.reason).toBe('invalid_cursor');
  });
});

describe('one gauge', () => {
  it('adds impacts, stages, and the series, on both surfaces', async () => {
    upstream.serve('MWEC1');
    const { data, text } = await run({ gauge_id: 'MWEC1' });

    expect(idsOf(data)).toEqual(['MWEC1']);
    expect(data.gauges[0]).not.toHaveProperty('distanceKm');
    expect(data.gauges[0].highestForecast).toMatchObject({
      level: 61.19,
      issuedTime: '2026-12-27T16:36:00Z',
    });
    expect(data.detail).toMatchObject({ usgsId: '11466800', county: 'Sonoma', floodFlows: null });
    expect(data.detail).not.toHaveProperty('timeZone');
    expect(data.detail.forecastSeries.points).toHaveLength(10);
    // A rise that ends inside the series needs no caution.
    expect(data).not.toHaveProperty('notice');
    expect(data).not.toHaveProperty('totalCount');

    for (const { statement } of data.detail.impacts) expect(text).toContain(statement);
    expect(text).toContain('- **59 ft:** Moderate Flooding. Trenton-Healdsburg Road begins');
    expect(text).toContain('| Time | Level (ft) | Flow (kcfs) |');
    expect(text).toContain('| Wed, Dec 30, 5:00 PM PST (2026-12-31T01:00:00Z) | 61.19 | — |');
    expect(text.match(/^\| \w{3}, /gm)).toHaveLength(10);
  });

  it.each([
    ['any case, padded', { gauge_id: ' mwec1 ' }, 'MWEC1'],
    ['a USGS number', { gauge_id: '11466800' }, '11466800'],
    ['a USGS number as USGS writes it', { gauge_id: 'usgs-11466800' }, '11466800'],
    ['a USGS number after a space', { gauge_id: 'USGS 11466800' }, '11466800'],
    ['a name of a sibling field', { gaugeId: 'MWEC1' }, 'MWEC1'],
    ['the NWS name of the ID', { lid: 'mwec1' }, 'MWEC1'],
    ['the short name', { gauge: 'MWEC1' }, 'MWEC1'],
    // Shaped like an NWS ID, so it is one.
    ['an ID that starts like a USGS number', { gauge_id: 'USGS1' }, 'USGS1'],
  ])('takes %s', async (_label, args, path) => {
    upstream.nwps[path] = () => json(gaugeRecord('MWEC1'));
    upstream.nwps[`${path}/stageflow/forecast`] = () => json(forecastSeries('MWEC1'));
    const { data } = await run(args);
    expect(data.gauges[0].gaugeId).toBe('MWEC1');
    expect(nwpsPaths()).toEqual([path, `${path}/stageflow/forecast`]);
  });

  it('goes by gauge_id over a point, a cursor, and paging inputs', async () => {
    upstream.serve('ESLN8', { series: false });
    const { data } = await run({
      gauge_id: 'ESLN8',
      ...GUAM,
      cursor: 'not a token',
      limit: 900,
      forecast_only: true,
    });
    expect(idsOf(data)).toEqual(['ESLN8']);
    expect(upstream.urls('map')).toEqual([]);
  });

  it('reads a blank gauge_id as none', async () => {
    expect(idsOf((await run({ ...MIRABEL, gauge_id: ' ' })).data)).toHaveLength(3);
  });

  it('keeps a flow gauge in flows', async () => {
    upstream.serve('ALFW1');
    const { data, text } = await run({ gauge_id: 'ALFW1' });
    expect(data.gauges[0]).toMatchObject({
      observed: { measure: 'river discharge', flow: 9.1, flowUnit: 'kcfs', level: 2032.3 },
      floodStages: null,
    });
    expect(data.detail.impacts[0]).toMatchObject({ value: 138200, unit: 'cfs' });
    expect(text).toContain('- **138200 cfs:** Peak flow during the 1997 flood event');
    expect(text).toContain(
      '- **Flood flows:** action 85000, minor 95000, moderate 115000, major 130000 (cfs)',
    );
    expect(text).toContain(
      '- **Record crest:** 64 ft, 200000 cfs | 1894-06-01T00:00:00Z | older gauge zero: no',
    );
    expect(text).not.toContain('85000 ft');
  });

  it.each([
    [
      'BFDF1',
      'MWEC1',
      'The forecast is still rising at its last point (2027-01-01T12:00:00Z), so the crest may come later and higher than it reaches.',
    ],
    [
      'CONF1',
      'MWEC1',
      'The highest value ahead is the next forecast point: none is higher through 2027-01-01T12:00:00Z. Compare it with the latest observation to see whether the river rises to it.',
    ],
  ])('says what the shape of the series of %s means', async (series, record, notice) => {
    const { data: points } = forecastSeries(series);
    const top = points.reduce((a: { primary: number }, b: { primary: number }) =>
      b.primary > a.primary ? b : a,
    );
    const served = gaugeRecord(record);
    Object.assign(served.status.forecast, { primary: top.primary, validTime: top.validTime });
    upstream.nwps[record] = () => json(served);
    upstream.nwps[`${record}/stageflow/forecast`] = () => json(forecastSeries(series));

    const { data, text } = await run({ gauge_id: record });
    expect(data.notice).toBe(notice);
    expect(text).toContain(notice);
    expect(text).not.toMatch(/Highest forecast:.*crest/);
  });

  it('points to the series when NWS updated the forecast between the two', async () => {
    upstream.serve('AZAO3');
    const { data } = await run({ gauge_id: 'AZAO3' });
    expect(data.gauges[0].highestForecast).toMatchObject({ flow: 0.069, issuedTime: null });
    expect(data.notice).toMatch(
      /^NWS updates a gauge's record and its forecast series apart, and the two differ here: the series, issued 2026-12-27T17:26:00Z, peaks at 0\.063 kcfs at 2026-12-27T18:00:00Z, unlike highestForecast\. Use the series\./,
    );
  });

  it('says a gauge has no forecast, and asks for no series', async () => {
    upstream.serve('ESLN8', { series: false });
    const { data, text } = await run({ gauge_id: 'ESLN8' });
    expect(data.notice).toBe(
      'NWS has no current forecast for this gauge. That is not a forecast of no flooding.',
    );
    expect(data.detail.forecastSeries).toBeNull();
    expect(data.detail.recordCrest).toMatchObject({ level: 54.4, flow: null });
    expect(text).toContain('- **Highest forecast:** none, NWS has no current forecast');
    expect(nwpsPaths()).toEqual(['ESLN8']);
  });

  it('labels a gauge out of service, with the reason and the last value', async () => {
    upstream.serve('ALSQ9', { series: false });
    const { data, text } = await run({ gauge_id: 'ALSQ9' });
    expect(data.gauges[0].observed).toMatchObject({
      level: 23.58,
      floodCategory: 'out_of_service',
    });
    expect(data.notice).toBe(
      'This gauge is out of service, so any value shown is not current. NWS has no current forecast for this gauge. That is not a forecast of no flooding.',
    );
    expect(text).toContain('- **Out of service:** Gage is currently out of service.');
    expect(text).toContain('23.58 ft, 2.19 kcfs (2190 cfs) | river stage | gauge out of service |');
    expect(text).toContain('AKST');
  });

  it('says a forecast with a value is not current', async () => {
    const record = gaugeRecord('MWEC1');
    record.status.forecast.floodCategory = 'fcst_not_current';
    upstream.nwps.MWEC1 = () => json(record);
    const { data } = await run({ gauge_id: 'MWEC1' });
    expect(data.gauges[0].highestForecast.level).toBe(61.19);
    expect(data.notice).toBe(
      "NWS marks this gauge's forecast as not current, so it has no current one. That is not a forecast of no flooding.",
    );
    expect(nwpsPaths()).toEqual(['MWEC1']);
  });

  it('renders the HTML NWS writes in a note as text', async () => {
    upstream.serve('ACYN4', { series: false });
    upstream.nwps['ACYN4/stageflow/forecast'] = () => json(forecastSeries('WCLA3'));
    const { data, text } = await run({ gauge_id: 'ACYN4' });
    expect(data.detail.notes[0].statement).toContain('<a href="http://www.nhc.noaa.gov/">');
    expect(text).toContain('\\<a href="http://www.nhc.noaa.gov/">');
    expect(text).toContain('(applies 0101 to 1231, MMDD)');
    expect(data.notice).toBe(
      'NWS returned no series for this forecast, so whether the river still rises at its end is not known.',
    );
  });

  it('keeps the gauge when its series fails, and says when to ask again', async () => {
    upstream.serve('MWEC1');
    upstream.nwps['MWEC1/stageflow/forecast'] = RATE_LIMITED;
    const limited = await run({ gauge_id: 'MWEC1' });
    expect(limited.data.gauges[0].highestForecast.level).toBe(61.19);
    expect(limited.data.detail.forecastSeries).toBeNull();
    expect(limited.data.notice).toBe(
      "The forecast series is missing: NWS's river API has reached its limit of 10 requests in 5 minutes. highestForecast is still from the gauge's record. Call again in 60 seconds for the series.",
    );
  });
});

describe('one gauge when NWPS can not be read', () => {
  it('answers from the map service and says what is missing and when to ask again', async () => {
    upstream.nwps.MWEC1 = RATE_LIMITED;
    const { data, isError, text } = await run({ gauge_id: 'MWEC1' });
    expect(isError).toBe(false);
    expect(data).not.toHaveProperty('detail');
    expect(data.gauges[0]).toMatchObject({
      name: 'Mark West Creek, Mirabel Heights',
      highestForecast: { level: 60.61, issuedTime: '2026-12-26T16:23:00Z' },
      floodStages: { moderate: 59, unit: 'ft' },
    });
    expect(data.notice).toBe(
      "NWS's river API has reached its limit of 10 requests in 5 minutes, so this answer is from the NWS map service, which can be up to about an hour behind and has no flood impacts, flood flows, record crest, or forecast series. Call again in 60 seconds for them.",
    );
    expect(text).toContain(data.notice);
    // Text must not read as though NWS had none.
    expect(text).not.toContain('NWS lists no flood impacts');
    expect(text).not.toContain('Forecast series');
  });

  it('keeps every caution of a gauge it reads there', async () => {
    upstream.nwps.ALFW1 = () => json({ lid: 'ALFW1' });
    const flow = await run({ gauge_id: 'ALFW1' });
    expect(flow.data.notice).toMatch(
      /^NWS's river API could not be read, so .* Call again in a few minutes for them\. NWS defines flood stages for ALFW1, but .* so floodStages is null\. Call again in a few minutes for them\.$/,
    );
    upstream.nwps.ESLN8 = () => json({ lid: 'ESLN8' });
    expect((await run({ gauge_id: 'ESLN8' })).data.notice).toContain(
      'NWS has no current forecast for this gauge. That is not a forecast of no flooding.',
    );
  });
});

describe('failures', () => {
  it.each([
    {},
    { latitude: 38.5 },
    { longitude: -122.9, gauge_id: '', cursor: '' },
    { radius_km: 20, forecast_only: true },
  ])('asks for a place or a gauge given %o', async (args) => {
    const { data, isError, text } = await run(args);
    expect(isError).toBe(true);
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'missing_input',
        recovery: { hint: 'Provide gauge_id, or both latitude and longitude.' },
      },
    });
    expect(text).toContain('Provide gauge_id, or both latitude and longitude.');
    expect(upstream.fetch).not.toHaveBeenCalled();
  });

  it('fails for a gauge NWS does not have', async () => {
    upstream.nwps.ZZZZ9 = UNKNOWN_GAUGE;
    const { data, text } = await run({ gauge_id: 'zzzz9' });
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: 'NWS has no river gauge "ZZZZ9".',
      data: {
        reason: 'gauge_not_found',
        recovery: { hint: 'Search by latitude and longitude to list the gauge IDs near a place.' },
      },
    });
    expect(text).toContain('Search by latitude and longitude');
    expect(upstream.urls('map')).toEqual([]);
  });

  it('fails as rate limited, never as not found, for an ID only NWPS can look up', async () => {
    upstream.nwps['11466800'] = RATE_LIMITED;
    const { data, text } = await run({ gauge_id: '11466800' });
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'rate_limited', retryAfter: 60, retryable: true },
    });
    expect(data.error.data.recovery.hint).toMatch(/^Wait the retryAfter seconds given/);
    expect(text).toContain('Retry in 60 seconds.');
  });

  it.each([
    { ...MIRABEL, radius_km: 501 },
    { ...MIRABEL, radius_km: 0 },
    { ...MIRABEL, latitude: 91 },
    { ...MIRABEL, longitude: -181 },
    { ...MIRABEL, limit: 0 },
    { ...MIRABEL, radius: 50 },
    { gauge_id: 'MWEC1', gauge: 'ESLN8' },
  ])('refuses %o as invalid arguments', async (args) => {
    const { data } = await run(args);
    expect(data.error.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(upstream.fetch).not.toHaveBeenCalled();
  });
});

describe('the advertised input', () => {
  it('states the shape of gauge_id as a pattern every accepted form fits', () => {
    const { properties } = z.toJSONSchema(getRiverForecastTool.input, { io: 'input' });
    expect(properties?.gauge_id).toMatchObject({ pattern: GAUGE_ID_INPUT_PATTERN.source });
    for (const id of ['MWEC1', ' mwec1 ', '11466800', 'USGS-11466800', 'usgs 11466800', '', '  ']) {
      expect(id).toMatch(GAUGE_ID_INPUT_PATTERN);
    }
    // Clients compile an advertised pattern in Unicode mode.
    expect(new RegExp(GAUGE_ID_INPUT_PATTERN.source, 'u').test('USGS-11466800')).toBe(true);
    for (const id of ['MWE C1', "MWEC1'", '../x', 'USGS-']) {
      expect(id).not.toMatch(GAUGE_ID_INPUT_PATTERN);
    }
  });

  it('declares every reason below error severity', () => {
    expect(getRiverForecastTool.errors?.map(({ reason, severity }) => [reason, severity])).toEqual([
      ['missing_input', 'notice'],
      ['gauge_not_found', 'notice'],
      ['rate_limited', 'warning'],
    ]);
  });
});
