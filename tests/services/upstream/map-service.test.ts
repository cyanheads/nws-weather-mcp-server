/**
 * @fileoverview Tests for NWS map service queries: the request each scope sends, and the
 * answers that must not read as an empty result.
 * @module tests/services/upstream/map-service
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MapLayerScope, queryMapLayer } from '@/services/upstream/map-service.js';

const LAYER = 'static/rest/services/areas/MapServer/1';
const AROUND: MapLayerScope = {
  around: { latitude: 39.33, longitude: -120.18 },
  radiusKm: 20.0004,
};

const mockFetch = vi.fn<(input: string | URL | Request) => Promise<Response>>();
const answer = (body: unknown) =>
  mockFetch.mockImplementation(async () => new Response(JSON.stringify(body)));

async function query(scope: MapLayerScope): Promise<unknown> {
  const settled = queryMapLayer(
    LAYER,
    scope,
    ['cwa', 'city'],
    z.object({ cwa: z.string() }),
    createMockContext(),
  ).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(30_000);
  return settled;
}

const sentParams = () => {
  const url = new URL(String(mockFetch.mock.calls[0]?.[0]));
  return { path: `${url.origin}${url.pathname}`, params: Object.fromEntries(url.searchParams) };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('queryMapLayer', () => {
  it('asks for the records around a point, distance in whole metres', async () => {
    answer({ features: [{ attributes: { cwa: 'REV' } }, { attributes: { cwa: 'STO' } }] });

    expect(await query(AROUND)).toEqual([{ cwa: 'REV' }, { cwa: 'STO' }]);
    expect(sentParams()).toEqual({
      path: 'https://mapservices.weather.noaa.gov/static/rest/services/areas/MapServer/1/query',
      params: {
        geometry: '{"x":-120.18,"y":39.33}',
        geometryType: 'esriGeometryPoint',
        inSR: '4326',
        spatialRel: 'esriSpatialRelIntersects',
        distance: '20000',
        units: 'esriSRUnit_Meter',
        outFields: 'cwa,city',
        returnGeometry: 'false',
        f: 'json',
      },
    });
  });

  it('asks by condition with no geometry', async () => {
    answer({ features: [] });

    expect(await query({ where: "cwa='REV'" })).toEqual([]);
    expect(sentParams().params).toEqual({
      where: "cwa='REV'",
      outFields: 'cwa,city',
      returnGeometry: 'false',
      f: 'json',
    });
  });

  it.each([
    [
      'a message',
      { code: 400, message: 'Failed to execute query.', details: [] },
      'Failed to execute query.',
    ],
    ['an empty message', { code: 400, message: '', details: [] }, undefined],
  ])(
    'retries an error inside a 200 with %s, then fails as unavailable',
    async (_l, error, said) => {
      answer({ error });

      const failure = (await query(AROUND)) as { data: Record<string, unknown> };
      expect(failure).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { upstreamCode: 400 },
      });
      expect(failure.data.upstreamMessage).toBe(said);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    },
  );

  it.each([
    [
      'cut at the record limit',
      { exceededTransferLimit: true, features: [{ attributes: { cwa: 'REV' } }] },
    ],
    ['without features', {}],
    ['holding a record of another shape', { features: [{ attributes: { cwa: null } }] }],
  ])('refuses a response %s', async (_label, body) => {
    answer(body);

    expect(await query(AROUND)).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      message: 'NWS map service response is unusable.',
    });
  });

  it('reports a layer missing from its address as an outage, never as not found', async () => {
    mockFetch.mockImplementation(async () => new Response('Not Found', { status: 404 }));

    expect(await query(AROUND)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { url: expect.stringContaining(LAYER) },
    });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
