/**
 * @fileoverview Tests for the zone interior-point derivation: the largest-area part
 * of a Polygon or MultiPolygon, then the midpoint of the widest interior interval on
 * a horizontal scan line through it.
 * @module tests/services/nws/interior-point
 */

import { describe, expect, it } from 'vitest';
import {
  type AlertGeometry,
  AlertGeometrySchema,
  cloneAlertGeometry,
  interiorPoint,
  parseAlertGeometry,
} from '@/services/nws/interior-point.js';
import {
  multiPolygonZoneRecordResponse,
  polygonZoneRecordResponse,
} from '../../fixtures/nws-responses.js';

type Ring = number[][];

/** Even-odd ray cast: whether [lon, lat] lies inside the ring. */
function inRing([x, y]: number[], ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > (y as number) !== yj > (y as number)) {
      if ((x as number) < ((xj - xi) * ((y as number) - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/** Whether [lon, lat] lies inside any part of the geometry, outside that part's holes. */
function inGeometry(point: number[], polygons: Ring[][]): boolean {
  return polygons.some(
    ([shell, ...holes]) =>
      inRing(point, shell as Ring) && !holes.some((hole) => inRing(point, hole)),
  );
}

/** Area-weighted centroid of every shell, the naive "center of the zone". */
function centroid(polygons: Ring[][]): number[] {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (const [shell] of polygons) {
    const ring = shell as Ring;
    for (let i = 0; i + 1 < ring.length; i++) {
      const [x0, y0] = ring[i] as [number, number];
      const [x1, y1] = ring[i + 1] as [number, number];
      const cross = x0 * y1 - x1 * y0;
      area += cross;
      cx += (x0 + x1) * cross;
      cy += (y0 + y1) * cross;
    }
  }
  return [cx / (3 * area), cy / (3 * area)];
}

const square = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

describe('interiorPoint', () => {
  it('returns a point inside a real zone Polygon, rounded to 4 decimals', () => {
    const point = interiorPoint(polygonZoneRecordResponse.geometry);

    expect(point).toEqual({ latitude: 64.514, longitude: -157.1651 });
    expect(
      inGeometry(
        [point!.longitude, point!.latitude],
        [polygonZoneRecordResponse.geometry.coordinates],
      ),
    ).toBe(true);
  });

  it('returns a point inside a MultiPolygon whose centroid and bounding-box center fall outside it', () => {
    const polygons = multiPolygonZoneRecordResponse.geometry.coordinates;
    const naive = centroid(polygons);

    // The fixture's defining property: the obvious center is not in the zone.
    expect(inGeometry(naive, polygons)).toBe(false);
    expect(inGeometry([-149.5, 65], polygons)).toBe(false);

    const point = interiorPoint(multiPolygonZoneRecordResponse.geometry);

    expect(point).toEqual({ latitude: 66, longitude: -159 });
    expect(inGeometry([point!.longitude, point!.latitude], polygons)).toBe(true);
  });

  it('takes the largest-area part, not the first', () => {
    const point = interiorPoint({
      type: 'MultiPolygon',
      coordinates: [[square(0, 0, 1, 1)], [square(10, 10, 20, 14)]],
    });

    expect(point).toEqual({ latitude: 12, longitude: 15 });
  });

  it('measures a part net of its holes when choosing the largest', () => {
    // Part one spans 10x10 but is nearly all hole (net 3.96); part two is a solid 5x5.
    const point = interiorPoint({
      type: 'MultiPolygon',
      coordinates: [[square(0, 0, 10, 10), square(0.1, 0.1, 9.9, 9.9)], [square(20, 0, 25, 5)]],
    });

    expect(point).toEqual({ latitude: 2.5, longitude: 22.5 });
  });

  it('places the point in the widest interval beside a hole, never in the hole', () => {
    const polygon = [square(0, 0, 10, 10), square(2, 3, 6, 7)];
    const point = interiorPoint({ type: 'Polygon', coordinates: polygon });

    // Scan line at y=5 crosses x=0, 2, 6, 10: intervals [0,2] and [6,10]; the wider wins.
    expect(point).toEqual({ latitude: 5, longitude: 8 });
    expect(inGeometry([point!.longitude, point!.latitude], [polygon])).toBe(true);
  });

  it('keeps a scan line off every vertex, so a concave shell still yields an inside point', () => {
    // A comb: three teeth rising from a base; vertices crowd the envelope's center line.
    const comb: Ring = [
      [0, 0],
      [9, 0],
      [9, 10],
      [7, 10],
      [7, 5],
      [6, 5],
      [6, 10],
      [3, 10],
      [3, 5],
      [2, 5],
      [2, 10],
      [0, 10],
      [0, 0],
    ];
    const point = interiorPoint({ type: 'Polygon', coordinates: [comb] });

    expect(point).toBeDefined();
    expect(inGeometry([point!.longitude, point!.latitude], [[comb]])).toBe(true);
    expect(point!.latitude).not.toBe(5);
  });

  it.each([
    { label: 'null', geometry: null },
    { label: 'undefined', geometry: undefined },
    { label: 'a Point', geometry: { type: 'Point', coordinates: [-150, 60] } },
    {
      label: 'a GeometryCollection',
      geometry: { type: 'GeometryCollection', geometries: [] },
    },
    { label: 'an empty MultiPolygon', geometry: { type: 'MultiPolygon', coordinates: [] } },
    { label: 'a Polygon with no rings', geometry: { type: 'Polygon', coordinates: [] } },
    {
      label: 'non-numeric positions',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            ['a', 'b'],
            ['c', 'd'],
            ['e', 'f'],
            ['a', 'b'],
          ],
        ],
      },
    },
    {
      label: 'a zero-area ring',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 1],
            [5, 1],
            [9, 1],
            [0, 1],
          ],
        ],
      },
    },
  ])('returns undefined for $label', ({ geometry }) => {
    expect(interiorPoint(geometry)).toBeUndefined();
  });
});

/** Captured live 21-vertex Flood Warning polygon (Maricopa, AZ, 2026-12-13). */
const capturedFloodWarningPolygon = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [-112.26, 33.39],
      [-112.35, 33.39],
      [-112.4, 33.41],
      [-112.55, 33.37],
      [-112.79, 33.32],
      [-112.78, 33.21],
      [-112.74, 33.18],
      [-112.71, 33.05],
      [-112.77, 33.03],
      [-112.85, 33.06],
      [-113.01, 33.08],
      [-113.03, 33.06],
      [-112.98, 33.02],
      [-112.74, 32.97],
      [-112.67, 33],
      [-112.69, 33.2],
      [-112.75, 33.23],
      [-112.74, 33.3],
      [-112.38, 33.37],
      [-112.26, 33.38],
      [-112.26, 33.39],
    ],
  ],
};

/** Captured live Severe Thunderstorm Warning polygon (Brazoria/Fort Bend, TX, 2026-12-13). */
const capturedStormWarningPolygon = {
  type: 'Polygon' as const,
  coordinates: [
    [
      [-96.08, 28.93],
      [-96.07, 29.22],
      [-95.72, 29.48],
      [-95.58, 29.11],
      [-96.08, 28.93],
    ],
  ],
};

describe('parseAlertGeometry', () => {
  it('accepts captured live NWS alert Polygon geometries verbatim', () => {
    expect(parseAlertGeometry(capturedFloodWarningPolygon)).toEqual(capturedFloodWarningPolygon);
    expect(parseAlertGeometry(capturedStormWarningPolygon)).toEqual(capturedStormWarningPolygon);
  });

  it('accepts a valid MultiPolygon including holes and a minimal 4-vertex ring', () => {
    const multiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        [square(0, 0, 10, 10), square(2, 2, 4, 4)],
        [
          [
            [-122.4, 47.6],
            [-122.3, 47.6],
            [-122.35, 47.7],
            [-122.4, 47.6],
          ],
        ],
      ],
    };
    expect(parseAlertGeometry(multiPolygon)).toEqual(multiPolygon);
    expect(AlertGeometrySchema.safeParse(multiPolygon).success).toBe(true);
  });

  it('accepts 3D [lon, lat, alt] positions', () => {
    const polygon3d = {
      type: 'Polygon',
      coordinates: [
        [
          [-122.4, 47.6, 120.5],
          [-122.3, 47.6, 125],
          [-122.35, 47.7, 130],
          [-122.4, 47.6, 120.5],
        ],
      ],
    };
    expect(parseAlertGeometry(polygon3d)).toEqual(polygon3d);
  });

  it('strips extra GeoJSON keys such as bbox on Polygon and MultiPolygon', () => {
    const withBbox = {
      ...capturedStormWarningPolygon,
      bbox: [-96.08, 28.93, -95.58, 29.48],
      crs: { type: 'name', properties: { name: 'EPSG:4326' } },
    };
    const parsedPoly = parseAlertGeometry(withBbox);
    expect(parsedPoly).toEqual(capturedStormWarningPolygon);
    expect(parsedPoly).not.toHaveProperty('bbox');
    expect(parsedPoly).not.toHaveProperty('crs');

    const multiWithExtra = {
      type: 'MultiPolygon',
      bbox: [0, 0, 1, 1],
      coordinates: [[square(0, 0, 1, 1)]],
    };
    const parsedMulti = parseAlertGeometry(multiWithExtra);
    expect(parsedMulti).toEqual({ type: 'MultiPolygon', coordinates: [[square(0, 0, 1, 1)]] });
    expect(parsedMulti).not.toHaveProperty('bbox');
  });

  it.each([
    { label: 'null', raw: null },
    { label: 'undefined', raw: undefined },
    { label: 'a primitive string', raw: 'Polygon' },
    { label: 'an empty object', raw: {} },
    { label: 'a Point', raw: { type: 'Point', coordinates: [-112.26, 33.39] } },
    {
      label: 'a LineString',
      raw: {
        type: 'LineString',
        coordinates: [
          [-112.26, 33.39],
          [-112.35, 33.39],
        ],
      },
    },
    {
      label: 'a MultiPoint',
      raw: {
        type: 'MultiPoint',
        coordinates: [
          [-112.26, 33.39],
          [-112.35, 33.39],
        ],
      },
    },
    {
      label: 'a MultiLineString',
      raw: {
        type: 'MultiLineString',
        coordinates: [
          [
            [-112.26, 33.39],
            [-112.35, 33.39],
          ],
        ],
      },
    },
    {
      label: 'a GeometryCollection',
      raw: { type: 'GeometryCollection', geometries: [capturedStormWarningPolygon] },
    },
    { label: 'a Polygon with empty coordinates', raw: { type: 'Polygon', coordinates: [] } },
    {
      label: 'a Polygon with an empty ring',
      raw: { type: 'Polygon', coordinates: [[]] },
    },
    {
      label: 'a Polygon ring with fewer than 4 vertices (3)',
      raw: {
        type: 'Polygon',
        coordinates: [
          [
            [-112.26, 33.39],
            [-112.35, 33.39],
            [-112.26, 33.39],
          ],
        ],
      },
    },
    {
      label: 'a MultiPolygon with empty coordinates',
      raw: { type: 'MultiPolygon', coordinates: [] },
    },
    {
      label: 'a MultiPolygon containing an empty polygon',
      raw: { type: 'MultiPolygon', coordinates: [[square(0, 0, 1, 1)], []] },
    },
    {
      label: 'a 1-element position',
      raw: {
        type: 'Polygon',
        coordinates: [[[-112.26], [-112.35, 33.39], [-112.4, 33.41], [-112.26, 33.39]]],
      },
    },
    {
      label: 'a 4-element position',
      raw: {
        type: 'Polygon',
        coordinates: [
          [
            [-112.26, 33.39, 100, 999],
            [-112.35, 33.39],
            [-112.4, 33.41],
            [-112.26, 33.39],
          ],
        ],
      },
    },
    {
      label: 'NaN coordinates',
      raw: {
        type: 'Polygon',
        coordinates: [
          [
            [Number.NaN, 33.39],
            [-112.35, 33.39],
            [-112.4, 33.41],
            [-112.26, 33.39],
          ],
        ],
      },
    },
    {
      label: 'Infinity coordinates',
      raw: {
        type: 'Polygon',
        coordinates: [
          [
            [-112.26, Number.POSITIVE_INFINITY],
            [-112.35, 33.39],
            [-112.4, 33.41],
            [-112.26, 33.39],
          ],
        ],
      },
    },
    {
      label: '-Infinity altitude',
      raw: {
        type: 'Polygon',
        coordinates: [
          [
            [-112.26, 33.39, Number.NEGATIVE_INFINITY],
            [-112.35, 33.39],
            [-112.4, 33.41],
            [-112.26, 33.39],
          ],
        ],
      },
    },
    {
      label: 'non-numeric coordinates',
      raw: {
        type: 'Polygon',
        coordinates: [
          [
            ['-112.26', '33.39'],
            ['-112.35', '33.39'],
            ['-112.4', '33.41'],
            ['-112.26', '33.39'],
          ],
        ],
      },
    },
  ])('returns null for $label', ({ raw }) => {
    expect(parseAlertGeometry(raw)).toBeNull();
  });
});

describe('cloneAlertGeometry', () => {
  it('deep-clones a Polygon so mutating the clone leaves the original untouched', () => {
    const original: AlertGeometry = capturedStormWarningPolygon;
    const cloned = cloneAlertGeometry(original);

    expect(cloned).toEqual(original);
    expect(cloned).not.toBe(original);
    if (cloned.type !== 'Polygon') throw new Error('expected Polygon');
    cloned.coordinates[0]![0]![0] = 0;
    cloned.coordinates.push(square(0, 0, 1, 1));

    expect(original.coordinates).toHaveLength(1);
    expect(original.coordinates[0]![0]![0]).toBe(-96.08);
  });

  it('deep-clones a MultiPolygon so mutating the clone leaves the original untouched', () => {
    const original: AlertGeometry = {
      type: 'MultiPolygon',
      coordinates: [[square(0, 0, 1, 1)], [square(2, 2, 3, 3)]],
    };
    const cloned = cloneAlertGeometry(original);

    expect(cloned).toEqual(original);
    expect(cloned).not.toBe(original);
    if (cloned.type !== 'MultiPolygon') throw new Error('expected MultiPolygon');
    cloned.coordinates[0]![0]![0]![0] = 999;
    cloned.coordinates.pop();

    expect(original.coordinates).toHaveLength(2);
    expect(original.coordinates[0]![0]![0]![0]).toBe(0);
  });
});
