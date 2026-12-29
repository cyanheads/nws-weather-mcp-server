/**
 * @fileoverview Answers of the two river gauge sources, captured 2026-12-27, behind a fetch
 * fake: the map service's two layers, filtered by the query's circle or gauge ID, and the
 * NWPS record and forecast series of each gauge.
 * @module tests/fixtures/river-upstream
 */

import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

const MAP_HOST = 'mapservices.weather.noaa.gov';
const NWPS_HOST = 'api.water.noaa.gov';

/** When the captures were current. */
export const CAPTURED_AT = '2026-12-27T17:41:00Z';
/** When the full `/stageflow` captures were current. */
export const STAGEFLOW_CAPTURED_AT = '2026-12-29T14:00:00Z';

const readJson = (name: string) =>
  JSON.parse(readFileSync(new URL(`./rivers/${name}.json`, import.meta.url), 'utf8'));

export type MapRow = Record<string, string | number>;
const observedRows: readonly MapRow[] = readJson('map-observed');
const forecastRows: readonly MapRow[] = readJson('map-forecast');

/** A gauge's captured NWPS record, forecast series, or full stageflow, fresh on every call so a test can edit it. */
export const gaugeRecord = (id: string) => readJson(`gauge-${id}`);
export const forecastSeries = (id: string) => readJson(`forecast-${id}`);
export const stageflowCapture = (id: string) => readJson(`stageflow-${id}`);

/** A map service row by gauge ID, as a copy. */
export function mapRow(layer: 'observed' | 'forecast', id: string): MapRow {
  const row = (layer === 'observed' ? observedRows : forecastRows).find((r) => r.gaugelid === id);
  if (!row) throw new Error(`No ${layer} fixture row for ${id}`);
  return { ...row };
}

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export const UNKNOWN_GAUGE = () =>
  json({ code: 5, message: '[ZZZZ9] could not find gauge ID', details: [] }, 404);

export const RATE_LIMITED = () =>
  json(
    {
      error: {
        message: 'Rate limit exceeded. Limit: 10 requests / 5 minutes.',
        status: 429,
        title: 'Too Many Requests',
      },
      message:
        'Rate limit exceeded. Limit: 10 requests / 5 minutes. Please wait before making more requests.',
    },
    429,
  );

type Answer = (signal: AbortSignal) => Response | Promise<Response>;

/**
 * A fetch fake over both sources, `api.weather.gov/points` included. The map rows are the
 * fixtures' unless replaced; NWPS answers only what `nwps` names, by path below `/gauges/`.
 */
export function riverUpstream() {
  const upstream = {
    observed: [...observedRows],
    forecast: [...forecastRows],
    /** Overrides the map service's whole answer. */
    map: undefined as Answer | undefined,
    nwps: {} as Record<string, Answer>,
    /** The zone `/points` gives; undefined for a point it has no grid for. */
    timeZone: 'America/Los_Angeles' as string | undefined,
    fetch: vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(),
    /** Every request so far, by host. */
    urls: (host: 'map' | 'nwps' | 'points') =>
      upstream.fetch.mock.calls
        .map(([input]) => new URL(String(input)))
        .filter((url) =>
          host === 'map'
            ? url.host === MAP_HOST
            : host === 'nwps'
              ? url.host === NWPS_HOST
              : url.host === 'api.weather.gov',
        ),
    /** Serves a gauge's record and, with one captured, its series. */
    serve(id: string, { series = true } = {}) {
      upstream.nwps[id] = () => json(gaugeRecord(id));
      if (series) upstream.nwps[`${id}/stageflow/forecast`] = () => json(forecastSeries(id));
    },
  };

  /** The rows a query asks for: those with its gauge ID, or all, whose distance the service judges. */
  const answerMap = (url: URL) => {
    const rows = url.pathname.includes('/MapServer/0/') ? upstream.observed : upstream.forecast;
    const id = /^gaugelid='(\w+)'$/.exec(url.searchParams.get('where') ?? '')?.[1];
    const features = rows.filter((row) => id === undefined || row.gaugelid === id);
    return json({ features: features.map((attributes) => ({ attributes })) });
  };

  upstream.fetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const signal = init?.signal ?? new AbortController().signal;
    if (url.host === MAP_HOST) return upstream.map ? upstream.map(signal) : answerMap(url);
    if (url.host === NWPS_HOST) {
      const path = url.pathname.replace('/nwps/v1/gauges/', '');
      const answer = upstream.nwps[path];
      if (!answer) throw new Error(`Unexpected NWPS request: ${url.href}`);
      return answer(signal);
    }
    if (upstream.timeZone === undefined) return json({ status: 404 }, 404);
    return json({
      properties: {
        gridId: 'MTR',
        gridX: 1,
        gridY: 1,
        timeZone: upstream.timeZone,
        forecast: 'https://api.weather.gov/gridpoints/MTR/1,1/forecast',
        forecastHourly: 'https://api.weather.gov/gridpoints/MTR/1,1/forecast/hourly',
        observationStations: 'https://api.weather.gov/gridpoints/MTR/1,1/stations',
      },
    });
  });
  return upstream;
}

/** Answers only when its request is aborted, with the abort. */
export const hang: Answer = (signal) =>
  new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
