/**
 * @fileoverview Queries and point-identifies against the keyless NWS map services (ArcGIS
 * REST, on mapservices.weather.noaa.gov): layer attribute queries and multi-layer point
 * identify calls, parsed through schemas.
 * @module services/upstream/map-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { Coordinates } from '@/services/geo.js';
import { parsePayload, requestJson, type UpstreamApi } from './json-request.js';

const MAP_SERVICE_URL = 'https://mapservices.weather.noaa.gov';
const NWS_MAP_SERVICE: UpstreamApi = { name: 'NWS map service', accept: 'application/json' };
/** Half-width in degrees of the bounding box sent with ArcGIS `identify` calls. */
const IDENTIFY_EXTENT_HALF_DEG = 0.01;
const IDENTIFY_IMAGE_DISPLAY = '400,400,96';

/** Which records of a layer to return. */
export type MapLayerScope =
  /** Those whose geometry contains an exact point. */
  | { readonly at: Coordinates }
  /** Those within a geodesic distance of a point; a polygon counts when any part of it is. */
  | { readonly around: Coordinates; readonly radiusKm: number }
  /** Those matching an SQL condition. Build it from checked values only; it is sent as is. */
  | { readonly where: string };

/** Optional modifiers for `queryMapLayer`. */
export interface QueryMapLayerOptions {
  /** Maximum number of records requested (`resultRecordCount`). */
  readonly resultRecordCount?: number;
}

/** One layer hit returned by ArcGIS MapServer `identify`. */
export interface IdentifyHit {
  readonly attributes: Record<string, unknown>;
  readonly layerId: number;
  readonly layerName: string;
}

const errorBodySchema = z.object({
  error: z.object({ code: z.number().optional(), message: z.string().optional() }),
});

/**
 * The service answers a failed query with HTTP 200 and an `error` object, whose message can
 * be empty. Every parameter here is built from checked values, so it is an upstream fault.
 */
function assertNoErrorBody(url: string): (data: unknown) => void {
  return (data) => {
    const parsed = errorBodySchema.safeParse(data);
    if (!parsed.success) return;
    const { code, message } = parsed.data.error;
    throw serviceUnavailable('The NWS map service could not answer the query.', {
      url,
      ...(code !== undefined && { upstreamCode: code }),
      ...(message && { upstreamMessage: message }),
    });
  };
}

const fullResponseSchema = z.object({
  exceededTransferLimit: z.literal(false).optional(),
  features: z.array(z.object({ attributes: z.unknown() })),
});

const cappedResponseSchema = z.object({
  exceededTransferLimit: z.boolean().optional(),
  features: z.array(z.object({ attributes: z.unknown() })),
});

const identifyResponseSchema = z.object({
  results: z.array(
    z.object({
      layerId: z.number().int(),
      layerName: z.string(),
      attributes: z.record(z.string(), z.unknown()),
    }),
  ),
});

const missingLayerClassifier =
  (url: string) =>
  ({ status }: { status: number }) =>
    status === 404
      ? serviceUnavailable('The NWS map service is not answering at its address.', { url })
      : undefined;

const clampCoord = (value: number, min: number, max: number) =>
  Number(Math.min(max, Math.max(min, value)).toFixed(6));

/**
 * The attributes of a layer's records in `scope`, each parsed through `record`. Without
 * `options.resultRecordCount`, a response the service cut at its record limit is refused
 * rather than returned short; when the caller caps the record count, `exceededTransferLimit`
 * is expected and accepted.
 *
 * @param layer - Path of the layer, from the service folder to its number, e.g.
 *   `static/rest/services/nws_reference_maps/nws_reference_map/MapServer/1`.
 */
export async function queryMapLayer<R extends z.ZodType>(
  layer: string,
  scope: MapLayerScope,
  outFields: readonly string[],
  record: R,
  ctx: Context,
  options?: QueryMapLayerOptions,
): Promise<z.infer<R>[]> {
  const url = new URL(`${layer}/query`, MAP_SERVICE_URL);
  if ('where' in scope) {
    url.searchParams.set('where', scope.where);
  } else {
    const point = 'at' in scope ? scope.at : scope.around;
    url.searchParams.set('geometry', JSON.stringify({ x: point.longitude, y: point.latitude }));
    url.searchParams.set('geometryType', 'esriGeometryPoint');
    url.searchParams.set('inSR', '4326');
    url.searchParams.set('spatialRel', 'esriSpatialRelIntersects');
    if ('radiusKm' in scope) {
      url.searchParams.set('distance', String(Math.round(scope.radiusKm * 1000)));
      url.searchParams.set('units', 'esriSRUnit_Meter');
    }
  }
  url.searchParams.set('outFields', outFields.join(','));
  url.searchParams.set('returnGeometry', 'false');
  if (options?.resultRecordCount !== undefined) {
    url.searchParams.set('resultRecordCount', String(options.resultRecordCount));
  }
  url.searchParams.set('f', 'json');

  const { href } = url;
  const data = await requestJson(NWS_MAP_SERVICE, href, ctx, {
    assertAnswered: assertNoErrorBody(href),
    // Left to the status, a layer that moved would read as a place with nothing in it.
    classifyFailure: missingLayerClassifier(href),
  });
  const message = 'NWS map service response is unusable.';
  const schema =
    options?.resultRecordCount !== undefined ? cappedResponseSchema : fullResponseSchema;
  const { features } = parsePayload(schema, data, message, href);
  return parsePayload(
    z.array(record),
    features.map(({ attributes }) => attributes),
    message,
    href,
  );
}

/**
 * Identify all polygons containing `point` across every layer of an ArcGIS MapServer.
 * Always passes `returnFieldName=true` and `returnUnformattedValues=true` so raw database
 * field names (e.g., WSSI layer 1 `end_time`, uniform CPC columns) and native types arrive
 * intact.
 *
 * @param service - Path of the MapServer, e.g.
 *   `vector/rest/services/outlooks/SPC_wx_outlks/MapServer`.
 */
export async function identifyMapService(
  service: string,
  point: Coordinates,
  ctx: Context,
): Promise<IdentifyHit[]> {
  const { latitude, longitude } = point;
  const minX = clampCoord(longitude - IDENTIFY_EXTENT_HALF_DEG, -180, 180);
  const minY = clampCoord(latitude - IDENTIFY_EXTENT_HALF_DEG, -90, 90);
  const maxX = clampCoord(longitude + IDENTIFY_EXTENT_HALF_DEG, -180, 180);
  const maxY = clampCoord(latitude + IDENTIFY_EXTENT_HALF_DEG, -90, 90);

  const url = new URL(`${service}/identify`, MAP_SERVICE_URL);
  url.searchParams.set('geometry', `${longitude},${latitude}`);
  url.searchParams.set('geometryType', 'esriGeometryPoint');
  url.searchParams.set('sr', '4326');
  url.searchParams.set('layers', 'all');
  url.searchParams.set('tolerance', '0');
  url.searchParams.set('mapExtent', `${minX},${minY},${maxX},${maxY}`);
  url.searchParams.set('imageDisplay', IDENTIFY_IMAGE_DISPLAY);
  url.searchParams.set('returnGeometry', 'false');
  url.searchParams.set('returnFieldName', 'true');
  url.searchParams.set('returnUnformattedValues', 'true');
  url.searchParams.set('f', 'json');

  const { href } = url;
  const data = await requestJson(NWS_MAP_SERVICE, href, ctx, {
    assertAnswered: assertNoErrorBody(href),
    classifyFailure: missingLayerClassifier(href),
  });
  return parsePayload(identifyResponseSchema, data, 'NWS map service response is unusable.', href)
    .results;
}
