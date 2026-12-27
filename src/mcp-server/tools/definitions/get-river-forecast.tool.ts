/**
 * @fileoverview Tool: nws_get_river_forecast — observed river levels, official river
 * forecasts, and flood categories, for the gauges near a point or for one gauge.
 * @module mcp-server/tools/definitions/get-river-forecast
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { forecastOutlook } from '@/services/nwps/forecast-outlook.js';
import {
  type GaugeLookup,
  getNwpsService,
  type NearbyGauge,
  type NwpsFailure,
} from '@/services/nwps/nwps-service.js';
import { isCurrent } from '@/services/nwps/reading.js';
import type { RiverGauge, RiverReading } from '@/services/nwps/types.js';
import { COORDINATE_ALIASES } from '../coordinate-aliases.js';
import {
  clampPageLimit,
  composeNotice,
  invalidCursor,
  type PageLimit,
  pageLimitInput,
} from '../page-limit.js';
import {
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
/** The map service answers a circle this wide, about 2,000 gauges, in under 2 seconds. */
const MAX_RADIUS_KM = 500;
const STALE_MS = 24 * 60 * 60 * 1000;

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

interface SearchPosition {
  readonly continued: boolean;
  readonly limit: number;
  readonly offset: number;
}

const INVALID_CURSOR_HINT =
  'Omit cursor and send latitude and longitude to start from the nearest gauge, or pass the nextCursor from the previous response unchanged.';

/** The search a continuation token carries. Fails as `invalid_cursor` for one this tool never mints. */
function readCursor(cursor: string, ctx: Context): SearchPosition & { query: SearchQuery } {
  const { offset, limit, query } = decodeCursor(cursor, ctx);
  const parsed = searchQuerySchema.safeParse(query);
  if (!parsed.success || limit > MAX_GAUGES) throw invalidCursor(cursor, INVALID_CURSOR_HINT);
  return { continued: true, offset, limit, query: parsed.data };
}

const LIST = new Intl.ListFormat('en', { type: 'conjunction' });
const listIds = (gauges: readonly RiverGauge[]) => LIST.format(gauges.map((g) => g.gaugeId));

const NOT_ALL_CLEAR = 'That is not a forecast of no flooding.';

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

/** What a page of search results owes beyond its gauges. */
function searchNotice(
  query: SearchQuery,
  position: SearchPosition,
  found: { inRange: number; matched: number; withForecast: number },
  page: readonly NearbyGauge[],
  hasMore: boolean,
): string | undefined {
  const { latitude, longitude, radiusKm, forecastOnly } = query;
  const { inRange, matched, withForecast } = found;
  if (inRange === 0) {
    const wider =
      radiusKm < MAX_RADIUS_KM
        ? ` A larger radius_km, up to ${MAX_RADIUS_KM}, may reach a gauge.`
        : '';
    return `No NWS river gauges within ${radiusKm} km of (${latitude}, ${longitude}). NWS lists river gauges in the 50 states, DC, Puerto Rico, and the US Virgin Islands. This says nothing about flood risk here: check nws_search_alerts for active flood alerts.${wider}`;
  }
  if (matched === 0) {
    return `None of the ${inRange} gauges within ${radiusKm} km has a current NWS forecast. ${NOT_ALL_CLEAR} Call again without forecast_only for observed levels.`;
  }
  if (page.length === 0) {
    return `The cursor points past the end of the ${matched} gauges in range. Call again without a cursor to restart from the nearest gauge.`;
  }

  let forecastNotice: string | undefined;
  if (!forecastOnly && withForecast === 0) {
    forecastNotice = `None of the ${inRange} gauges in range has a current NWS forecast. ${NOT_ALL_CLEAR}`;
  } else if (!page.some((gauge) => isCurrent(gauge.highestForecast))) {
    forecastNotice = `None of the gauges on this page has a current forecast; ${withForecast} of the ${inRange} in range do. Set forecast_only to true, without a cursor, to list only those.`;
  }
  return composeNotice(
    forecastNotice,
    staleNotice(page),
    stageUnitNotice(page, 'Pass one as gauge_id to get its stages.'),
    hasMore
      ? `Returning ${page.length} of ${matched} gauges, nearest first${position.continued ? `, from number ${position.offset + 1}` : ''}. Pass nextCursor back as cursor for the next page.`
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
function gaugeNotice(lookup: GaugeLookup): string | undefined {
  const { gauge } = lookup;
  const sides = [gauge.observed, gauge.highestForecast];
  const common = [
    sides.some(({ floodCategory }) => floodCategory === 'out_of_service')
      ? 'This gauge is out of service, so any value shown is not current.'
      : undefined,
    noForecastNotice(gauge.highestForecast),
    staleNotice([gauge]),
  ];
  if (lookup.source === 'nwps') return composeNotice(...common, seriesNotice(lookup));

  const { again, why } = describeFailure(lookup.failure);
  return composeNotice(
    `${why}, so this answer is from the NWS map service, which can be up to about an hour behind and has no flood impacts, flood flows, record crest, or forecast series. ${again} for them.`,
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

function toDetailOutput({ detail, series }: GaugeLookup & { source: 'nwps' }) {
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

  ctx.enrich({
    searchedArea: describeArea(query),
    totalCount: matched.length,
    withForecastCount: withForecast.length,
    shown: page.length,
    ...(hasMore && { nextCursor: encodeCursor({ offset: offset + limit, limit, query }) }),
  });
  return {
    notice: searchNotice(
      query,
      position,
      { inRange: gauges.length, matched: matched.length, withForecast: withForecast.length },
      page,
      hasMore,
    ),
    output: {
      gauges: page.map((gauge) => ({
        ...toGaugeOutput(gauge),
        distanceKm: gauge.distanceKm,
        bearing: gauge.bearing,
      })),
      timeZone: timeZone ?? null,
    },
  };
}

export const getRiverForecastTool = tool('nws_get_river_forecast', {
  description:
    "Get river levels and official National Weather Service river forecasts: how high a river is, the highest level or flow forecast and when, the flood category of each, and the gauge's flood stages. Give latitude and longitude for the gauges nearby, nearest first, or gauge_id for one gauge with what floods at each level and the full forecast series. Most gauges have observations but no forecast, which is not a forecast of no flooding.",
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
  input: z.object({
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
    limit: pageLimitInput({
      cap: MAX_GAUGES,
      defaultLimit: 10,
      subject: 'Gauges per page',
      guidance:
        'totalCount still reports every gauge in range, so pass the returned nextCursor as cursor to reach the rest.',
    }),
    cursor: z
      .string()
      .optional()
      .describe(
        "Opaque continuation token from a previous response's nextCursor. It carries the point, radius_km, forecast_only, and page size, so those inputs apply to the first page only. Ignored when gauge_id is given.",
      ),
  }),

  output: z.object({
    gauges: z
      .array(riverGaugeSchema)
      .describe('Gauges nearest first in a search; the one asked for with gauge_id'),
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
        'Gauges in the circle before the page limit was applied (with forecast_only, those with a current forecast), NOT the number in this page, which is shown. Searches only.',
      ),
    withForecastCount: z
      .number()
      .optional()
      .describe('Gauges in the circle with a current NWS forecast. Searches only.'),
    shown: z.number().optional().describe('Number of gauges in this page. Searches only.'),
    nextCursor: z
      .string()
      .optional()
      .describe(
        'Opaque token for the next page of gauges: pass it back as `cursor` on its own. Omitted when this is the last page.',
      ),
    requestedLimit: z
      .number()
      .optional()
      .describe(
        `The limit asked for, when it exceeded the ${MAX_GAUGES}-gauge page cap; absent otherwise.`,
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
        "What the values alone don't say: no gauge or no forecast here (never an all-clear), a forecast still rising at its end or with nothing higher than its next point, an old observation, flood stages of unknown unit, what is missing when NWS's river API could not be read and when to call again, and how to reach the next page.",
      ),
  },

  enrichmentTrailer: {
    searchedArea: { label: 'Searched' },
    totalCount: { label: 'Gauges In Range' },
    withForecastCount: { label: 'With A Current Forecast' },
    shown: { label: 'Returned' },
    nextCursor: { label: 'Next Cursor' },
    requestedLimit: { label: 'Requested Limit' },
    effectiveLimit: { label: 'Applied Limit' },
  },

  async handler(input, ctx) {
    const gaugeId = normalizeGaugeId(input.gauge_id);
    if (gaugeId !== undefined) {
      const lookup = await getNwpsService().getGauge(gaugeId, ctx);
      const notice = gaugeNotice(lookup);
      if (notice) ctx.enrich.notice(notice);
      return {
        gauges: [toGaugeOutput(lookup.gauge)],
        timeZone: lookup.timeZone ?? null,
        ...(lookup.source === 'nwps' && { detail: toDetailOutput(lookup) }),
      };
    }

    const cursor = unsetIfBlank(input.cursor);
    let clamp: PageLimit['clamp'];
    let search: SearchPosition & { query: SearchQuery };
    if (cursor !== undefined) {
      search = readCursor(cursor, ctx);
    } else {
      const { latitude, longitude, radius_km: radiusKm, forecast_only: forecastOnly } = input;
      if (latitude === undefined || longitude === undefined) throw ctx.fail('missing_input');
      const pageLimit = clampPageLimit(input.limit, MAX_GAUGES, 'nws_get_river_forecast', ctx);
      clamp = pageLimit.clamp;
      search = {
        continued: false,
        offset: 0,
        limit: pageLimit.effectiveLimit,
        query: { latitude, longitude, radiusKm, forecastOnly },
      };
    }

    const { notice: pageNotice, output } = await searchArea(search.query, search, ctx);
    if (clamp) ctx.enrich({ ...clamp.fields });
    const notice = composeNotice(clamp?.notice, pageNotice);
    if (notice) ctx.enrich.notice(notice);
    return output;
  },

  format: ({ detail, gauges, timeZone }) => {
    const count = gauges.length;
    const lines =
      count === 0
        ? ['No river gauges to list. The notice below says why.']
        : [`## ${count} River Gauge${count === 1 ? '' : 's'}`];
    lines.push(
      '',
      `Local times: ${timeZone === null ? 'none known, times are UTC' : escapeMarkdownInline(timeZone)}`,
    );
    for (const gauge of gauges) lines.push('', ...riverGaugeLines(gauge, timeZone));
    if (detail) lines.push(...riverGaugeDetailLines(detail, timeZone));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
