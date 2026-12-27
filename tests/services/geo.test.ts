/**
 * @fileoverview Tests for distance and compass bearing between coordinates.
 * @module tests/services/geo
 */

import { describe, expect, it } from 'vitest';
import { compassBearing, compassPoint, distanceKm } from '@/services/geo.js';

const at = (latitude: number, longitude: number) => ({ latitude, longitude });

describe('distanceKm', () => {
  it.each([
    ['one degree of latitude', at(47, -122), at(48, -122), 111.19],
    ['one degree of longitude at the equator', at(0, 10), at(0, 11), 111.19],
    ['across the date line', at(52, 179.5), at(52, -179.5), 68.46],
    ['the same place', at(18.4, -66.1), at(18.4, -66.1), 0],
  ])('measures %s', (_label, from, to, km) => {
    expect(distanceKm(from, to)).toBeCloseTo(km, 1);
    expect(distanceKm(to, from)).toBeCloseTo(km, 1);
  });
});

describe('compassBearing', () => {
  it.each([
    ['N', at(48, -122)],
    ['E', at(47, -121)],
    ['S', at(46, -122)],
    ['W', at(47, -123)],
    ['NE', at(47.7, -121)],
  ])('points %s', (point, to) => {
    expect(compassBearing(at(47, -122), to)).toBe(point);
  });

  it('crosses the date line the short way', () => {
    expect(compassBearing(at(52, 179.5), at(52, -179.5))).toBe('E');
  });
});

describe('compassPoint', () => {
  it.each([
    [0, 'N'],
    [11.2, 'N'],
    [11.3, 'NNE'],
    [348.7, 'NNW'],
    [348.8, 'N'],
    [360, 'N'],
  ])('reads %d° as %s', (degrees, point) => {
    expect(compassPoint(degrees)).toBe(point);
  });
});
