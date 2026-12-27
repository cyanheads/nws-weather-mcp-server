/**
 * @fileoverview Tests for the rules both river gauge sources are read by: missing values,
 * level or flow by unit, and what a SHEF code measures.
 * @module tests/services/nwps/reading
 */

import { describe, expect, it } from 'vitest';
import {
  isCurrent,
  levelAndFlow,
  presentTime,
  presentValue,
  toReading,
  toThresholds,
} from '@/services/nwps/reading.js';

const ft = (value: number | null) => ({ value, unit: 'ft' });
const kcfs = (value: number | null) => ({ value, unit: 'kcfs' });

const reading = (over: Partial<Parameters<typeof toReading>[0]> = {}) =>
  toReading({
    code: 'HGIRG',
    main: ft(12.5),
    second: kcfs(3.1),
    category: 'no_flooding',
    time: '2026-12-27T15:45:00Z',
    ...over,
  });

describe('presentValue', () => {
  it.each([
    [-999, null],
    [-9999, null],
    [null, null],
    [undefined, null],
    // Real readings: a deep tunnel, a tidal channel, a dry gauge, and near misses of the codes.
    [-265.34, -265.34],
    [-956, -956],
    [0, 0],
    [-999.1, -999.1],
    [-99, -99],
  ])('reads %s as %s', (value, expected) => {
    expect(presentValue(value)).toBe(expected);
  });
});

describe('presentTime', () => {
  it.each([
    ['0001-01-01T00:00:00Z', null],
    ['', null],
    ['soon', null],
    [undefined, null],
    ['1894-06-01T00:00:00Z', '1894-06-01T00:00:00Z'],
    ['2026-12-27T15:45:00Z', '2026-12-27T15:45:00Z'],
  ])('reads %s as %s', (time, expected) => {
    expect(presentTime(time)).toBe(expected);
  });
});

describe('levelAndFlow', () => {
  it.each([
    [
      'a level gauge',
      ft(53.56),
      kcfs(3.83),
      { level: 53.56, levelUnit: 'ft', flow: 3.83, flowUnit: 'kcfs', main: 'level' },
    ],
    [
      'a flow gauge, whose main value comes first too',
      kcfs(9.2),
      ft(2032.3),
      { level: 2032.3, levelUnit: 'ft', flow: 9.2, flowUnit: 'kcfs', main: 'flow' },
    ],
    [
      'a missing second value',
      ft(1),
      kcfs(null),
      { level: 1, levelUnit: 'ft', flow: null, flowUnit: null, main: 'level' },
    ],
    [
      'a missing main value beside a second one',
      ft(null),
      kcfs(2),
      { level: null, levelUnit: null, flow: 2, flowUnit: 'kcfs', main: null },
    ],
    [
      'no units',
      { value: null, unit: '' },
      { value: null, unit: '' },
      { level: null, levelUnit: null, flow: null, flowUnit: null, main: null },
    ],
    [
      'a unit of neither kind, which is not guessed at',
      { value: 4, unit: 'm' },
      kcfs(2),
      { level: null, levelUnit: null, flow: 2, flowUnit: 'kcfs', main: null },
    ],
  ])('assigns %s by unit', (_label, main, second, expected) => {
    expect(levelAndFlow(main, second)).toEqual(expected);
  });
});

describe('toReading', () => {
  it.each([
    ['HGIRG', ft(1), 'river stage'],
    ['HPIRG', ft(1), 'pool elevation'],
    // 20 of the gauges with this code are named for another tide level than the manual's.
    ['HMIRG', ft(1), 'tide height'],
    // Ceiling height in the manual, coastal water level here.
    ['HCIRG', ft(1), 'water level'],
    ['', ft(1), 'water level'],
    ['QRIRZ', kcfs(1), 'river discharge'],
    ['QTIRZ', kcfs(1), 'total project outflow'],
    ['QXIRZ', kcfs(1), 'flow'],
    [undefined, kcfs(1), 'flow'],
  ])('measures %s with %o as %s', (code, main, measure) => {
    expect(reading({ code, main }).measure).toBe(measure);
  });

  it('gives no measure and no time without a value', () => {
    expect(
      reading({ main: ft(null), second: kcfs(null), category: 'obs_not_current' }),
    ).toMatchObject({ measure: null, validTime: null, floodCategory: 'obs_not_current' });
  });
});

describe('isCurrent', () => {
  it.each([
    ['no_flooding', true],
    ['major', true],
    // The value is current; only its category is unknown.
    ['not_defined', true],
    ['obs_not_current', false],
    ['fcst_not_current', false],
    ['out_of_service', false],
  ])('counts a value under %s as current: %s', (category, expected) => {
    expect(isCurrent(reading({ category }))).toBe(expected);
  });

  it('counts no value as not current under any category', () => {
    expect(isCurrent(reading({ main: ft(null) }))).toBe(false);
  });
});

describe('toThresholds', () => {
  it('is null only when no category has one', () => {
    const none = { action: null, minor: null, moderate: null, major: null };
    expect(toThresholds(none, 'ft')).toBeNull();
    expect(toThresholds({ ...none, action: 0 }, 'ft')).toEqual({ ...none, action: 0, unit: 'ft' });
  });
});
