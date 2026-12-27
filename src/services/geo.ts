/**
 * @fileoverview Great-circle distance and compass bearing between two coordinates, for
 * results placed relative to a requested point.
 * @module services/geo
 */

const EARTH_RADIUS_KM = 6371;

const COMPASS_POINTS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
] as const;

/** A position in decimal degrees. */
export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Haversine distance in kilometers. */
export function distanceKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.latitude - from.latitude);
  const dLon = toRadians(to.longitude - from.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(from.latitude)) * Math.cos(toRadians(to.latitude)) * Math.sin(dLon / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** The compass point (`N` through `NNW`) of a bearing in degrees. */
export function compassPoint(degrees: number): string {
  return COMPASS_POINTS[Math.round(degrees / 22.5) % 16] ?? 'N';
}

/** The compass point of `to` as seen from `from`. */
export function compassBearing(from: Coordinates, to: Coordinates): string {
  const dLon = toRadians(to.longitude - from.longitude);
  const fromLat = toRadians(from.latitude);
  const toLat = toRadians(to.latitude);
  const y = Math.sin(dLon) * Math.cos(toLat);
  const x =
    Math.cos(fromLat) * Math.sin(toLat) - Math.sin(fromLat) * Math.cos(toLat) * Math.cos(dLon);
  return compassPoint(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}
