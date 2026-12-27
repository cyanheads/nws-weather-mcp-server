/**
 * @fileoverview Tests for what a forecast series says about its highest value.
 * @module tests/services/nwps/forecast-outlook
 */

import { describe, expect, it } from 'vitest';
import { forecastOutlook, isSameForecast } from '@/services/nwps/forecast-outlook.js';
import {
  forecastSeriesSchema,
  gaugeRecordSchema,
  mapForecastSeries,
  mapGaugeRecord,
} from '@/services/nwps/gauge-record.js';
import type { ForecastSeries, RiverForecast } from '@/services/nwps/types.js';
import { CAPTURED_AT, forecastSeries, gaugeRecord } from '../../fixtures/river-upstream.js';

const NOW = Date.parse(CAPTURED_AT);
const captured = (id: string) => mapForecastSeries(forecastSeriesSchema.parse(forecastSeries(id)))!;
const recorded = (id: string) =>
  mapGaugeRecord(gaugeRecordSchema.parse(gaugeRecord(id))).gauge.highestForecast;

/** A level series, one point an hour from 18:00Z. */
const hourly = (...levels: (number | null)[]): ForecastSeries => ({
  issuedTime: null,
  main: 'level',
  levelUnit: 'ft',
  flowUnit: null,
  points: levels.map((level, i) => ({
    validTime: `2026-12-27T${18 + i}:00:00Z`,
    level,
    flow: null,
  })),
});
const at = (hour: number) => Date.parse(`2026-12-27T${hour}:00:00Z`);

const highest = (level: number, hour: number): RiverForecast => ({
  measure: 'river stage',
  main: 'level',
  level,
  levelUnit: 'ft',
  flow: null,
  flowUnit: null,
  floodCategory: 'no_flooding',
  validTime: `2026-12-27T${hour}:00:00Z`,
  issuedTime: null,
});

describe('forecastOutlook', () => {
  it.each([
    ['MWEC1', 'inside', 61.19, '2026-12-31T01:00:00Z', 'ft', '2027-01-01T12:00:00Z'],
    ['CONF1', 'first', 41, '2026-12-27T18:00:00Z', 'ft', '2027-01-01T12:00:00Z'],
    ['BFDF1', 'last', 25.4, '2027-01-01T12:00:00Z', 'ft', '2027-01-01T12:00:00Z'],
    // Flat, with four points already past: the next one is the first of the tie.
    ['ALFW1', 'first', 8.9999, '2026-12-27T18:00:00Z', 'kcfs', '2027-01-05T12:00:00Z'],
  ])('finds the highest value of %s %s', (id, highestIs, value, time, unit, lastTime) => {
    expect(forecastOutlook(captured(id), NOW)).toEqual({
      highest: { value, time, unit },
      highestIs,
      lastTime,
    });
  });

  it('counts a point at this instant as ahead, and one before it as past', () => {
    expect(forecastOutlook(hourly(9, 5, 4), at(18))).toMatchObject({ highest: { value: 9 } });
    expect(forecastOutlook(hourly(9, 5, 4), at(18) + 1)).toMatchObject({
      highest: { value: 5 },
      highestIs: 'first',
    });
  });

  it('claims no trend from one point, and nothing from none', () => {
    expect(forecastOutlook(hourly(1, 2, 3), at(20))).toMatchObject({
      highest: { value: 3 },
      highestIs: undefined,
    });
    expect(forecastOutlook(hourly(1, 2, 3), at(21))).toBeUndefined();
    expect(forecastOutlook(hourly(null, null), at(18))).toBeUndefined();
  });

  it('skips points without a value', () => {
    expect(forecastOutlook(hourly(null, 2, 7, null), at(18))).toMatchObject({
      highest: { value: 7 },
      highestIs: 'last',
      lastTime: '2026-12-27T20:00:00Z',
    });
  });
});

describe('isSameForecast', () => {
  it('tells a record and series of one issuance from two of different ones', () => {
    expect(isSameForecast(captured('MWEC1'), recorded('MWEC1'), NOW)).toBe(true);
    expect(isSameForecast(captured('ALFW1'), recorded('ALFW1'), NOW)).toBe(true);
    // The record says 0.069 kcfs, the series, issued later, 0.063 at the same time.
    expect(isSameForecast(captured('AZAO3'), recorded('AZAO3'), NOW)).toBe(false);
  });

  it('still matches once the recorded point has passed on a falling river', () => {
    expect(isSameForecast(hourly(9, 5, 4), highest(9, 18), at(19))).toBe(true);
  });

  it('differs when a later point is higher than the recorded one', () => {
    expect(isSameForecast(hourly(9, 5, 12), highest(9, 18), at(18))).toBe(false);
  });

  it('differs when the recorded value sits at another time', () => {
    expect(isSameForecast(hourly(9, 5, 4), highest(9, 19), at(18))).toBe(false);
  });
});
