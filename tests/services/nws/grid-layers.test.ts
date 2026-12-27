/**
 * @fileoverview The forecast grid's interval layers: their shared interval grammar and unit
 * checks, and each period's gust, sky cover, and temperature range from them.
 * @module tests/services/nws/grid-layers
 */
import { describe, expect, it } from 'vitest';
import {
  meanSkyCoverPct,
  peakWindGustKmh,
  readSkyCoverLayer,
  readWindGustLayer,
  temperatureRangeC,
} from '@/services/nws/grid-layers.js';

type GustValue = { validTime: unknown; value: unknown };

const ONE_GUST = { validTime: '2026-11-28T13:00:00+00:00/PT1H', value: 30 };

/** A grid body whose windGust layer holds `values`, in km/h unless `uom` says otherwise. */
const gridWith = (values: GustValue[], uom: unknown = 'wmoUnit:km_h-1') => ({
  properties: { windGust: { uom, values } },
});

/** Read a layer that must parse, and return its intervals. */
function intervalsOf(values: GustValue[]) {
  const read = readWindGustLayer(gridWith(values));
  if (!read.ok) throw new Error(`expected a readable layer, got: ${read.notice}`);
  return read.intervals;
}

describe('readWindGustLayer', () => {
  it.each([
    '2026-11-28T13:00:00+00:00/PT1H',
    '2026-11-28T13:00:00Z/PT2H',
    '2026-11-28T05:00:00-08:00/PT13H',
    '2026-11-28T13:00:00+00:00/P1D',
    '2026-11-28T13:00:00+00:00/P1DT6H',
    '2026-11-28T13:00:00+00:00/P10DT120H',
  ])('reads the start/duration interval %s', (validTime) => {
    expect(intervalsOf([{ validTime, value: 20 }])).toHaveLength(1);
  });

  it.each([
    ['a NOW start', 'NOW/PT3H'],
    ['a minutes duration', '2026-11-28T13:00:00+00:00/PT30M'],
    ['a seconds duration', '2026-11-28T13:00:00+00:00/PT3600S'],
    ['a weeks duration', '2026-11-28T13:00:00+00:00/P1W'],
    ['a months duration', '2026-11-28T13:00:00+00:00/P1M'],
    ['an empty duration', '2026-11-28T13:00:00+00:00/P'],
    ['an empty time part', '2026-11-28T13:00:00+00:00/P1DT'],
    ['a start/end interval', '2026-11-28T13:00:00+00:00/2026-11-28T15:00:00+00:00'],
    ['a duration/end interval', 'PT2H/2026-11-28T15:00:00+00:00'],
    ['a start without seconds', '2026-11-28T13:00+00:00/PT1H'],
    ['a start without an offset', '2026-11-28T13:00:00/PT1H'],
    ['an impossible month', '2026-13-28T13:00:00+00:00/PT1H'],
    ['leading whitespace', ' 2026-11-28T13:00:00+00:00/PT1H'],
    ['a trailing line break', '2026-11-28T13:00:00+00:00/PT1H\n'],
    ['no interval at all', '2026-11-28T13:00:00+00:00'],
  ])('refuses %s (%j) for the whole layer', (_label, validTime) => {
    const read = readWindGustLayer(
      gridWith([
        { validTime: '2026-11-28T12:00:00+00:00/PT1H', value: 20 },
        { validTime, value: 25 },
      ]),
    );
    expect(read).toEqual({
      ok: false,
      notice:
        'Wind gusts unavailable: the NWS windGust layer holds an interval that is not a start time with a duration in days and hours.',
    });
  });

  it.each([
    ['in m/s', { uom: 'wmoUnit:m_s-1', values: [] }],
    ['in knots', { uom: 'wmoUnit:kn', values: [] }],
    ['with a null unit', { uom: null, values: [ONE_GUST] }],
    ['with no unit', { values: [ONE_GUST] }],
  ])('refuses a layer %s', (_label, windGust) => {
    expect(readWindGustLayer({ properties: { windGust } })).toEqual({
      ok: false,
      notice: 'Wind gusts unavailable: the NWS windGust layer is not in km/h.',
    });
  });

  it.each([
    ['no unit', { values: [] }],
    ['a null unit', { uom: null, values: [] }],
    ['its unit', { uom: 'wmoUnit:km_h-1', values: [] }],
  ])('reads a layer with no intervals and %s as holding no value', (_label, windGust) => {
    expect(readWindGustLayer({ properties: { windGust } })).toEqual({
      ok: true,
      hasValues: false,
      intervals: [],
    });
  });

  it.each([
    ['only null values', [{ ...ONE_GUST, value: null }], false],
    [
      'a null and a 0',
      [
        { ...ONE_GUST, value: null },
        { ...ONE_GUST, value: 0 },
      ],
      true,
    ],
  ])('says whether a layer with %s holds one', (_label, values, hasValues) => {
    expect(readWindGustLayer(gridWith(values))).toMatchObject({ ok: true, hasValues });
  });

  it.each([
    ['no properties', {}],
    ['no windGust layer', { properties: { quantitativePrecipitation: { values: [] } } }],
  ])('names a grid with %s as missing the layer', (_label, body) => {
    expect(readWindGustLayer(body)).toEqual({
      ok: false,
      notice: 'Wind gusts unavailable: the NWS forecast grid has no windGust layer.',
    });
  });

  it.each([
    ['values that are not a list', { uom: 'wmoUnit:km_h-1', values: {} }],
    [
      'a value that is a string',
      gridWith([{ validTime: '2026-11-28T13:00:00Z/PT1H', value: '30' }]).properties.windGust,
    ],
    [
      'an interval that is not a string',
      gridWith([{ validTime: 1, value: 30 }]).properties.windGust,
    ],
    ['a layer that is not an object', 'windy'],
  ])('names a layer with %s as unreadable', (_label, windGust) => {
    expect(readWindGustLayer({ properties: { windGust } })).toEqual({
      ok: false,
      notice: 'Wind gusts unavailable: the NWS windGust layer is unreadable.',
    });
  });

  it('reads an empty layer as one with no intervals', () => {
    expect(intervalsOf([])).toEqual([]);
  });
});

describe('peakWindGustKmh', () => {
  it('takes the highest value among intervals overlapping a 12-hour period, straddlers included', () => {
    // 06:00–18:00 PST is 14:00Z–02:00Z: 13Z/PT2H straddles the start.
    const intervals = intervalsOf([
      { validTime: '2026-11-28T13:00:00+00:00/PT2H', value: 30 },
      { validTime: '2026-11-28T15:00:00+00:00/PT3H', value: 25 },
      { validTime: '2026-11-28T18:00:00+00:00/PT6H', value: 22 },
      { validTime: '2026-11-29T00:00:00+00:00/PT2H', value: 24.6 },
    ]);
    expect(
      peakWindGustKmh(intervals, '2026-11-28T06:00:00-08:00', '2026-11-28T18:00:00-08:00'),
    ).toBe(30);
  });

  it('gives an hourly period inside a PT6H interval that interval’s value', () => {
    const intervals = intervalsOf([
      { validTime: '2026-11-28T12:00:00+00:00/PT6H', value: 27.78 },
      { validTime: '2026-11-28T18:00:00+00:00/PT1H', value: 50 },
    ]);
    expect(
      peakWindGustKmh(intervals, '2026-11-28T07:00:00-08:00', '2026-11-28T08:00:00-08:00'),
    ).toBe(28);
  });

  it('takes the highest overlapping value when a lower one comes first, in whole km/h', () => {
    const intervals = intervalsOf([
      { validTime: '2026-11-28T12:00:00+00:00/PT1H', value: 24.4 },
      { validTime: '2026-11-28T13:00:00+00:00/PT1H', value: 24.6 },
    ]);
    expect(peakWindGustKmh(intervals, '2026-11-28T12:00:00Z', '2026-11-28T14:00:00Z')).toBe(25);
  });

  it('counts an interval that only touches the period as outside it', () => {
    const intervals = intervalsOf([
      { validTime: '2026-11-28T11:00:00+00:00/PT1H', value: 90 },
      { validTime: '2026-11-28T12:00:00+00:00/PT1H', value: 20 },
      { validTime: '2026-11-28T13:00:00+00:00/PT1H', value: 80 },
    ]);
    expect(peakWindGustKmh(intervals, '2026-11-28T12:00:00Z', '2026-11-28T13:00:00Z')).toBe(20);
  });

  it('ends a day-and-hour duration where its days and hours add up', () => {
    // 13:00Z + P1DT6H ends 2026-11-29T19:00Z.
    const intervals = intervalsOf([{ validTime: '2026-11-28T13:00:00+00:00/P1DT6H', value: 33 }]);
    expect(peakWindGustKmh(intervals, '2026-11-29T18:00:00Z', '2026-11-29T19:00:00Z')).toBe(33);
    expect(peakWindGustKmh(intervals, '2026-11-29T19:00:00Z', '2026-11-29T20:00:00Z')).toBeNull();
  });

  it('returns null when nothing overlaps, or only null values do', () => {
    const intervals = intervalsOf([
      { validTime: '2026-11-28T12:00:00+00:00/PT6H', value: null },
      { validTime: '2026-11-28T20:00:00+00:00/PT1H', value: 40 },
    ]);
    expect(peakWindGustKmh(intervals, '2026-11-28T13:00:00Z', '2026-11-28T14:00:00Z')).toBeNull();
    expect(peakWindGustKmh(intervals, '2026-11-30T00:00:00Z', '2026-11-30T12:00:00Z')).toBeNull();
    expect(peakWindGustKmh([], '2026-11-28T13:00:00Z', '2026-11-28T14:00:00Z')).toBeNull();
  });

  it('keeps a 0 km/h gust as 0, not as no value', () => {
    const intervals = intervalsOf([{ validTime: '2026-11-28T12:00:00+00:00/PT1H', value: 0 }]);
    expect(peakWindGustKmh(intervals, '2026-11-28T12:00:00Z', '2026-11-28T13:00:00Z')).toBe(0);
  });

  it('returns null when period bounds are unparseable, zero-length, or inverted', () => {
    const intervals = intervalsOf([{ validTime: '2026-11-28T12:00:00+00:00/PT2H', value: 45 }]);
    expect(peakWindGustKmh(intervals, 'not-a-date', '2026-11-28T13:00:00Z')).toBeNull();
    expect(peakWindGustKmh(intervals, '2026-11-28T12:00:00Z', 'not-a-date')).toBeNull();
    expect(peakWindGustKmh(intervals, '2026-11-28T12:30:00Z', '2026-11-28T12:30:00Z')).toBeNull();
    expect(peakWindGustKmh(intervals, '2026-11-28T13:00:00Z', '2026-11-28T12:00:00Z')).toBeNull();
  });
});

/** A grid body whose skyCover layer holds `values`, in percent unless `uom` says otherwise. */
const skyGridWith = (values: GustValue[], uom: unknown = 'wmoUnit:percent') => ({
  properties: { skyCover: { uom, values } },
});

/** Read a skyCover layer that must parse, and return its intervals. */
function skyIntervalsOf(values: GustValue[]) {
  const read = readSkyCoverLayer(skyGridWith(values));
  if (!read.ok) throw new Error(`expected a readable skyCover layer, got: ${read.notice}`);
  return read.intervals;
}

/** Captured live SEW/125,68 skyCover intervals covering 2026-12-13 through 2026-12-16. */
const capturedSewSkyCover: GustValue[] = [
  { validTime: '2026-12-13T18:00:00+00:00/PT1H', value: 91 },
  { validTime: '2026-12-13T19:00:00+00:00/PT1H', value: 90 },
  { validTime: '2026-12-13T20:00:00+00:00/PT1H', value: 88 },
  { validTime: '2026-12-14T11:00:00+00:00/PT1H', value: 91 },
  { validTime: '2026-12-14T12:00:00+00:00/PT3H', value: 92 },
  { validTime: '2026-12-14T15:00:00+00:00/PT3H', value: 93 },
  { validTime: '2026-12-14T18:00:00+00:00/PT3H', value: 94 },
  { validTime: '2026-12-14T21:00:00+00:00/PT3H', value: 90 },
  { validTime: '2026-12-15T00:00:00+00:00/PT6H', value: 100 },
  { validTime: '2026-12-15T06:00:00+00:00/PT6H', value: 81 },
  { validTime: '2026-12-15T12:00:00+00:00/PT3H', value: 56 },
  { validTime: '2026-12-15T15:00:00+00:00/PT3H', value: 35 },
  { validTime: '2026-12-15T18:00:00+00:00/PT3H', value: 24 },
  { validTime: '2026-12-15T21:00:00+00:00/PT3H', value: 26 },
  { validTime: '2026-12-16T00:00:00+00:00/PT3H', value: 30 },
];

/** Captured live SJU/162,132 skyCover intervals spanning PT1H through P1DT18H (42 h). */
const capturedSjuSkyCover: GustValue[] = [
  { validTime: '2026-12-13T12:00:00+00:00/PT1H', value: 60 },
  { validTime: '2026-12-13T13:00:00+00:00/PT3H', value: 70 },
  { validTime: '2026-12-13T16:00:00+00:00/PT3H', value: 50 },
  { validTime: '2026-12-13T19:00:00+00:00/PT6H', value: 60 },
  { validTime: '2026-12-14T01:00:00+00:00/PT3H', value: 70 },
  { validTime: '2026-12-14T04:00:00+00:00/PT6H', value: 60 },
  { validTime: '2026-12-14T10:00:00+00:00/PT3H', value: 50 },
  { validTime: '2026-12-14T13:00:00+00:00/PT6H', value: 40 },
  { validTime: '2026-12-14T19:00:00+00:00/PT9H', value: 50 },
  { validTime: '2026-12-15T04:00:00+00:00/PT12H', value: 40 },
  { validTime: '2026-12-15T16:00:00+00:00/P1D', value: 30 },
  { validTime: '2026-12-16T16:00:00+00:00/PT18H', value: 50 },
  { validTime: '2026-12-17T10:00:00+00:00/PT6H', value: 30 },
  { validTime: '2026-12-17T16:00:00+00:00/PT6H', value: 5 },
  { validTime: '2026-12-17T22:00:00+00:00/PT18H', value: 50 },
  { validTime: '2026-12-18T16:00:00+00:00/PT6H', value: 60 },
  { validTime: '2026-12-18T22:00:00+00:00/P1DT18H', value: 50 },
  { validTime: '2026-12-20T16:00:00+00:00/PT6H', value: 20 },
  { validTime: '2026-12-20T22:00:00+00:00/PT18H', value: 5 },
];

describe('readSkyCoverLayer', () => {
  it('reads captured live SEW/125,68 and SJU/162,132 intervals including P1D and P1DT18H', () => {
    expect(skyIntervalsOf(capturedSewSkyCover)).toHaveLength(capturedSewSkyCover.length);
    const sju = skyIntervalsOf(capturedSjuSkyCover);
    expect(sju).toHaveLength(19);
    const multiDay = sju[16];
    expect(multiDay).toEqual({
      startMs: Date.parse('2026-12-18T22:00:00+00:00'),
      endMs: Date.parse('2026-12-20T16:00:00+00:00'),
      pct: 50,
    });
  });

  it('reads an empty skyCover layer as one with no intervals', () => {
    expect(skyIntervalsOf([])).toEqual([]);
  });

  it.each([
    ['null grid', null],
    ['no properties', {}],
    ['no skyCover layer', { properties: { windGust: { uom: 'wmoUnit:km_h-1', values: [] } } }],
  ])('names a grid with %s as missing the layer', (_label, body) => {
    expect(readSkyCoverLayer(body)).toEqual({
      ok: false,
      notice: 'Sky cover unavailable: the NWS forecast grid has no skyCover layer.',
    });
  });

  it.each([
    ['a null layer', null],
    ['a layer that is not an object', 'cloudy'],
    ['values that are not a list', { uom: 'wmoUnit:percent', values: {} }],
    [
      'a string value',
      skyGridWith([{ validTime: '2026-12-13T12:00:00Z/PT1H', value: '50' }]).properties.skyCover,
    ],
    [
      'a NaN value',
      skyGridWith([{ validTime: '2026-12-13T12:00:00Z/PT1H', value: Number.NaN }]).properties
        .skyCover,
    ],
    [
      'an Infinity value',
      skyGridWith([{ validTime: '2026-12-13T12:00:00Z/PT1H', value: Number.POSITIVE_INFINITY }])
        .properties.skyCover,
    ],
    ['a non-string validTime', skyGridWith([{ validTime: 123, value: 50 }]).properties.skyCover],
  ])('names a layer with %s as unreadable', (_label, skyCover) => {
    expect(readSkyCoverLayer({ properties: { skyCover } })).toEqual({
      ok: false,
      notice: 'Sky cover unavailable: the NWS skyCover layer is unreadable.',
    });
  });

  it.each([
    ['in km/h', { uom: 'wmoUnit:km_h-1', values: [] }],
    ['in bare percent', { uom: 'percent', values: [] }],
    ['with a null unit', { uom: null, values: [ONE_GUST] }],
    ['with no unit', { values: [ONE_GUST] }],
  ])('refuses a skyCover layer %s', (_label, skyCover) => {
    expect(readSkyCoverLayer({ properties: { skyCover } })).toEqual({
      ok: false,
      notice: 'Sky cover unavailable: the NWS skyCover layer is not in percent.',
    });
  });

  it.each([
    ['a NOW start', 'NOW/PT3H'],
    ['a minutes duration', '2026-12-13T12:00:00+00:00/PT30M'],
    ['an empty duration', '2026-12-13T12:00:00+00:00/P'],
    ['an impossible month', '2026-13-13T12:00:00+00:00/PT1H'],
    ['a start/end interval', '2026-12-13T12:00:00+00:00/2026-12-13T13:00:00+00:00'],
  ])('refuses %s (%j) for the whole skyCover layer', (_label, validTime) => {
    const read = readSkyCoverLayer(
      skyGridWith([
        { validTime: '2026-12-13T12:00:00+00:00/PT1H', value: 50 },
        { validTime, value: 80 },
      ]),
    );
    expect(read).toEqual({
      ok: false,
      notice:
        'Sky cover unavailable: the NWS skyCover layer holds an interval that is not a start time with a duration in days and hours.',
    });
  });
});

describe('meanSkyCoverPct', () => {
  it('computes the exact duration-weighted mean on captured SEW/125,68 daily and hourly periods', () => {
    const intervals = skyIntervalsOf(capturedSewSkyCover);

    // Monday 06:00–18:00 PST (14Z–02Z): (1*92 + 3*93 + 3*94 + 3*90 + 2*100) / 12 = 93.583 -> 94
    expect(
      meanSkyCoverPct(intervals, '2026-12-14T06:00:00-08:00', '2026-12-14T18:00:00-08:00'),
    ).toBe(94);

    // Tuesday 06:00–18:00 PST (14Z–02Z): (1*56 + 3*35 + 3*24 + 3*26 + 2*30) / 12 = 30.916 -> 31
    expect(
      meanSkyCoverPct(intervals, '2026-12-15T06:00:00-08:00', '2026-12-15T18:00:00-08:00'),
    ).toBe(31);

    // Hourly period 11:00–12:00 PST (19Z–20Z): inside 19Z/PT1H @ 90%
    expect(
      meanSkyCoverPct(intervals, '2026-12-13T11:00:00-08:00', '2026-12-13T12:00:00-08:00'),
    ).toBe(90);
  });

  it('handles captured SJU/162,132 P1DT18H multi-day spans and exact boundaries', () => {
    const intervals = skyIntervalsOf(capturedSjuSkyCover);

    // 2026-12-18T22:00Z/P1DT18H runs through 2026-12-20T16:00Z at 50%.
    expect(meanSkyCoverPct(intervals, '2026-12-20T15:00:00Z', '2026-12-20T16:00:00Z')).toBe(50);

    // Touching the end boundary at 16:00Z excludes the P1DT18H interval and uses 16:00Z/PT6H (20%).
    expect(meanSkyCoverPct(intervals, '2026-12-20T16:00:00Z', '2026-12-20T17:00:00Z')).toBe(20);

    // Straddling the 16:00Z seam: 2h @ 50% + 4h @ 20% = 180 / 6 = 30%.
    expect(meanSkyCoverPct(intervals, '2026-12-20T14:00:00Z', '2026-12-20T20:00:00Z')).toBe(30);
  });

  it('weights straddling intervals by in-period overlap duration, not full interval length', () => {
    // Period 14Z–18Z (4h): 12Z/PT3H overlaps 1h @ 10%, 15Z/PT6H overlaps 3h @ 90% -> (10 + 270)/4 = 70
    const intervals = skyIntervalsOf([
      { validTime: '2026-12-14T12:00:00+00:00/PT3H', value: 10 },
      { validTime: '2026-12-14T15:00:00+00:00/PT6H', value: 90 },
    ]);
    expect(meanSkyCoverPct(intervals, '2026-12-14T14:00:00Z', '2026-12-14T18:00:00Z')).toBe(70);
  });

  it('excludes intervals that only touch the start or end boundary', () => {
    const intervals = skyIntervalsOf([
      { validTime: '2026-12-14T11:00:00+00:00/PT1H', value: 100 },
      { validTime: '2026-12-14T12:00:00+00:00/PT1H', value: 40 },
      { validTime: '2026-12-14T13:00:00+00:00/PT1H', value: 100 },
    ]);
    expect(meanSkyCoverPct(intervals, '2026-12-14T12:00:00Z', '2026-12-14T13:00:00Z')).toBe(40);
  });

  it('weights partial coverage and skips null intervals using covered non-null overlap only', () => {
    // 12h period (12Z–00Z): 2h null + 4h @ 60% + 6h uncovered -> must be 60, never 20
    const intervals = skyIntervalsOf([
      { validTime: '2026-12-14T12:00:00+00:00/PT2H', value: null },
      { validTime: '2026-12-14T14:00:00+00:00/PT4H', value: 60 },
    ]);
    expect(meanSkyCoverPct(intervals, '2026-12-14T12:00:00Z', '2026-12-15T00:00:00Z')).toBe(60);
  });

  it('preserves 0% sky cover as 0 and weights 0% alongside non-zero intervals', () => {
    const clear = skyIntervalsOf([{ validTime: '2026-12-14T12:00:00+00:00/PT6H', value: 0 }]);
    const clearMean = meanSkyCoverPct(clear, '2026-12-14T12:00:00Z', '2026-12-14T18:00:00Z');
    expect(clearMean).toBe(0);
    expect(Object.is(clearMean, -0)).toBe(false);

    const mixed = skyIntervalsOf([
      { validTime: '2026-12-14T12:00:00+00:00/PT3H', value: 0 },
      { validTime: '2026-12-14T15:00:00+00:00/PT1H', value: 100 },
    ]);
    expect(meanSkyCoverPct(mixed, '2026-12-14T12:00:00Z', '2026-12-14T16:00:00Z')).toBe(25);
  });

  it('rounds raw without silent clamping', () => {
    const intervals = skyIntervalsOf([
      { validTime: '2026-12-14T12:00:00+00:00/PT1H', value: 104.6 },
    ]);
    expect(meanSkyCoverPct(intervals, '2026-12-14T12:00:00Z', '2026-12-14T13:00:00Z')).toBe(105);
  });

  it('returns null when nothing overlaps, only nulls overlap, or period bounds are invalid', () => {
    const intervals = skyIntervalsOf([
      { validTime: '2026-12-14T12:00:00+00:00/PT6H', value: null },
      { validTime: '2026-12-14T20:00:00+00:00/PT1H', value: 50 },
    ]);
    expect(meanSkyCoverPct(intervals, '2026-12-14T13:00:00Z', '2026-12-14T14:00:00Z')).toBeNull();
    expect(meanSkyCoverPct(intervals, '2026-12-16T00:00:00Z', '2026-12-16T12:00:00Z')).toBeNull();
    expect(meanSkyCoverPct([], '2026-12-14T12:00:00Z', '2026-12-14T13:00:00Z')).toBeNull();
    expect(meanSkyCoverPct(intervals, 'not-a-date', '2026-12-14T21:00:00Z')).toBeNull();
    expect(meanSkyCoverPct(intervals, '2026-12-14T20:00:00Z', 'not-a-date')).toBeNull();
    expect(meanSkyCoverPct(intervals, '2026-12-14T20:00:00Z', '2026-12-14T20:00:00Z')).toBeNull();
    expect(meanSkyCoverPct(intervals, '2026-12-14T21:00:00Z', '2026-12-14T20:00:00Z')).toBeNull();
  });
});

describe('temperatureRangeC', () => {
  /** One-hour intervals from 12:00Z on, one per value. */
  const hourlyFrom12Z = (...values: (number | null)[]) =>
    values.map((celsius, hour) => ({
      startMs: Date.parse('2026-12-28T12:00:00Z') + hour * 3_600_000,
      endMs: Date.parse('2026-12-28T13:00:00Z') + hour * 3_600_000,
      celsius,
    }));
  const range = (values: (number | null)[], startHour: number, endHour: number) =>
    temperatureRangeC(
      hourlyFrom12Z(...values),
      `2026-12-28T${startHour}:00:00Z`,
      `2026-12-28T${endHour}:00:00Z`,
    );

  it.each([
    ['the extremes whatever their order', [-5, -9.444444444444445, -7.2], 12, 15, -9.4, -5],
    ['only the hours inside, not those touching an edge', [40, 3.26, 2.24, -40], 13, 15, 2.2, 3.3],
    ['one hour as both', [1, -16.666666666666668, 1], 13, 14, -16.7, -16.7],
    ['the hours that have a value', [null, 4, null], 12, 15, 4, 4],
    ['the hours the layer has when it ends inside the period', [-1.5, -2.5], 12, 23, -2.5, -1.5],
    ['0 as a value', [0, null], 12, 14, 0, 0],
    ['a value that rounds to zero from below as 0, not -0', [-0.04, -0.01], 12, 14, 0, 0],
  ])('takes %s', (_label, values, startHour, endHour, lowC, highC) => {
    expect(range(values, startHour, endHour)).toEqual({ lowC, highC });
  });

  it.each([
    ['nothing overlaps', [5], 14, 15],
    ['only null values overlap', [null, 5], 12, 13],
    ['the layer is empty', [], 12, 13],
    ['the bounds are equal', [5], 12, 12],
    ['the bounds are inverted', [5, 5], 14, 12],
  ])('gives null for both when %s', (_label, values, startHour, endHour) => {
    expect(range(values, startHour, endHour)).toEqual({ lowC: null, highC: null });
  });
});
