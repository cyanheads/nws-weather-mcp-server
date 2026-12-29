/**
 * @fileoverview Tool: nws_get_river_forecast — observed river levels, official river
 * forecasts, and flood categories, for the gauges near a point or for one gauge.
 * @module mcp-server/tools/definitions/get-river-forecast
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { forecastOutlook } from '@/services/nwps/forecast-outlook.js';
import { highestObserved } from '@/services/nwps/gauge-record.js';
import {
  type GaugeLookup,
  getNwpsService,
  type NearbyGauge,
  type NwpsFailure,
} from '@/services/nwps/nwps-service.js';
import { isCurrent } from '@/services/nwps/reading.js';
import type {
  HighestObserved,
  RiverGauge,
  RiverReading,
  SeriesPoint,
} from '@/services/nwps/types.js';
import { COORDINATE_ALIASES } from '../coordinate-aliases.js';
import { parseDateTime, utcDateTime } from '../date-time.js';
import { clampPageLimit, composeNotice, invalidCursor, type PageLimit } from '../page-limit.js';
import {
  floodCategoryCountsLines,
  floodCategoryCountsSchema,
  riverGaugeDetailLines,
  riverGaugeDetailSchema,
  riverGaugeLines,
  riverGaugeSchema,
} from '../river-gauge-output.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/**
 * Upper bound on gauges per page. A search reads the whole circle on every call and no
 * request bounds the page, so this is this server's own choice, in line with the other
 * paged tools.
 */
const MAX_GAUGES = 500;
const DEFAULT_SEARCH_LIMIT = 10;
/** NWPS `/stageflow` retains ~30 days (720 hours) of observations. */
const MAX_OBSERVED_HOURS = 720;
const DEFAULT_OBSERVED_LIMIT = 96;
const MAX_OBSERVED_POINTS = 2_880;
const HOUR_MS = 3_600_000;
/** Maximum off-page flooding gauges named in prose before summarizing the rest. */
const MAX_FLOODING_LISTED = 10;
/** The map service answers a circle this wide, about 2,000 gauges, in under 2 seconds. */
const MAX_RADIUS_KM = 500;
const STALE_MS = 24 * 60 * 60 * 1000;

/** Canonical NWPS gauge ID (5-char LID or 8-15 digit USGS site number). */
const CANONICAL_GAUGE_ID = /^(?:[A-Z0-9]{5}|\d{8,15})$/;
const USGS_GAUGE_ID = /^\d{8,15}$/;

const FLOOD_SEVERITY: ReadonlyMap<string, number> = new Map([
  ['major', 3],
  ['moderate', 2],
  ['minor', 1],
]);

/**
 * A gauge ID as advertised: letters and digits in any case, a USGS site number with or
 * without `USGS-` before it, surrounding whitespace, or blank. A malformed one still fails
 * in the service as gauge_not_found; the pattern only tells a client the shape.
 */
export const GAUGE_ID_INPUT_PATTERN = /^\s*(?:(?:[Uu][Ss][Gg][Ss][-: ])?[A-Za-z0-9]+\s*)?$/;

/** Trimmed and upper-cased, without the `USGS` that USGS writes before a site number. */
function normalizeGaugeId(gaugeId: string | undefined): string | undefined {
  return unsetIfBlank(gaugeId)
    ?.toUpperCase()
    .replace(/^USGS[-: ]?(?=\d{8,15}$)/, '');
}

/** What a search covers: everything but the page. A cursor carries it whole. */
const searchQuerySchema = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusKm: z.number().positive().max(MAX_RADIUS_KM),
  forecastOnly: z.boolean(),
});
type SearchQuery = z.infer<typeof searchQuerySchema>;

const searchCursorPayloadSchema = z.strictObject({
  query: searchQuerySchema,
});

/** What an observed-history continuation token carries beside `{ offset: 0, limit }`. */
const observedCursorSchema = z.strictObject({
  gaugeId: z.string().regex(CANONICAL_GAUGE_ID),
  usgsId: z.string().regex(USGS_GAUGE_ID).optional(),
  windowStart: z.string().refine((value) => parseDateTime(value) !== undefined),
  windowEnd: z.string().refine((value) => parseDateTime(value) !== undefined),
  before: z.string().refine((value) => parseDateTime(value) !== undefined),
  skipAtBefore: z.number().int().min(1),
});
type ObservedCursorState = z.infer<typeof observedCursorSchema>;

const observedCursorPayloadSchema = z.strictObject({
  observed: observedCursorSchema,
});

interface SearchPosition {
  readonly continued: boolean;
  readonly limit: number;
  readonly offset: number;
}

type DecodedCursor =
  | ({ readonly kind: 'search'; readonly query: SearchQuery } & SearchPosition)
  | { readonly kind: 'observed'; readonly limit: number; readonly observed: ObservedCursorState };

const INVALID_CURSOR_HINT =
  'Omit cursor and send latitude and longitude to start from the nearest gauge (or gauge_id with observed_hours for observed readings), or pass the nextCursor from the previous response unchanged.';

function parseObservedCursor(
  offset: number,
  limit: number,
  rest: Record<string, unknown>,
):
  | { readonly kind: 'observed'; readonly limit: number; readonly observed: ObservedCursorState }
  | undefined {
  const asObserved = observedCursorPayloadSchema.safeParse(rest);
  if (!asObserved.success || offset !== 0 || limit > MAX_OBSERVED_POINTS) return undefined;
  const { observed } = asObserved.data;
  const startMs = parseDateTime(observed.windowStart)?.epochMs;
  const endMs = parseDateTime(observed.windowEnd)?.epochMs;
  const beforeMs = parseDateTime(observed.before)?.epochMs;
  if (
    startMs !== undefined &&
    endMs !== undefined &&
    beforeMs !== undefined &&
    startMs < endMs &&
    endMs - startMs <= MAX_OBSERVED_HOURS * HOUR_MS &&
    beforeMs >= startMs &&
    beforeMs <= endMs
  ) {
    return { kind: 'observed', limit, observed };
  }
  return undefined;
}

/**
 * Decodes either a coordinate-search cursor or an observed-series cursor. Rejects foreign,
 * malformed, or over-cap tokens as `-32602` (`invalid_cursor`) before any upstream request.
 */
function readCursor(cursor: string, ctx: Context): DecodedCursor {
  const { offset, limit, ...rest } = decodeCursor(cursor, ctx);
  const asSearch = searchCursorPayloadSchema.safeParse(rest);
  if (asSearch.success && limit <= MAX_GAUGES) {
    return { kind: 'search', continued: true, offset, limit, query: asSearch.data.query };
  }
  const asObserved = parseObservedCursor(offset, limit, rest);
  if (asObserved) return asObserved;
  throw invalidCursor(cursor, INVALID_CURSOR_HINT);
}

/** Returns a decoded observed cursor when `cursor` is one; undefined for search or non-cursor tokens. */
function tryReadObservedCursor(cursor: string, ctx: Context) {
  try {
    const { offset, limit, ...rest } = decodeCursor(cursor, ctx);
    return parseObservedCursor(offset, limit, rest);
  } catch {
    return;
  }
}

const clampLimits = () => getServerConfig().clampLimits;

/**
 * Mode-aware `limit` input: optional so the handler applies default 10 (cap 500) on searches
 * and default 96 (cap 2,880) with `observed_hours`. When `NWS_CLAMP_LIMITS=false`, advertises
 * `maximum: 2880` and rejects over-cap values per mode via the root schema `.check()`.
 */
const riverLimitInput = z
  .number()
  .int()
  .min(1)
  .check((payload) => {
    if (payload.value > MAX_OBSERVED_POINTS && !clampLimits()) {
      payload.issues.push({
        code: 'too_big',
        origin: 'number',
        maximum: MAX_OBSERVED_POINTS,
        inclusive: true,
        input: payload.value,
      });
    }
  })
  .optional()
  .meta({
    get description() {
      const overCap = clampLimits()
        ? 'A larger limit is served at the cap and reported through requestedLimit and effectiveLimit.'
        : 'A larger limit is rejected.';
      return `Items per page: in a coordinate search, gauges per page (default ${DEFAULT_SEARCH_LIMIT}, at most ${MAX_GAUGES}); with gauge_id and observed_hours, observed readings per page (default ${DEFAULT_OBSERVED_LIMIT}, at most ${MAX_OBSERVED_POINTS}). ${overCap} totalCount still reports the full match count, so pass the returned nextCursor as cursor to reach the rest.`;
    },
    get maximum() {
      return clampLimits() ? Number.MAX_SAFE_INTEGER : MAX_OBSERVED_POINTS;
    },
  });

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });
const listIds = (gauges: readonly RiverGauge[]) => LIST.format(gauges.map((g) => g.gaugeId));

const NOT_ALL_CLEAR = 'That is not a forecast of no flooding.';
const IGNORED_OBSERVED_HOURS_NOTICE =
  'observed_hours applies only with gauge_id and was ignored for this coordinate search.';

/** Readings a day old that NWS still gives a category as if they were current. */
function staleNotice(gauges: readonly RiverGauge[]): string | undefined {
  const cutoffMs = Date.now() - STALE_MS;
  const stale = gauges.filter(
    ({ observed }) =>
      isCurrent(observed) &&
      observed.validTime !== null &&
      Date.parse(observed.validTime) < cutoffMs,
  );
  if (stale.length === 0) return;
  return stale.length === 1
    ? `The observation at ${listIds(stale)} is more than 24 hours old, though NWS has not marked it as not current.`
    : `The observations at ${listIds(stale)} are more than 24 hours old, though NWS has not marked them as not current.`;
}

/** Stages left out because the map service doesn't say what they are in. */
function stageUnitNotice(gauges: readonly RiverGauge[], where: string): string | undefined {
  const unknown = gauges.filter((gauge) => gauge.stageUnitUnknown);
  if (unknown.length === 0) return;
  return `NWS defines flood stages for ${listIds(unknown)}, but this source does not say whether they are levels or flows, so floodStages is null. ${where}`;
}

function describeArea({ latitude, longitude, radiusKm, forecastOnly }: SearchQuery): string {
  const scope = `within ${radiusKm} km of (${latitude}, ${longitude})`;
  return forecastOnly ? `${scope}, gauges with a current forecast only` : scope;
}

interface FloodingEntry {
  readonly fcstCategory: string | undefined;
  readonly gauge: NearbyGauge;
  readonly maxRank: number;
  readonly obsCategory: string | undefined;
}

/** Counts non-zero NWS floodCategory values across `gauges`, omitting `null`. */
function countFloodCategories(gauges: readonly NearbyGauge[]): {
  forecast: Record<string, number>;
  observed: Record<string, number>;
} {
  const obs = new Map<string, number>();
  const fcst = new Map<string, number>();
  for (const gauge of gauges) {
    if (gauge.observed.floodCategory !== null) {
      obs.set(gauge.observed.floodCategory, (obs.get(gauge.observed.floodCategory) ?? 0) + 1);
    }
    if (gauge.highestForecast.floodCategory !== null) {
      fcst.set(
        gauge.highestForecast.floodCategory,
        (fcst.get(gauge.highestForecast.floodCategory) ?? 0) + 1,
      );
    }
  }
  return {
    observed: Object.fromEntries(obs),
    forecast: Object.fromEntries(fcst),
  };
}

/** Gauges in minor/moderate/major flood, sorted by max severity desc, distance asc, gaugeId asc. */
function collectFlooding(
  gauges: readonly NearbyGauge[],
  { observedOnly = false } = {},
): FloodingEntry[] {
  const entries: FloodingEntry[] = [];
  for (const gauge of gauges) {
    const obsCat = gauge.observed.floodCategory;
    const obsRank = obsCat === null ? 0 : (FLOOD_SEVERITY.get(obsCat) ?? 0);
    const fcstCat = observedOnly ? null : gauge.highestForecast.floodCategory;
    const fcstRank = fcstCat === null ? 0 : (FLOOD_SEVERITY.get(fcstCat) ?? 0);
    const maxRank = Math.max(obsRank, fcstRank);
    if (maxRank === 0) continue;
    entries.push({
      gauge,
      maxRank,
      obsCategory: obsRank > 0 ? (obsCat ?? undefined) : undefined,
      fcstCategory: fcstRank > 0 ? (fcstCat ?? undefined) : undefined,
    });
  }
  entries.sort(
    (a, b) =>
      b.maxRank - a.maxRank ||
      a.gauge.distanceKm - b.gauge.distanceKm ||
      (a.gauge.gaugeId < b.gauge.gaugeId ? -1 : a.gauge.gaugeId > b.gauge.gaugeId ? 1 : 0),
  );
  return entries;
}

function formatFloodingEntry({ fcstCategory, gauge, obsCategory }: FloodingEntry): string {
  const status =
    obsCategory && fcstCategory
      ? obsCategory === fcstCategory
        ? `${obsCategory} observed and forecast`
        : `${obsCategory} observed, ${fcstCategory} forecast`
      : obsCategory
        ? `${obsCategory} observed`
        : `${fcstCategory} forecast`;
  return `${gauge.gaugeId} (${status}, ${gauge.distanceKm} km)`;
}

function formatFloodingList(entries: readonly FloodingEntry[]): string {
  const shown = entries.slice(0, MAX_FLOODING_LISTED).map(formatFloodingEntry);
  const rest = entries.length - shown.length;
  return rest > 0 ? `${shown.join('; ')}, and ${rest} more` : shown.join('; ');
}

function offPageFloodingNotice(
  matched: readonly NearbyGauge[],
  page: readonly NearbyGauge[],
): string | undefined {
  const onPage = new Set(page.map((gauge) => gauge.gaugeId));
  const flooding = collectFlooding(matched.filter((gauge) => !onPage.has(gauge.gaugeId)));
  if (flooding.length === 0) return;
  const lead =
    flooding.length === 1
      ? 'Flooding gauge not on this page'
      : `${flooding.length} flooding gauges not on this page`;
  return `${lead}: ${formatFloodingList(flooding)}.`;
}

function excludedFloodingNotice(gauges: readonly NearbyGauge[]): string | undefined {
  const excluded = gauges.filter((gauge) => !isCurrent(gauge.highestForecast));
  const flooding = collectFlooding(excluded, { observedOnly: true });
  if (flooding.length === 0) return;
  const lead =
    flooding.length === 1
      ? '1 gauge excluded by forecast_only is in observed flood without a current forecast'
      : `${flooding.length} gauges excluded by forecast_only are in observed flood without a current forecast`;
  return `${lead}: ${formatFloodingList(flooding)}.`;
}

/** What a page of search results owes beyond its gauges. */
function searchNotice(
  query: SearchQuery,
  position: SearchPosition,
  allGauges: readonly NearbyGauge[],
  matched: readonly NearbyGauge[],
  withForecastCount: number,
  page: readonly NearbyGauge[],
  hasMore: boolean,
): string | undefined {
  const { latitude, longitude, radiusKm, forecastOnly } = query;
  const inRange = allGauges.length;
  if (inRange === 0) {
    const wider =
      radiusKm < MAX_RADIUS_KM
        ? ` A larger radius_km, up to ${MAX_RADIUS_KM}, may reach a gauge.`
        : '';
    return `No NWS river gauges within ${radiusKm} km of (${latitude}, ${longitude}). NWS lists river gauges in the 50 states, DC, Puerto Rico, and the US Virgin Islands. This says nothing about flood risk here: check nws_search_alerts for active flood alerts.${wider}`;
  }
  const excludedNotice = forecastOnly ? excludedFloodingNotice(allGauges) : undefined;
  if (matched.length === 0) {
    return composeNotice(
      `None of the ${inRange} gauges within ${radiusKm} km has a current NWS forecast. ${NOT_ALL_CLEAR} Call again without forecast_only for observed levels.`,
      excludedNotice,
    );
  }
  if (page.length === 0) {
    return composeNotice(
      `The cursor points past the end of the ${matched.length} gauges in range. Call again without a cursor to restart from the nearest gauge.`,
      offPageFloodingNotice(matched, page),
      excludedNotice,
    );
  }

  let forecastNotice: string | undefined;
  if (!forecastOnly && withForecastCount === 0) {
    forecastNotice = `None of the ${inRange} gauges in range has a current NWS forecast. ${NOT_ALL_CLEAR}`;
  } else if (!page.some((gauge) => isCurrent(gauge.highestForecast))) {
    forecastNotice = `None of the gauges on this page has a current forecast; ${withForecastCount} of the ${inRange} in range do. Set forecast_only to true, without a cursor, to list only those.`;
  }
  return composeNotice(
    offPageFloodingNotice(matched, page),
    excludedNotice,
    forecastNotice,
    staleNotice(page),
    stageUnitNotice(page, 'Pass one as gauge_id to get its stages.'),
    hasMore
      ? `Returning ${page.length} of ${matched.length} gauges, nearest first${position.continued ? `, from number ${position.offset + 1}` : ''}. Pass nextCursor back as cursor for the next page.`
      : undefined,
  );
}

/** Why NWS's river API gave nothing, and when to ask it again. */
function describeFailure(failure: NwpsFailure): { again: string; why: string } {
  return failure.rateLimited
    ? {
        why: "NWS's river API has reached its limit of 10 requests in 5 minutes",
        again: `Call again in ${failure.retryAfterSec} seconds`,
      }
    : { why: "NWS's river API could not be read", again: 'Call again in a few minutes' };
}

/** What the missing or outdated forecast of one gauge doesn't mean. */
function noForecastNotice(highestForecast: RiverReading): string | undefined {
  if (isCurrent(highestForecast)) return;
  return highestForecast.main === null || highestForecast.floodCategory === 'out_of_service'
    ? `NWS has no current forecast for this gauge. ${NOT_ALL_CLEAR}`
    : `NWS marks this gauge's forecast as not current, so it has no current one. ${NOT_ALL_CLEAR}`;
}

/** What the forecast series shows about the highest value, or why there is no series. */
function seriesNotice(lookup: GaugeLookup & { source: 'nwps' }): string | undefined {
  const { series } = lookup;
  switch (series.status) {
    case 'not_requested':
      return;
    case 'none':
      return 'NWS returned no series for this forecast, so whether the river still rises at its end is not known.';
    case 'failed': {
      const { again, why } = describeFailure(series.failure);
      return `The forecast series is missing: ${why}. highestForecast is still from the gauge's record. ${again} for the series.`;
    }
    case 'read': {
      const outlook = forecastOutlook(series.series, Date.now());
      if (!outlook) return 'The forecast series holds no value still ahead.';
      const { highest, highestIs, lastTime } = outlook;
      const { issuedTime } = series.series;
      return composeNotice(
        !series.matchesRecord
          ? `NWS updates a gauge's record and its forecast series apart, and the two differ here: the series${issuedTime === null ? '' : `, issued ${issuedTime},`} peaks at ${highest.value} ${highest.unit} at ${highest.time}, unlike highestForecast. Use the series.`
          : undefined,
        highestIs === 'last'
          ? `The forecast is still rising at its last point (${lastTime}), so the crest may come later and higher than it reaches.`
          : undefined,
        highestIs === 'first'
          ? `The highest value ahead is the next forecast point: none is higher through ${lastTime}. Compare it with the latest observation to see whether the river rises to it.`
          : undefined,
      );
    }
  }
}

/** What one gauge's answer owes beyond the gauge. */
function gaugeNotice(lookup: GaugeLookup, includeObserved = false): string | undefined {
  const { gauge } = lookup;
  const sides = [gauge.observed, gauge.highestForecast];
  const common = [
    sides.some(({ floodCategory }) => floodCategory === 'out_of_service')
      ? 'This gauge is out of service, so any value shown is not current.'
      : undefined,
    noForecastNotice(gauge.highestForecast),
    staleNotice([gauge]),
  ];
  if (lookup.source === 'nwps') {
    if (lookup.observed.status === 'failed') {
      const { again, why } = describeFailure(lookup.observed.failure);
      if (lookup.series.status === 'failed') {
        return composeNotice(
          ...common,
          `The forecast and observed series are missing: ${why}. highestForecast is still from the gauge's record. ${again} for them.`,
        );
      }
      return composeNotice(
        ...common,
        seriesNotice(lookup),
        `The observed series is missing: ${why}. ${again} for it.`,
      );
    }
    return composeNotice(...common, seriesNotice(lookup));
  }

  const { again, why } = describeFailure(lookup.failure);
  const missing = includeObserved
    ? 'flood impacts, flood flows, record crest, forecast series, or observed series'
    : 'flood impacts, flood flows, record crest, or forecast series';
  return composeNotice(
    `${why}, so this answer is from the NWS map service, which can be up to about an hour behind and has no ${missing}. ${again} for them.`,
    ...common,
    stageUnitNotice([gauge], `${again} for them.`),
  );
}

function toReadingOutput(reading: RiverReading) {
  const { measure, level, levelUnit, flow, flowUnit, floodCategory, validTime } = reading;
  return { measure, level, levelUnit, flow, flowUnit, floodCategory, validTime };
}

function toGaugeOutput(gauge: RiverGauge) {
  const { highestForecast, position } = gauge;
  return {
    gaugeId: gauge.gaugeId,
    name: gauge.name,
    state: gauge.state,
    latitude: position?.latitude ?? null,
    longitude: position?.longitude ?? null,
    office: gauge.office,
    observed: toReadingOutput(gauge.observed),
    highestForecast: {
      ...toReadingOutput(highestForecast),
      issuedTime: highestForecast.issuedTime,
    },
    floodStages: gauge.floodStages,
    lowWaterThreshold: gauge.lowWaterThreshold,
  };
}

interface ObservedSeriesOutput {
  readonly flowUnit: string | null;
  readonly highest: HighestObserved | null;
  readonly levelUnit: string | null;
  readonly points: SeriesPoint[];
  readonly windowEnd: string;
  readonly windowStart: string;
}

function toDetailOutput(
  { detail, series }: GaugeLookup & { source: 'nwps' },
  observedSeries?: ObservedSeriesOutput | null,
) {
  const { timeZone: _timeZone, impacts, notes, ...fields } = detail;
  return {
    ...fields,
    impacts: [...impacts],
    notes: [...notes],
    forecastSeries:
      series.status === 'read'
        ? {
            levelUnit: series.series.levelUnit,
            flowUnit: series.series.flowUnit,
            points: [...series.series.points],
          }
        : null,
    ...(observedSeries !== undefined && { observedSeries }),
  };
}

/** Filters newest-first `windowPoints` to points strictly after `(before, skipAtBefore)`. */
function sliceAfterTieCursor(
  windowPoints: readonly SeriesPoint[],
  beforeMs: number,
  skipAtBefore: number,
): SeriesPoint[] {
  let skippedAtBefore = 0;
  const remaining: SeriesPoint[] = [];
  for (const point of windowPoints) {
    const timeMs = Date.parse(point.validTime);
    if (timeMs > beforeMs) continue;
    if (timeMs === beforeMs && skippedAtBefore < skipAtBefore) {
      skippedAtBefore += 1;
      continue;
    }
    remaining.push(point);
  }
  return remaining;
}

/** One gauge with its observed history window, paged newest-first with tie-safe cursors. */
async function readGaugeWithObserved(
  params: {
    readonly clamp: PageLimit['clamp'];
    readonly continued?: { readonly before: string; readonly skipAtBefore: number };
    readonly gaugeId: string;
    readonly hoursClampedFrom?: number | undefined;
    readonly limit: number;
    readonly windowEnd: string;
    readonly windowStart: string;
  },
  ctx: Context,
) {
  const { clamp, continued, gaugeId, hoursClampedFrom, limit, windowEnd, windowStart } = params;
  const lookup = await getNwpsService().getGauge(gaugeId, ctx, { includeObserved: true });
  const hoursNotice =
    hoursClampedFrom !== undefined
      ? `Requested observed_hours (${hoursClampedFrom}) exceeds the ${MAX_OBSERVED_HOURS}-hour (30-day) NWPS history limit; serving the last ${MAX_OBSERVED_HOURS} hours.`
      : undefined;

  if (lookup.source === 'map' || lookup.observed.status !== 'read') {
    const notice = composeNotice(hoursNotice, clamp?.notice, gaugeNotice(lookup, true));
    if (clamp) ctx.enrich({ ...clamp.fields });
    if (notice) ctx.enrich.notice(notice);
    return {
      gauges: [toGaugeOutput(lookup.gauge)],
      timeZone: lookup.timeZone ?? null,
      ...(lookup.source === 'nwps' && { detail: toDetailOutput(lookup, null) }),
    };
  }

  const { series: rawObserved } = lookup.observed;
  const windowStartMs = Date.parse(windowStart);
  const windowEndMs = Date.parse(windowEnd);
  const windowPoints = rawObserved.points.filter((point) => {
    const timeMs = Date.parse(point.validTime);
    return timeMs >= windowStartMs && timeMs <= windowEndMs;
  });
  const highest = highestObserved(rawObserved, windowPoints);
  const prevBeforeMs = continued ? Date.parse(continued.before) : undefined;
  const remaining =
    continued && prevBeforeMs !== undefined
      ? sliceAfterTieCursor(windowPoints, prevBeforeMs, continued.skipAtBefore)
      : windowPoints;
  const page = remaining.slice(0, limit);
  const lastPoint = remaining.length > page.length ? page.at(-1) : undefined;
  const hasMore = lastPoint !== undefined;

  let nextCursor: string | undefined;
  if (lastPoint !== undefined) {
    const nextBefore = lastPoint.validTime;
    const nextBeforeMs = Date.parse(nextBefore);
    const countOnPage = page.filter((point) => Date.parse(point.validTime) === nextBeforeMs).length;
    const nextSkipAtBefore =
      continued && prevBeforeMs === nextBeforeMs
        ? continued.skipAtBefore + countOnPage
        : countOnPage;
    const cursorUsgsId =
      lookup.detail.usgsId && USGS_GAUGE_ID.test(lookup.detail.usgsId)
        ? lookup.detail.usgsId
        : undefined;
    nextCursor = encodeCursor({
      offset: 0,
      limit,
      observed: {
        gaugeId: lookup.gauge.gaugeId,
        ...(cursorUsgsId !== undefined && cursorUsgsId !== lookup.gauge.gaugeId
          ? { usgsId: cursorUsgsId }
          : {}),
        windowStart,
        windowEnd,
        before: nextBefore,
        skipAtBefore: nextSkipAtBefore,
      },
    });
  }

  ctx.enrich({
    totalCount: windowPoints.length,
    shown: page.length,
    ...(nextCursor !== undefined && { nextCursor }),
    ...clamp?.fields,
  });

  let windowNotice: string | undefined;
  if (windowPoints.length === 0) {
    const windowHours = Math.round((windowEndMs - windowStartMs) / HOUR_MS);
    windowNotice =
      rawObserved.points.length > 0 && windowHours < MAX_OBSERVED_HOURS
        ? `No observed readings for ${lookup.gauge.gaugeId} between ${windowStart} and ${windowEnd}. Increase observed_hours (up to ${MAX_OBSERVED_HOURS}) to reach earlier readings.`
        : `NWS returned no observed readings for ${lookup.gauge.gaugeId} between ${windowStart} and ${windowEnd}.`;
  } else if (page.length === 0) {
    windowNotice =
      'No observed readings remain past the previous page in this window. Omit cursor to restart from the newest reading.';
  } else if (hasMore) {
    windowNotice = `Returning ${page.length} of ${windowPoints.length} observed readings in this window, newest first. Pass nextCursor back as cursor for older readings.`;
  }

  const notice = composeNotice(hoursNotice, clamp?.notice, gaugeNotice(lookup, true), windowNotice);
  if (notice) ctx.enrich.notice(notice);

  return {
    gauges: [toGaugeOutput(lookup.gauge)],
    timeZone: lookup.timeZone ?? null,
    detail: toDetailOutput(lookup, {
      windowStart,
      windowEnd,
      levelUnit: rawObserved.levelUnit,
      flowUnit: rawObserved.flowUnit,
      highest,
      points: page,
    }),
  };
}

/** The nearest gauges to a point, one page of them. */
async function searchArea(query: SearchQuery, position: SearchPosition, ctx: Context) {
  const { limit, offset } = position;
  const { gauges, timeZone } = await getNwpsService().findGauges(query, query.radiusKm, ctx);
  const withForecast = gauges.filter((gauge) => isCurrent(gauge.highestForecast));
  const matched = query.forecastOnly ? withForecast : gauges;
  const page = matched.slice(offset, offset + limit);
  const hasMore = offset + limit < matched.length;
  const floodCategoryCounts = countFloodCategories(matched);

  ctx.enrich({
    searchedArea: describeArea(query),
    totalCount: matched.length,
    withForecastCount: withForecast.length,
    shown: page.length,
    ...(hasMore && { nextCursor: encodeCursor({ offset: offset + limit, limit, query }) }),
  });
  return {
    notice: searchNotice(query, position, gauges, matched, withForecast.length, page, hasMore),
    output: {
      gauges: page.map((gauge) => ({
        ...toGaugeOutput(gauge),
        distanceKm: gauge.distanceKm,
        bearing: gauge.bearing,
      })),
      floodCategoryCounts,
      timeZone: timeZone ?? null,
    },
  };
}

export const getRiverForecastTool = tool('nws_get_river_forecast', {
  description:
    "Get river levels and official National Weather Service river forecasts: how high a river is, the highest level or flow forecast and when, the flood category of each, and the gauge's flood stages. Give latitude and longitude for the gauges nearby, nearest first, with flood category counts across the circle and a notice of any off-page flooding gauges; or gauge_id for one gauge with what floods at each level, the record crest, the forecast series, and optional recent observed history via observed_hours (up to 720 hours). Most gauges have observations but no forecast, which is not a forecast of no flooding.",
  annotations: { readOnlyHint: true },
  errors: [
    {
      reason: 'missing_input',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither gauge_id, a latitude and longitude pair, nor a cursor was provided',
      recovery: 'Provide gauge_id, or both latitude and longitude.',
      severity: 'notice',
    },
    {
      reason: 'gauge_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'NWS has no river gauge with this ID',
      recovery: 'Search by latitude and longitude to list the gauge IDs near a place.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      when: "NWS's river API limit of 10 requests in 5 minutes is reached, and the NWS map service can't answer for this gauge ID",
      recovery:
        'Wait the retryAfter seconds given, at most 5 minutes, then repeat the call. Gauge IDs from a search by latitude and longitude can be answered without the wait.',
      retryable: true,
      // Shared by every caller of the server, so it is the operator's to know about.
      severity: 'warning',
      thrownBy: 'service',
    },
  ],

  // `gaugeId` is the field this tool's own answer names the gauge in.
  inputAliases: {
    ...COORDINATE_ALIASES,
    gauge: 'gauge_id',
    gaugeId: 'gauge_id',
    lid: 'gauge_id',
  },
  input: z
    .object({
      latitude: z
        .number()
        .min(-90)
        .max(90)
        .optional()
        .describe(
          'Latitude of the point to search around. Use with longitude. Ignored when gauge_id or cursor is given.',
        ),
      longitude: z
        .number()
        .min(-180)
        .max(180)
        .optional()
        .describe(
          'Longitude of the point to search around. Use with latitude. Ignored when gauge_id or cursor is given.',
        ),
      radius_km: z
        .number()
        .positive()
        .max(MAX_RADIUS_KM)
        .default(50)
        .describe(`Search radius in kilometers (default 50, at most ${MAX_RADIUS_KM}).`),
      gauge_id: z
        .string()
        .optional()
        .meta({ pattern: GAUGE_ID_INPUT_PATTERN.source })
        .describe(
          'One gauge by its NWS gauge ID (e.g., "MWEC1") or USGS site number (e.g., "11466800"), any case. Adds what floods at each level, the record crest, and the forecast series.',
        ),
      forecast_only: z
        .boolean()
        .default(false)
        .describe(
          'In a search, list only gauges with a current NWS forecast. Most gauges report observations alone.',
        ),
      observed_hours: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          `With gauge_id, include recent observed readings from the last N hours (at least 1; values above ${MAX_OBSERVED_HOURS} are served as ${MAX_OBSERVED_HOURS} hours, about 30 days, with a notice), newest first, with the highest observed main value across the window. Ignored with a notice in coordinate searches.`,
        ),
      limit: riverLimitInput,
      cursor: z
        .string()
        .optional()
        .describe(
          "Opaque continuation token from a previous response's nextCursor. Continues either a coordinate search (carrying point, radius_km, forecast_only, and limit) or an observed_hours reading walk (carrying gauge, fixed window, and limit) when sent alone or with matching gauge_id (with or without observed_hours; mismatched gauge_id fails as invalid_cursor). Search cursors are ignored when gauge_id is given without observed_hours.",
        ),
    })
    .strict()
    .check((payload) => {
      if (clampLimits()) return;
      const { value } = payload;
      if (value.limit === undefined || value.limit <= MAX_GAUGES) return;
      const isSearch =
        normalizeGaugeId(value.gauge_id) === undefined && unsetIfBlank(value.cursor) === undefined;
      if (isSearch) {
        payload.issues.push({
          code: 'too_big',
          origin: 'number',
          maximum: MAX_GAUGES,
          inclusive: true,
          input: value.limit,
          path: ['limit'],
        });
      }
    }),

  output: z.object({
    gauges: z
      .array(riverGaugeSchema)
      .describe('Gauges nearest first in a search; the one asked for with gauge_id'),
    floodCategoryCounts: floodCategoryCountsSchema
      .optional()
      .describe(
        'Non-zero NWS floodCategory counts across all matched gauges (totalCount), observed and forecast separately. Coordinate searches only; omitted on gauge_id calls.',
      ),
    timeZone: z
      .string()
      .nullable()
      .describe(
        'IANA time zone of the searched point or of the gauge, in which the text gives local times; null when NWS gives none, and the text then uses UTC',
      ),
    detail: riverGaugeDetailSchema
      .optional()
      .describe(
        "The rest of the gauge's record. Present with gauge_id, unless NWS's river API could not be read, which notice then says; absent in a search.",
      ),
  }),

  enrichment: {
    searchedArea: z
      .string()
      .optional()
      .describe('The circle searched, and forecast_only when set. Searches only.'),
    totalCount: z
      .number()
      .optional()
      .describe(
        'Total matches before the page limit was applied: gauges in the circle (with forecast_only, those with a current forecast) on searches, or observed readings in the requested window with observed_hours — NOT the number on this page, which is shown. Omitted on plain gauge_id calls.',
      ),
    withForecastCount: z
      .number()
      .optional()
      .describe('Gauges in the circle with a current NWS forecast. Searches only.'),
    shown: z
      .number()
      .optional()
      .describe(
        'Number of gauges on this search page, or observed readings on this observed_hours page. Omitted on plain gauge_id calls.',
      ),
    nextCursor: z
      .string()
      .optional()
      .describe(
        'Opaque token for the next page of gauges or observed readings: pass it back as `cursor` on its own. Omitted on the last page.',
      ),
    requestedLimit: z
      .number()
      .optional()
      .describe(
        `The limit asked for, when it exceeded the per-page cap (${MAX_GAUGES} gauges on searches, ${MAX_OBSERVED_POINTS} readings with observed_hours); absent otherwise.`,
      ),
    effectiveLimit: z
      .number()
      .optional()
      .describe(
        'The page size applied instead of requestedLimit; continued pages keep it. Absent when the limit was within the cap.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        "What the values alone don't say: off-page or forecast_only-excluded flooding gauges, no gauge or no forecast here (never an all-clear), forecast trend cautions, an old observation, flood stages of unknown unit, observed_hours clamping or empty/unavailable observed series, what is missing when NWS's river API could not be read and when to call again, and how to reach the next page.",
      ),
  },

  enrichmentTrailer: {
    searchedArea: { label: 'Searched' },
    totalCount: { label: 'Total' },
    withForecastCount: { label: 'With A Current Forecast' },
    shown: { label: 'Returned' },
    nextCursor: { label: 'Next Cursor' },
    requestedLimit: { label: 'Requested Limit' },
    effectiveLimit: { label: 'Applied Limit' },
  },

  async handler(input, ctx) {
    const gaugeId = normalizeGaugeId(input.gauge_id);
    const observedHours = input.observed_hours;
    const cursor = unsetIfBlank(input.cursor);

    // Continue an observed cursor even when the caller repeats matching gauge_id without
    // observed_hours; otherwise plain gauge_id keeps existing precedence over search inputs/cursors.
    if (gaugeId !== undefined && observedHours === undefined) {
      if (cursor !== undefined) {
        const observedCursor = tryReadObservedCursor(cursor, ctx);
        if (observedCursor !== undefined) {
          if (
            gaugeId !== observedCursor.observed.gaugeId &&
            gaugeId !== observedCursor.observed.usgsId &&
            getNwpsService().canonicalCachedId(gaugeId) !== observedCursor.observed.gaugeId
          ) {
            throw invalidCursor(
              cursor,
              `This cursor continues observed readings for gauge ${observedCursor.observed.gaugeId}. Pass it as cursor on its own, with gauge_id "${observedCursor.observed.gaugeId}", or omit cursor to start a new query.`,
            );
          }
          return await readGaugeWithObserved(
            {
              gaugeId: observedCursor.observed.gaugeId,
              windowStart: observedCursor.observed.windowStart,
              windowEnd: observedCursor.observed.windowEnd,
              limit: observedCursor.limit,
              continued: {
                before: observedCursor.observed.before,
                skipAtBefore: observedCursor.observed.skipAtBefore,
              },
              clamp: undefined,
            },
            ctx,
          );
        }
      }
      const lookup = await getNwpsService().getGauge(gaugeId, ctx);
      const notice = gaugeNotice(lookup);
      if (notice) ctx.enrich.notice(notice);
      return {
        gauges: [toGaugeOutput(lookup.gauge)],
        timeZone: lookup.timeZone ?? null,
        ...(lookup.source === 'nwps' && { detail: toDetailOutput(lookup) }),
      };
    }

    if (cursor !== undefined) {
      const decoded = readCursor(cursor, ctx);
      if (decoded.kind === 'observed') {
        if (
          gaugeId !== undefined &&
          gaugeId !== decoded.observed.gaugeId &&
          gaugeId !== decoded.observed.usgsId &&
          getNwpsService().canonicalCachedId(gaugeId) !== decoded.observed.gaugeId
        ) {
          throw invalidCursor(
            cursor,
            `This cursor continues observed readings for gauge ${decoded.observed.gaugeId}. Pass it as cursor on its own, with gauge_id "${decoded.observed.gaugeId}", or omit cursor to start a new query.`,
          );
        }
        return await readGaugeWithObserved(
          {
            gaugeId: decoded.observed.gaugeId,
            windowStart: decoded.observed.windowStart,
            windowEnd: decoded.observed.windowEnd,
            limit: decoded.limit,
            continued: {
              before: decoded.observed.before,
              skipAtBefore: decoded.observed.skipAtBefore,
            },
            clamp: undefined,
          },
          ctx,
        );
      }

      // Search cursor sent alongside gauge_id + observed_hours is a wrong-mode token.
      if (gaugeId !== undefined) {
        throw invalidCursor(
          cursor,
          'This cursor continues a coordinate search, not observed readings. Omit cursor to start an observed_hours query for this gauge.',
        );
      }

      const { notice: pageNotice, output } = await searchArea(decoded.query, decoded, ctx);
      const ignoredNotice = observedHours !== undefined ? IGNORED_OBSERVED_HOURS_NOTICE : undefined;
      const notice = composeNotice(ignoredNotice, pageNotice);
      if (notice) ctx.enrich.notice(notice);
      return output;
    }

    if (gaugeId !== undefined && observedHours !== undefined) {
      const effectiveHours = Math.min(observedHours, MAX_OBSERVED_HOURS);
      const windowEndMs = Math.floor(Date.now() / 1000) * 1000;
      const windowStartMs = windowEndMs - effectiveHours * HOUR_MS;
      const pageLimit = clampPageLimit(
        input.limit ?? DEFAULT_OBSERVED_LIMIT,
        MAX_OBSERVED_POINTS,
        'nws_get_river_forecast',
        ctx,
      );
      return await readGaugeWithObserved(
        {
          gaugeId,
          windowStart: utcDateTime(windowStartMs),
          windowEnd: utcDateTime(windowEndMs),
          limit: pageLimit.effectiveLimit,
          clamp: pageLimit.clamp,
          hoursClampedFrom: observedHours > MAX_OBSERVED_HOURS ? observedHours : undefined,
        },
        ctx,
      );
    }

    const { latitude, longitude, radius_km: radiusKm, forecast_only: forecastOnly } = input;
    if (latitude === undefined || longitude === undefined) throw ctx.fail('missing_input');
    const pageLimit = clampPageLimit(
      input.limit ?? DEFAULT_SEARCH_LIMIT,
      MAX_GAUGES,
      'nws_get_river_forecast',
      ctx,
    );
    const search: SearchPosition & { query: SearchQuery } = {
      continued: false,
      offset: 0,
      limit: pageLimit.effectiveLimit,
      query: { latitude, longitude, radiusKm, forecastOnly },
    };

    const { notice: pageNotice, output } = await searchArea(search.query, search, ctx);
    if (pageLimit.clamp) ctx.enrich({ ...pageLimit.clamp.fields });
    const ignoredNotice = observedHours !== undefined ? IGNORED_OBSERVED_HOURS_NOTICE : undefined;
    const notice = composeNotice(ignoredNotice, pageLimit.clamp?.notice, pageNotice);
    if (notice) ctx.enrich.notice(notice);
    return output;
  },

  format: ({ detail, floodCategoryCounts, gauges, timeZone }) => {
    const count = gauges.length;
    const lines =
      count === 0
        ? ['No river gauges to list. The notice below says why.']
        : [`## ${count} River Gauge${count === 1 ? '' : 's'}`];
    lines.push(
      '',
      `Local times: ${timeZone === null ? 'none known, times are UTC' : escapeMarkdownInline(timeZone)}`,
    );
    if (floodCategoryCounts) lines.push('', ...floodCategoryCountsLines(floodCategoryCounts));
    for (const gauge of gauges) lines.push('', ...riverGaugeLines(gauge, timeZone));
    if (detail) lines.push(...riverGaugeDetailLines(detail, timeZone));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
