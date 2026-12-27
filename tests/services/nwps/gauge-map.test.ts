/**
 * @fileoverview Tests for river gauges read from the map service's two layers, over captured
 * rows.
 * @module tests/services/nwps/gauge-map
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readMapGauges } from '@/services/nwps/gauge-map.js';
import { json, mapRow, riverUpstream } from '../../fixtures/river-upstream.js';

let upstream: ReturnType<typeof riverUpstream>;

beforeEach(() => {
  vi.useFakeTimers();
  upstream = riverUpstream();
  vi.stubGlobal('fetch', upstream.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function gauge(id: string) {
  const [found] = await readMapGauges({ where: `gaugelid='${id}'` }, createMockContext());
  return found;
}

describe('readMapGauges', () => {
  it('joins an observation and a forecast into one gauge', async () => {
    expect(await gauge('MWEC1')).toEqual({
      gaugeId: 'MWEC1',
      name: 'Mark West Creek, Mirabel Heights',
      state: 'CA',
      office: 'MTR',
      position: { latitude: 38.494078, longitude: -122.853326 },
      observed: {
        measure: 'river stage',
        main: 'level',
        level: 53.56,
        levelUnit: 'ft',
        flow: 3.83,
        flowUnit: 'kcfs',
        floodCategory: 'action',
        validTime: '2026-12-27T15:45:00Z',
      },
      highestForecast: {
        measure: 'river stage',
        main: 'level',
        level: 60.61,
        levelUnit: 'ft',
        flow: null,
        flowUnit: null,
        floodCategory: 'moderate',
        validTime: '2026-12-31T03:00:00Z',
        issuedTime: '2026-12-26T16:23:00Z',
      },
      floodStages: { action: 50.5, minor: 55, moderate: 59, major: 65, unit: 'ft' },
      stageUnitUnknown: false,
      lowWaterThreshold: null,
    });
  });

  it('asks both layers for the same gauges', async () => {
    await gauge('MWEC1');
    expect(
      upstream
        .urls('map')
        .map(({ pathname, searchParams }) => [
          pathname.split('/').slice(-3).join('/'),
          searchParams.get('where'),
        ]),
    ).toEqual([
      ['MapServer/0/query', "gaugelid='MWEC1'"],
      ['MapServer/15/query', "gaugelid='MWEC1'"],
    ]);
  });

  it.each([
    // [id, level, flow, flood stages given]
    ['ALFW1', 2032.3, 9.2, 'an action stage of 85000, which is a flow'],
    ['BCTU1', 0.6, 0.035, 'stages that are levels'],
    ['EAGI1', 3.2, 0.235, 'a forecast code that is a level'],
  ])('leaves out the flood stages of flow gauge %s and says so', async (id, level, flow, _why) => {
    expect(await gauge(id)).toMatchObject({
      observed: { main: 'flow', level, flow, flowUnit: 'kcfs' },
      floodStages: null,
      stageUnitUnknown: true,
    });
  });

  it('gives the flood stages of a gauge observed as a level and forecast as a flow', async () => {
    expect(await gauge('AZAO3')).toMatchObject({
      observed: { main: 'level', level: 1.55 },
      highestForecast: { main: 'flow', flow: 0.069, level: 1.6 },
      floodStages: { action: 8, minor: null, moderate: null, major: null, unit: 'ft' },
      stageUnitUnknown: false,
    });
  });

  it('says nothing is unknown when a flow gauge has no stages at all', async () => {
    expect(await gauge('CFNC1')).toMatchObject({ floodStages: null, stageUnitUnknown: false });
  });

  it('gives a gauge only the forecast layer holds, its observation unknown', async () => {
    expect(await gauge('OHHT1')).toMatchObject({
      name: 'Cumberland River, Old Hickory Dam',
      observed: { floodCategory: null, level: null, flow: null, validTime: null },
      highestForecast: { floodCategory: 'no_flooding', flow: 12.4, measure: 'inflow' },
    });
  });

  it('goes by the forecast for the stage unit of a gauge only that layer holds', async () => {
    upstream.forecast = [
      { ...mapRow('forecast', 'ESLN8'), gaugelid: 'FLEV1', pedts: 'HGIFF', action: '9' },
      { ...mapRow('forecast', 'ESLN8'), gaugelid: 'FBLK1', pedts: '', action: '9' },
    ];
    expect(await gauge('FLEV1')).toMatchObject({ floodStages: { action: 9 } });
    expect(await gauge('FBLK1')).toMatchObject({ floodStages: null, stageUnitUnknown: true });
  });

  it('keeps real negatives and zero, and never a missing-value code', async () => {
    expect(await gauge('MCCI2')).toMatchObject({
      observed: { level: -265.34 },
      floodStages: { action: -100, minor: -30, moderate: null, major: null },
      highestForecast: { level: null, validTime: null, issuedTime: null },
    });
    expect(await gauge('CFNC1')).toMatchObject({ observed: { flow: -956, level: null } });
    expect(await gauge('DNZM7')).toMatchObject({
      observed: { level: -0.4, floodCategory: 'low_threshold' },
      lowWaterThreshold: { value: 0, unit: 'ft' },
    });
    // `N/A` in both of its times, blank in its values.
    expect(await gauge('IRAC1')).toMatchObject({
      observed: { level: null, flow: null, validTime: null, floodCategory: 'obs_not_current' },
      highestForecast: { level: null, validTime: null, issuedTime: null },
    });
  });

  it('keeps a value NWS marks not current or out of service, with that category', async () => {
    expect(await gauge('WCLA3')).toMatchObject({
      highestForecast: { level: -1.47, floodCategory: 'fcst_not_current' },
    });
    expect(await gauge('EWFA3')).toMatchObject({
      observed: { level: 2.11, floodCategory: 'out_of_service' },
      highestForecast: { level: 1.06, floodCategory: 'out_of_service' },
    });
  });

  it('leaves out the unnamed records and the position of a gauge placed at 0, 0', async () => {
    const gauges = await readMapGauges({ where: '1=1' }, createMockContext());
    const ids = gauges.map(({ gaugeId }) => gaugeId);
    expect(ids).toContain('NRSF1');
    expect(ids).not.toContain('ACOM2');
    expect(await gauge('NRSF1')).toMatchObject({ name: 'New River Sound', position: null });
  });

  it('reads a null, unparseable, or malformed field as not reported', async () => {
    const row = mapRow('observed', 'MWEC1');
    upstream.observed = [
      { ...row, observed: 'ICE', secvalue: null, obstime: 'yesterday', wfo: null } as never,
    ];
    expect(await gauge('MWEC1')).toMatchObject({
      office: null,
      observed: { level: null, flow: null, validTime: null, floodCategory: 'action' },
    });
  });

  it('fails when either layer does', async () => {
    const both = upstream.fetch.getMockImplementation()!;
    upstream.fetch.mockImplementation(async (input, init) =>
      String(input).includes('/MapServer/15/')
        ? json({ error: { code: 500, message: '' } })
        : both(input, init),
    );
    const settled = gauge('MWEC1').catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });
});
