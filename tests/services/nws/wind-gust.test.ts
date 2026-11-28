/**
 * @fileoverview The forecast grid's windGust layer: its interval grammar and unit, and
 * the peak gust over a forecast period.
 * @module tests/services/nws/wind-gust
 */
import { describe, expect, it } from 'vitest';
import { peakWindGustKmh, readWindGustLayer } from '@/services/nws/wind-gust.js';

type GustValue = { validTime: unknown; value: unknown };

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
    ['with a null unit', { uom: null, values: [] }],
    ['with no unit', { values: [] }],
  ])('refuses a layer %s', (_label, windGust) => {
    expect(readWindGustLayer({ properties: { windGust } })).toEqual({
      ok: false,
      notice: 'Wind gusts unavailable: the NWS windGust layer is not in km/h.',
    });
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
});
