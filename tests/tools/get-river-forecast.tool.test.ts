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
  STAGEFLOW_CAPTURED_AT,
  stageflowCapture,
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
    expect(text).toContain('**Total:** 3');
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
      'Flooding gauge not on this page: L0002 (moderate forecast, 2 km). None of the gauges on this page has a current forecast; 1 of the 7 in range do. Set forecast_only to true, without a cursor, to list only those. Returning 3 of 7 gauges, nearest first, from number 4. Pass nextCursor back as cursor for the next page.',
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

describe('circle flood category counts and off-page flooding notice (#118)', () => {
  function circleGauge(
    id: string,
    distanceKmApprox: number,
    obsStatus: string | null,
    fcstStatus: string | null,
  ) {
    const lat = MIRABEL.latitude + distanceKmApprox / 111.195;
    const obs =
      obsStatus === null
        ? undefined
        : {
            ...mapRow('observed', 'MWEC1'),
            gaugelid: id,
            status: obsStatus,
            latitude: lat,
            longitude: MIRABEL.longitude,
          };
    const fcst =
      fcstStatus === null
        ? undefined
        : {
            ...mapRow('forecast', fcstStatus === 'fcst_not_current' ? 'WDSC1' : 'MWEC1'),
            gaugelid: id,
            status: fcstStatus,
            latitude: lat,
            longitude: MIRABEL.longitude,
          };
    return { obs, fcst };
  }

  function loadCircle(entries: ReturnType<typeof circleGauge>[]) {
    upstream.observed = entries.flatMap((e) => (e.obs ? [e.obs] : []));
    upstream.forecast = entries.flatMap((e) => (e.fcst ? [e.fcst] : []));
  }

  it('reports floodCategoryCounts across the circle and names off-page flooding gauges (Daytona repro)', async () => {
    const entries = [
      ...Array.from({ length: 4 }, (_, i) =>
        circleGauge(`NOF0${i}`, i + 1, 'no_flooding', 'fcst_not_current'),
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        circleGauge(`NDF0${i}`, i + 5, 'not_defined', 'fcst_not_current'),
      ),
      circleGauge('DLAF1', 41.6, 'major', 'major'),
      ...Array.from({ length: 2 }, (_, i) =>
        circleGauge(`OOS0${i}`, 43 + i, 'out_of_service', 'out_of_service'),
      ),
      circleGauge('ASTF1', 48.7, 'moderate', 'moderate'),
      circleGauge('OOS02', 49.5, 'out_of_service', 'out_of_service'),
    ];
    loadCircle(entries);

    const { data, text } = await run({ ...MIRABEL, radius_km: 50 });
    expect(nwpsPaths()).toEqual([]);
    expect(data.floodCategoryCounts).toEqual({
      observed: { major: 1, moderate: 1, no_flooding: 4, not_defined: 6, out_of_service: 3 },
      forecast: { major: 1, moderate: 1, fcst_not_current: 10, out_of_service: 3 },
    });
    expect(text).toContain('major 1');
    expect(text).toContain('moderate 1');
    expect(text).toContain('no_flooding 4');
    expect(text).toContain('fcst_not_current 10');
    expect(data.notice).toContain('not on this page');
    expect(data.notice).toContain('DLAF1 (major observed and forecast, 41.6 km)');
    expect(data.notice).toContain('ASTF1 (moderate observed and forecast, 48.7 km)');
    expect(data.notice.indexOf('DLAF1')).toBeLessThan(data.notice.indexOf('ASTF1'));
  });

  it('orders off-page flooding by max severity, distance, then gaugeId, combines differing sides once, and excludes non-flood categories', async () => {
    loadCircle([
      circleGauge('QUIET', 1, 'action', 'no_flooding'),
      circleGauge('ACTN1', 2, 'action', 'action'),
      circleGauge('LOWW1', 3, 'low_threshold', 'not_defined'),
      circleGauge('NULL1', 4, null, 'no_flooding'),
      circleGauge('MINB1', 5, 'minor', 'fcst_not_current'),
      circleGauge('MINA1', 5, 'no_flooding', 'minor'),
      circleGauge('MODF1', 10, 'action', 'moderate'),
      circleGauge('DIFF1', 20, 'moderate', 'major'),
      circleGauge('MAJO1', 15, 'major', 'moderate'),
    ]);

    const { data } = await run({ ...MIRABEL, limit: 1 });
    // `null` omitted from observed counts.
    expect(data.floodCategoryCounts.observed).not.toHaveProperty('null');
    expect(data.notice).not.toContain('ACTN1');
    expect(data.notice).not.toContain('LOWW1');
    expect(data.notice).not.toContain('NULL1');
    expect(data.notice).toContain('MAJO1 (major observed, moderate forecast, 15 km)');
    expect(data.notice).toContain('DIFF1 (moderate observed, major forecast, 20 km)');
    expect(data.notice).toContain('MODF1 (moderate forecast, 10 km)');
    expect(data.notice).toContain('MINA1 (minor forecast, 5 km)');
    expect(data.notice).toContain('MINB1 (minor observed, 5 km)');
    // Severity order: major (15 km then 20 km) -> moderate -> minor (gaugeId asc at equal distance).
    const order = ['MAJO1', 'DIFF1', 'MODF1', 'MINA1', 'MINB1'].map((id) =>
      data.notice.indexOf(id),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Each gauge listed once even when flooding on both sides.
    expect(data.notice.match(/MAJO1/g)).toHaveLength(1);
    expect(data.notice.match(/DIFF1/g)).toHaveLength(1);
  });

  it('warns on page 2 when flooding gauges sit on an earlier page', async () => {
    loadCircle([
      circleGauge('MAJ01', 1, 'major', 'major'),
      circleGauge('QUI01', 2, 'no_flooding', 'fcst_not_current'),
      circleGauge('QUI02', 3, 'no_flooding', 'fcst_not_current'),
    ]);
    const page1 = await run({ ...MIRABEL, limit: 1 });
    expect(page1.data.notice).not.toContain('MAJ01');
    const page2 = await run({ cursor: page1.data.nextCursor });
    expect(page2.data.notice).toContain('not on this page');
    expect(page2.data.notice).toContain('MAJ01 (major observed and forecast, 1 km)');
  });

  it('caps off-page flooding notice at 10 gauges with "and N more"', async () => {
    const entries = [
      circleGauge('PAGE1', 1, 'no_flooding', 'fcst_not_current'),
      ...Array.from({ length: 13 }, (_, i) =>
        circleGauge(`FL${String(i).padStart(3, '0')}`, i + 2, 'minor', 'fcst_not_current'),
      ),
      circleGauge('TOP01', 40, 'major', 'major'),
    ];
    loadCircle(entries);

    const { data } = await run({ ...MIRABEL, limit: 1 });
    expect(data.floodCategoryCounts.observed).toEqual({
      major: 1,
      minor: 13,
      no_flooding: 1,
    });
    expect(data.notice).toContain('TOP01 (major observed and forecast, 40 km)');
    expect(data.notice).toContain('FL008 (minor observed, 10 km)');
    expect(data.notice).not.toContain('FL009');
    expect(data.notice).toContain('and 4 more');
  });

  it('counts matched gauges in floodCategoryCounts and warns of excluded observed flooding under forecast_only (including matched === 0)', async () => {
    loadCircle([
      circleGauge('FCST1', 1, 'no_flooding', 'no_flooding'),
      circleGauge('EXCL1', 5, 'minor', 'fcst_not_current'),
      circleGauge('EXCL2', 12, 'major', 'fcst_not_current'),
    ]);
    const some = await run({ ...MIRABEL, forecast_only: true });
    expect(some.data.floodCategoryCounts).toEqual({
      observed: { no_flooding: 1 },
      forecast: { no_flooding: 1 },
    });
    expect(some.data.notice).toContain('EXCL2 (major observed, 12 km)');
    expect(some.data.notice).toContain('EXCL1 (minor observed, 5 km)');
    expect(some.data.notice.indexOf('EXCL2')).toBeLessThan(some.data.notice.indexOf('EXCL1'));

    // matched === 0 with excluded circle gauges in observed flood.
    loadCircle([circleGauge('EXCL1', 5, 'major', 'fcst_not_current')]);
    const none = await run({ ...MIRABEL, forecast_only: true });
    expect(none.data.totalCount).toBe(0);
    expect(none.data.floodCategoryCounts).toEqual({ observed: {}, forecast: {} });
    expect(none.data.notice).toContain('EXCL1 (major observed, 5 km)');
    expect(none.data.notice).toContain('Call again without forecast_only');
  });

  it('omits floodCategoryCounts on gauge_id calls', async () => {
    upstream.serve('MWEC1');
    const { data, text } = await run({ gauge_id: 'MWEC1' });
    expect(data).not.toHaveProperty('floodCategoryCounts');
    expect(text).not.toContain('Flood categories');
  });

  it('surfaces off-page flooding across a 116-gauge circle (Santa Rosa repro)', async () => {
    const entries = [
      ...Array.from({ length: 10 }, (_, i) =>
        circleGauge(`Q${String(i).padStart(4, '0')}`, i + 1, 'no_flooding', 'fcst_not_current'),
      ),
      circleGauge('CTIC1', 10.2, 'no_flooding', 'moderate'),
      circleGauge('MWEC1', 13.9, 'action', 'moderate'),
      circleGauge('GRQC1', 17.8, 'minor', 'fcst_not_current'),
      circleGauge('SHEC1', 23.5, 'no_flooding', 'minor'),
      circleGauge('GEYC1', 34.4, 'no_flooding', 'minor'),
      ...Array.from({ length: 101 }, (_, i) =>
        circleGauge(
          `R${String(i).padStart(4, '0')}`,
          35 + i * 0.1,
          'no_flooding',
          'fcst_not_current',
        ),
      ),
    ];
    loadCircle(entries);

    const { data } = await run({ ...MIRABEL, radius_km: 50 });
    expect(data.totalCount).toBe(116);
    expect(data.floodCategoryCounts.observed).toMatchObject({ action: 1, minor: 1 });
    expect(data.floodCategoryCounts.forecast).toMatchObject({ moderate: 2, minor: 2 });
    const ids = ['CTIC1', 'MWEC1', 'GRQC1', 'SHEC1', 'GEYC1'];
    const positions = ids.map((id) => data.notice.indexOf(id));
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));

    // With forecast_only: true, GRQC1 is excluded from matched counts but still warned in notice.
    const fcstOnly = await run({ ...MIRABEL, radius_km: 50, forecast_only: true });
    expect(fcstOnly.data.totalCount).toBe(4);
    expect(fcstOnly.data.floodCategoryCounts.observed).not.toHaveProperty('minor');
    expect(fcstOnly.data.notice).toContain('GRQC1 (minor observed, 17.8 km)');
  });
});

describe('observed history on one gauge (#124)', () => {
  it('returns detail.observedSeries newest first with full-window highest on both surfaces, spending 2 NWPS requests', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    const sf = { ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') };
    upstream.nwps.MWEC1 = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['MWEC1/stageflow'] = () => json(sf);

    const { data, text } = await run({ gauge_id: 'MWEC1', observed_hours: 24 });
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow']);
    expect(data.detail.forecastSeries.points).toHaveLength(10);
    expect(data.gauges[0].highestForecast.issuedTime).toBe('2026-12-27T16:36:00Z');
    expect(data.detail.observedSeries).toMatchObject({
      windowStart: '2026-12-28T14:00:00Z',
      windowEnd: '2026-12-29T14:00:00Z',
      levelUnit: 'ft',
      flowUnit: 'kcfs',
    });
    expect(data.detail.observedSeries.points[0].validTime).toBe('2026-12-29T12:45:00Z');
    expect(Date.parse(data.detail.observedSeries.points[0].validTime)).toBeGreaterThan(
      Date.parse(data.detail.observedSeries.points[1].validTime),
    );
    expect(data.totalCount).toBe(data.detail.observedSeries.points.length);
    expect(data.shown).toBe(data.detail.observedSeries.points.length);
    expect(data).not.toHaveProperty('nextCursor');
    expect(text).toContain('#### Observed series');
    expect(text).toContain('**Total:**');
    expect(text).not.toContain('**Gauges In Range:**');
    expect(text).toContain(String(data.detail.observedSeries.highest.value));
    expect(text).toContain(data.detail.observedSeries.highest.validTime);
  });

  it('breaks ties by earliest timestamp on WDSC1 and suppresses missing-forecast-series notice', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    const rec = { ...gaugeRecord('ESLN8'), lid: 'WDSC1', usgsId: '' };
    upstream.nwps.WDSC1 = () => json(rec);
    upstream.nwps['WDSC1/stageflow'] = () => json(stageflowCapture('WDSC1'));

    const { data } = await run({ gauge_id: 'WDSC1', observed_hours: 720, limit: 10 });
    expect(nwpsPaths()).toEqual(['WDSC1', 'WDSC1/stageflow']);
    expect(data.detail.forecastSeries).toBeNull();
    expect(data.notice).not.toContain('returned no series for this forecast');
    expect(data.detail.observedSeries.highest).toEqual({
      value: 18.26,
      unit: 'ft',
      validTime: '2026-12-27T15:30:00Z',
    });
    expect(data.totalCount).toBe(2868);
    expect(data.shown).toBe(10);
    expect(data.nextCursor).toEqual(expect.any(String));
  });

  it('selects flow as highest on flow-only CFNC1 and preserves negative readings', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    const rec = { ...gaugeRecord('ESLN8'), lid: 'CFNC1', usgsId: '' };
    upstream.nwps.CFNC1 = () => json(rec);
    upstream.nwps['CFNC1/stageflow'] = () => json(stageflowCapture('CFNC1'));

    const { data } = await run({ gauge_id: 'CFNC1', observed_hours: 720, limit: 10 });
    expect(data.detail.observedSeries).toMatchObject({
      levelUnit: null,
      flowUnit: 'kcfs',
      highest: { value: 10.427, unit: 'kcfs', validTime: '2026-12-26T08:15:00Z' },
    });
    expect(data.detail.observedSeries.points.every((p: { level: null }) => p.level === null)).toBe(
      true,
    );

    // All-negative window preserves the highest negative value (and strips -999).
    const allNeg = {
      observed: {
        primaryUnits: 'ft',
        secondaryUnits: 'kcfs',
        data: [
          { validTime: '2026-12-29T12:00:00Z', primary: -999, secondary: -999 },
          { validTime: '2026-12-29T12:15:00Z', primary: -2.9, secondary: -999 },
          { validTime: '2026-12-29T12:30:00Z', primary: -1.4, secondary: -999 },
        ],
      },
      forecast: { data: [] },
    };
    upstream.nwps.NEGG1 = () => json({ ...gaugeRecord('ESLN8'), lid: 'NEGG1', usgsId: '' });
    upstream.nwps['NEGG1/stageflow'] = () => json(allNeg);
    const neg = await run({ gauge_id: 'NEGG1', observed_hours: 24 });
    expect(neg.data.detail.observedSeries.highest).toEqual({
      value: -1.4,
      unit: 'ft',
      validTime: '2026-12-29T12:30:00Z',
    });
  });

  it('defaults limit to 96, caps at 2880 with enrichment, and pages 6-minute BLBA1 from cache (0 requests)', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    upstream.nwps.BLBA1 = () => json({ ...gaugeRecord('ESLN8'), lid: 'BLBA1', usgsId: '' });
    upstream.nwps['BLBA1/stageflow'] = () => json(stageflowCapture('BLBA1'));

    const p1 = await run({ gauge_id: 'BLBA1', observed_hours: 720 });
    expect(p1.data).toMatchObject({ totalCount: 7174, shown: 96 });
    expect(p1.data.detail.observedSeries.highest).toEqual({
      value: 2.24,
      unit: 'ft',
      validTime: '2026-12-14T09:18:00Z',
    });
    expect(nwpsPaths()).toEqual(['BLBA1', 'BLBA1/stageflow']);

    // Page 2 with cursor alone hits cache (0 extra NWPS requests).
    const p2 = await run({ cursor: p1.data.nextCursor });
    expect(nwpsPaths()).toEqual(['BLBA1', 'BLBA1/stageflow']);
    expect(p2.data).toMatchObject({ totalCount: 7174, shown: 96 });
    expect(p2.data.detail.observedSeries.highest).toEqual(p1.data.detail.observedSeries.highest);
    expect(Date.parse(p2.data.detail.observedSeries.points[0].validTime)).toBeLessThan(
      Date.parse(p1.data.detail.observedSeries.points.at(-1).validTime),
    );

    // Over-cap limit clamps to 2880 and discloses requestedLimit/effectiveLimit.
    const capped = await run({ gauge_id: 'BLBA1', observed_hours: 720, limit: 4000 });
    expect(capped.data).toMatchObject({
      totalCount: 7174,
      shown: 2880,
      requestedLimit: 4000,
      effectiveLimit: 2880,
    });
    expect(capped.data.notice).toContain('Requested limit 4000 exceeds the per-page cap of 2880');
  });

  it('pages across duplicate timestamps with skipAtBefore without skipping or repeating readings', async () => {
    vi.setSystemTime(Date.parse('2026-12-29T14:00:00Z'));
    upstream.nwps.TIED1 = () => json({ ...gaugeRecord('ESLN8'), lid: 'TIED1', usgsId: '' });
    upstream.nwps['TIED1/stageflow'] = () =>
      json({
        observed: {
          primaryUnits: 'ft',
          secondaryUnits: 'kcfs',
          data: [
            { validTime: '2026-12-29T11:00:00Z', primary: 1, secondary: -999 },
            { validTime: '2026-12-29T12:00:00Z', primary: 2, secondary: -999 },
            { validTime: '2026-12-29T12:00:00Z', primary: 3, secondary: -999 },
            { validTime: '2026-12-29T12:00:00Z', primary: 4, secondary: -999 },
            { validTime: '2026-12-29T13:00:00Z', primary: 5, secondary: -999 },
          ],
        },
        forecast: { data: [] },
      });

    const collected: number[] = [];
    let args: Record<string, unknown> = { gauge_id: 'TIED1', observed_hours: 24, limit: 2 };
    const cursors: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      const { data } = await run(args);
      collected.push(...data.detail.observedSeries.points.map((p: { level: number }) => p.level));
      if (!data.nextCursor) break;
      cursors.push(decodeCursor(data.nextCursor, createMockContext()));
      args = { cursor: data.nextCursor };
    }
    expect(collected).toHaveLength(5);
    expect([...collected].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    // Cursor 1 skipped 1 item at 12:00Z; cursor 2 accumulated skipAtBefore to 3 at 12:00Z.
    expect(cursors[0]).toMatchObject({
      offset: 0,
      limit: 2,
      observed: { gaugeId: 'TIED1', before: '2026-12-29T12:00:00Z', skipAtBefore: 1 },
    });
    expect(cursors[1]).toMatchObject({
      offset: 0,
      limit: 2,
      observed: { gaugeId: 'TIED1', before: '2026-12-29T12:00:00Z', skipAtBefore: 3 },
    });
  });

  it('continues observed cursor after a USGS site-number lookup with 0 NWPS requests', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    upstream.nwps['11466800'] = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['11466800/stageflow'] = () =>
      json({ ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') });

    const p1 = await run({ gauge_id: '11466800', observed_hours: 48, limit: 10 });
    expect(nwpsPaths()).toEqual(['11466800', '11466800/stageflow']);
    const p2 = await run({ cursor: p1.data.nextCursor });
    expect(nwpsPaths()).toEqual(['11466800', '11466800/stageflow']);
    expect(p2.data.gauges[0].gaugeId).toBe('MWEC1');
    expect(p2.data.shown).toBe(10);

    // Also continues when sent with observed_hours + matching USGS or canonical gauge_id.
    const p3 = await run({
      gauge_id: '11466800',
      observed_hours: 48,
      cursor: p2.data.nextCursor,
    });
    expect(p3.data.shown).toBe(10);
    expect(nwpsPaths()).toEqual(['11466800', '11466800/stageflow']);

    // Still continues with the USGS gauge_id even after the 5-minute alias cache expires.
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
    upstream.nwps.MWEC1 = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['MWEC1/stageflow'] = () =>
      json({ ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') });
    const p4 = await run({
      gauge_id: '11466800',
      observed_hours: 48,
      cursor: p3.data.nextCursor,
    });
    expect(p4.isError).toBe(false);
    expect(p4.data.gauges[0].gaugeId).toBe('MWEC1');
    expect(p4.data.shown).toBe(10);

    // Following the invalid_cursor hint verbatim (gauge_id + cursor, without observed_hours)
    // still continues the observed walk for both canonical and USGS IDs, and rejects a wrong gauge.
    const p5 = await run({ gauge_id: 'MWEC1', cursor: p4.data.nextCursor });
    expect(p5.isError).toBe(false);
    expect(p5.data.detail.observedSeries.points).toHaveLength(10);
    expect(p5.data.shown).toBe(10);

    const p6 = await run({ gauge_id: '11466800', cursor: p5.data.nextCursor });
    expect(p6.isError).toBe(false);
    expect(p6.data.detail.observedSeries.points).toHaveLength(10);

    const wrongGaugeNoHours = await run({ gauge_id: 'ESLN8', cursor: p5.data.nextCursor });
    expect(wrongGaugeNoHours.isError).toBe(true);
    expect(wrongGaugeNoHours.data.error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { reason: 'invalid_cursor' },
    });
  });

  it('clamps observed_hours > 720 with a notice and rejects < 1 or non-integer as -32602', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    upstream.nwps.WDSC1 = () => json({ ...gaugeRecord('ESLN8'), lid: 'WDSC1', usgsId: '' });
    upstream.nwps['WDSC1/stageflow'] = () => json(stageflowCapture('WDSC1'));

    const clamped = await run({ gauge_id: 'WDSC1', observed_hours: 1000, limit: 5 });
    expect(clamped.isError).toBe(false);
    expect(clamped.data.detail.observedSeries.windowStart).toBe('2026-11-29T14:00:00Z');
    expect(clamped.data.notice).toContain('720');

    for (const bad of [0, -1, 1.5]) {
      const res = await run({ gauge_id: 'WDSC1', observed_hours: bad });
      expect(res.isError).toBe(true);
      expect(res.data.error.code).toBe(JsonRpcErrorCode.InvalidParams);
    }
  });

  it('rejects malformed, wrong-mode, mismatched-gauge, or over-cap observed cursors before any request', async () => {
    const validObserved = {
      gaugeId: 'MWEC1',
      windowStart: '2026-12-28T14:00:00Z',
      windowEnd: '2026-12-29T14:00:00Z',
      before: '2026-12-29T10:00:00Z',
      skipAtBefore: 1,
    };
    const searchToken = encodeCursor({
      offset: 10,
      limit: 10,
      query: { ...MIRABEL, radiusKm: 50, forecastOnly: false },
    });

    const badCases: Record<string, unknown>[] = [
      { cursor: encodeCursor({ offset: 1, limit: 10, observed: validObserved }) },
      { cursor: encodeCursor({ offset: 0, limit: 2881, observed: validObserved }) },
      {
        cursor: encodeCursor({
          offset: 0,
          limit: 10,
          observed: { ...validObserved, skipAtBefore: 0 },
        }),
      },
      {
        cursor: encodeCursor({
          offset: 0,
          limit: 10,
          observed: { ...validObserved, extra: true },
        }),
      },
      {
        cursor: encodeCursor({
          offset: 0,
          limit: 10,
          observed: {
            ...validObserved,
            windowStart: '2026-12-29T14:00:00Z',
            windowEnd: '2026-12-28T14:00:00Z',
          },
        }),
      },
      // Mismatched gauge_id with observed_hours + observed cursor.
      {
        gauge_id: 'ESLN8',
        observed_hours: 24,
        cursor: encodeCursor({ offset: 0, limit: 10, observed: validObserved }),
      },
      // Wrong-mode search cursor with gauge_id + observed_hours.
      { gauge_id: 'MWEC1', observed_hours: 24, cursor: searchToken },
    ];

    for (const args of badCases) {
      const { data, isError } = await run(args);
      expect(isError, JSON.stringify(args)).toBe(true);
      expect(data.error, JSON.stringify(args)).toMatchObject({
        code: JsonRpcErrorCode.InvalidParams,
        data: { reason: 'invalid_cursor' },
      });
    }
    expect(upstream.fetch).not.toHaveBeenCalled();
  });

  it('handles empty observed window, NWPS fallback, /stageflow failure, and search with observed_hours', async () => {
    vi.setSystemTime(Date.parse('2026-12-30T14:00:00Z'));
    upstream.nwps.WDSC1 = () => json({ ...gaugeRecord('ESLN8'), lid: 'WDSC1', usgsId: '' });
    upstream.nwps['WDSC1/stageflow'] = () => json(stageflowCapture('WDSC1'));
    const empty = await run({ gauge_id: 'WDSC1', observed_hours: 1 });
    expect(empty.isError).toBe(false);
    expect(empty.data.detail.observedSeries).toMatchObject({ highest: null, points: [] });
    expect(empty.data).toMatchObject({ totalCount: 0, shown: 0 });
    expect(empty.data.notice).toContain('No observed readings for WDSC1');
    expect(empty.text).toContain('No observed readings in this window.');

    // /stageflow-only failure returns observedSeries: null with retry guidance.
    upstream.nwps.MWEC1 = () => json(gaugeRecord('MWEC1'));
    upstream.nwps['MWEC1/stageflow'] = RATE_LIMITED;
    const sfFail = await run({ gauge_id: 'MWEC1', observed_hours: 24 });
    expect(sfFail.isError).toBe(false);
    expect(sfFail.data.detail.observedSeries).toBeNull();
    expect(sfFail.data.detail.forecastSeries).toBeNull();
    expect(sfFail.data.notice).toContain('60 seconds');
    expect(sfFail.text).toContain('#### Observed series');

    // Full NWPS failure falls back to map without detail, naming missing observed series.
    // Second consecutive 429 doubles the pacer cooldown from 60 s to 120 s.
    await vi.advanceTimersByTimeAsync(60_000);
    upstream.nwps.MWEC1 = RATE_LIMITED;
    const mapFallback = await run({ gauge_id: 'MWEC1', observed_hours: 24 });
    expect(mapFallback.isError).toBe(false);
    expect(mapFallback.data).not.toHaveProperty('detail');
    expect(mapFallback.data.notice).toContain('observed series');
    expect(mapFallback.data.notice).toContain('120 seconds');

    // Coordinate search with observed_hours ignores observed_hours with notice and 0 NWPS requests.
    upstream.fetch.mockClear();
    const searchIgnored = await run({ ...MIRABEL, observed_hours: 24 });
    expect(searchIgnored.isError).toBe(false);
    expect(nwpsPaths()).toEqual([]);
    expect(searchIgnored.data.notice).toContain('observed_hours');
    expect(searchIgnored.data).not.toHaveProperty('detail');

    // Search cursor sent alongside observed_hours continues search and notes observed_hours ignored.
    lineOfGauges(4);
    const s1 = await run({ ...MIRABEL, limit: 2 });
    const s2 = await run({ cursor: s1.data.nextCursor, observed_hours: 24 });
    expect(s2.isError).toBe(false);
    expect(idsOf(s2.data)).toEqual(['L0002', 'L0003']);
    expect(s2.data.notice).toContain('observed_hours');

    // observed_hours alone without gauge_id or coordinates fails with missing_input.
    const alone = await run({ observed_hours: 24 });
    expect(alone.isError).toBe(true);
    expect(alone.data.error.data.reason).toBe('missing_input');
  });

  it('reuses cache across plain and observed calls and preserves cached forecastSeries on upgrade failure', async () => {
    vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
    upstream.serve('MWEC1');
    const plain = await run({ gauge_id: 'MWEC1' });
    expect(plain.data.detail).not.toHaveProperty('observedSeries');
    expect(nwpsPaths()).toEqual(['MWEC1', 'MWEC1/stageflow/forecast']);

    // Upgrade fails -> forecastSeries preserved from cache, observedSeries is null.
    upstream.nwps['MWEC1/stageflow'] = RATE_LIMITED;
    const failedUpgrade = await run({ gauge_id: 'MWEC1', observed_hours: 24 });
    expect(failedUpgrade.data.detail.forecastSeries.points).toHaveLength(10);
    expect(failedUpgrade.data.detail.observedSeries).toBeNull();
    expect(failedUpgrade.data.notice).toContain('The observed series is missing');
    expect(failedUpgrade.data.notice).toContain('60 seconds');

    // After cooldown, upgrade succeeds in 1 request (/stageflow).
    await vi.advanceTimersByTimeAsync(60_000);
    upstream.nwps['MWEC1/stageflow'] = () =>
      json({ ...stageflowCapture('MWEC1'), forecast: forecastSeries('MWEC1') });
    const upgraded = await run({ gauge_id: 'MWEC1', observed_hours: 24 });
    expect(upgraded.data.detail.observedSeries.points.length).toBeGreaterThan(0);
    expect(nwpsPaths()).toEqual([
      'MWEC1',
      'MWEC1/stageflow/forecast',
      'MWEC1/stageflow',
      'MWEC1/stageflow',
    ]);

    // Subsequent plain gauge_id call spends 0 NWPS requests and omits observedSeries.
    const plainAfter = await run({ gauge_id: 'MWEC1' });
    expect(plainAfter.data.detail).not.toHaveProperty('observedSeries');
    expect(plainAfter.data).not.toHaveProperty('totalCount');
    expect(nwpsPaths()).toHaveLength(4);
  });
});

describe('nws_get_river_forecast with NWS_CLAMP_LIMITS=false (#124)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('advertises maximum 2880 without default, keeps input root flat, and enforces per-mode caps', async () => {
    vi.resetModules();
    vi.stubEnv('NWS_CLAMP_LIMITS', 'false');
    const { getRiverForecastTool: freshTool } = await import(
      '@/mcp-server/tools/definitions/get-river-forecast.tool.js'
    );
    const { initNwsService: initFreshNws } = await import('@/services/nws/nws-service.js');
    const { initNwpsService: initFreshNwps, getNwpsService: getFreshNwps } = await import(
      '@/services/nwps/nwps-service.js'
    );
    initFreshNws();
    initFreshNwps();
    try {
      const schema = z.toJSONSchema(freshTool.input, { io: 'input' }) as Record<string, unknown>;
      expect(schema).not.toHaveProperty('anyOf');
      expect(schema).not.toHaveProperty('oneOf');
      expect(schema).not.toHaveProperty('allOf');
      expect((schema.properties as Record<string, unknown>).limit).toMatchObject({
        type: 'integer',
        minimum: 1,
        maximum: 2880,
      });
      expect(
        (schema.properties as Record<string, Record<string, unknown>>).limit,
      ).not.toHaveProperty('default');

      // Search rejects > 500 before any request (with or without observed_hours).
      const searchOver = await runToolContract(freshTool, { ...MIRABEL, limit: 501 } as Input);
      expect(searchOver.isError).toBe(true);
      expect((searchOver.structuredContent as { error: { code: number } }).error.code).toBe(
        JsonRpcErrorCode.InvalidParams,
      );
      const searchOverWithObs = await runToolContract(freshTool, {
        ...MIRABEL,
        observed_hours: 24,
        limit: 501,
      } as Input);
      expect(searchOverWithObs.isError).toBe(true);
      expect(upstream.fetch).not.toHaveBeenCalled();

      // Observed rejects > 2880 before any request.
      const obsOver = await runToolContract(freshTool, {
        gauge_id: 'MWEC1',
        observed_hours: 24,
        limit: 2881,
      } as Input);
      expect(obsOver.isError).toBe(true);
      expect(upstream.fetch).not.toHaveBeenCalled();

      // Observed accepts limit: 2880.
      vi.setSystemTime(Date.parse(STAGEFLOW_CAPTURED_AT));
      upstream.nwps.WDSC1 = () => json({ ...gaugeRecord('ESLN8'), lid: 'WDSC1', usgsId: '' });
      upstream.nwps['WDSC1/stageflow'] = () => json(stageflowCapture('WDSC1'));
      const obsOk = await runToolContract(freshTool, {
        gauge_id: 'WDSC1',
        observed_hours: 720,
        limit: 2880,
      } as Input);
      expect(obsOk.isError).not.toBe(true);
      expect(obsOk.structuredContent).toMatchObject({ totalCount: 2868, shown: 2868 });
    } finally {
      getFreshNwps().dispose();
    }
  });
});
