/**
 * @fileoverview Tool: nws_get_forecast — retrieves weather forecast for US coordinates.
 * @module mcp-server/tools/definitions/get-forecast
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getNwsService } from '@/services/nws/nws-service.js';
import { COORDINATE_ALIASES } from '../coordinate-aliases.js';
import {
  cToF,
  formatDistanceKm,
  formatElevation,
  formatGust,
  formatTemp,
  formatTimestamp,
  fToC,
} from '../format-utils.js';
import {
  clampPageLimit,
  composeNotice,
  invalidCursor,
  type PageLimit,
  pageLimitInput,
} from '../page-limit.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/**
 * Forecast periods per page: the whole hourly feed (~156 periods, 7 days), which
 * NWS sends in one response. The page is applied in the handler so
 * `structuredContent` and `content[]` share the same bounded projection; the
 * pre-page total is surfaced via the `totalCount` enrichment field, and the
 * periods past the page are reachable through the `nextCursor` continuation
 * token rather than dropped.
 */
const MAX_PERIODS = 156;

/** Periods per page when `limit` is omitted: two days hourly, every 7-day period. */
const DEFAULT_PERIODS = 48;

/**
 * Grid age past which the forecast gets a stale notice. Several offices run a
 * ~12-hour forecast package cycle with gaps reaching ~16.6 h, so a 12 h bound
 * would fire in normal operation; 24 h is about twice the package cadence (the
 * ratio nws_get_observations uses against hourly reports) and means a missed
 * cycle.
 */
const STALE_UPDATE_MS = 24 * 3_600_000;

const INVALID_CURSOR_HINT =
  'Omit cursor to start from the first period, or pass the nextCursor from the previous response unchanged.';

/**
 * A page of the period array. `hourly` is the mode the token was minted in;
 * a 0.11.0 token carries none, and the page then reads the `hourly` input.
 */
interface PeriodWindow {
  hourly?: boolean | undefined;
  limit: number;
  offset: number;
}

/**
 * Decode a continuation token, before any request. A token this tool could not
 * have minted fails as InvalidParams (`invalid_cursor`), the same way a
 * malformed token fails inside `decodeCursor`. The page size is held to
 * MAX_PERIODS, as `paginateArray` held it, so a forged larger limit cannot widen
 * the page. The tool mints its own token (`encodeCursor` in the handler) because
 * `paginateArray` re-mints `{offset, limit}` only, which would drop the mode.
 */
function readCursor(cursor: string, ctx: Context): PeriodWindow {
  const { offset, limit, hourly } = decodeCursor(cursor, ctx);
  if (hourly !== undefined && typeof hourly !== 'boolean') {
    throw invalidCursor(cursor, INVALID_CURSOR_HINT);
  }
  return { offset, limit: Math.min(limit, MAX_PERIODS), hourly };
}

/**
 * Derive a period label from startTime when name is empty (hourly periods).
 * Renders in the forecast location's IANA zone, whatever the host TZ, so the
 * label agrees with the time range rendered below it.
 */
function periodLabel(name: string, startTime: string, timeZone: string): string {
  if (name) return name;
  return new Date(startTime).toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  });
}

/** A period's temperature in both units, with nothing converted unless NWS named the unit. */
function formatPeriodTemperature(temperature: number | null, unit: string | null): string {
  if (temperature === null) return '**Temperature:** not reported';
  if (unit === null) return `**${temperature}° (unit not reported)**`;
  return unit === 'F'
    ? `**${temperature}°F (${fToC(temperature)}°C)**`
    : `**${cToF(temperature)}°F (${temperature}°${escapeMarkdownInline(unit)})**`;
}

/**
 * The feels-like and wet-bulb globe segments of a period that carries them. The call asked for
 * these, so one with no value says so; one that is absent is explained in `notice` instead.
 */
function formatFeelsLike(period: {
  feelsLikeHighC?: number | null | undefined;
  feelsLikeLowC?: number | null | undefined;
  wetBulbGlobeHighC?: number | null | undefined;
}): string {
  const { feelsLikeLowC: low, feelsLikeHighC: high, wetBulbGlobeHighC: wetBulbGlobe } = period;
  const segments: string[] = [];
  if (low !== undefined && high !== undefined) {
    const range = [...new Set([formatTemp(low), formatTemp(high)])].filter((t) => t !== null);
    segments.push(` | **Feels Like:** ${range.join(' to ') || 'not reported'}`);
  }
  if (wetBulbGlobe !== undefined) {
    segments.push(` | **Wet-Bulb Globe High:** ${formatTemp(wetBulbGlobe) ?? 'not reported'}`);
  }
  return segments.join('');
}

/** A period's wind; a missing speed is named so, beside any direction or gust NWS does give. */
function formatPeriodWind(
  speed: string | null,
  direction: string,
  gustKmh: number | null | undefined,
): string {
  const gust = gustKmh != null ? formatGust(gustKmh) : '';
  if (speed === null) {
    if (!direction && !gust) return 'not reported';
    return [escapeMarkdownInline(direction), 'speed not reported', gust].filter(Boolean).join(', ');
  }
  return `${escapeMarkdownInline(speed)} ${escapeMarkdownInline(direction)}${gust && `, ${gust}`}`;
}

export const getForecastTool = tool('nws_get_forecast', {
  description:
    'Get the weather forecast for a US location. Returns either named 12-hour periods (default) or hourly breakdowns. location.fireWeatherZone names the fire weather zone at the point: for its fire weather forecast, call nws_get_office_discussion with location.office, product_type "FWF", and sections set to that code; some offices file no FWF.',
  annotations: { readOnlyHint: true },
  errors: [
    {
      reason: 'out_of_scope',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Coordinates fall outside US National Weather Service coverage',
      recovery:
        'Provide coordinates on land within US states or territories — NWS point forecasts do not cover marine areas.',
      // Caller coordinates outside coverage: a modeled outcome, logged at notice.
      severity: 'notice',
      // Raised by the NWS service layer's /points resolution with this reason,
      // not by a `ctx.fail` in this handler; the framework fills the hint.
      thrownBy: 'service',
    },
    {
      reason: 'marine_forecast_unsupported',
      code: JsonRpcErrorCode.NotFound,
      when: 'Coordinates fall in a marine area, where NWS publishes no point forecast',
      recovery:
        'Call nws_get_zone_forecast with the marine zone in the message for its text forecast of wind and seas; for a zone it serves no zone forecast for, its error names the nws_get_office_discussion call that usually returns one. For a land forecast, retry nws_get_forecast with coordinates on nearby land; for marine hazards, use nws_search_alerts (by point, or by the marine zone code in the message).',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'no_forecast_grid',
      code: JsonRpcErrorCode.NotFound,
      when: 'Coordinates are on land in a forecast zone NWS serves no forecast grid for (e.g., American Samoa, northern Northern Mariana Islands, or an unmapped Pacific office)',
      recovery:
        'Use nws_search_alerts with zone set to the forecast zone code in the message for active hazards at this location; NWS publishes no point forecast here.',
      severity: 'notice',
      thrownBy: 'service',
    },
  ],

  inputAliases: COORDINATE_ALIASES,
  input: z.object({
    include_amounts: z
      .boolean()
      .default(false)
      .describe(
        'Include every native quantitativePrecipitation, snowfallAmount, and iceAccumulation interval from the NWS grid. Applies to this call only, including cursor pages; units and interval strings remain as NWS sends them. Unavailable amounts are explained in notice while the forecast remains available.',
      ),
    include_gusts: z
      .boolean()
      .default(false)
      .describe(
        "Include each period's peak wind gust (windGustKmh) from the NWS grid's windGust layer; NWS forecast periods carry no gust field of their own. Applies to this call only, including cursor pages; one grid request serves every include_* flag in the call. Unavailable gusts are explained in notice while the forecast remains available.",
      ),
    include_sky_cover: z
      .boolean()
      .default(false)
      .describe(
        "Include each period's duration-weighted mean sky cover percent (skyCoverPct) from the NWS grid's skyCover layer; NWS forecast periods carry no numeric sky cover field of their own. Applies to this call only, including cursor pages; one grid request serves every include_* flag in the call. Unavailable sky cover is explained in notice while the forecast remains available.",
      ),
    include_feels_like: z
      .boolean()
      .default(false)
      .describe(
        "Include each period's lowest and highest feels-like temperature (feelsLikeLowC, feelsLikeHighC: wind chill in cold, heat index in heat) and highest wet-bulb globe temperature (wetBulbGlobeHighC, a measure of heat stress in direct sun) from the NWS grid; NWS forecast periods carry neither. Applies to this call only, including cursor pages; one grid request serves every include_* flag in the call. Unavailable values are explained in notice while the forecast remains available.",
      ),
    latitude: z.number().min(-90).max(90).describe('Latitude in decimal degrees (e.g., 47.6062).'),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .describe('Longitude in decimal degrees (e.g., -122.3321).'),
    hourly: z
      .boolean()
      .default(false)
      .describe(
        'If true, returns the hourly forecast (about 156 one-hour periods over 7 days, paged by limit) instead of 12-hour named periods (14 periods). Hourly includes dewpoint and relative humidity. Sets the mode of the first page; a cursor carries its own mode, so this is ignored when cursor is set.',
      ),
    limit: pageLimitInput({
      cap: MAX_PERIODS,
      defaultLimit: DEFAULT_PERIODS,
      subject: 'Forecast periods per page',
      guidance:
        'The default holds every 7-day period, or the first two days hourly; when periods remain, the response carries nextCursor; pass it back as cursor for them.',
    }),
    cursor: z
      .string()
      .optional()
      .describe(
        "Opaque continuation token from a previous response's nextCursor, to retrieve the next page of periods. Omit for the first page. The token carries the mode it was issued in (hourly or 7-day) and its page size, so the next page keeps both whatever hourly and limit are set to. Every call re-fetches the forecast, so consecutive periods are contiguous within one response; NWS reissues forecasts through the day, so a later call can window a regenerated period array.",
      ),
  }),

  output: z.object({
    precipitationAmounts: z
      .array(
        z
          .object({
            layer: z
              .enum(['quantitativePrecipitation', 'snowfallAmount', 'iceAccumulation'])
              .describe('Native grid amount layer name'),
            uom: z.string().nullable().describe('Native NWS layer unit, or null when omitted'),
            values: z
              .array(
                z
                  .object({
                    validTime: z.string().describe('Native ISO 8601 interval string, unchanged'),
                    value: z.number().nullable().describe('Native amount, or null when unreported'),
                  })
                  .describe('One native accumulation interval'),
              )
              .describe(
                'Every interval in this layer, including null measurements; empty when NWS publishes no intervals',
              ),
          })
          .describe('One present quantitative amount layer'),
      )
      .optional()
      .describe(
        'Present grid amount layers when requested and fetched successfully; missing layers are named in notice',
      ),
    amountsUpdateTime: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Native grid updateTime, distinct from forecast updateTime; null when omitted upstream and absent when amounts were not fetched',
      ),
    location: z
      .object({
        city: z
          .string()
          .describe(
            'Nearest named place NWS gives for the point; the point can lie outside it (see distanceFromCityKm)',
          ),
        state: z.string().describe('State or territory code of the named place (e.g., WA)'),
        office: z.string().describe('NWS Weather Forecast Office code'),
        timeZone: z.string().describe('IANA time zone'),
        forecastZone: z.string().describe('Forecast zone code for chaining to nws_search_alerts'),
        county: z.string().describe('County zone code for chaining to nws_search_alerts'),
        fireWeatherZone: z
          .string()
          .nullable()
          .describe(
            'Fire weather zone code (e.g., "CAZ288"), numbered separately from forecastZone, so the two can differ; pass it in sections to nws_get_office_discussion with this office and product_type "FWF" (some offices file no FWF; for the few zones a neighboring office files, the error of that call names the office), or as zone to nws_search_alerts for fire weather alerts (county finds every kind). Null when NWS names none for the point',
          ),
        distanceFromCityKm: z
          .number()
          .nullable()
          .describe(
            "Distance in km (to 0.1) from the named place's boundary to the requested point; 0 when the point is inside the place, null when NWS omits it",
          ),
        bearingFromCity: z
          .string()
          .nullable()
          .describe(
            '16-point compass direction from the named place to the requested point (e.g., "ENE"); null when distanceFromCityKm is 0 or NWS omits the distance or bearing',
          ),
        gridElevationM: z
          .number()
          .nullable()
          .describe(
            'Elevation in whole meters of the NWS forecast grid cell the periods describe, which can differ from the named place and the requested point; null when NWS omits it',
          ),
      })
      .describe('Resolved location metadata'),
    generatedAt: z
      .string()
      .describe(
        'When NWS generated this response (ISO 8601). It advances whenever NWS regenerates the response, even when the underlying data is unchanged; see updateTime for the data age.',
      ),
    updateTime: z
      .string()
      .nullable()
      .describe(
        'When the data this forecast was generated from was last updated (ISO 8601, as NWS sends it). A grid that stops updating keeps this time while generatedAt keeps advancing. Null when NWS omits it.',
      ),
    periods: z
      .array(
        z
          .object({
            name: z
              .string()
              .describe(
                'Period name (e.g., "Today", "Tonight"); in hourly mode, the weekday and start time in the location time zone (e.g., "Fri 6:00 AM")',
              ),
            startTime: z.string().describe('Period start (ISO 8601)'),
            endTime: z.string().describe('Period end (ISO 8601)'),
            temperature: z
              .number()
              .nullable()
              .describe(
                'Temperature value in temperatureUnit; null when NWS reports none, as for hours after its gridded data ends',
              ),
            temperatureUnit: z
              .string()
              .nullable()
              .describe('Temperature unit (F or C); null when NWS names none'),
            feelsLikeLowC: z
              .number()
              .nullable()
              .optional()
              .describe(
                "Lowest feels-like temperature in Celsius, to one decimal: the lowest NWS grid apparentTemperature among the grid intervals overlapping this period. It is the wind chill or heat index where one applies, otherwise the air temperature, and equals feelsLikeHighC in hourly mode. When the grid covers only part of the period, the value is from those hours, and notice says how many. Null when no overlapping interval has a value; absent unless include_feels_like is true and the grid's apparentTemperature layer was usable (notice names why not)",
              ),
            feelsLikeHighC: z
              .number()
              .nullable()
              .optional()
              .describe(
                'Highest feels-like temperature in Celsius, to one decimal, over the same hours as feelsLikeLowC; null or absent when it is',
              ),
            wetBulbGlobeHighC: z
              .number()
              .nullable()
              .optional()
              .describe(
                "Highest wet-bulb globe temperature in Celsius, to one decimal: the highest NWS grid wetBulbGlobeTemperature among the grid intervals overlapping this period. It measures heat stress in direct sun from temperature, humidity, wind, and sunlight, and is not comparable to feelsLikeHighC. When the grid covers only part of the period, the value is from those hours, and notice says how many. Null when no overlapping interval has a value; absent unless include_feels_like is true and the grid's wetBulbGlobeTemperature layer was usable (notice names why not; some offices publish none)",
              ),
            windSpeed: z
              .string()
              .nullable()
              .describe(
                'Wind speed (e.g., "10 mph"); null when NWS reports none, as for periods after its gridded wind data ends',
              ),
            windDirection: z
              .string()
              .describe('Wind direction (e.g., "NW"); empty when NWS gives none, as at 0 mph'),
            windGustKmh: z
              .number()
              .nullable()
              .optional()
              .describe(
                "Peak wind gust in whole km/h: the highest NWS grid windGust among the grid intervals overlapping this period, so a 12-hour period's value is its peak, not the gust at every hour. When the grid covers only part of the period, the value is from those hours, and notice says how many. Null when no overlapping interval has a value; absent unless include_gusts is true and the grid's gust layer was usable (notice names why not)",
              ),
            shortForecast: z
              .string()
              .describe('Brief forecast (e.g., "Mostly Sunny"); empty when NWS gives none'),
            detailedForecast: z
              .string()
              .describe(
                'Full narrative forecast; empty when NWS gives none, as for hourly periods',
              ),
            precipChancePct: z
              .number()
              .nullable()
              .describe('Probability of precipitation in percent (0-100)'),
            skyCoverPct: z
              .number()
              .nullable()
              .optional()
              .describe(
                "Duration-weighted mean sky cover in whole percent across overlapping non-null NWS grid skyCover intervals, so a 12-hour period's value is its duration-weighted mean across those intervals, not the sky cover at every hour. When the grid covers only part of the period, the value is from those hours, and notice says how many. Null when no overlapping interval has a value; absent unless include_sky_cover is true and the grid's skyCover layer was usable (notice names why not)",
              ),
            dewpointC: z.number().nullable().describe('Dewpoint in Celsius (hourly only)'),
            relativeHumidityPct: z
              .number()
              .nullable()
              .describe('Relative humidity in percent (0-100, hourly only)'),
          })
          .describe('Single forecast period with time range, conditions, and narrative'),
      )
      .describe('Forecast periods'),
  }),

  // Result-set context for the agent — shown/total period counts and mode echo
  // so agents know forecast granularity and whether the period set was capped,
  // without re-deriving from the array. generatedAt and updateTime already live
  // in output; not duplicated here.
  enrichment: {
    totalCount: z
      .number()
      .describe(
        'Total forecast periods available upstream before the page window was applied — NOT the number in this page, which is shown. Compare it against shown to tell whether periods were withheld.',
      ),
    shown: z
      .number()
      .describe("Number of forecast periods in this page, at most the page's limit."),
    mode: z.string().describe('Forecast mode: "hourly" or "7-day"'),
    nextCursor: z
      .string()
      .optional()
      .describe(
        'Opaque token for the next page of periods — pass it back as `cursor`; it carries this forecast mode (hourly or 7-day). Omitted when this is the last page.',
      ),
    requestedLimit: z
      .number()
      .optional()
      .describe(
        `The limit asked for, when it exceeded the ${MAX_PERIODS}-period page cap; absent otherwise.`,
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
        'Guidance when the requested limit exceeded the page cap, forecast data was last updated more than 24 hours ago, periods remain or the cursor points past the end, requested amount data or layers are unavailable, requested wind gusts are unavailable, requested sky cover is unavailable, requested feels-like or wet-bulb globe temperatures are unavailable, or a requested grid value covers only part of its period.',
      ),
  },

  enrichmentTrailer: {
    totalCount: { label: 'Total Periods' },
    shown: { label: 'Periods' },
    mode: { label: 'Mode' },
    nextCursor: { label: 'Next Cursor' },
    requestedLimit: { label: 'Requested Limit' },
    effectiveLimit: { label: 'Applied Limit' },
  },

  async handler(input, ctx) {
    // A blank cursor (form clients) is the first page. A token minted in one mode
    // continues in it whatever `hourly` says; a 0.11.0 token has no mode and reads
    // `hourly`.
    const token = unsetIfBlank(input.cursor);
    const cursor = token === undefined ? undefined : readCursor(token, ctx);
    const hourly = cursor?.hourly ?? input.hourly;
    const mode = hourly ? 'hourly' : '7-day';

    const service = getNwsService();
    const layers = {
      amounts: input.include_amounts,
      gusts: input.include_gusts,
      skyCover: input.include_sky_cover,
      feelsLike: input.include_feels_like,
    };
    const result =
      layers.amounts || layers.gusts || layers.skyCover || layers.feelsLike
        ? await service.getForecast(input.latitude, input.longitude, hourly, ctx, layers)
        : await service.getForecast(input.latitude, input.longitude, hourly, ctx);

    const allPeriods = result.forecast.periods;
    const totalCount = allPeriods.length;

    // One window over the fetched array feeds both the returned `periods`
    // (structuredContent) and format() (issue #23). The cursor reaches the
    // periods past it (issue #27) and carries its own page size, held to
    // MAX_PERIODS in readCursor; only a first page's limit is clamped and disclosed.
    const offset = cursor?.offset ?? 0;
    const { effectiveLimit: limit, clamp }: PageLimit = cursor
      ? { effectiveLimit: cursor.limit }
      : clampPageLimit(input.limit, MAX_PERIODS, 'nws_get_forecast', ctx);
    const items = allPeriods.slice(offset, offset + limit);
    const nextCursor =
      offset + limit < totalCount
        ? encodeCursor({ offset: offset + limit, limit, hourly })
        : undefined;

    ctx.enrich({
      totalCount,
      shown: items.length,
      mode,
      ...(nextCursor ? { nextCursor } : {}),
      ...clamp?.fields,
    });

    // A grid whose office stops updating keeps its updateTime while generatedAt
    // keeps advancing, so only updateTime tells a stale forecast apart.
    const { updateTime } = result.forecast;
    const updateAgeMs = updateTime === null ? undefined : Date.now() - Date.parse(updateTime);
    const staleNotice =
      updateAgeMs !== undefined && updateAgeMs > STALE_UPDATE_MS
        ? `Forecast data was last updated ${Math.round(updateAgeMs / 360_000) / 10}h ago — NWS may have stopped updating this grid, so these periods may be out of date.`
        : undefined;

    let pagingNotice: string | undefined;
    if (nextCursor) {
      const lead = cursor
        ? `Returning ${items.length} more of ${totalCount} forecast periods.`
        : `Returning the first ${items.length} of ${totalCount} forecast periods to bound response size.`;
      pagingNotice = `${lead} Pass nextCursor back as cursor for the next window. Periods are contiguous within one response; NWS reissues forecasts through the day, so a later call can window a regenerated array.`;
    } else if (cursor && items.length === 0) {
      const restart = hourly
        ? 'Call again with hourly: true and no cursor to restart from the first hourly period.'
        : 'Call again with no cursor and hourly omitted or false to restart from the first 7-day period.';
      pagingNotice = `The cursor points past the end of this ${mode} forecast's ${totalCount} periods. ${restart}`;
    }

    const partial = items.flatMap(({ name, startTime, partialCoverage }) =>
      (partialCoverage ?? []).map(
        ({ coveredHours, fields, periodHours }) =>
          `${fields} for ${periodLabel(name, startTime, result.location.timeZone)} (${coveredHours} of ${periodHours} hours)`,
      ),
    );
    const partialNotice =
      partial.length > 0
        ? `Some values cover only part of their period, the hours the NWS grid has: ${partial.join(', ')}.`
        : undefined;

    const notice = composeNotice(
      clamp?.notice,
      staleNotice,
      pagingNotice,
      result.amountsNotice,
      result.gustsNotice,
      result.skyCoverNotice,
      result.feelsLikeNotice,
      partialNotice,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      ...(result.precipitationAmounts !== undefined
        ? {
            precipitationAmounts: result.precipitationAmounts,
            amountsUpdateTime: result.amountsUpdateTime,
          }
        : {}),
      location: result.location,
      generatedAt: result.forecast.generatedAt,
      updateTime,
      periods: items.map((p) => ({
        name: periodLabel(p.name, p.startTime, result.location.timeZone),
        startTime: p.startTime,
        endTime: p.endTime,
        temperature: p.temperature,
        temperatureUnit: p.temperatureUnit,
        ...(p.feelsLikeLowC !== undefined ? { feelsLikeLowC: p.feelsLikeLowC } : {}),
        ...(p.feelsLikeHighC !== undefined ? { feelsLikeHighC: p.feelsLikeHighC } : {}),
        ...(p.wetBulbGlobeHighC !== undefined ? { wetBulbGlobeHighC: p.wetBulbGlobeHighC } : {}),
        windSpeed: p.windSpeed,
        windDirection: p.windDirection,
        ...(p.windGustKmh !== undefined ? { windGustKmh: p.windGustKmh } : {}),
        shortForecast: p.shortForecast,
        detailedForecast: p.detailedForecast,
        precipChancePct: p.probabilityOfPrecipitation.value,
        ...(p.skyCoverPct !== undefined ? { skyCoverPct: p.skyCoverPct } : {}),
        dewpointC: p.dewpoint.value != null ? Math.round(p.dewpoint.value * 10) / 10 : null,
        relativeHumidityPct:
          p.relativeHumidity.value != null ? Math.round(p.relativeHumidity.value * 10) / 10 : null,
      })),
    };
  },

  format: (result) => {
    const loc = result.location;
    const time = (value: string) => escapeMarkdownInline(formatTimestamp(value, loc.timeZone));
    // An unreadable city or state arrives as "", so the heading names only the parts NWS gave.
    const placeParts = [loc.city, loc.state].filter((part) => part !== '');
    const place =
      placeParts.length > 0 ? placeParts.map(escapeMarkdownInline).join(', ') : 'an unnamed place';
    // A point inside the place (distance 0) or with no distance reads as the place itself.
    const heading =
      loc.distanceFromCityKm !== null && loc.distanceFromCityKm > 0
        ? `## Forecast ${formatDistanceKm(loc.distanceFromCityKm)} ${loc.bearingFromCity === null ? 'from' : `${loc.bearingFromCity} of`} ${place}`
        : `## Forecast for ${place}`;
    const elevation =
      loc.gridElevationM === null
        ? ''
        : ` | **Grid Elevation:** ${formatElevation(loc.gridElevationM)}`;
    const fireZone =
      loc.fireWeatherZone === null
        ? ''
        : ` | **Fire Weather Zone:** ${escapeMarkdownInline(loc.fireWeatherZone)}`;
    const lines = [
      heading,
      `**Office:** ${escapeMarkdownInline(loc.office)} | **Time Zone:** ${escapeMarkdownInline(loc.timeZone)} | **Forecast Zone:** ${escapeMarkdownInline(loc.forecastZone)} | **County Zone:** ${escapeMarkdownInline(loc.county)}${fireZone}${elevation}`,
      `**Generated:** ${time(result.generatedAt)} | **Updated:** ${result.updateTime === null ? 'not reported' : time(result.updateTime)}`,
      '',
    ];

    if (result.periods.length === 0) {
      lines.push('No forecast periods available for this location.');
    }

    for (const p of result.periods) {
      const precip = p.precipChancePct != null ? ` | **Precip:** ${p.precipChancePct}%` : '';
      const skyCover = p.skyCoverPct != null ? ` | **Sky Cover:** ${p.skyCoverPct}%` : '';
      const humidity =
        p.relativeHumidityPct != null ? ` | **Humidity:** ${p.relativeHumidityPct}%` : '';
      const dew =
        p.dewpointC != null ? ` | **Dewpoint:** ${cToF(p.dewpointC)}°F (${p.dewpointC}°C)` : '';
      const conditions = p.shortForecast ? ` — ${escapeMarkdownInline(p.shortForecast)}` : '';

      lines.push(`### ${escapeMarkdownInline(p.name)}${conditions}`);
      lines.push(`_${time(p.startTime)} → ${time(p.endTime)}_`);
      lines.push(
        `${formatPeriodTemperature(p.temperature, p.temperatureUnit)}${formatFeelsLike(p)} | **Wind:** ${formatPeriodWind(p.windSpeed, p.windDirection, p.windGustKmh)}${precip}${skyCover}${humidity}${dew}`,
      );
      if (p.detailedForecast) {
        lines.push(escapeMarkdownInline(p.detailedForecast));
      }
      lines.push('');
    }

    if (result.precipitationAmounts !== undefined) {
      if (result.amountsUpdateTime === undefined)
        throw new Error('Precipitation amounts require amountsUpdateTime (a timestamp or null).');
      lines.push(
        `## Precipitation Amounts`,
        `**Amounts Updated:** ${result.amountsUpdateTime === null ? 'null' : escapeMarkdownInline(result.amountsUpdateTime)}`,
      );
      for (const layer of result.precipitationAmounts) {
        lines.push(
          `### ${layer.layer}`,
          `**Unit:** ${layer.uom === null ? 'null' : escapeMarkdownInline(layer.uom)}`,
        );
        if (layer.values.length === 0) lines.push('Intervals: []');
        for (const interval of layer.values)
          lines.push(
            `${escapeMarkdownInline(interval.validTime)}: ${interval.value === null ? 'null' : interval.value}`,
          );
      }
      if (result.precipitationAmounts.length === 0) lines.push('Layers: []');
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
