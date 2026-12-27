/**
 * @fileoverview Tests for NWPS gauge records and forecast series, over captured answers.
 * @module tests/services/nwps/gauge-record
 */

import { describe, expect, it } from 'vitest';
import {
  forecastSeriesSchema,
  gaugeRecordSchema,
  mapForecastSeries,
  mapGaugeRecord,
} from '@/services/nwps/gauge-record.js';
import { forecastSeries, gaugeRecord } from '../../fixtures/river-upstream.js';

const read = (record: unknown) => mapGaugeRecord(gaugeRecordSchema.parse(record));

describe('mapGaugeRecord', () => {
  it('reads a level gauge: stages and impacts in feet, no crest', () => {
    const { gauge, detail } = read(gaugeRecord('MWEC1'));
    expect(gauge).toEqual({
      gaugeId: 'MWEC1',
      name: 'Mark West Creek near Mirabel Heights',
      state: 'CA',
      office: 'MTR',
      position: { latitude: 38.49407838, longitude: -122.8533258 },
      observed: {
        measure: 'river stage',
        main: 'level',
        level: 53.55,
        levelUnit: 'ft',
        flow: 3.83,
        flowUnit: 'kcfs',
        floodCategory: 'action',
        validTime: '2026-12-27T16:45:00Z',
      },
      highestForecast: {
        measure: 'river stage',
        main: 'level',
        level: 61.19,
        levelUnit: 'ft',
        flow: null,
        flowUnit: null,
        floodCategory: 'moderate',
        validTime: '2026-12-31T01:00:00Z',
        issuedTime: null,
      },
      floodStages: { action: 50.5, minor: 55, moderate: 59, major: 65, unit: 'ft' },
      stageUnitUnknown: false,
      lowWaterThreshold: null,
    });
    expect(detail).toMatchObject({
      usgsId: '11466800',
      county: 'Sonoma',
      riverForecastCenter: 'CNRFC',
      timeZone: 'America/Los_Angeles',
      upstreamGaugeId: null,
      downstreamGaugeId: null,
      outOfServiceMessage: null,
      floodFlows: null,
      recordCrest: null,
      notes: [],
    });
    expect(detail.impacts.map(({ value, unit }) => [value, unit])).toEqual([
      [65, 'ft'],
      [59, 'ft'],
      [55, 'ft'],
      [50.5, 'ft'],
    ]);
    expect(detail.impacts[1]?.statement).toContain('Trenton-Healdsburg Road begins to flood');
  });

  it('reads a flow gauge: impacts in cfs, and a stage that repeats its flow dropped', () => {
    const { gauge, detail } = read(gaugeRecord('ALFW1'));
    expect(gauge).toMatchObject({
      observed: { main: 'flow', flow: 9.1, flowUnit: 'kcfs', level: 2032.3, levelUnit: 'ft' },
      floodStages: null,
      lowWaterThreshold: { value: 0, unit: 'kcfs' },
    });
    expect(detail.floodFlows).toEqual({
      action: 85000,
      minor: 95000,
      moderate: 115000,
      major: 130000,
      unit: 'cfs',
    });
    expect(detail.impacts[0]).toMatchObject({ value: 138200, unit: 'cfs' });
    expect(detail.recordCrest).toEqual({
      level: 64,
      levelUnit: 'ft',
      flow: 200000,
      flowUnit: 'cfs',
      occurredTime: '1894-06-01T00:00:00Z',
      olderDatum: false,
    });
  });

  it('keeps the levels of a flow gauge that has both', () => {
    const { gauge, detail } = read(gaugeRecord('BCTU1'));
    expect(gauge.floodStages).toEqual({
      action: 3.5,
      minor: 4.2,
      moderate: 4.4,
      major: 4.5,
      unit: 'ft',
    });
    expect(detail.floodFlows).toMatchObject({ action: 593, major: 893 });
    expect(detail.impacts[0]).toMatchObject({ value: 893, unit: 'cfs' });
  });

  it('reads a gauge with no forecast, and a crest with no flow recorded', () => {
    const { gauge, detail } = read(gaugeRecord('ESLN8'));
    expect(gauge.highestForecast).toEqual({
      measure: null,
      main: null,
      level: null,
      levelUnit: null,
      flow: null,
      flowUnit: null,
      floodCategory: 'fcst_not_current',
      validTime: null,
      issuedTime: null,
    });
    expect(detail.recordCrest).toMatchObject({ level: 54.4, flow: null, flowUnit: null });
    expect(detail.notes).toEqual([
      {
        statement: 'Stage may be affected by ice during winter months.',
        effective: '1101',
        expiration: '0401',
      },
    ]);
  });

  it('reads a gauge out of service, with its reason and its last value', () => {
    const { gauge, detail } = read(gaugeRecord('ALSQ9'));
    expect(gauge.observed).toMatchObject({ level: 23.58, floodCategory: 'out_of_service' });
    expect(detail.outOfServiceMessage).toBe('Gage is currently out of service.');
    // `YST9YDT`, which `Intl` refuses.
    expect(detail.timeZone).toBe('America/Anchorage');

    const silent = gaugeRecord('ALSQ9');
    silent.inService.message = '';
    expect(read(silent).detail.outOfServiceMessage).toBe('NWS gives no reason.');
  });

  it('puts a note NWS wrote over several lines on one', () => {
    const [note] = read(gaugeRecord('ACYN4')).detail.notes;
    expect(note?.statement).toMatch(/provided by the <a href="http:\/\/www\.nhc\.noaa\.gov\/">/);
    expect(note?.statement).not.toMatch(/[\r\n]/);
  });

  it('gives no unit to impacts of a gauge whose code is blank', () => {
    const record = gaugeRecord('MWEC1');
    record.pedts.observed = '';
    expect(read(record).detail.impacts[0]).toMatchObject({ value: 65, unit: null });
  });

  it('flags no record crest when NWS flags none, whatever the list holds', () => {
    const record = gaugeRecord('ALFW1');
    for (const crest of record.flood.crests.historic) crest.preliminary = 'O';
    expect(read(record).detail.recordCrest).toBeNull();
  });

  it('reads a record with nothing past its readings', () => {
    const { lid, name, latitude, longitude, status } = gaugeRecord('MWEC1');
    for (const rest of [{}, { flood: null, pedts: null, inService: null, hydronotes: null }]) {
      const { gauge, detail } = read({ lid, name, latitude, longitude, status, ...rest });
      expect(gauge).toMatchObject({ state: null, office: null, floodStages: null });
      expect(detail).toMatchObject({ impacts: [], notes: [], recordCrest: null, floodFlows: null });
      expect(detail.timeZone).toBeUndefined();
    }
  });

  it('refuses a record without its readings', () => {
    const { status: _status, ...record } = gaugeRecord('MWEC1');
    expect(gaugeRecordSchema.safeParse(record).success).toBe(false);
  });
});

describe('mapForecastSeries', () => {
  const series = (answer: unknown) => mapForecastSeries(forecastSeriesSchema.parse(answer));

  it('reads every point, its second value missing for part of the way', () => {
    const read = series(forecastSeries('MWEC1'));
    expect(read).toMatchObject({
      issuedTime: '2026-12-27T16:36:00Z',
      main: 'level',
      levelUnit: 'ft',
      flowUnit: 'kcfs',
    });
    expect(read?.points).toHaveLength(10);
    expect(read?.points[0]).toEqual({
      validTime: '2026-12-27T17:00:00Z',
      level: 53.45,
      flow: 3.76,
    });
    expect(read?.points[6]).toEqual({
      validTime: '2026-12-31T01:00:00Z',
      level: 61.19,
      flow: null,
    });
  });

  it('reads a flow series as flows', () => {
    expect(series(forecastSeries('AZAO3'))).toMatchObject({ main: 'flow', flowUnit: 'kcfs' });
    expect(series(forecastSeries('AZAO3'))?.points[0]).toMatchObject({ flow: 0.063, level: 1.6 });
  });

  it.each([
    ['an empty one', () => forecastSeries('WCLA3')],
    ['one without points', () => ({ issuedTime: '2026-12-27T16:00:00Z' })],
    ['one with null points', () => ({ data: null })],
  ])('reads %s as no series', (_label, answer) => {
    expect(series(answer())).toBeUndefined();
  });
});
