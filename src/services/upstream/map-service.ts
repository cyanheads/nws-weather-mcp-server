/**
 * @fileoverview Queries to the keyless NWS map services (ArcGIS REST, on
 * mapservices.weather.noaa.gov): the records of one layer around a point, or matching a
 * condition, parsed through a schema.
 * @module services/upstream/map-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { Coordinates } from '@/services/geo.js';
import { parsePayload, requestJson, type UpstreamApi } from './json-request.js';

const MAP_SERVICE_URL = 'https://mapservices.weather.noaa.gov';
const NWS_MAP_SERVICE: UpstreamApi = { name: 'NWS map service', accept: 'application/json' };

/** Which records of a layer to return. */
export type MapLayerScope =
  /** Those within a geodesic distance of a point; a polygon counts when any part of it is. */
  | { readonly around: Coordinates; readonly radiusKm: number }
  /** Those matching an SQL condition. Build it from checked values only; it is sent as is. */
  | { readonly where: string };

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

const responseSchema = z.object({
  exceededTransferLimit: z.literal(false).optional(),
  features: z.array(z.object({ attributes: z.unknown() })),
});

/**
 * The attributes of a layer's records in `scope`, each parsed through `record`. A response
 * the service cut at its record limit is refused rather than returned short.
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
): Promise<z.infer<R>[]> {
  const url = new URL(`${layer}/query`, MAP_SERVICE_URL);
  if ('where' in scope) {
    url.searchParams.set('where', scope.where);
  } else {
    const { around, radiusKm } = scope;
    url.searchParams.set('geometry', JSON.stringify({ x: around.longitude, y: around.latitude }));
    url.searchParams.set('geometryType', 'esriGeometryPoint');
    url.searchParams.set('inSR', '4326');
    url.searchParams.set('spatialRel', 'esriSpatialRelIntersects');
    url.searchParams.set('distance', String(Math.round(radiusKm * 1000)));
    url.searchParams.set('units', 'esriSRUnit_Meter');
  }
  url.searchParams.set('outFields', outFields.join(','));
  url.searchParams.set('returnGeometry', 'false');
  url.searchParams.set('f', 'json');

  const { href } = url;
  const data = await requestJson(NWS_MAP_SERVICE, href, ctx, {
    assertAnswered: assertNoErrorBody(href),
    // Left to the status, a layer that moved would read as a place with nothing in it.
    classifyFailure: ({ status }) =>
      status === 404
        ? serviceUnavailable('The NWS map service is not answering at its address.', { url: href })
        : undefined,
  });
  const message = 'NWS map service response is unusable.';
  const { features } = parsePayload(responseSchema, data, message, href);
  return parsePayload(
    z.array(record),
    features.map(({ attributes }) => attributes),
    message,
    href,
  );
}
