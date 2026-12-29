/**
 * @fileoverview River gauges near a point, from the NWS map service, and one gauge in full,
 * from the National Water Prediction Service API ("NWPS"). NWPS allows 10 requests in 5
 * minutes for everyone behind this server's address, so its requests are paced and cached,
 * and a gauge it can't be asked for is answered from the map service.
 * @module services/nwps/nwps-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited,
  requestCancelled,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { BoundedCache, createPacer } from '@cyanheads/mcp-ts-core/utils';
import { type Coordinates, compassBearing, distanceKm } from '@/services/geo.js';
import { getNwsService } from '@/services/nws/nws-service.js';
import { withCallDeadline } from '@/services/upstream/call-deadline.js';
import {
  type FailedResponse,
  parsePayload,
  readBestEffort,
  requestJson,
  type UpstreamApi,
} from '@/services/upstream/json-request.js';
import { isSameForecast } from './forecast-outlook.js';
import { readMapGauges } from './gauge-map.js';
import {
  forecastSeriesSchema,
  gaugeRecordSchema,
  mapForecastSeries,
  mapGaugeRecord,
  mapObservedSeries,
  stageflowSchema,
} from './gauge-record.js';
import { isCurrent } from './reading.js';
import type {
  ForecastSeries,
  GaugeDetail,
  ObservedSeries,
  RiverForecast,
  RiverGauge,
} from './types.js';

const NWPS_URL = 'https://api.water.noaa.gov/nwps/v1';

/** The limit NWPS states in its 429 response, the only place it publishes one. */
const REQUEST_LIMIT = { requests: 10, perMs: 5 * 60_000 };
/** How long a request waits for its turn before the call answers without it. */
const MAX_PACER_WAIT_MS = 5_000;
/** One retry, not the usual two: each costs one of the 10 requests. */
const NWPS_RETRIES = 1;

/** A USGS site number, 8 to 15 digits. */
const USGS_ID = /^\d{8,15}$/;
/** An NWS location ID, always 5 characters, or a USGS site number. */
const GAUGE_ID = /^(?:[A-Z0-9]{5}|\d{8,15})$/;

const GAUGE_TTL_MS = 5 * 60_000;
/**
 * Room for concurrent 30-day `/stageflow` entries within the 5-minute TTL: a 15-minute
 * gauge (~2,868 points) uses ~435 KB and a 6-minute tide gauge (~7,174 points) ~974 KB.
 */
const GAUGE_CACHE_BYTES = 16 * 1024 * 1024;
const ALIAS_CACHE_BYTES = 64 * 1024;

/**
 * The map service measures a circle on the ellipsoid and `distanceKm` on a sphere, up to
 * 0.6% apart. The circle asked for is that much wider, and its gauges are then held to the
 * radius by the distance they are returned with.
 */
const RADIUS_MARGIN = 1.01;

/** A gauge in a search circle. */
export interface NearbyGauge extends RiverGauge {
  /** Compass point from the search point to the gauge. */
  readonly bearing: string;
  /** To 0.1 km. */
  readonly distanceKm: number;
}

export interface GaugeSearch {
  /** Every gauge in the circle, nearest first. */
  readonly gauges: readonly NearbyGauge[];
  /** IANA zone of the search point; undefined when NWS gives none. */
  readonly timeZone: string | undefined;
}

/** Why NWPS could not be read, and for its request limit, when it can be asked again. */
export type NwpsFailure =
  { readonly rateLimited: false } | { readonly rateLimited: true; readonly retryAfterSec: number };

/** What became of a gauge's forecast series. */
export type SeriesRead =
  | {
      readonly status: 'read';
      readonly series: ForecastSeries;
      /** False when the record's highest value is of another issuance of the forecast. */
      readonly matchesRecord: boolean;
    }
  /** NWPS answered that it has none. */
  | { readonly status: 'none' }
  /** The record holds no current forecast, so none was asked for. */
  | { readonly status: 'not_requested' }
  | { readonly status: 'failed'; readonly failure: NwpsFailure };

/** What became of a gauge's observed series from `/stageflow`. */
export type ObservedRead =
  | { readonly status: 'read'; readonly series: ObservedSeries }
  /** Plain `gauge_id` call; `/stageflow` was not requested. */
  | { readonly status: 'not_requested' }
  | { readonly status: 'failed'; readonly failure: NwpsFailure };

export interface GetGaugeOptions {
  /** Also read the gauge's observed history from `/gauges/{id}/stageflow`. */
  readonly includeObserved?: boolean;
}

/** One gauge as NWPS gives it. */
interface NwpsGauge {
  readonly detail: GaugeDetail;
  readonly gauge: RiverGauge;
  readonly observed: ObservedRead;
  readonly series: SeriesRead;
}

export type GaugeLookup = { readonly timeZone: string | undefined } & (
  | ({ readonly source: 'nwps' } & NwpsGauge)
  /** NWPS could not be read, so the gauge has no detail. */
  | { readonly source: 'map'; readonly gauge: RiverGauge; readonly failure: NwpsFailure }
);

const unknownGaugeSchema = z.object({ code: z.literal(5) });

/**
 * A 404 as NWPS words an unknown gauge: `{"code":5,"message":"[ZZZZ9] could not find gauge
 * ID"}`. Any other 404 says the API isn't there, not that the gauge isn't.
 */
function isUnknownGauge({ status, text }: FailedResponse): boolean {
  if (status !== 404) return false;
  try {
    return unknownGaugeSchema.safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

export class NwpsService {
  private readonly pacer = createPacer({
    name: 'nwps',
    limits: [REQUEST_LIMIT],
    cooldown: { baseMs: 60_000, maxMs: REQUEST_LIMIT.perMs },
  });

  private readonly api: UpstreamApi = {
    name: 'NWS river',
    accept: 'application/json',
    pacing: { pacer: this.pacer, maxWaitMs: MAX_PACER_WAIT_MS },
  };

  /**
   * Gauges by canonical ID (or requested ID when non-USGS), the record with its forecast and
   * optional observed series. Other fetched data in this server isn't cached; this is,
   * because repeated or paged questions would otherwise spend the shared 10/5m NWPS quota.
   */
  private readonly gauges = new BoundedCache<NwpsGauge>({
    name: 'nwps-gauges',
    maxBytes: GAUGE_CACHE_BYTES,
    ttlMs: ({ observed, series }) =>
      series.status === 'failed' || observed.status === 'failed' ? 0 : GAUGE_TTL_MS,
  });

  /** USGS site numbers mapped to their canonical 5-character NWS gauge ID. */
  private readonly aliases = new BoundedCache<string>({
    name: 'nwps-gauge-aliases',
    maxBytes: ALIAS_CACHE_BYTES,
    ttlMs: GAUGE_TTL_MS,
  });

  /** Drops the pacer's timer and rejects whatever waits on it. */
  dispose(): void {
    this.pacer.dispose();
  }

  /** Canonical gauge ID if `gaugeId` (e.g. a USGS site number) is currently aliased in cache. */
  canonicalCachedId(gaugeId: string): string | undefined {
    return this.aliases.get(gaugeId.toUpperCase());
  }

  /**
   * Every gauge within `radiusKm` of a point, nearest first, from the map service alone. A
   * gauge the service has no position for can't be placed, so it is not among them.
   */
  async findGauges(point: Coordinates, radiusKm: number, ctx: Context): Promise<GaugeSearch> {
    return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
      const scope = { around: point, radiusKm: radiusKm * RADIUS_MARGIN };
      const [listed, timeZone] = await Promise.all([
        readMapGauges(scope, deadlineCtx),
        getNwsService().readTimeZone(point.latitude, point.longitude, deadlineCtx, callerSignal),
      ]);
      const gauges = listed
        .flatMap((gauge) => {
          if (!gauge.position) return [];
          const exactKm = distanceKm(point, gauge.position);
          return exactKm <= radiusKm ? [{ gauge, exactKm, position: gauge.position }] : [];
        })
        .sort((a, b) => a.exactKm - b.exactKm || (a.gauge.gaugeId < b.gauge.gaugeId ? -1 : 1))
        .map(({ gauge, exactKm, position }) => ({
          ...gauge,
          distanceKm: Math.round(exactKm * 10) / 10,
          bearing: compassBearing(point, position),
        }));
      ctx.log.info('River gauge search completed', { radiusKm, gauges: gauges.length });
      return { gauges, timeZone };
    });
  }

  /**
   * One gauge by its NWS ID or USGS site number, in any case. Answers from the map service,
   * without detail, when NWPS can't be read. Fails with `gauge_not_found` when NWPS has no
   * such gauge, and with NWPS's own failure (`rate_limited` for its request limit) when the
   * map service can't answer for it either.
   */
  async getGauge(gaugeId: string, ctx: Context, options?: GetGaugeOptions): Promise<GaugeLookup> {
    const id = gaugeId.toUpperCase();
    const includeObserved = options?.includeObserved === true;
    // Checked before it goes into a URL and a query, and before it costs a request.
    if (!GAUGE_ID.test(id)) {
      throw notFound(
        'That is not a river gauge ID. An NWS gauge ID has 5 letters and digits (e.g., "MWEC1"), a USGS site number 8 to 15 digits.',
        { reason: 'gauge_not_found' },
      );
    }
    return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
      const lookup = await this.readGauge(id, includeObserved, deadlineCtx, callerSignal).catch(
        (error: unknown) => this.readFromMap(id, error, deadlineCtx),
      );
      const { position } = lookup.gauge;
      const timeZone =
        (lookup.source === 'nwps' ? lookup.detail.timeZone : undefined) ??
        (position
          ? await getNwsService().readTimeZone(
              position.latitude,
              position.longitude,
              deadlineCtx,
              callerSignal,
            )
          : undefined);
      return { ...lookup, timeZone };
    });
  }

  /** The gauge as NWPS gives it, from the cache or one load shared by every waiting caller. */
  private async readGauge(
    id: string,
    includeObserved: boolean,
    ctx: Context,
    callerSignal: AbortSignal,
  ) {
    const key = this.aliases.get(id) ?? id;
    try {
      let loaded = await this.gauges.getOrLoad(
        key,
        (loadSignal) => this.loadGauge(id, includeObserved, { ...ctx, signal: loadSignal }),
        { signal: ctx.signal },
      );
      const canonicalKey = this.aliasGauge(id, key, loaded);
      if (includeObserved && loaded.observed.status === 'not_requested') {
        loaded = await this.upgradeObserved(id, canonicalKey, loaded, ctx, callerSignal);
      }
      if (!includeObserved) {
        // Avoid cloning a large cached observed series on plain gauge_id calls.
        const { detail, gauge, series } = loaded;
        return {
          source: 'nwps' as const,
          ...structuredClone({ detail, gauge, series }),
          observed: { status: 'not_requested' as const },
        };
      }
      // A copy, so no reader can change what the others are given.
      return { source: 'nwps' as const, ...structuredClone(loaded) };
    } catch (error) {
      // `getOrLoad` rejects a caller that leaves, or runs out of time, with the bare reason.
      if (ctx.signal.aborted && !(error instanceof McpError)) {
        throw requestCancelled(
          'NWS river API request cancelled.',
          { url: gaugeUrl(id) },
          { cause: error },
        );
      }
      throw error;
    }
  }

  /**
   * Moves USGS-keyed cache entries under canonical `gauge.gaugeId` and records bidirectional
   * USGS ↔ LID aliases so page-2 cursors and cross-ID lookups hit the same cached entry.
   */
  private aliasGauge(requestedId: string, loadedKey: string, loaded: NwpsGauge): string {
    if (loaded.series.status === 'failed' || loaded.observed.status === 'failed') return loadedKey;
    const canonicalId = loaded.gauge.gaugeId.toUpperCase();
    const isUsgs = USGS_ID.test(requestedId);
    let storeKey = loadedKey;
    if (isUsgs && canonicalId !== requestedId) {
      this.aliases.set(requestedId, canonicalId);
      if (loadedKey !== canonicalId) {
        const existing = this.gauges.get(canonicalId);
        if (
          !existing ||
          (existing.observed.status !== 'read' && loaded.observed.status === 'read')
        ) {
          this.gauges.set(canonicalId, loaded);
        }
        this.gauges.delete(loadedKey);
      }
      storeKey = canonicalId;
    }
    if (isUsgs || requestedId === canonicalId) {
      const usgs = loaded.detail.usgsId?.toUpperCase();
      if (usgs && USGS_ID.test(usgs) && usgs !== canonicalId) {
        this.aliases.set(usgs, canonicalId);
      }
    }
    return storeKey;
  }

  /** Upgrades a cached plain gauge entry with `/stageflow` (1 NWPS request). */
  private async upgradeObserved(
    id: string,
    storeKey: string,
    cached: NwpsGauge,
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<NwpsGauge> {
    const result = await this.loadStageflow(id, cached.gauge, cached.series, ctx, callerSignal);
    const upgraded: NwpsGauge = {
      gauge: result.gauge,
      detail: cached.detail,
      series: result.series,
      observed: result.observed,
    };
    if (upgraded.series.status !== 'failed' && upgraded.observed.status !== 'failed') {
      this.gauges.set(storeKey, upgraded);
    }
    return upgraded;
  }

  /** `ctx.signal` is the load's own: it ends when no caller is left waiting, not with one. */
  private async loadGauge(id: string, includeObserved: boolean, ctx: Context): Promise<NwpsGauge> {
    const url = gaugeUrl(id);
    const { gauge, detail } = mapGaugeRecord(
      parsePayload(
        gaugeRecordSchema,
        await this.request(id, url, ctx),
        'NWS river gauge record is unusable.',
        url,
      ),
    );
    if (includeObserved) {
      const result = await this.loadStageflow(id, gauge, undefined, ctx, ctx.signal);
      return {
        gauge: result.gauge,
        detail,
        series: result.series,
        observed: result.observed,
      };
    }
    // A forecast NWS marks not current, or of a gauge out of service, comes with no points.
    if (!isCurrent(gauge.highestForecast)) {
      return {
        gauge,
        detail,
        series: { status: 'not_requested' },
        observed: { status: 'not_requested' },
      };
    }
    const series = await this.loadSeries(id, gauge.highestForecast, ctx);
    const observed: ObservedRead = { status: 'not_requested' };
    if (series.status !== 'read' || !series.matchesRecord) {
      return { gauge, detail, series, observed };
    }
    // The record doesn't say when its forecast was issued; the series does.
    const { issuedTime } = series.series;
    return {
      gauge: { ...gauge, highestForecast: { ...gauge.highestForecast, issuedTime } },
      detail,
      series,
      observed,
    };
  }

  private async loadStageflow(
    id: string,
    gauge: RiverGauge,
    existingSeries: SeriesRead | undefined,
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<{ gauge: RiverGauge; observed: ObservedRead; series: SeriesRead }> {
    const url = `${gaugeUrl(id)}/stageflow`;
    const read = await readBestEffort(ctx, callerSignal, async (readCtx) =>
      parsePayload(
        stageflowSchema,
        await this.request(id, url, readCtx),
        'NWS river stageflow is unusable.',
        url,
      ),
    );
    const hasCurrentForecast = isCurrent(gauge.highestForecast);
    if (!read.ok) {
      if (read.error.code === JsonRpcErrorCode.NotFound) {
        return {
          gauge,
          observed: { status: 'read', series: mapObservedSeries(undefined) },
          series:
            existingSeries ??
            (hasCurrentForecast ? { status: 'none' } : { status: 'not_requested' }),
        };
      }
      ctx.log.info('River stageflow unavailable', { gaugeId: id, code: read.error.code });
      const failure = this.describeFailure(read.error);
      return {
        gauge,
        observed: { status: 'failed', failure },
        series:
          existingSeries ??
          (hasCurrentForecast ? { status: 'failed', failure } : { status: 'not_requested' }),
      };
    }

    const observed: ObservedRead = {
      status: 'read',
      series: mapObservedSeries(read.value.observed),
    };
    if (!hasCurrentForecast) {
      return { gauge, observed, series: { status: 'not_requested' } };
    }
    const forecast = mapForecastSeries(read.value.forecast);
    if (!forecast) {
      return {
        gauge,
        observed,
        series: existingSeries?.status === 'read' ? existingSeries : { status: 'none' },
      };
    }
    const matchesRecord = isSameForecast(forecast, gauge.highestForecast, Date.now());
    const series: SeriesRead = { status: 'read', series: forecast, matchesRecord };
    return {
      gauge: {
        ...gauge,
        highestForecast: {
          ...gauge.highestForecast,
          issuedTime: matchesRecord ? forecast.issuedTime : null,
        },
      },
      observed,
      series,
    };
  }

  private async loadSeries(id: string, recorded: RiverForecast, ctx: Context): Promise<SeriesRead> {
    const url = `${gaugeUrl(id)}/stageflow/forecast`;
    const read = await readBestEffort(ctx, ctx.signal, async (readCtx) =>
      mapForecastSeries(
        parsePayload(
          forecastSeriesSchema,
          await this.request(id, url, readCtx),
          'NWS river forecast series is unusable.',
          url,
        ),
      ),
    );
    if (read.ok) {
      const series = read.value;
      if (!series) return { status: 'none' };
      return {
        status: 'read',
        series,
        matchesRecord: isSameForecast(series, recorded, Date.now()),
      };
    }
    if (read.error.code === JsonRpcErrorCode.NotFound) return { status: 'none' };
    ctx.log.info('River forecast series unavailable', { gaugeId: id, code: read.error.code });
    return { status: 'failed', failure: this.describeFailure(read.error) };
  }

  private request(id: string, url: string, ctx: Context): Promise<unknown> {
    return requestJson(this.api, url, ctx, {
      retries: NWPS_RETRIES,
      classifyFailure: (failure) => {
        if (isUnknownGauge(failure)) return unknownGauge(id);
        // Left to the status, this would read as a gauge that doesn't exist.
        return failure.status === 404
          ? serviceUnavailable('NWS river API is not answering at its address.', { url })
          : undefined;
      },
    });
  }

  /**
   * The answer to a gauge NWPS could not be read for (`error`): its map service record. An ID
   * that service doesn't hold, a USGS number among them, may still be a gauge, so the
   * failure stays NWPS's own. An unknown gauge and a caller that left pass through.
   */
  private async readFromMap(id: string, error: unknown, ctx: Context) {
    if (
      ctx.signal.aborted ||
      !(error instanceof McpError) ||
      error.data?.reason === 'gauge_not_found'
    ) {
      throw error;
    }
    const failure = this.describeFailure(error);
    ctx.log.info('River gauge read from the map service instead', {
      gaugeId: id,
      code: error.code,
    });
    const [gauge] = await readMapGauges({ where: `gaugelid='${id}'` }, ctx).catch(
      (mapError: unknown) => {
        if (ctx.signal.aborted || !(mapError instanceof McpError)) throw mapError;
        return [];
      },
    );
    if (gauge) return { source: 'map' as const, gauge, failure };
    if (!failure.rateLimited) throw error;
    const { retryAfterSec } = failure;
    throw rateLimited(
      `The NWS river API's limit of 10 requests in 5 minutes is reached, so gauge "${id}" could not be looked up. Retry in ${retryAfterSec} seconds.`,
      { gaugeId: id, reason: 'rate_limited', retryAfter: retryAfterSec },
      { cause: error },
    );
  }

  /** A shed says when a request could start; after a 429 the closed gate does. */
  private describeFailure(error: McpError): NwpsFailure {
    if (error.code !== JsonRpcErrorCode.RateLimited) return { rateLimited: false };
    const waitSec =
      error.data?.reason === 'pacer_shed'
        ? Number(error.data.retryAfter)
        : Math.ceil(this.pacer.cooldown.remainingMs / 1000);
    return { rateLimited: true, retryAfterSec: Math.max(1, waitSec) };
  }
}

const unknownGauge = (id: string) =>
  notFound(`NWS has no river gauge "${id}".`, { gaugeId: id, reason: 'gauge_not_found' });

const gaugeUrl = (id: string) => `${NWPS_URL}/gauges/${id}`;

// ---------------------------------------------------------------------------
// Init/accessor pattern
// ---------------------------------------------------------------------------

let _service: NwpsService | undefined;

export function initNwpsService(): void {
  _service = new NwpsService();
}

export function getNwpsService(): NwpsService {
  if (!_service) throw new Error('NwpsService not initialized: call initNwpsService() in setup()');
  return _service;
}
