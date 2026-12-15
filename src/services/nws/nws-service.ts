/**
 * @fileoverview NWS API client service. Handles HTTP requests, /points resolution
 * with caching, and retry logic for transient failures.
 * @module services/nws/nws-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  type ErrorFactoryOptions,
  McpError,
  notFound,
  requestCancelled,
  serializationError,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import {
  defaultIsTransient,
  httpErrorFromResponse,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { withCallDeadline } from './call-deadline.js';
import { interiorPoint, parseAlertGeometry } from './interior-point.js';
import { latestUgcExpiry, partitionProduct, partMatches } from './product-sections.js';
import type {
  AffectedZone,
  Alert,
  AlertCounts,
  AlertHazard,
  AlertReference,
  ForecastPeriod,
  ForecastResponse,
  NwsValue,
  Observation,
  PointsMetadata,
  PrecipitationAmount,
  Station,
  ZoneForecastPeriod,
} from './types.js';
import { ALERT_HAZARD_KEYS } from './types.js';
import {
  meanSkyCoverPct,
  peakWindGustKmh,
  readSkyCoverLayer,
  readWindGustLayer,
} from './wind-gust.js';
import {
  isMarineProductType,
  landForecastHint,
  MARINE_FILING_LOCATIONS,
  type MarineProductType,
  type MarineZone,
  marineForecastHint,
  marineProductRoutes,
  sectionsArgument,
} from './zone-products.js';

const BASE_URL = 'https://api.weather.gov';
const POINTS_CACHE_TTL_MS = 3_600_000; // 1 hour — grid cells and zone records rarely change
const CACHE_MAX_ENTRIES = 1_000;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 2000;
const REQUEST_TIMEOUT_MS = 10_000;
/**
 * The deadline of an optional side read (the forecast grid, the zone source check),
 * shared across every request, attempt, body read, and backoff inside it.
 */
const BEST_EFFORT_TIMEOUT_MS = 8_000;

/**
 * Anchorage's forecast grids, which `/points` names as the office there. Anchorage files
 * its ZFP under these codes, but its AFD and its office record are under `AFC`.
 */
const ANCHORAGE_GRIDS: ReadonlySet<string> = new Set(['AER', 'ALU']);

const AMOUNT_LAYERS = ['quantitativePrecipitation', 'snowfallAmount', 'iceAccumulation'] as const;
const amountLayerSchema = z.object({
  uom: z.string().nullish(),
  values: z.array(z.object({ validTime: z.string(), value: z.number().nullable() })),
});
const gridAmountsSchema = z.object({
  properties: z.object({
    updateTime: z.string().nullish(),
    quantitativePrecipitation: amountLayerSchema.optional(),
    snowfallAmount: amountLayerSchema.optional(),
    iceAccumulation: amountLayerSchema.optional(),
  }),
});

/** Shared NWS quantitative-value shape (`{ unitCode, value }`). */
const nwsValueSchema = z.object({
  unitCode: z.string(),
  value: z.number().nullable(),
});

const NULL_VALUE: NwsValue = { value: null, unitCode: '' };

/** Verify that `value` is an IANA time zone accepted by `Intl.DateTimeFormat`. */
function isValidTimeZone(value: string): boolean {
  if (value.length === 0) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const ianaTimeZoneSchema = z.string().refine(isValidTimeZone, 'Invalid IANA time zone');

/** Parse an upstream NWS payload once at the service boundary; malformed data fails as SerializationError. */
function parseNwsPayload<S extends z.ZodType>(
  schema: S,
  data: unknown,
  message: string,
  url: string,
): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw serializationError(message, { url });
  }
  return parsed.data;
}

/** `/alerts/types`: the exact event names `/alerts` matches `event` against. */
const alertTypesSchema = z.object({ eventTypes: z.array(z.string()).min(1) });

/**
 * Bounded in-process TTL cache. Entries share one TTL, so deleting before re-inserting
 * keeps `Map` insertion order monotonic in expiry: expired entries always sit at the
 * head, and capacity eviction always drops the oldest entry first.
 */
export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; expires: number }>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs: number, maxEntries: number) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: V): void {
    const now = Date.now();
    for (const [k, entry] of this.entries) {
      if (entry.expires > now) break;
      this.entries.delete(k);
    }
    // Delete first so a refresh moves to the tail and keeps expiry order monotonic.
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    if (this.maxEntries > 0) {
      this.entries.set(key, { value, expires: now + this.ttlMs });
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Extract the last path segment from an NWS API URL (e.g., zone code from zone URL). */
function extractZoneCode(url: string): string {
  const lastSlash = url.lastIndexOf('/');
  return lastSlash >= 0 ? url.slice(lastSlash + 1) : url;
}

/**
 * NWS zone URL shape: `.../zones/{type}/{code}`. Callers of single-zone fields
 * (`forecastZone`, `county`) already know the type from the field name, but an
 * alert's `affectedZones` mixes forecast, county, and fire zones in one array,
 * so the type segment has to survive extraction there.
 */
const ZONE_URL_PATTERN = /\/zones\/([^/]+)\/([^/]+)\/?$/;

/** Split a zone URL into its code and NWS zone type. */
function parseZoneUrl(url: string): AffectedZone {
  const [, type, code] = ZONE_URL_PATTERN.exec(url) ?? [];
  // Not a zone URL — keep the value as the code and report the type as unknown
  // rather than guessing one the caller might act on.
  if (!type || !code) return { code: extractZoneCode(url), type: 'unknown' };
  return { code, type };
}

/**
 * Truncate a coordinate to the 4 decimal places NWS serves `/points` at, by cutting
 * its decimal digits. `Math.trunc(n * 10000)` would cut one place low wherever the
 * product lands just under an integer (39.7392 * 10000 is 397391.99999999994), and
 * send the point to a neighboring grid cell.
 */
function truncateCoord(n: number): number {
  const [whole, fraction = ''] = n.toFixed(10).split('.');
  return Number(`${whole}.${fraction.slice(0, 4)}`);
}

/** Build cache key for /points resolution. */
function pointsCacheKey(lat: number, lon: number): string {
  return `nws/points/${truncateCoord(lat)}_${truncateCoord(lon)}`;
}

const DEFAULT_NOT_FOUND = 'Requested NWS resource not found.';
const POINTS_NOT_FOUND =
  'NWS only covers the US. Provide coordinates within US states or territories.';
const CANCELLED_MESSAGE = 'NWS API request cancelled — the caller disconnected.';

/**
 * Problem type NWS returns (HTTP 404) for a marine gridpoint forecast and for an
 * offshore marine zone's zone forecast. A coastal marine zone without a zone forecast
 * (Great Lakes, most Alaska, Guam, American Samoa) answers a generic `NotFound`
 * instead; coastal zones starting AMZ, ANZ, GMZ, PHZ, or PZZ usually serve one. Both
 * kinds usually have their text forecast in a marine product (`zone-products.ts`).
 */
const MARINE_FORECAST_NOT_SUPPORTED = 'MarineForecastNotSupported';

/** Zone record `properties.type` values that mark a marine forecast zone; land zones are `public`. */
const MARINE_ZONE_TYPES: ReadonlySet<unknown> = new Set(['coastal', 'offshore']);

/** The zone record (`/zones/forecast/{id}`) fields the zone tools branch on. */
interface ZoneRecordFields {
  /**
   * The location code the zone's office files its products under (`STO`; `ALU` for
   * an Anchorage West zone). NWS's zone schema deprecates `cwa` and `forecastOffices`.
   */
  readonly gridIdentifier: string | undefined;
  /** `public` for a land zone; `coastal` or `offshore` for a marine one. */
  readonly type: string | undefined;
}

const zoneRecordSchema = z.object({
  properties: z.object({
    type: z.string().optional().catch(undefined),
    gridIdentifier: z.string().min(1).optional().catch(undefined),
  }),
});

/** Read a zone record body's branch fields; a missing or unreadable field is undefined. */
function readZoneRecordFields(record: unknown): ZoneRecordFields {
  const parsed = zoneRecordSchema.safeParse(record);
  if (!parsed.success) return { type: undefined, gridIdentifier: undefined };
  return {
    type: parsed.data.properties.type,
    gridIdentifier: parsed.data.properties.gridIdentifier,
  };
}

/** A record's `gridIdentifier` when it is a location token; a product call takes nothing else. */
function locationToken({ gridIdentifier }: ZoneRecordFields): string | undefined {
  return gridIdentifier !== undefined && PATH_ID_PATTERN.test(gridIdentifier)
    ? gridIdentifier
    : undefined;
}

/**
 * A probed marine record as the marine product route reads it: an offshore record by
 * its zone prefix, a coastal one by its `gridIdentifier`. Undefined for a record whose
 * `gridIdentifier` is missing or not a location token, which routes nowhere.
 */
function probedMarineZone(zoneId: string, record: ZoneRecordFields): MarineZone | undefined {
  const gridIdentifier = locationToken(record);
  if (gridIdentifier === undefined) return;
  return record.type === 'offshore'
    ? { kind: 'offshore', zoneId }
    : { kind: 'coastal', zoneId, gridIdentifier };
}

/**
 * Every NWS zone, station, and office ID is a plain alphanumeric token. A caller ID
 * that is not one fails as the tool's not-found reason without a request: a "/" or
 * "%" would reach another endpoint or be refused by the upstream edge, and a "." or
 * ".." segment resolves onto the parent path even when percent-encoded.
 */
const PATH_ID_PATTERN = /^[A-Za-z0-9]+$/;
const THREE_LETTER_STATION_PATTERN = /^[A-Z]{3}$/;

/**
 * The two alert-ID shapes NWS emits: a CAP message identifier (a 40-hex message
 * hash, a 3-digit segment, and a version) and the `-KEEPALIVE-` heartbeat it lists
 * among active alerts with status Test. Case-sensitive, as NWS is — it answers an
 * uppercased ID with 404. Anything else is rejected before a URL is built, which
 * also keeps "/", "%", and ".." segments off the request path.
 */
export const ALERT_ID_PATTERN =
  /^urn:oid:2\.49\.0\.1\.840\.0(?:\.[0-9a-f]{40}\.[0-9]{3}\.[0-9]+|-KEEPALIVE-[0-9]+)$/;

/**
 * Builds the error for a 404. `problemType` is the last segment of the NWS
 * problem document's `type` URI (e.g. `InvalidZone`), or undefined when the body
 * carries none — the call site decides which types it can tell apart.
 */
type NotFoundFactory = (message: string, problemType: string | undefined) => Error;

/**
 * The `marine_forecast_unsupported` failure `nws_get_forecast` and
 * `nws_get_zone_forecast` both declare: NWS serves no point forecast for marine
 * areas, and no zone forecast for some marine zones. Without a `recovery` in `data`,
 * the framework fills the hint from the calling tool's contract entry for this reason.
 */
function marineForecastUnsupported(
  message: string,
  data: Record<string, unknown>,
  options?: ErrorFactoryOptions,
): McpError {
  return notFound(message, { ...data, reason: 'marine_forecast_unsupported' }, options);
}

/** The fields of an NWS RFC 7807 problem document a call site can key on. */
interface NwsProblem {
  /** Raw `detail` string, when the body has one. */
  readonly detail: string | undefined;
  /** Last path segment of the `type` URI (e.g. `InvalidParameter`), when the body has one. */
  readonly type: string | undefined;
}

/**
 * Builds the error for a 400 from the `ValidationError` `nwsFetch` raises by
 * default and the problem document it came from. The call site decides which
 * problems it can name a reason for and returns `error` for the rest.
 */
type BadRequestFactory = (error: McpError, problem: NwsProblem) => Error;

const problemBodySchema = z.object({
  type: z.string().optional().catch(undefined),
  detail: z.string().optional().catch(undefined),
});

const nwsErrorDetailSchema = z.object({
  parameterErrors: z.array(z.unknown()).optional().catch(undefined),
  detail: z.unknown().optional(),
  title: z.unknown().optional(),
});

const parameterErrorItemSchema = z.object({
  message: z.unknown().optional(),
});

/** Read the `type` segment and `detail` of an NWS problem document; both undefined when absent. */
function parseProblem(text: string): NwsProblem {
  try {
    const parsed = problemBodySchema.safeParse(JSON.parse(text));
    if (!parsed.success) return { type: undefined, detail: undefined };
    const type = parsed.data.type ?? '';
    return {
      type: type.slice(type.lastIndexOf('/') + 1) || undefined,
      detail: parsed.data.detail,
    };
  } catch {
    return { type: undefined, detail: undefined };
  }
}

/** Return a cleaned message when an NWS field contains useful text. */
function normalizeNwsMessage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

/** Try to extract a detail message from an NWS error response body. */
function parseNwsErrorDetail(text: string): string | null {
  try {
    const parsed = nwsErrorDetailSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    const body = parsed.data;
    const parameterErrors = body.parameterErrors
      ? [
          ...new Set(
            body.parameterErrors
              .map((error) => {
                const item = parameterErrorItemSchema.safeParse(error);
                return item.success ? normalizeNwsMessage(item.data.message) : null;
              })
              .filter((message): message is string => message != null),
          ),
        ]
      : [];
    if (parameterErrors.length > 0) return parameterErrors.join('; ');

    const detail = normalizeNwsMessage(body.detail);
    if (detail && detail !== 'Bad Request') return detail;

    const title = normalizeNwsMessage(body.title);
    if (title) return title;

    if (detail) return detail;
  } catch {
    /* not JSON — ignore */
  }
  return null;
}

/**
 * Narrows the framework's default retry predicate by one case, and defers to it
 * for everything else.
 *
 * `defaultIsTransient` treats any non-`McpError` throw as transient. Every NWS
 * failure path in this module raises an `McpError`, so a throw that is not one
 * is a programmer error here and fails fast rather than burning the retry
 * budget. `TypeError` is the exception: `fetch` raises it for a network-level
 * failure, which is exactly what a retry is for.
 *
 * Composing rather than re-implementing keeps the transient code set and the
 * `data.retryable: false` opt-out (how a 501 arrives) on the framework's side,
 * where they cannot drift out of step with it.
 */
function isRetryableNwsError(error: unknown): boolean {
  if (!(error instanceof McpError)) return error instanceof TypeError;
  return defaultIsTransient(error);
}

/** One NWS request attempt: the response and its whole body, both read under the attempt's timeout. */
async function fetchNwsResponse(
  url: string,
  ctx: Context,
): Promise<{ response: Response; text: string }> {
  const { userAgent } = getServerConfig();
  const signal = AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ctx.signal]);

  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': userAgent,
        Accept: 'application/geo+json',
      },
      signal,
    });
    // The attempt's signal also governs the body stream, so a body that stalls past
    // the timeout or outlives the caller fails here and is classified as below.
    return { response, text: await response.text() };
  } catch (error) {
    /**
     * This path does not go through `fetchWithTimeout`, so the framework's own
     * abort classification never runs. A caller that went away is neither a
     * server failure nor a timeout: raising it as `RequestCancelled` keeps it
     * out of `withRetry` and answers the HTTP transport with 499.
     */
    if (ctx.signal.aborted) {
      throw requestCancelled(CANCELLED_MESSAGE, { url }, { cause: error });
    }

    const name = error instanceof Error ? error.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw timeout(
        `NWS API request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Retry in a few seconds.`,
        { url, timeoutMs: REQUEST_TIMEOUT_MS },
        { cause: error },
      );
    }

    throw error;
  }
}

function parseNwsJson(text: string, url: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    // HTML body usually signals a transient CDN/edge intercept — keep retryable
    // (ServiceUnavailable). Anything else is a real serialization failure.
    const isHtml = /^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text);
    if (isHtml) {
      throw serviceUnavailable(
        'NWS API returned HTML instead of JSON. Retry in a few seconds.',
        { url },
        { cause: error },
      );
    }
    throw serializationError('NWS API returned invalid JSON.', { url }, { cause: error });
  }
}

function createRetryContext(ctx: Context) {
  return requestContextService.createRequestContext({
    operation: 'nwsFetch',
    parentContext: {
      requestId: ctx.requestId,
      tenantId: ctx.tenantId,
      ...(ctx.auth ? { auth: ctx.auth } : {}),
    },
  });
}

/** Fetch JSON from the NWS API with User-Agent, timeout, and retries around the full pipeline. */
function nwsFetch(
  url: string,
  ctx: Context,
  retries = MAX_RETRIES,
  notFoundMessage = DEFAULT_NOT_FOUND,
  notFoundFactory: NotFoundFactory = (message) => notFound(message),
  badRequestFactory: BadRequestFactory = (error) => error,
): Promise<unknown> {
  let attempts = 0;
  const retryContext = createRetryContext(ctx);

  return withRetry(
    async () => {
      attempts += 1;
      if (attempts > 1) {
        ctx.log.info('Retrying NWS request', { url, attempt: attempts - 1 });
      }

      const { response, text } = await fetchNwsResponse(url, ctx);

      if (response.ok) {
        return parseNwsJson(text, url);
      }

      if (response.status === 404) {
        throw notFoundFactory(notFoundMessage, parseProblem(text).type);
      }

      // 400 carries an upstream parameter-validation message we want to surface
      // verbatim — our params were valid JSON-RPC, NWS rejected the semantics.
      if (response.status === 400) {
        const detail = parseNwsErrorDetail(text);
        throw badRequestFactory(
          validationError(detail ?? `NWS API returned 400: Bad Request for ${url}`, {
            url,
            status: response.status,
          }),
          parseProblem(text),
        );
      }

      // Body already consumed by `fetchNwsResponse` — captureBody: false
      // avoids the helper trying to read it again. The helper maps 504 to
      // Timeout and every other 5xx to ServiceUnavailable, both transient, which
      // keeps NWS's well-known 500s (especially grid forecast endpoints) retryable.
      throw await httpErrorFromResponse(response, {
        service: 'NWS',
        data: { url },
        captureBody: false,
      });
    },
    {
      maxRetries: retries,
      baseDelayMs: RETRY_DELAY_MS,
      maxDelayMs: RETRY_DELAY_MS * Math.max(retries, 1),
      jitter: 0,
      operation: 'nwsFetch',
      context: retryContext,
      signal: ctx.signal,
      isTransient: isRetryableNwsError,
    },
  ).catch((error) => {
    /**
     * `withRetry` rejects with the raw abort reason when the caller disconnects
     * during a backoff sleep, so the classification above is bypassed. Without
     * this the DOMException named `AbortError` reads as a `Timeout` downstream.
     */
    if (ctx.signal.aborted && !(error instanceof McpError)) {
      throw requestCancelled(CANCELLED_MESSAGE, { url }, { cause: error });
    }

    /**
     * Once retries are spent, `withRetry` re-wraps a non-`McpError` in a plain
     * `Error` that keeps the original as `cause`, so a network `TypeError` is
     * read from there; without it the failure reaches the caller as InternalError.
     */
    const failure =
      error instanceof Error && error.cause instanceof TypeError ? error.cause : error;
    if (error instanceof McpError || !isRetryableNwsError(failure)) {
      throw error;
    }

    throw serviceUnavailable(
      `NWS API unavailable after ${attempts} attempt${attempts === 1 ? '' : 's'}.`,
      { url, retryAttempts: attempts },
      { cause: error },
    );
  });
}

/** A best-effort side read's outcome: its value, or the failure it was dropped for. */
type BestEffortRead<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: McpError };

/**
 * Run an optional upstream read beside a call's main answer, under one deadline
 * shared by every request, attempt, body read, and backoff inside `read`.
 * Every upstream failure (unreachable, throttled, refused, timed out, missing,
 * unusable) and the deadline itself resolve `{ ok: false }`, so the call still
 * answers and discloses the gap. A side read's URL comes from upstream data, or the
 * read runs only after the main read answered the same input, so a refusal (a 400
 * or 403) is an upstream fault there, never the caller's. The caller's cancellation
 * and programmer errors propagate.
 *
 * @param ctx - The call's context; its signal may also carry an outer deadline, which
 *   cuts the read like its own.
 * @param callerSignal - The tool call's own signal. Its abort is never absorbed as a
 *   degraded read.
 */
async function readBestEffort<T>(
  ctx: Context,
  callerSignal: AbortSignal,
  read: (readCtx: Context) => Promise<T>,
): Promise<BestEffortRead<T>> {
  const deadline = AbortSignal.timeout(BEST_EFFORT_TIMEOUT_MS);
  try {
    const value = await read({ ...ctx, signal: AbortSignal.any([ctx.signal, deadline]) });
    return { ok: true, value };
  } catch (error) {
    if (callerSignal.aborted || !(error instanceof McpError)) throw error;
    return { ok: false, error };
  }
}

/**
 * Sharpens a point-keyed request's exhausted 500. NWS answers some open-ocean points
 * outside its marine zones with a 500 on every request, in the same generic problem
 * document as any unexpected failure, so one response cannot tell that apart from an
 * outage: the message names the point and `data.recovery.hint` gives both readings.
 * The baseline ServiceUnavailable and its `data` (status, url, retryAttempts) stay;
 * every other failure passes through.
 */
function explainPointServerError(error: unknown, request: string, seaAdvice: string): unknown {
  if (!(error instanceof McpError) || error.data?.status !== 500) return error;
  const attempts = error.data.retryAttempts;
  const tail = typeof attempts === 'number' ? ` (failed after ${attempts} attempts)` : '';
  return serviceUnavailable(
    `NWS returned HTTP 500 for ${request}${tail}.`,
    {
      ...error.data,
      recovery: {
        hint: `NWS answers some open-ocean points outside its marine zones with HTTP 500 on every request. ${seaAdvice} For a point on land, NWS is failing and a later retry may succeed.`,
      },
    },
    { cause: error },
  );
}

/**
 * NWS rejects a well-formed alert-search `point` outside its coverage with a 400
 * `InvalidParameter` problem whose detail names the parameter ("Parameter \"point\"
 * is invalid: out of bounds"). That one fails as `nws_search_alerts`' declared
 * `invalid_point` reason, whose recovery the framework fills; a 400 naming any
 * other parameter, or of another problem type, passes through unchanged.
 */
function pointOutsideCoverage(point: string): BadRequestFactory {
  return (error, problem) => {
    const namesPoint =
      problem.type === 'InvalidParameter' && problem.detail?.startsWith('Parameter "point" ');
    if (!namesPoint) return error;
    return validationError(
      `Point "${point}" is outside NWS coverage (NWS: ${error.message}).`,
      { ...error.data, reason: 'invalid_point' },
      { cause: error },
    );
  };
}

/** A quantity in the one unit NWS reports it in; another unit, or no value, reads as unknown. */
const quantityIn = (unitCode: string) =>
  z
    .object({ unitCode: z.literal(unitCode), value: z.number() })
    .optional()
    .catch(undefined);

/**
 * `/points` `relativeLocation`: the place NWS names for the point, the distance (m) from
 * the place's boundary to the point, and the bearing (degrees) from the place to the
 * point — distance and bearing both 0 for a point inside the place. A missing or
 * unreadable field reads as unknown without discarding the others.
 */
const relativeLocationSchema = z.object({
  properties: z.object({
    city: z.string().optional().catch(undefined),
    state: z.string().optional().catch(undefined),
    distance: quantityIn('wmoUnit:m'),
    bearing: quantityIn('wmoUnit:degree_(angle)'),
  }),
});

/** A record's `elevation` in meters: a forecast's grid cell, or an observation's station. */
const elevationSchema = z.object({ elevation: quantityIn('wmoUnit:m') });

/** A record's `elevation`; undefined when NWS sends none, or none that is a number in meters. */
function readElevation(properties: unknown) {
  const parsed = elevationSchema.safeParse(properties);
  return parsed.success ? parsed.data.elevation : undefined;
}

const pointsEnvelopeSchema = z.object({
  properties: z.object({
    type: z.string().nullish(),
    forecast: z.string().nullish(),
    forecastHourly: z.string().nullish(),
    forecastGridData: z.string().nullish(),
    observationStations: z.string().nullish(),
    forecastZone: z.string().nullish(),
    county: z.string().nullish(),
    // Unreadable reads as missing: it names one optional field, and the forecast stands without it.
    fireWeatherZone: z.string().optional().catch(undefined),
    gridId: z.unknown().optional(),
    gridX: z.unknown().optional(),
    gridY: z.unknown().optional(),
    timeZone: z.unknown().optional(),
    relativeLocation: z.unknown().optional(),
  }),
});

const griddedPointsFieldsSchema = z.object({
  gridId: z.string().min(1),
  gridX: z.number(),
  gridY: z.number(),
  timeZone: ianaTimeZoneSchema,
});

/** Resolve coordinates to NWS grid metadata, cached in-process on the service instance. */
async function resolvePoints(
  lat: number,
  lon: number,
  ctx: Context,
  cache: TtlCache<PointsMetadata>,
): Promise<PointsMetadata> {
  const key = pointsCacheKey(lat, lon);
  const cached = cache.get(key);
  if (cached !== undefined) {
    ctx.log.debug('Points cache hit', { lat, lon });
    return cached;
  }

  const tLat = truncateCoord(lat);
  const tLon = truncateCoord(lon);
  ctx.log.info('Resolving /points', { lat: tLat, lon: tLon });

  const pointsUrl = `${BASE_URL}/points/${tLat},${tLon}`;
  const data = await nwsFetch(pointsUrl, ctx, MAX_RETRIES, POINTS_NOT_FOUND, (message) =>
    validationError(message, { lat: tLat, lon: tLon, reason: 'out_of_scope' }),
  ).catch((error: unknown) => {
    throw explainPointServerError(
      error,
      `point (${tLat}, ${tLon})`,
      'For a point at sea, move it toward the US coast.',
    );
  });

  const { properties: props } = parseNwsPayload(
    pointsEnvelopeSchema,
    data,
    'NWS /points response is unusable.',
    pointsUrl,
  );

  const forecastUrl = props.forecast || undefined;
  const forecastHourlyUrl = props.forecastHourly || undefined;
  const observationStationsUrl = props.observationStations || undefined;
  const forecastZone = extractZoneCode(props.forecastZone ?? '');

  /**
   * Beyond the forecast grid — offshore waters, and some remote land such as the
   * interior of the Northern Mariana Islands: a real answer, not a malformed response.
   */
  const gridless = !forecastUrl && !forecastHourlyUrl && !observationStationsUrl;
  if (gridless && (props.type === 'marine' || props.type === 'land')) {
    const metadata: PointsMetadata = {
      kind: props.type === 'marine' ? 'gridless_marine' : 'gridless_land',
      forecastZone,
    };
    cache.set(key, metadata);
    return metadata;
  }

  if (!forecastUrl || !forecastHourlyUrl || !observationStationsUrl) {
    throw serviceUnavailable('NWS /points response missing required URLs', {
      lat: tLat,
      lon: tLon,
      forecastUrl: !!forecastUrl,
      forecastHourlyUrl: !!forecastHourlyUrl,
      observationStationsUrl: !!observationStationsUrl,
    });
  }

  const gridded = parseNwsPayload(
    griddedPointsFieldsSchema,
    props,
    'NWS /points response has invalid grid metadata or timeZone.',
    pointsUrl,
  );

  const relativeLocation = relativeLocationSchema.safeParse(props.relativeLocation);
  const place = relativeLocation.success ? relativeLocation.data.properties : undefined;
  const distanceFromCityKm =
    place?.distance === undefined ? null : Math.round(place.distance.value / 100) / 10;
  const fireZone = parseZoneUrl(props.fireWeatherZone ?? '');

  const metadata: PointsMetadata = {
    kind: 'gridded',
    office: gridded.gridId,
    gridX: gridded.gridX,
    gridY: gridded.gridY,
    forecastUrl,
    forecastHourlyUrl,
    forecastGridDataUrl: props.forecastGridData || undefined,
    observationStationsUrl,
    city: place?.city ?? '',
    state: place?.state ?? '',
    distanceFromCityKm,
    // A point inside the place (distance 0) has no direction from it.
    bearingFromCity:
      distanceFromCityKm !== null && distanceFromCityKm > 0 && place?.bearing !== undefined
        ? bearingToCompass(place.bearing.value)
        : null,
    timeZone: gridded.timeZone,
    forecastZone,
    county: extractZoneCode(props.county ?? ''),
    // Only a fire zone URL names one; the public zone, whose code can differ, never stands in.
    fireWeatherZone: fireZone.type === 'fire' ? fireZone.code : null,
  };

  cache.set(key, metadata);
  return metadata;
}

const forecastPeriodSchema = z.object({
  number: z.number(),
  name: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  isDaytime: z.boolean(),
  temperature: z.number(),
  temperatureUnit: z.string(),
  windSpeed: z.string(),
  windDirection: z.string(),
  shortForecast: z.string(),
  detailedForecast: z.string(),
  probabilityOfPrecipitation: nwsValueSchema.nullish(),
  dewpoint: nwsValueSchema.nullish(),
  relativeHumidity: nwsValueSchema.nullish(),
});

const forecastResponseSchema = z.object({
  properties: z.object({
    generatedAt: z.string(),
    updateTime: z.string().nullish(),
    elevation: z.unknown().optional(),
    periods: z.array(forecastPeriodSchema),
  }),
});

/** Parse forecast periods and grid-cell elevation from a forecast GeoJSON response. */
function parseForecastResponse(
  data: unknown,
  url: string,
): { readonly forecast: ForecastResponse; readonly gridElevationM: number | null } {
  const { properties: props } = parseNwsPayload(
    forecastResponseSchema,
    data,
    'NWS forecast response is unusable.',
    url,
  );

  const periods: ForecastPeriod[] = props.periods.map((p) => ({
    number: p.number,
    name: p.name,
    startTime: p.startTime,
    endTime: p.endTime,
    isDaytime: p.isDaytime,
    temperature: p.temperature,
    temperatureUnit: p.temperatureUnit,
    windSpeed: p.windSpeed,
    windDirection: p.windDirection,
    shortForecast: p.shortForecast,
    detailedForecast: p.detailedForecast,
    probabilityOfPrecipitation: p.probabilityOfPrecipitation ?? {
      value: null,
      unitCode: 'wmoUnit:percent',
    },
    dewpoint: p.dewpoint ?? { value: null, unitCode: 'wmoUnit:degC' },
    relativeHumidity: p.relativeHumidity ?? {
      value: null,
      unitCode: 'wmoUnit:percent',
    },
  }));

  return {
    forecast: {
      generatedAt: props.generatedAt,
      updateTime: props.updateTime ?? null,
      periods,
    },
    gridElevationM: parseGridElevationM(props),
  };
}

/** A forecast's grid-cell elevation in whole meters, or null when NWS sends none in meters. */
function parseGridElevationM(properties: unknown): number | null {
  const elevation = readElevation(properties);
  return elevation === undefined ? null : Math.round(elevation.value);
}

/** The forecast grid as a call that opted into grid layers read it. */
type ForecastGrid =
  | { readonly kind: 'read'; readonly body: unknown }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'no_url' };

/** Read the forecast grid once for every layer a call opted into, within its own budget. */
async function readForecastGrid(
  gridUrl: string | undefined,
  ctx: Context,
  callerSignal: AbortSignal,
): Promise<ForecastGrid> {
  if (!gridUrl) return { kind: 'no_url' };
  const read = await readBestEffort(ctx, callerSignal, (readCtx) => nwsFetch(gridUrl, readCtx));
  return read.ok ? { kind: 'read', body: read.value } : { kind: 'unavailable' };
}

/** Notice when a requested grid layer cannot be served because the grid URL or response is unavailable. */
function gridLayerUnavailableNotice(
  kind: 'no_url' | 'unavailable',
  label: string,
  flag: string,
): string {
  return kind === 'no_url'
    ? `${label} unavailable: NWS supplied no forecastGridData URL.`
    : `${label} unavailable from NWS; the main forecast is still available. Retry ${flag} on a later call.`;
}

/** The amount fields of a call that asked for amounts, from the grid it read. */
function forecastAmounts(
  grid: ForecastGrid,
): Pick<ForecastResult, 'precipitationAmounts' | 'amountsUpdateTime' | 'amountsNotice'> {
  if (grid.kind === 'no_url') {
    return {
      amountsNotice: gridLayerUnavailableNotice(
        'no_url',
        'Precipitation amounts',
        'include_amounts',
      ),
    };
  }
  const parsed = grid.kind === 'read' ? gridAmountsSchema.safeParse(grid.body) : undefined;
  if (!parsed?.success) {
    return {
      amountsNotice: gridLayerUnavailableNotice(
        'unavailable',
        'Precipitation amounts',
        'include_amounts',
      ),
    };
  }
  const props = parsed.data.properties;
  const missing = AMOUNT_LAYERS.filter((layer) => props[layer] === undefined);
  return {
    precipitationAmounts: AMOUNT_LAYERS.flatMap((layer) => {
      const value = props[layer];
      return value === undefined ? [] : [{ layer, uom: value.uom ?? null, values: value.values }];
    }),
    amountsUpdateTime: props.updateTime ?? null,
    ...(missing.length
      ? { amountsNotice: `NWS grid amounts omit these layers: ${missing.join(', ')}.` }
      : {}),
  };
}

/** Resolve one per-period grid layer from the fetched grid, or the notice naming why it is unavailable. */
function resolvePeriodGridLayer<I>(
  grid: ForecastGrid,
  label: string,
  flag: string,
  readLayer: (
    body: unknown,
  ) =>
    | { readonly ok: true; readonly intervals: readonly I[] }
    | { readonly ok: false; readonly notice: string },
):
  | { readonly ok: true; readonly intervals: readonly I[] }
  | { readonly ok: false; readonly notice: string } {
  if (grid.kind !== 'read') {
    return { ok: false, notice: gridLayerUnavailableNotice(grid.kind, label, flag) };
  }
  return readLayer(grid.body);
}

/**
 * NWS lists an update's references in no fixed order. Sort them newest first by
 * the parsed `sent` instant — offsets differ across a DST change, so the strings
 * do not compare. References sent at the same instant keep upstream order (the
 * sort is stable), and one whose `sent` does not parse sorts after every
 * parseable one, kept verbatim.
 */
function newestReferencesFirst(references: AlertReference[]): AlertReference[] {
  return references
    .map((reference) => ({ reference, instant: Date.parse(reference.sent) }))
    .sort((a, b) => {
      if (Number.isNaN(a.instant)) return Number.isNaN(b.instant) ? 0 : 1;
      if (Number.isNaN(b.instant)) return -1;
      return b.instant - a.instant;
    })
    .map(({ reference }) => reference);
}

/**
 * A WMO abbreviated heading — `TTAAii CCCC YYGGgg`, then an optional `BBB`
 * amendment group (`WWUS85 KRIW 230445`, `WGUS75 KTWC 230254 RRA`) — capturing the
 * issuing centre. Anchored, fixed-width groups over a one-line field.
 */
const WMO_HEADING_PATTERN = /^[A-Z]{4}\d{2} ([A-Z]{4}) \d{6}(?: [A-Z]{3})?$/;

/**
 * Issuing centres whose office code is not the centre minus its leading letter:
 * San Juan's and Pago Pago's AFD locations are SJU and PPG, and the tsunami
 * warning centres and the national test-message centre have no office
 * discussion at all.
 */
const CENTRE_OFFICE_EXCEPTIONS = new Map<string, string | null>([
  ['TJSJ', 'SJU'],
  ['NSTU', 'PPG'],
  ['PAAQ', null],
  ['PHEB', null],
  ['KWBC', null],
]);

/**
 * Element 0 of a CAP parameter. NWS sends every parameter as an array of strings;
 * anything else reads as not sent.
 */
function firstParameter(value: unknown): string | undefined {
  const [first] = Array.isArray(value) ? value : [];
  return typeof first === 'string' ? first : undefined;
}

/**
 * The office code an alert names in its WMO header's issuing centre (`KRIW` →
 * `RIW`). The AWIPS identifier's suffix is a product location code, not the
 * office (`CWFALU` is Anchorage's), so it is never consulted.
 */
function officeFromWmoHeading(heading: string | undefined): string | null {
  const centre = heading === undefined ? undefined : WMO_HEADING_PATTERN.exec(heading)?.[1];
  if (centre === undefined) return null;
  const exception = CENTRE_OFFICE_EXCEPTIONS.get(centre);
  return exception === undefined ? centre.slice(1) : exception;
}

/** The hazard tags among an alert's CAP parameters, or null when NWS sent none. */
function parseHazard(parameters: Record<string, unknown>): AlertHazard | null {
  const hazard: { -readonly [K in keyof AlertHazard]: AlertHazard[K] } = {};
  for (const key of ALERT_HAZARD_KEYS) {
    const value = firstParameter(parameters[key]);
    if (value !== undefined) hazard[key] = value;
  }
  return Object.keys(hazard).length > 0 ? hazard : null;
}

const alertReferenceSchema = z.object({
  identifier: z.string(),
  // Kept raw: unparseable reference timestamps sort last verbatim (issue #56).
  sent: z.string(),
});

const alertParametersSchema = z.record(z.string(), z.unknown());

const alertFeatureSchema = z.object({
  geometry: z.unknown().optional(),
  properties: z.object({
    id: z.string(),
    event: z.string(),
    headline: z.string().nullish(),
    description: z.string().nullish(),
    instruction: z.string().nullish(),
    severity: z.string(),
    urgency: z.string(),
    certainty: z.string(),
    areaDesc: z.string(),
    sent: z.iso.datetime({ offset: true }),
    effective: z.string(),
    onset: z.string().nullish(),
    ends: z.string().nullish(),
    expires: z.string().nullish(),
    status: z.string(),
    messageType: z.string(),
    references: z.array(alertReferenceSchema).nullish(),
    senderName: z.string(),
    affectedZones: z.array(z.string()).nullish(),
    parameters: z.unknown().optional(),
  }),
});

const alertCollectionSchema = z.object({
  features: z.array(alertFeatureSchema).nullish(),
});

/** Convert a schema-validated alert feature to the domain Alert type. */
function mapAlertFeature(feature: z.infer<typeof alertFeatureSchema>): Alert {
  const p = feature.properties;
  // NWS keys `parameters` by name, every value an array of strings; anything
  // else reads as no parameters.
  const parsedParameters = alertParametersSchema.safeParse(p.parameters);
  const parameters = parsedParameters.success ? parsedParameters.data : {};
  const vtec: unknown[] = Array.isArray(parameters.VTEC) ? parameters.VTEC : [];
  return {
    id: p.id,
    event: p.event,
    headline: p.headline ?? null,
    description: p.description ?? null,
    instruction: p.instruction ?? null,
    severity: p.severity,
    urgency: p.urgency,
    certainty: p.certainty,
    areaDesc: p.areaDesc,
    sent: p.sent,
    effective: p.effective,
    onset: p.onset ?? null,
    ends: p.ends ?? null,
    expires: p.expires ?? null,
    status: p.status,
    messageType: p.messageType,
    // Compact each upstream CAP reference to the pair that identifies the prior
    // message, dropping its @id and sender.
    references: newestReferencesFirst(
      (p.references ?? []).map((r) => ({
        identifier: r.identifier,
        sent: r.sent,
      })),
    ),
    senderName: p.senderName,
    affectedZones: (p.affectedZones ?? []).map(parseZoneUrl),
    office: officeFromWmoHeading(firstParameter(parameters.WMOidentifier)),
    vtec: vtec.filter((entry): entry is string => typeof entry === 'string'),
    nwsHeadline: firstParameter(parameters.NWSheadline) ?? null,
    hazard: parseHazard(parameters),
    geometry: parseAlertGeometry(feature.geometry),
  };
}

/** Parse a single alert GeoJSON feature. */
function parseAlert(feature: unknown, url: string): Alert {
  return mapAlertFeature(
    parseNwsPayload(alertFeatureSchema, feature, 'NWS alert response is unusable.', url),
  );
}

/** Set the filters both alert endpoints accept on `url`, in NWS's casing. */
function setAlertFilterParams(url: URL, params: AlertFilters): void {
  if (params.area) url.searchParams.set('area', params.area);
  if (params.areas?.length) url.searchParams.set('area', params.areas.join(','));
  if (params.point) url.searchParams.set('point', params.point);
  if (params.zone) url.searchParams.set('zone', params.zone);
  if (params.zones?.length) url.searchParams.set('zone', params.zones.join(','));
  // NWS accepts only the lowercase region_type, status, and message_type values
  // and only the uppercase marine region codes; a casing mismatch is a 400
  // enumeration error on both endpoints.
  if (params.region_type) url.searchParams.set('region_type', params.region_type.toLowerCase());
  if (params.region?.length) url.searchParams.set('region', params.region.join(','));
  if (params.severity?.length) url.searchParams.set('severity', params.severity.join(','));
  if (params.urgency?.length) url.searchParams.set('urgency', params.urgency.join(','));
  if (params.certainty?.length) url.searchParams.set('certainty', params.certainty.join(','));
  const normalizedStatus = params.status?.trim().toLowerCase();
  if (normalizedStatus) url.searchParams.set('status', normalizedStatus);
  if (params.message_type) url.searchParams.set('message_type', params.message_type.toLowerCase());
}

/** Event search terms lowercased, blanks dropped. */
function eventTerms(terms: readonly string[] | undefined): string[] {
  return (terms ?? []).map((term) => term.trim().toLowerCase()).filter((term) => term.length > 0);
}

/** Whether an event name contains any of the lowercased `terms`, case-insensitively. */
function matchesEventTerms(event: string, terms: readonly string[]): boolean {
  const normalized = event.toLowerCase();
  return terms.some((term) => normalized.includes(term));
}

const cloudLayerSchema = z.object({
  base: nwsValueSchema.nullish(),
  amount: z.string().nullish(),
});

const observationFeatureSchema = z.object({
  properties: z.object({
    // Nullable so a record with `timestamp: null` still raises `no_observations`.
    timestamp: z.string().nullish(),
    textDescription: z.string().nullish(),
    temperature: nwsValueSchema.nullish(),
    dewpoint: nwsValueSchema.nullish(),
    windSpeed: nwsValueSchema.nullish(),
    windDirection: nwsValueSchema.nullish(),
    windGust: nwsValueSchema.nullish(),
    barometricPressure: nwsValueSchema.nullish(),
    seaLevelPressure: nwsValueSchema.nullish(),
    visibility: nwsValueSchema.nullish(),
    relativeHumidity: nwsValueSchema.nullish(),
    heatIndex: nwsValueSchema.nullish(),
    windChill: nwsValueSchema.nullish(),
    precipitationLastHour: nwsValueSchema.nullish(),
    precipitationLast3Hours: nwsValueSchema.nullish(),
    precipitationLast6Hours: nwsValueSchema.nullish(),
    cloudLayers: z.array(cloudLayerSchema).nullish(),
    // Lenient degradation contracts pinned by tests: invalid elevation reads as nullValue,
    // and non-string rawMessage reads as "".
    elevation: z.unknown().optional(),
    rawMessage: z.unknown().optional(),
  }),
});

const observationCollectionSchema = z.object({
  features: z.array(observationFeatureSchema).nullish(),
});

/** Convert a schema-validated observation feature to the domain Observation type. */
function mapObservationFeature(
  feature: z.infer<typeof observationFeatureSchema>,
  stationId: string,
  stationName: string,
  timeZone: string | null,
): Observation {
  const props = feature.properties;

  return {
    stationId,
    stationName,
    timestamp: props.timestamp ?? '',
    textDescription: props.textDescription ?? '',
    timeZone,
    temperature: props.temperature ?? NULL_VALUE,
    dewpoint: props.dewpoint ?? NULL_VALUE,
    windSpeed: props.windSpeed ?? NULL_VALUE,
    windDirection: props.windDirection ?? NULL_VALUE,
    windGust: props.windGust ?? NULL_VALUE,
    barometricPressure: props.barometricPressure ?? NULL_VALUE,
    seaLevelPressure: props.seaLevelPressure ?? NULL_VALUE,
    visibility: props.visibility ?? NULL_VALUE,
    relativeHumidity: props.relativeHumidity ?? NULL_VALUE,
    heatIndex: props.heatIndex ?? NULL_VALUE,
    windChill: props.windChill ?? NULL_VALUE,
    // Absent, not just null, on most 5-minute records.
    precipitationLastHour: props.precipitationLastHour ?? NULL_VALUE,
    precipitationLast3Hours: props.precipitationLast3Hours ?? NULL_VALUE,
    precipitationLast6Hours: props.precipitationLast6Hours ?? NULL_VALUE,
    cloudLayers: (props.cloudLayers ?? []).map((l) => ({
      base: l.base ?? NULL_VALUE,
      amount: l.amount ?? 'CLR',
    })),
    // Parsed, not cast: the tool rounds the value into a number field.
    elevation: readElevation(props) ?? NULL_VALUE,
    // Verbatim. NWS sends "" for a station that files no raw report; an absent key reads the same.
    rawMessage: typeof props.rawMessage === 'string' ? props.rawMessage : '',
  };
}

/** Parse observation from latest observation response. */
function parseObservation(
  data: unknown,
  stationId: string,
  stationName: string,
  timeZone: string | null,
  url: string,
): Observation {
  return mapObservationFeature(
    parseNwsPayload(observationFeatureSchema, data, 'NWS observation response is unusable.', url),
    stationId,
    stationName,
    timeZone,
  );
}

/**
 * A count map from /alerts/active/count. The spec types `areas` and `regions` as
 * objects keyed by code, and a map with no active alerts is empty; an empty map is
 * `{}` here whether it arrives as `{}`, as a bare `[]`, or not at all.
 */
const alertCountMapSchema = z.union([z.record(z.string(), z.number()), z.tuple([])]).nullish();

const alertCountsSchema = z.object({
  total: z.number(),
  land: z.number(),
  marine: z.number(),
  areas: alertCountMapSchema,
  regions: alertCountMapSchema,
});

function countMap(value: z.infer<typeof alertCountMapSchema>): Readonly<Record<string, number>> {
  if (value == null || Array.isArray(value)) return {};
  return value;
}

const stationMetadataSchema = z.object({
  properties: z.object({
    stationIdentifier: z.string().nullish(),
    name: z.string().nullish(),
    timeZone: z.unknown().optional(),
  }),
});

/**
 * When a 3-letter ASCII station ID fails with HTTP 404 (`station_not_found`), probe
 * `K{id}` once under `readBestEffort` (8 s ceiling, no retries). Contiguous-US airports
 * live under the `K`-prefixed ICAO code (e.g., `SEA` -> `KSEA`), so naming a confirmed
 * station and pointing `data.recovery.hint` at it avoids a dead-end `nws_find_stations`
 * detour without silently substituting outside the contiguous US (AK `P*`, HI `PH*`, PR `TJ*`).
 * Any upstream failure, timeout, invalid JSON, or malformed record degrades silently to
 * the original `station_not_found` error; caller cancellation and programmer errors propagate.
 */
async function enrichStationNotFound(
  stationId: string,
  error: unknown,
  ctx: Context,
): Promise<unknown> {
  if (
    !(error instanceof McpError) ||
    error.data?.reason !== 'station_not_found' ||
    !THREE_LETTER_STATION_PATTERN.test(stationId)
  ) {
    return error;
  }
  const candidate = `K${stationId}`;
  const read = await readBestEffort(ctx, ctx.signal, (readCtx) =>
    nwsFetch(`${BASE_URL}/stations/${candidate}`, readCtx, 0),
  );
  if (!read.ok) return error;

  const parsed = stationMetadataSchema.safeParse(read.value);
  if (!parsed.success) return error;
  const identifier = parsed.data.properties.stationIdentifier?.trim();
  if (!identifier) return error;

  const name = parsed.data.properties.name?.trim();
  const suggestion = name ? `${candidate} (${name})` : candidate;
  return notFound(`Station '${stationId}' not found. Did you mean ${suggestion}?`, {
    stationId,
    reason: 'station_not_found',
    recovery: {
      hint: `Retry with station_id "${candidate}", or use nws_find_stations to discover valid station IDs near a coordinate.`,
    },
  });
}

/** Parse `/stations/{id}` metadata; an invalid or absent IANA time zone becomes null. */
function parseStationMetadata(
  body: unknown,
  fallbackStationId: string,
  url: string,
): { readonly stationName: string; readonly timeZone: string | null } {
  const { properties } = parseNwsPayload(
    stationMetadataSchema,
    body,
    'NWS station metadata response is unusable.',
    url,
  );
  const timeZone =
    typeof properties.timeZone === 'string' && isValidTimeZone(properties.timeZone)
      ? properties.timeZone
      : null;
  return {
    stationName: properties.name ?? fallbackStationId,
    timeZone,
  };
}

const stationGeometrySchema = z.object({
  coordinates: z.tuple([z.number(), z.number()]).rest(z.number()),
});

/** Read `[lon, lat]` from a station's GeoJSON geometry, or null when absent or non-numeric. */
function parseStationCoordinates(
  geometry: unknown,
): readonly [longitude: number, latitude: number] | null {
  const parsed = stationGeometrySchema.safeParse(geometry);
  if (!parsed.success) return null;
  const [lon, lat] = parsed.data.coordinates;
  return [lon, lat];
}

const stationFeatureSchema = z.object({
  properties: z.object({
    stationIdentifier: z.string().nullish(),
    name: z.string().nullish(),
    elevation: nwsValueSchema.nullish(),
    timeZone: z.string().nullish(),
    county: z.string().nullish(),
    forecast: z.string().nullish(),
  }),
  geometry: z.unknown().optional(),
});

const stationCollectionSchema = z.object({
  features: z.array(stationFeatureSchema),
});

/** Parse station features from observation stations response. */
function parseStations(data: unknown, url: string): Station[] {
  const { features } = parseNwsPayload(
    stationCollectionSchema,
    data,
    'NWS observation stations response is unusable.',
    url,
  );

  return features.map((f) => {
    const p = f.properties;
    return {
      stationId: p.stationIdentifier ?? '',
      name: p.name ?? '',
      elevation: p.elevation ?? NULL_VALUE,
      timeZone: p.timeZone ?? '',
      county: extractZoneCode(p.county ?? ''),
      forecastZone: extractZoneCode(p.forecast ?? ''),
      coordinates: parseStationCoordinates(f.geometry),
    };
  });
}

/** Haversine distance in kilometers between two lat/lon pairs. */
function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Compass bearing from point 1 to point 2. */
function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Bearing degrees to compass direction. */
function bearingToCompass(deg: number): string {
  const dirs = [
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
  ];
  return dirs[Math.round(deg / 22.5) % 16] ?? 'N';
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface ForecastResult {
  readonly amountsNotice?: string;
  readonly amountsUpdateTime?: string | null;
  /** Each period carries `windGustKmh` or `skyCoverPct` only when requested and usable. */
  readonly forecast: ForecastResponse;
  /** Why requested gusts are missing from every period; absent when they were not asked for. */
  readonly gustsNotice?: string;
  readonly location: {
    city: string;
    state: string;
    office: string;
    timeZone: string;
    forecastZone: string;
    county: string;
    fireWeatherZone: string | null;
    distanceFromCityKm: number | null;
    bearingFromCity: string | null;
    gridElevationM: number | null;
  };
  readonly precipitationAmounts?: PrecipitationAmount[];
  /** Why requested sky cover is missing from every period; absent when it was not asked for. */
  readonly skyCoverNotice?: string;
}

/** The optional forecast-grid layers a forecast call asks for; one grid request serves all of them. */
export interface ForecastGridLayers {
  /** The native quantitativePrecipitation, snowfallAmount, and iceAccumulation intervals. */
  readonly amounts?: boolean;
  /** Each period's peak windGust. */
  readonly gusts?: boolean;
  /** Each period's duration-weighted mean skyCover. */
  readonly skyCover?: boolean;
}

export interface AlertSearchResult {
  readonly alerts: readonly Alert[];
}

/**
 * The filters `/alerts/active` and `/alerts` both accept, with one grammar and the
 * same mutual exclusions; the location filters are the caller's to keep exclusive.
 */
export interface AlertFilters {
  readonly area?: string | undefined;
  /** Area codes searched together; NWS returns a message that affects several once. */
  readonly areas?: readonly string[] | undefined;
  readonly certainty?: readonly string[] | undefined;
  /** CAP message type, `Alert`, `Update`, or `Cancel`; sent lowercased. */
  readonly message_type?: string | undefined;
  readonly point?: string | undefined;
  readonly region?: readonly string[] | undefined;
  readonly region_type?: string | undefined;
  readonly severity?: readonly string[] | undefined;
  readonly status?: string | undefined;
  readonly urgency?: readonly string[] | undefined;
  readonly zone?: string | undefined;
  /** Zone codes searched together, as `areas` is; NWS ignores one it has no zone for. */
  readonly zones?: readonly string[] | undefined;
}

/** A search of the active alerts. */
export interface ActiveAlertQuery extends AlertFilters {
  /** Search terms, each matched case-insensitively against part of an alert's event. */
  readonly event?: readonly string[] | undefined;
}

/** A search of the alert messages issued in a window, as `/alerts` takes it. */
export interface AlertWindowQuery extends AlertFilters {
  /** Latest `sent` to include (inclusive), as a date-time NWS accepts. */
  readonly end?: string | undefined;
  /** Exact event type names; `/alerts` matches no partial name. */
  readonly event?: readonly string[] | undefined;
  /** Messages to request, at most 500. */
  readonly limit: number;
  /** Earliest `sent` to include (inclusive), as a date-time NWS accepts. */
  readonly start?: string | undefined;
}

/** `/zones?id=` answer: the code of each zone record, the one field the lookup reads. */
const zoneCodeListSchema = z.object({
  features: z.array(z.object({ properties: z.object({ id: z.string() }) })),
});

/** What NWS's zone list says of the codes asked about. */
export type ZoneLookup =
  /** `known` holds the codes NWS has a current zone for; it has none for any other code asked about. */
  | { readonly status: 'read'; readonly known: ReadonlySet<string> }
  /** The list did not arrive in time or was unusable, which says nothing about any code. */
  | { readonly status: 'unread' };

export interface ObservationResult {
  readonly observation: Observation;
  /**
   * Great-circle km from the requested point to the station, to 0.1 km as `findStations`
   * rounds it: present only when the station was resolved from coordinates, absent when
   * one was named by ID or its listed coordinates are not numbers.
   */
  readonly stationDistanceKm?: number;
}

export interface ObservationHistoryResult {
  /** Observations in the requested window, newest first, at most the requested count. */
  readonly observations: readonly Observation[];
  readonly stationId: string;
  readonly stationName: string;
  readonly timeZone: string | null;
}

export interface StationResult {
  readonly bearing: string | null;
  readonly county: string;
  readonly distance: number | null;
  readonly elevation: NwsValue;
  readonly forecastZone: string;
  readonly name: string;
  readonly stationId: string;
  readonly timeZone: string;
}

export interface FindStationsResult {
  /**
   * Every observation station the NWS grid cell reports, sorted nearest-first.
   * The upstream endpoint returns the collection in one response, so windowing
   * is a presentation concern the tool applies over this array — the service
   * hands back the complete set and never truncates it.
   */
  readonly stations: readonly StationResult[];
}

const productListSchema = z.object({
  '@graph': z.array(z.object({ id: z.string().min(1) })).nullish(),
});

const zoneForecastPeriodSchema = z.object({
  number: z.number(),
  name: z.string(),
  detailedForecast: z.string(),
});

const zoneForecastResponseSchema = z.object({
  properties: z.object({
    updated: z.string(),
    periods: z.array(zoneForecastPeriodSchema).nullish(),
  }),
});

/** A text product body (`/products/{id}`, `/products/types/{type}/locations/{location}/latest`). */
const textProductSchema = z.object({
  issuanceTime: z.string(),
  issuingOffice: z.string(),
  productCode: z.string(),
  productName: z.string(),
  productText: z.string(),
  wmoCollectiveId: z.string(),
});

export type OfficeDiscussionResult = Readonly<z.infer<typeof textProductSchema>>;

/** Parse a text product body; one missing any of its fields is unusable (SerializationError). */
function readTextProduct(body: unknown, url: string): OfficeDiscussionResult {
  return parseNwsPayload(
    textProductSchema,
    body,
    'NWS text product response is missing product fields.',
    url,
  );
}

/** The narrative product a served zone forecast's text comes from. */
export type ZoneSourceProductType = 'ZFP' | 'CWF';

/** The product type a zone forecast's text comes from, by zone record `type`. */
const ZONE_SOURCE_PRODUCT_TYPES: ReadonlyMap<unknown, ZoneSourceProductType> = new Map([
  ['public', 'ZFP'],
  ['coastal', 'CWF'],
]);

/** Retries per source-check read: one rides out a transient blip; the deadline bounds the rest. */
const SOURCE_CHECK_RETRIES = 1;

/** `/zones/forecast?id=` answer: the zone's record without its geometry (a full record runs to ~740 KB). */
const zoneRecordListSchema = z.object({
  features: z.tuple([zoneRecordSchema], z.unknown()),
});

/**
 * What the success-path source check read for a zone forecast; the tool turns it into
 * a verdict against `updated` as it corrects it.
 */
export type ZoneSourceCheck =
  /** The zone record did not arrive in time or was unusable. */
  | { readonly status: 'record_unread' }
  /** The zone record names no product type this check reads (ZFP, CWF) or no filing location. */
  | { readonly status: 'unlocated' }
  /** The newest product of the zone's type under its location did not arrive in time or was unusable. */
  | {
      readonly status: 'product_unread';
      readonly location: string;
      readonly productType: ZoneSourceProductType;
    }
  | {
      readonly status: 'read';
      /** Latest UGC expiry (epoch ms) of the product's segments covering the zone; undefined when none does. */
      readonly expiresAt: number | undefined;
      readonly issuanceTime: string;
      readonly location: string;
      readonly productType: ZoneSourceProductType;
    };

export interface ZoneForecastResult {
  readonly periods: readonly ZoneForecastPeriod[];
  readonly sourceCheck: ZoneSourceCheck;
  readonly updated: string;
  readonly zoneId: string;
}

export class NwsService {
  /** Instance-scoped /points metadata cache. Grid cells are geography, not tenant-scoped. */
  private readonly pointsCache = new TtlCache<PointsMetadata>(
    POINTS_CACHE_TTL_MS,
    CACHE_MAX_ENTRIES,
  );

  /** Instance-scoped zone record cache (`type`, `gridIdentifier`) for `checkZoneSource`. */
  private readonly zoneRecordCache = new TtlCache<ZoneRecordFields>(
    POINTS_CACHE_TTL_MS,
    CACHE_MAX_ENTRIES,
  );

  /**
   * Get forecast (standard or hourly) for coordinates. Runs whole under the shared
   * 55-second call deadline; a call that asks for grid layers reads the forecast grid
   * once for all of them under its own best-effort budget.
   */
  async getForecast(
    lat: number,
    lon: number,
    hourly: boolean,
    ctx: Context,
    layers: ForecastGridLayers = {},
  ): Promise<ForecastResult> {
    return await withCallDeadline(ctx, (deadlineCtx, callerSignal) =>
      this.fetchForecast(lat, lon, hourly, deadlineCtx, layers, callerSignal),
    );
  }

  private async fetchForecast(
    lat: number,
    lon: number,
    hourly: boolean,
    ctx: Context,
    layers: ForecastGridLayers,
    callerSignal: AbortSignal,
  ): Promise<ForecastResult> {
    const points = await resolvePoints(lat, lon, ctx, this.pointsCache);
    /** `where` names the zone; the contract recovery tells a coastal zone from an offshore one by it. */
    const marineUnsupported = (where: string) =>
      marineForecastUnsupported(
        `Coordinates (${truncateCoord(lat)}, ${truncateCoord(lon)}) are in ${where}; NWS publishes no point forecast for marine areas.`,
        { latitude: lat, longitude: lon, forecastZone: points.forecastZone },
      );
    // Every sampled point beyond the grid lies in an offshore zone: no zone forecast either, but usually an OFF segment.
    if (points.kind === 'gridless_marine') {
      throw marineUnsupported(
        `offshore marine zone ${points.forecastZone}, beyond the NWS forecast grid`,
      );
    }
    if (points.kind === 'gridless_land') {
      throw notFound(
        `Coordinates (${truncateCoord(lat)}, ${truncateCoord(lon)}) are in forecast zone ${points.forecastZone}, but NWS serves no forecast grid there and publishes no point forecast for them.`,
        {
          latitude: lat,
          longitude: lon,
          forecastZone: points.forecastZone,
          reason: 'no_forecast_grid',
        },
      );
    }

    const url = hourly ? points.forecastHourlyUrl : points.forecastUrl;
    ctx.log.info('Fetching forecast', { url, hourly });
    const data = await nwsFetch(url, ctx, MAX_RETRIES, DEFAULT_NOT_FOUND, (message, problemType) =>
      problemType === MARINE_FORECAST_NOT_SUPPORTED
        ? marineUnsupported(`marine zone ${points.forecastZone}`)
        : notFound(message),
    );

    const { forecast, gridElevationM } = parseForecastResponse(data, url);
    // The elevation is this response's; the rest ride the cached /points metadata: no request.
    const location = {
      city: points.city,
      state: points.state,
      office: points.office,
      timeZone: points.timeZone,
      forecastZone: points.forecastZone,
      county: points.county,
      fireWeatherZone: points.fireWeatherZone,
      distanceFromCityKm: points.distanceFromCityKm,
      bearingFromCity: points.bearingFromCity,
      gridElevationM,
    };
    if (!layers.amounts && !layers.gusts && !layers.skyCover) return { location, forecast };

    const grid = await readForecastGrid(points.forecastGridDataUrl, ctx, callerSignal);
    const amounts = layers.amounts ? forecastAmounts(grid) : {};
    const gustLayer = layers.gusts
      ? resolvePeriodGridLayer(grid, 'Wind gusts', 'include_gusts', readWindGustLayer)
      : undefined;
    const skyCoverLayer = layers.skyCover
      ? resolvePeriodGridLayer(grid, 'Sky cover', 'include_sky_cover', readSkyCoverLayer)
      : undefined;
    const gustIntervals = gustLayer?.ok ? gustLayer.intervals : undefined;
    const skyCoverIntervals = skyCoverLayer?.ok ? skyCoverLayer.intervals : undefined;
    // Each period's gust and sky cover come from its own start and end, so a page cut
    // from anywhere in the period array carries the right values.
    const enrichedForecast: ForecastResponse =
      gustIntervals || skyCoverIntervals
        ? {
            ...forecast,
            periods: forecast.periods.map((period) => ({
              ...period,
              ...(gustIntervals
                ? { windGustKmh: peakWindGustKmh(gustIntervals, period.startTime, period.endTime) }
                : {}),
              ...(skyCoverIntervals
                ? {
                    skyCoverPct: meanSkyCoverPct(
                      skyCoverIntervals,
                      period.startTime,
                      period.endTime,
                    ),
                  }
                : {}),
            })),
          }
        : forecast;
    return {
      location,
      ...amounts,
      ...(gustLayer && !gustLayer.ok ? { gustsNotice: gustLayer.notice } : {}),
      ...(skyCoverLayer && !skyCoverLayer.ok ? { skyCoverNotice: skyCoverLayer.notice } : {}),
      forecast: enrichedForecast,
    };
  }

  /**
   * Search active alerts with optional filters. `/alerts/active` takes no event
   * filter of its own beyond exact names, so event terms match here, in part.
   */
  async searchAlerts(params: ActiveAlertQuery, ctx: Context): Promise<AlertSearchResult> {
    const url = new URL(`${BASE_URL}/alerts/active`);
    setAlertFilterParams(url, params);
    const terms = eventTerms(params.event);
    const alerts = await this.fetchAlerts(url, params.point, ctx);
    return {
      alerts: terms.length
        ? alerts.filter((alert) => matchesEventTerms(alert.event, terms))
        : alerts,
    };
  }

  /**
   * Alert messages issued in a window, newest first by `sent`, from `/alerts` —
   * every message NWS keeps (7 days), updates and cancellations included, not
   * only the active ones. The window bounds `sent`, inclusive at both ends.
   * `event` must hold exact type names (see `matchAlertEventTypes`), and `limit`
   * is sent as given: paging is the caller's. NWS's own `cursor` is never sent —
   * it drops messages that share a `sent` instant.
   */
  async searchAlertWindow(params: AlertWindowQuery, ctx: Context): Promise<AlertSearchResult> {
    const url = new URL(`${BASE_URL}/alerts`);
    setAlertFilterParams(url, params);
    if (params.event?.length) url.searchParams.set('event', params.event.join(','));
    if (params.start) url.searchParams.set('start', params.start);
    if (params.end) url.searchParams.set('end', params.end);
    url.searchParams.set('limit', String(params.limit));
    return { alerts: await this.fetchAlerts(url, params.point, ctx) };
  }

  /**
   * Which of `codes`, uppercase zone codes of the NWS shape, NWS has a current zone
   * for. Both alert endpoints answer an unknown code as they answer a zone with no
   * alerts, so this is how a search tells the two apart. One `/zones` request covers
   * every zone type; it leaves out a code it has no record for, and gives a code
   * that names a public and a fire zone two records. An optional side read: every
   * upstream failure reads as `unread`, and the caller's cancellation propagates.
   */
  async lookUpZones(
    codes: readonly string[],
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<ZoneLookup> {
    const url = new URL(`${BASE_URL}/zones`);
    url.searchParams.set('id', codes.join(','));
    url.searchParams.set('include_geometry', 'false');
    const href = url.toString();
    const read = await readBestEffort(ctx, callerSignal, async (readCtx) =>
      parseNwsPayload(
        zoneCodeListSchema,
        await nwsFetch(href, readCtx),
        'NWS zone list response is unusable.',
        href,
      ),
    );
    if (!read.ok) {
      ctx.log.info('Zone code lookup unavailable', { url: href, code: read.error.code });
      return { status: 'unread' };
    }
    return {
      status: 'read',
      known: new Set(read.value.features.map((feature) => feature.properties.id)),
    };
  }

  /**
   * The `/alerts/types` names that match any of `terms` the way an active search
   * matches an alert's event: case-insensitively, in part. Empty when none does.
   */
  async matchAlertEventTypes(terms: readonly string[], ctx: Context): Promise<readonly string[]> {
    const normalized = eventTerms(terms);
    const types = await this.listAlertTypes(ctx);
    return types.filter((type) => matchesEventTerms(type, normalized));
  }

  /** Fetch one alert collection, its point-search failures explained, its repeats collapsed. */
  private async fetchAlerts(url: URL, point: string | undefined, ctx: Context): Promise<Alert[]> {
    const href = url.toString();
    ctx.log.info('Searching alerts', { url: href });
    const data = await nwsFetch(
      href,
      ctx,
      MAX_RETRIES,
      DEFAULT_NOT_FOUND,
      undefined,
      point ? pointOutsideCoverage(point) : undefined,
    ).catch((error: unknown) => {
      if (!point) throw error;
      throw explainPointServerError(
        error,
        `the alerts search at point "${point}"`,
        'For a point at sea, search by marine region (e.g., region "AT") or a marine area or zone filter instead.',
      );
    });

    const parsed = parseNwsPayload(
      alertCollectionSchema,
      data,
      'NWS alerts response is unusable.',
      href,
    );
    const features = parsed.features ?? [];
    // `/alerts/active` repeats some alerts verbatim within a single response —
    // byte-identical id, sent, event, and areaDesc — so the second copy carries
    // nothing the first did not. Collapse on id here, at the raw feature array,
    // rather than in the tool: this is ahead of both the event filter and the
    // tool's page window, so no count is inflated and no duplicate can straddle a
    // page boundary (issue #36). Map insertion order keeps the first occurrence
    // in its upstream position.
    const byId = new Map<string, Alert>();
    for (const feature of features) {
      const alert = mapAlertFeature(feature);
      if (!byId.has(alert.id)) byId.set(alert.id, alert);
    }
    return [...byId.values()];
  }

  /**
   * One alert message by ID, current or superseded. NWS answers `/alerts/{id}` with
   * a single GeoJSON Feature, parsed exactly as a search result is. A malformed ID
   * fails before any request, and NWS's 404 is the same `InvalidAlert` problem for
   * a fabricated ID and one past its ~7-day retention, so both are `alert_not_found`.
   */
  async getAlert(alertId: string, ctx: Context): Promise<Alert> {
    const id = alertId.trim();
    if (!ALERT_ID_PATTERN.test(id)) {
      throw notFound(
        'alert_id is not an NWS alert ID. NWS alert IDs read "urn:oid:2.49.0.1.840.0." followed by a 40-character lowercase hex hash, a 3-digit segment, and a version (e.g., "urn:oid:2.49.0.1.840.0.654087301e4bfcbe71d24494c26a965e54d3a1ad.001.1").',
        { reason: 'alert_not_found' },
      );
    }

    const alertUrl = `${BASE_URL}/alerts/${id}`;
    ctx.log.info('Fetching alert', { alertId: id });
    const feature = await nwsFetch(alertUrl, ctx, MAX_RETRIES, DEFAULT_NOT_FOUND, () =>
      notFound(
        `NWS has no alert "${id}": the ID does not exist, or the message is past the ~7 days NWS keeps alerts.`,
        { alertId: id, reason: 'alert_not_found' },
      ),
    );
    return parseAlert(feature, alertUrl);
  }

  /**
   * National active-alert counts, per area and per marine region. The endpoint
   * rejects every query parameter with a 400, so none is sent, and its `zones`
   * map (nearly all of the response, growing with the active set) is dropped.
   */
  async getAlertCounts(ctx: Context): Promise<AlertCounts> {
    ctx.log.info('Fetching active alert counts');
    const url = `${BASE_URL}/alerts/active/count`;
    const data = parseNwsPayload(
      alertCountsSchema,
      await nwsFetch(url, ctx),
      'NWS alert counts response is unusable.',
      url,
    );
    return {
      total: data.total,
      land: data.land,
      marine: data.marine,
      areas: countMap(data.areas),
      regions: countMap(data.regions),
    };
  }

  /** Get latest observation, either by station ID or by resolving nearest station from coordinates. */
  async getObservation(
    params: {
      latitude?: number | undefined;
      longitude?: number | undefined;
      stationId?: string | undefined;
    },
    ctx: Context,
  ): Promise<ObservationResult> {
    // Direct station ID — fetch metadata and observation in parallel
    if (params.stationId) {
      const stationId = params.stationId.toUpperCase();
      const notFoundMsg = `Station '${stationId}' not found.`;
      const stationNotFoundFactory: NotFoundFactory = (message) =>
        notFound(message, { stationId, reason: 'station_not_found' });

      // Separate factory for the observations/latest leg: a 404 there means the
      // station exists but has no current data — not a missing station ID.
      const noObservationsFactory: NotFoundFactory = (message) =>
        notFound(message, { stationId, reason: 'no_observations' });

      if (!PATH_ID_PATTERN.test(stationId)) throw stationNotFoundFactory(notFoundMsg, undefined);
      const stationPath = `${BASE_URL}/stations/${stationId}`;
      const latestObsUrl = `${stationPath}/observations/latest`;

      ctx.log.info('Fetching station metadata and latest observation', { stationId });
      const [stationResult, obsResult] = await Promise.allSettled([
        nwsFetch(stationPath, ctx, 0, notFoundMsg, stationNotFoundFactory),
        nwsFetch(
          latestObsUrl,
          ctx,
          MAX_RETRIES,
          `Station '${stationId}' has no recent observations.`,
          noObservationsFactory,
        ),
      ]);

      // Station existence is the precondition: when the metadata leg fails,
      // surface that (station_not_found) even when the observations leg also
      // 404'd. Promise.all rejected with whichever 404 landed first, so the
      // observations leg's no_observations could mask a nonexistent station
      // (issue #19). allSettled lets us classify deterministically, station-first.
      if (stationResult.status === 'rejected') {
        throw await enrichStationNotFound(stationId, stationResult.reason, ctx);
      }
      if (obsResult.status === 'rejected') throw obsResult.reason;

      const { stationName, timeZone } = parseStationMetadata(
        stationResult.value,
        stationId,
        stationPath,
      );
      const observation = parseObservation(
        obsResult.value,
        stationId,
        stationName,
        timeZone,
        latestObsUrl,
      );
      if (!observation.timestamp) {
        throw notFound(`Station ${stationId} has no recent observations.`, {
          stationId,
          reason: 'no_observations',
        });
      }
      return { observation };
    }

    // Coordinates — resolve nearest station, then fetch observation sequentially
    if (params.latitude === undefined || params.longitude === undefined) {
      throw validationError('Provide either stationId or both latitude and longitude.');
    }
    const lat = params.latitude;
    const lon = params.longitude;
    return withCallDeadline(ctx, async (deadlineCtx) => {
      const points = await resolvePoints(lat, lon, deadlineCtx, this.pointsCache);
      // A point beyond the grid has no station list to follow — no stations nearby.
      const stations =
        points.kind === 'gridded'
          ? await this.fetchStations(points.observationStationsUrl, deadlineCtx)
          : [];
      const nearest = stations
        .map((station) => ({
          station,
          distance:
            station.coordinates === null
              ? null
              : haversine(lat, lon, station.coordinates[1], station.coordinates[0]),
        }))
        .sort((a, b) => {
          if (a.distance === null) return b.distance === null ? 0 : 1;
          if (b.distance === null) return -1;
          return a.distance - b.distance;
        })[0];

      if (!nearest) {
        throw notFound('No observation stations found near this location.', {
          latitude: lat,
          longitude: lon,
          reason: 'no_stations_nearby',
        });
      }
      const nearestStation = nearest.station;
      const stationId = nearestStation.stationId;
      const stationName = nearestStation.name;
      const stationTimeZone = isValidTimeZone(nearestStation.timeZone)
        ? nearestStation.timeZone
        : null;

      const latestObsUrl = `${BASE_URL}/stations/${stationId}/observations/latest`;
      deadlineCtx.log.info('Fetching latest observation', { stationId });
      // NWS just listed this station, so a 404 here means it has no current data.
      const data = await nwsFetch(
        latestObsUrl,
        deadlineCtx,
        MAX_RETRIES,
        `Station '${stationId}' has no recent observations.`,
        (message) => notFound(message, { stationId, reason: 'no_observations' }),
      );

      const observation = parseObservation(
        data,
        stationId,
        stationName,
        stationTimeZone,
        latestObsUrl,
      );
      if (!observation.timestamp) {
        throw notFound(`Station ${stationId} has no recent observations.`, {
          stationId,
          reason: 'no_observations',
        });
      }
      // A station whose listed coordinates are missing or non-numeric has no distance to report.
      if (nearest.distance === null) return { observation };
      return { observation, stationDistanceKm: Math.round(nearest.distance * 10) / 10 };
    });
  }

  /**
   * Up to `limit` of a station's observations, newest first. `start` is
   * inclusive and `end` exclusive, and both must already be validated ISO 8601
   * date-times with seconds and an offset: NWS answers a date-only value with a
   * 400 and a calendar-invalid one (e.g. Feb 30) with a 500. The tool asks for
   * one past its page size, so the extra record tells it older observations
   * remain; paging policy stays with the caller.
   *
   * NWS answers an unknown station's observation list with HTTP 200 and an empty
   * collection, so only the station record's 404 tells a missing station from an
   * empty window. Both are fetched in parallel and classified station-first.
   */
  async getObservationHistory(
    params: {
      end?: string | undefined;
      limit: number;
      start?: string | undefined;
      stationId: string;
    },
    ctx: Context,
  ): Promise<ObservationHistoryResult> {
    const stationId = params.stationId.toUpperCase();
    const notFoundMsg = `Station '${stationId}' not found.`;
    const stationNotFoundFactory: NotFoundFactory = (message) =>
      notFound(message, { stationId, reason: 'station_not_found' });

    if (!PATH_ID_PATTERN.test(stationId)) throw stationNotFoundFactory(notFoundMsg, undefined);
    const stationPath = `${BASE_URL}/stations/${stationId}`;

    const observationsUrl = new URL(`${stationPath}/observations`);
    observationsUrl.searchParams.set('limit', String(params.limit));
    if (params.start) observationsUrl.searchParams.set('start', params.start);
    if (params.end) observationsUrl.searchParams.set('end', params.end);
    const observationsHref = observationsUrl.toString();

    ctx.log.info('Fetching station metadata and observation history', {
      stationId,
      url: observationsHref,
    });
    const [stationResult, obsResult] = await Promise.allSettled([
      nwsFetch(stationPath, ctx, 0, notFoundMsg, stationNotFoundFactory),
      nwsFetch(observationsHref, ctx),
    ]);

    if (stationResult.status === 'rejected') {
      throw await enrichStationNotFound(stationId, stationResult.reason, ctx);
    }
    if (obsResult.status === 'rejected') throw obsResult.reason;

    const { stationName, timeZone } = parseStationMetadata(
      stationResult.value,
      stationId,
      stationPath,
    );
    const parsedHistory = parseNwsPayload(
      observationCollectionSchema,
      obsResult.value,
      'NWS observation history response is unusable.',
      observationsHref,
    );
    const features = parsedHistory.features ?? [];

    return {
      stationId,
      stationName,
      timeZone,
      observations: features.map((feature) =>
        mapObservationFeature(feature, stationId, stationName, timeZone),
      ),
    };
  }

  /** Find every observation station near coordinates, sorted by proximity. */
  async findStations(lat: number, lon: number, ctx: Context): Promise<FindStationsResult> {
    return await withCallDeadline(ctx, async (deadlineCtx) => {
      const points = await resolvePoints(lat, lon, deadlineCtx, this.pointsCache);
      // A point beyond the grid has no station list to follow: an empty result, not an error.
      if (points.kind !== 'gridded') return { stations: [] };

      const found = await this.fetchStations(points.observationStationsUrl, deadlineCtx);
      const stations: StationResult[] = found.map((s) => {
        if (s.coordinates === null) {
          return {
            stationId: s.stationId,
            name: s.name,
            distance: null,
            bearing: null,
            elevation: s.elevation,
            timeZone: s.timeZone,
            county: s.county,
            forecastZone: s.forecastZone,
          };
        }
        const dist = haversine(lat, lon, s.coordinates[1], s.coordinates[0]);
        const bear = bearing(lat, lon, s.coordinates[1], s.coordinates[0]);
        return {
          stationId: s.stationId,
          name: s.name,
          distance: Math.round(dist * 10) / 10,
          bearing: bearingToCompass(bear),
          elevation: s.elevation,
          timeZone: s.timeZone,
          county: s.county,
          forecastZone: s.forecastZone,
        };
      });

      stations.sort((a, b) => {
        if (a.distance === null) return b.distance === null ? 0 : 1;
        if (b.distance === null) return -1;
        return a.distance - b.distance;
      });

      return { stations };
    });
  }

  /** Fetch and parse a grid cell's observation-station list. */
  private async fetchStations(url: string, ctx: Context): Promise<Station[]> {
    ctx.log.info('Fetching stations', { url });
    return parseStations(await nwsFetch(url, ctx, MAX_RETRIES), url);
  }

  /**
   * List all valid alert event type names. A body without a non-empty `eventTypes`
   * string array fails as SerializationError: read as an empty catalog, it would
   * tell a windowed `event` search that no type matches, a false "no messages".
   */
  async listAlertTypes(ctx: Context): Promise<readonly string[]> {
    ctx.log.info('Fetching alert types');
    const url = `${BASE_URL}/alerts/types`;
    return parseNwsPayload(
      alertTypesSchema,
      await nwsFetch(url, ctx, MAX_RETRIES),
      'NWS alert types response is unusable.',
      url,
    ).eventTypes;
  }

  /**
   * Get the latest narrative product (e.g., AFD, HWO, CWF) filed under a location code.
   * Two-hop: (1) list products for office/type — newest first; (2) fetch full product by ID.
   * An empty @graph is ambiguous — both an unknown office and a valid office with no
   * current product of that type return HTTP 200 with `{"@graph":[]}`. When it's empty,
   * probe /offices/{officeId} (200 = valid, no product; 404 = unknown office) to branch
   * the error message. Episodic types (SPS, HWO) are commonly empty for valid offices;
   * routine types (AFD, ZFP) are empty when the office files them under another location
   * code (Anchorage's ZFP lives under AER and ALU, not AFC). FWF is filed only under WFO
   * codes, so an empty FWF list means the office issues none (e.g., AFC). Those two
   * Anchorage grid codes have no office record, so their error names AFC with no probe. The marine
   * types (CWF, NSH, GLF, OFF) are filed under lake and marine center codes as well as
   * WFO codes, which /offices does not know, so their empty list names where the type
   * is filed with no probe.
   */
  async getOfficeDiscussion(
    office: string,
    productType: string,
    ctx: Context,
  ): Promise<OfficeDiscussionResult> {
    const unknownOffice = () =>
      notFound(
        `No ${productType} products found for office "${office}". Verify the 3-letter WFO code (e.g., "SEW" for Seattle). The office code is the "location.office" field of nws_get_forecast output.`,
        {
          office,
          productType,
          reason: 'no_products',
          recovery: {
            hint: `Use nws_get_forecast with coordinates to find the office code (the "office" field in the location object), then retry with that value.`,
          },
        },
      );
    // `productType` is already constrained to an enum by the tool schema.
    const marine = isMarineProductType(productType) ? productType : undefined;
    const marineNotFiled = (type: MarineProductType) =>
      notFound(
        `No ${type} is on file under location code "${office}". ${MARINE_FILING_LOCATIONS[type]}`,
        {
          office,
          productType,
          reason: 'no_products',
          recovery: {
            hint: `Retry with one of the location codes this error names, or call nws_get_zone_forecast with the marine zone code: when NWS serves no zone forecast for the zone, its error names the product and location that carry it.`,
          },
        },
      );
    if (!PATH_ID_PATTERN.test(office)) throw marine ? marineNotFiled(marine) : unknownOffice();

    return await withCallDeadline(ctx, async (deadlineCtx) => {
      const listUrl = `${BASE_URL}/products/types/${productType}/locations/${office}`;
      deadlineCtx.log.info('Fetching product list', { office, productType });

      const listData = parseNwsPayload(
        productListSchema,
        await nwsFetch(listUrl, deadlineCtx, MAX_RETRIES),
        'NWS product list response is unusable.',
        listUrl,
      );
      const [latest] = listData['@graph'] ?? [];

      if (!latest) {
        // A lake or marine center code is not an office, so /offices cannot settle it.
        if (marine) throw marineNotFiled(marine);
        // nws_get_forecast gives a grid code as its office there, so sending the caller back for it would loop.
        if (ANCHORAGE_GRIDS.has(office)) {
          const discussion = 'retry with office "AFC" and product_type "AFD".';
          throw notFound(
            `No ${productType} is on file under location code "${office}", which is one of Anchorage's forecast grids, not an office code. Anchorage's own office code is "AFC".`,
            {
              office,
              productType,
              reason: 'no_products',
              recovery: {
                hint:
                  productType === 'FWF'
                    ? `Anchorage has no FWF on file: for fire weather alerts, call nws_search_alerts with the fire zone code as zone. For the forecast discussion, ${discussion}`
                    : `For the forecast discussion, ${discussion}`,
              },
            },
          );
        }
        if (!(await this.probeRecord(`${BASE_URL}/offices/${office}`, deadlineCtx))) {
          throw unknownOffice();
        }
        if (productType === 'HWO' || productType === 'SPS') {
          throw notFound(
            `No ${productType} products are on file for office "${office}". ${productType} products are issued only when conditions warrant, and NWS keeps about 7 days of them. Try a different product type (AFD is near-always available).`,
            {
              office,
              productType,
              reason: 'no_products',
              recovery: {
                hint: `${productType} products are issued only when conditions warrant. Retry with product_type "AFD" for the always-available forecast discussion.`,
              },
            },
          );
        }
        if (productType === 'FWF') {
          throw notFound(
            `Office "${office}" has no FWF (Fire Weather Planning Forecast) on file — not every Weather Forecast Office issues one.`,
            {
              office,
              productType,
              reason: 'no_products',
              recovery: {
                hint: `Retry with product_type "AFD" for this office's forecast discussion. For a fire zone from an alert, use the office in that alert's "office" field with product_type "FWF".`,
              },
            },
          );
        }
        // AFD and ZFP are routine; an empty list means the office files them under another code.
        throw notFound(
          `No ${productType} product is filed under location code "${office}". Some offices file a product under location codes other than their WFO code — Anchorage (AFC) files its ZFP under "AER" (Anchorage East) and "ALU" (Anchorage West), and San Juan (SJU) its ZFP under "PR".`,
          {
            office,
            productType,
            reason: 'no_products',
            recovery: {
              hint:
                productType === 'ZFP'
                  ? `Retry with the location code the office files its ZFP under (Anchorage: "AER" or "ALU"; San Juan: "PR"), or use nws_get_zone_forecast with a zone code for one zone's text forecast.`
                  : `Confirm the WFO code from the "office" field of nws_get_forecast output and retry with it.`,
            },
          },
        );
      }

      const productUrl = `${BASE_URL}/products/${latest.id}`;
      deadlineCtx.log.info('Fetching product detail', { id: latest.id });

      return readTextProduct(await nwsFetch(productUrl, deadlineCtx, MAX_RETRIES), productUrl);
    });
  }

  /**
   * Probe an NWS record (`/offices/{id}`, `/zones/forecast/{id}`) on an error path
   * where the failed request cannot tell a valid ID with nothing to serve from an
   * unknown one: the record body on HTTP 200, undefined on 404. A single request
   * with no retries and no caching. Any other failure re-throws — an outage is not
   * an answer about the ID.
   */
  private async probeRecord(
    url: string,
    ctx: Context,
  ): Promise<{ readonly body: unknown } | undefined> {
    try {
      return {
        body: await nwsFetch(url, ctx, 0, DEFAULT_NOT_FOUND, (message) =>
          notFound(message, { probe: 'record-not-found' }),
        ),
      };
    } catch (error) {
      if (error instanceof McpError && error.data?.probe === 'record-not-found') return;
      throw error;
    }
  }

  /** Get the text forecast for a land (public) or marine forecast zone. */
  async getZoneForecast(zoneId: string, ctx: Context): Promise<ZoneForecastResult> {
    // The tool's contract owns every recovery text below: each throw carries only
    // its reason, and the framework fills the matching contract hint, so there is
    // one copy rather than a second that drifts from the first. The exceptions name
    // what the contract cannot: the ZFP that carries the zone and a point inside it for
    // zone_forecast_unavailable, and the marine product for marine_forecast_unsupported.
    const zoneNotFound = () =>
      notFound(
        `Zone "${zoneId}" is not an NWS forecast zone. Provide a forecast zone code (e.g., "WAZ315"). Forecast zone codes are returned by nws_get_forecast (the "forecastZone" field), nws_find_stations (the "forecastZone" column), and nws_search_alerts as "affectedZones" entries with type "forecast" — county zones have no text forecast product. A fire zone, from an alert or the "fireWeatherZone" field of nws_get_forecast, has its forecast in a segment of the office's Fire Weather Planning Forecast: call nws_get_office_discussion with office set to the "office" field that came with the code, product_type "FWF", and sections set to the zone code.`,
        { zoneId, reason: 'zone_not_found' },
      );
    /**
     * The hint names the marine product that usually carries the zone's text forecast;
     * a zone the route table has no row for, or none to route, keeps the contract recovery.
     */
    const marineZoneUnsupported = (zone: MarineZone | undefined) => {
      const message = `Zone "${zoneId}" is a marine zone NWS serves no zone forecast for; its text forecast is usually a segment of a marine product.`;
      const routes = zone ? marineProductRoutes(zone) : [];
      if (routes.length === 0) return marineForecastUnsupported(message, { zoneId });
      return marineForecastUnsupported(
        message,
        { zoneId, recovery: { hint: marineForecastHint(zoneId, routes) } },
        { literals: [sectionsArgument(zoneId)] },
      );
    };
    if (!PATH_ID_PATTERN.test(zoneId)) throw zoneNotFound();

    return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
      const zonePath = `${BASE_URL}/zones/forecast/${zoneId}`;
      deadlineCtx.log.info('Fetching zone forecast', { zoneId });

      /**
       * NWS types a 404 `NotFound` both for a valid zone this endpoint serves no
       * forecast for and for a made-up zone with an unknown prefix, so that answer —
       * like a 500 that outlives the retry budget, which some valid zones return on
       * every attempt — is settled by probing the zone record, whose `type` also tells
       * a land zone from a marine one. A zone that serves its forecast is never probed.
       */
      let notFoundIsAmbiguous = false;

      const zoneForecastUrl = `${zonePath}/forecast`;
      const data = await nwsFetch(
        zoneForecastUrl,
        deadlineCtx,
        MAX_RETRIES,
        DEFAULT_NOT_FOUND,
        (_message, problemType) => {
          // Offshore zones answer this way, before any record: they route by prefix.
          if (problemType === MARINE_FORECAST_NOT_SUPPORTED) {
            return marineZoneUnsupported({ kind: 'offshore', zoneId });
          }
          notFoundIsAmbiguous = problemType === 'NotFound';
          return zoneNotFound();
        },
      ).catch(async (error: unknown) => {
        // Gateway statuses (502-504), 501, and every other failure say nothing about
        // this zone's product and surface unchanged.
        let status: 404 | 500;
        if (notFoundIsAmbiguous) status = 404;
        else if (error instanceof McpError && error.data?.status === 500) status = 500;
        else throw error;

        const probed = await this.probeRecord(zonePath, deadlineCtx).catch(
          (probeError: unknown) => {
            // An unanswered probe leaves the zone question open: a 500 keeps its own
            // failure, while a NotFound 404, which claims nothing alone, yields the
            // probe's. A caller that went away is always a cancellation.
            throw notFoundIsAmbiguous || callerSignal.aborted ? probeError : error;
          },
        );
        if (!probed) throw zoneNotFound();

        /**
         * A marine zone's interior point is in the water, where nws_get_forecast
         * refuses too. Its NotFound 404 is the same "no zone forecast" answer an
         * offshore zone gives as MarineForecastNotSupported, and the record's
         * gridIdentifier routes the hint; a 500 says nothing about the product (most
         * coastal zones serve one), so it keeps its own failure.
         */
        const zoneRecord = readZoneRecordFields(probed.body);
        if (MARINE_ZONE_TYPES.has(zoneRecord.type)) {
          if (status === 500) throw error;
          throw marineZoneUnsupported(probedMarineZone(zoneId, zoneRecord));
        }

        // The endpoint's answer says nothing about the zone's other products. The record
        // names where its ZFP is filed, and its geometry yields a point for
        // nws_get_forecast, with no extra request; with neither, the contract recovery stands.
        const geometry =
          probed.body !== null && typeof probed.body === 'object' && 'geometry' in probed.body
            ? probed.body.geometry
            : undefined;
        const point = interiorPoint(geometry);
        const hint = landForecastHint(zoneId, locationToken(zoneRecord), point);
        const unavailable = `Zone "${zoneId}" exists, but the NWS zone forecast endpoint returned HTTP ${status} for it.`;
        throw notFound(
          point
            ? `${unavailable} (${point.latitude}, ${point.longitude}) is a point inside the zone.`
            : unavailable,
          {
            zoneId,
            upstreamStatus: status,
            ...point,
            ...(hint && { recovery: { hint } }),
            reason: 'zone_forecast_unavailable',
          },
          { cause: error, literals: [sectionsArgument(zoneId)] },
        );
      });

      const { properties: props } = parseNwsPayload(
        zoneForecastResponseSchema,
        data,
        'NWS zone forecast response is unusable.',
        zoneForecastUrl,
      );
      const periods: ZoneForecastPeriod[] = (props.periods ?? []).map((p) => ({
        number: p.number,
        name: p.name,
        detailedForecast: p.detailedForecast,
      }));

      return {
        zoneId,
        updated: props.updated,
        periods,
        sourceCheck: await this.checkZoneSource(zoneId, deadlineCtx, callerSignal),
      };
    });
  }

  /**
   * After a zone forecast read succeeds: the zone's record (cached in-process for 1 h),
   * then the newest product of its source type (ZFP for a public zone, CWF for a coastal
   * one) filed under its `gridIdentifier`, both under one deadline; the product's segments
   * covering the zone give the expiry. Unavailability degrades to a status the tool
   * discloses; the caller's cancellation propagates.
   */
  private async checkZoneSource(
    zoneId: string,
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<ZoneSourceCheck> {
    let located: { location: string; productType: ZoneSourceProductType } | undefined;
    const read = await readBestEffort(
      ctx,
      callerSignal,
      async (readCtx): Promise<ZoneSourceCheck> => {
        let zoneRecord = this.zoneRecordCache.get(zoneId);
        if (zoneRecord) {
          ctx.log.debug('Zone record cache hit', { zoneId });
        } else {
          const recordUrl = `${BASE_URL}/zones/forecast?id=${zoneId}&include_geometry=false`;
          const records = parseNwsPayload(
            zoneRecordListSchema,
            await nwsFetch(recordUrl, readCtx, SOURCE_CHECK_RETRIES),
            'NWS zone record response is unusable.',
            recordUrl,
          );
          const { type, gridIdentifier } = records.features[0].properties;
          zoneRecord = { type, gridIdentifier };
          this.zoneRecordCache.set(zoneId, zoneRecord);
        }
        const productType = ZONE_SOURCE_PRODUCT_TYPES.get(zoneRecord.type);
        const location = locationToken(zoneRecord);
        if (!productType || !location) return { status: 'unlocated' };
        located = { location, productType };
        const productUrl = `${BASE_URL}/products/types/${productType}/locations/${location}/latest`;
        const product = readTextProduct(
          await nwsFetch(productUrl, readCtx, SOURCE_CHECK_RETRIES),
          productUrl,
        );
        if (Number.isNaN(Date.parse(product.issuanceTime))) {
          throw serializationError('NWS text product has no readable issuance time.', {
            url: productUrl,
          });
        }
        const segments = partitionProduct(product.productText, productType).parts.filter((part) =>
          partMatches(part, zoneId),
        );
        return {
          status: 'read',
          ...located,
          issuanceTime: product.issuanceTime,
          expiresAt: latestUgcExpiry(segments, product.issuanceTime),
        };
      },
    );
    if (read.ok) return read.value;
    ctx.log.info('Zone forecast source check unavailable', { zoneId, code: read.error.code });
    return located ? { status: 'product_unread', ...located } : { status: 'record_unread' };
  }
}

// ---------------------------------------------------------------------------
// Init/accessor pattern
// ---------------------------------------------------------------------------

let _service: NwsService | undefined;

export function initNwsService(): void {
  _service = new NwsService();
}

export function getNwsService(): NwsService {
  if (!_service) throw new Error('NwsService not initialized — call initNwsService() in setup()');
  return _service;
}
