/**
 * @fileoverview Tool: nws_get_observation_history — pages back through a station's recent observations.
 * @module mcp-server/tools/definitions/get-observation-history
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getNwsService } from '@/services/nws/nws-service.js';
import { DATE_TIME_INPUT_PATTERN, parseDateTime } from '../date-time.js';
import {
  formatAltimeter,
  formatCloudLayers,
  formatPrecipitation,
  formatRawReport,
  formatSeaLevelPressure,
  formatTemp,
  formatTimestamp,
  formatVisibility,
  formatWind,
  roundTenth,
  roundValue,
} from '../format-utils.js';
import {
  clampPageLimit,
  composeNotice,
  invalidCursor,
  type PageLimit,
  pageLimitInput,
} from '../page-limit.js';
import { checkRetention } from '../retention.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/**
 * Observations per page: one under the 500 NWS's observation list serves per
 * request, since each request asks for one record past the page.
 */
const MAX_LIMIT = 499;

/**
 * The station-ID shape advertised as a JSON Schema `pattern` (issue #54), applied
 * by a validating client to the raw value. It admits surrounding whitespace, which
 * the handler trims; a malformed ID stays the service's station_not_found.
 */
export const HISTORY_STATION_ID_INPUT_PATTERN = /^\s*[A-Za-z0-9]+\s*$/;

/**
 * What a continuation token carries: the first page's window and applied page
 * size, with `end` moved to the oldest observation already returned. NWS treats
 * `end` as exclusive and observations are keyed by timestamp, so the next page
 * starts at the observation just older than the last one returned.
 */
interface HistoryWindow {
  end?: string | undefined;
  limit: number;
  start?: string | undefined;
}

/**
 * Mint the token that continues `window` from before `end`. `offset` is there only
 * because the framework's cursor shape requires it; this cursor is keyed by time.
 */
function mintCursor(window: HistoryWindow, end: string): string {
  return encodeCursor({
    offset: 0,
    limit: window.limit,
    end,
    ...(window.start ? { start: window.start } : {}),
  });
}

/**
 * Decode a continuation token back into its window. A token that is not one
 * this tool minted fails as InvalidParams (`invalid_cursor`) before any request,
 * the same way a malformed token fails inside `decodeCursor`.
 */
function readCursor(cursor: string, ctx: Context): HistoryWindow {
  const { limit, end, start } = decodeCursor(cursor, ctx);
  const endTime = typeof end === 'string' ? parseDateTime(end) : undefined;
  const startTime = typeof start === 'string' ? parseDateTime(start) : undefined;
  if (
    limit > MAX_LIMIT ||
    endTime === undefined ||
    (start !== undefined && (startTime === undefined || startTime.epochMs >= endTime.epochMs))
  ) {
    throw invalidCursor(
      cursor,
      'Omit cursor to start from the latest observation, or pass the nextCursor from the previous response unchanged.',
    );
  }
  return { limit, end: endTime.text, start: startTime?.text };
}

/** The caller's window in words, for a notice. */
function describeWindow(start: string | undefined, end: string | undefined): string {
  if (start && end) return `between ${start} and ${end}`;
  if (start) return `since ${start}`;
  return `before ${end}`;
}

/** A table cell for a value the station did not report. */
const MISSING = '—';

export const getObservationHistoryTool = tool('nws_get_observation_history', {
  description:
    "Get a station's recent observation history, newest first — the trend behind the single latest reading nws_get_observations returns (is pressure falling, is the wind picking up). NWS keeps about the last 7 days per station, and a busy airport station reports as often as every 5 minutes, so a day can run past 100 observations: narrow with start (inclusive) and end (exclusive), and page back to older observations with nextCursor. Takes a station ID; use nws_find_stations to find one near a coordinate.",
  annotations: { readOnlyHint: true },
  errors: [
    {
      reason: 'station_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Station ID is malformed or does not exist in the NWS network',
      recovery: 'Use nws_find_stations to discover valid station IDs near a coordinate.',
      severity: 'notice',
      // Raised by the NWS service layer, which rejects a malformed ID before any
      // request and classifies the station record's 404 first; the framework fills the hint.
      thrownBy: 'service',
    },
    {
      reason: 'invalid_time_window',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start or end is not a valid ISO 8601 date-time with seconds and an offset, or start is not before end',
      recovery:
        'Pass start and end as ISO 8601 date-times with seconds and an offset (e.g., "2026-09-30T14:00:00Z" or "2026-09-30T07:00:00-07:00") with start before end, or omit both for the latest observations.',
      severity: 'notice',
    },
  ],

  // The field nws_get_observations' answer names the station in.
  inputAliases: { station: 'station_id' },
  input: z.object({
    station_id: z
      .string()
      .trim()
      .min(1)
      .meta({ pattern: HISTORY_STATION_ID_INPUT_PATTERN.source })
      .describe(
        'Observation station ID (e.g., "KSEA"), case-insensitive. Use nws_find_stations to discover station IDs near a coordinate.',
      ),
    start: z
      .string()
      .optional()
      .meta({ pattern: DATE_TIME_INPUT_PATTERN.source })
      .describe(
        'Earliest observation time to include (inclusive), as an ISO 8601 date-time with seconds and an offset (e.g., "2026-09-30T00:00:00Z" or "2026-09-29T17:00:00-07:00"). Omit to reach back as far as NWS keeps, about 7 days; an earlier start returns what is left of the window, and notice says so.',
      ),
    end: z
      .string()
      .optional()
      .meta({ pattern: DATE_TIME_INPUT_PATTERN.source })
      .describe(
        'Time to stop before (exclusive), in the same format as start. Omit to start from the most recent observation.',
      ),
    limit: pageLimitInput({
      cap: MAX_LIMIT,
      defaultLimit: 24,
      subject: 'Observations per page, newest first',
      guidance:
        'When older observations remain in the window, the response carries nextCursor; pass it back as cursor for them.',
    }),
    cursor: z
      .string()
      .optional()
      .describe(
        "Opaque continuation token from a previous response's nextCursor. Omit for the first page. It carries that query's start, end, and applied limit, so those inputs apply to the first page only. Each page continues from just before the oldest observation of the one before it, so pages neither repeat nor skip an observation.",
      ),
  }),

  output: z.object({
    stationId: z.string().describe('Observation station ID, uppercased'),
    stationName: z.string().describe('Station name'),
    timeZone: z.string().nullable().describe('Station time zone when known'),
    observations: z
      .array(
        z
          .object({
            timestamp: z.string().describe('Observation time (ISO 8601)'),
            textDescription: z
              .string()
              .describe('Conditions summary (e.g., "Mostly Cloudy"); empty when not reported'),
            temperatureC: z
              .number()
              .nullable()
              .describe('Temperature in Celsius, to one decimal (e.g., 8.3)'),
            dewpointC: z.number().nullable().describe('Dewpoint in Celsius, to one decimal'),
            windSpeedKmh: z.number().nullable().describe('Wind speed in km/h'),
            windDirectionDeg: z.number().nullable().describe('Wind direction in degrees (0-360)'),
            windGustKmh: z.number().nullable().describe('Wind gust in km/h'),
            barometricPressurePa: z
              .number()
              .nullable()
              .describe(
                'Altimeter setting in Pascals: on METAR stations the A group, in hundredths of inHg (A3013 → 102030 Pa); stations in other networks, such as CWOP, fill it with their own reading. Not sea-level pressure (seaLevelPressurePa) — the two differ by several hPa at high-elevation stations.',
              ),
            seaLevelPressurePa: z
              .number()
              .nullable()
              .describe(
                'Sea-level pressure in Pascals, from the SLP remark of an hourly METAR (SLP129 → 1012.9 hPa, 101290 Pa). Null on 5-minute records and whenever NWS sends none. Read a pressure trend from one of the two fields, never a mix.',
              ),
            visibilityM: z.number().nullable().describe('Visibility in meters'),
            relativeHumidityPct: z
              .number()
              .nullable()
              .describe('Relative humidity in percent (0-100)'),
            heatIndexC: z.number().nullable().describe('Heat index in Celsius, to one decimal'),
            windChillC: z.number().nullable().describe('Wind chill in Celsius, to one decimal'),
            precipitationLastHourMm: z
              .number()
              .nullable()
              .describe(
                'Precipitation in the past hour in mm, to 0.1 mm. 0 is a trace (under 0.01 in), not a dry hour; null means no amount was reported, the usual value for a dry hour and on 5-minute reports.',
              ),
            precipitationLast3HoursMm: z
              .number()
              .nullable()
              .describe(
                'Precipitation in the past 3 hours in mm, to 0.1 mm, carried by the hourly reports nearest 03, 09, 15, and 21 UTC. 0 is a trace (under 0.01 in); null means no amount was reported.',
              ),
            precipitationLast6HoursMm: z
              .number()
              .nullable()
              .describe(
                'Precipitation in the past 6 hours in mm, to 0.1 mm, carried by the hourly reports nearest 00, 06, 12, and 18 UTC. 0 is a trace (under 0.01 in); null means no amount was reported.',
              ),
            cloudLayers: z
              .array(
                z
                  .object({
                    amount: z.string().describe('Cloud cover (e.g., "FEW", "SCT", "BKN", "OVC")'),
                    baseM: z.number().nullable().describe('Cloud base height in meters'),
                  })
                  .describe('Single cloud layer with cover amount and base height'),
              )
              .describe('Cloud layer information'),
            rawMessage: z
              .string()
              .describe(
                'Raw report exactly as NWS received it from the station, a METAR on airport stations; empty when NWS sends none. It can carry values NWS did not decode, which the fields above report as null.',
              ),
          })
          .describe('One observation; a measurement the station did not report is null, never 0'),
      )
      .describe('Observations in the window, newest first'),
  }),

  // Result-set context for the agent. NWS reports no total for a window, so the
  // page reports what it returned and whether older observations remain — no totalCount.
  enrichment: {
    shown: z.number().describe('Number of observations returned in this page'),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when older observations remain in the window past this page; continue with nextCursor.',
      ),
    cap: z.number().optional().describe('The page limit this page holds, when truncated is true'),
    nextCursor: z
      .string()
      .optional()
      .describe(
        'Opaque token for the next, older page — pass it back as cursor. Present only when older observations remain in the window; omitted on the last page.',
      ),
    requestedLimit: z
      .number()
      .optional()
      .describe(
        `The limit asked for, when it exceeded the ${MAX_LIMIT}-observation page cap; absent otherwise.`,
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
        'Guidance when the requested limit exceeded the page cap, when the window starts before the 7 days or so NWS keeps and earlier observations may be missing from it, when the window held no observations, or when older observations remain beyond this page.',
      ),
  },

  enrichmentTrailer: {
    shown: { label: 'Returned' },
    truncated: { label: 'Page Full' },
    cap: { label: 'Page Limit' },
    nextCursor: { label: 'Next Cursor' },
    requestedLimit: { label: 'Requested Limit' },
    effectiveLimit: { label: 'Applied Limit' },
  },

  async handler(input, ctx) {
    const cursor = unsetIfBlank(input.cursor);
    let window: HistoryWindow;
    let clamp: PageLimit['clamp'];
    if (cursor) {
      window = readCursor(cursor, ctx);
    } else {
      const start = unsetIfBlank(input.start);
      const end = unsetIfBlank(input.end);
      const startTime = start === undefined ? undefined : parseDateTime(start);
      const endTime = end === undefined ? undefined : parseDateTime(end);
      for (const [field, value, time] of [
        ['start', start, startTime],
        ['end', end, endTime],
      ] as const) {
        if (value !== undefined && time === undefined) {
          throw ctx.fail(
            'invalid_time_window',
            `${field} "${value}" is not a valid ISO 8601 date-time with seconds and an offset (e.g., "2026-09-30T14:00:00Z"), or names a date that does not exist.`,
            { [field]: value },
          );
        }
      }
      if (startTime && endTime && startTime.epochMs >= endTime.epochMs) {
        throw ctx.fail(
          'invalid_time_window',
          `start "${start}" is not before end "${end}"; the window would hold no observations.`,
          { start, end },
        );
      }
      const pageLimit = clampPageLimit(input.limit, MAX_LIMIT, 'nws_get_observation_history', ctx);
      clamp = pageLimit.clamp;
      window = { start: startTime?.text, end: endTime?.text, limit: pageLimit.effectiveLimit };
    }

    // One past the page size: NWS reports no total, so the extra record is the
    // only sign that older observations remain. It is the next page's first, and
    // is never returned on this one.
    const result = await getNwsService().getObservationHistory(
      { stationId: input.station_id, ...window, limit: window.limit + 1 },
      ctx,
    );
    const hasOlder = result.observations.length > window.limit;

    const observations = result.observations.slice(0, window.limit).map((obs) => ({
      timestamp: obs.timestamp,
      textDescription: obs.textDescription,
      temperatureC: roundTenth(obs.temperature.value),
      dewpointC: roundTenth(obs.dewpoint.value),
      windSpeedKmh: roundValue(obs.windSpeed.value),
      windDirectionDeg: roundValue(obs.windDirection.value),
      windGustKmh: roundValue(obs.windGust.value),
      barometricPressurePa: roundValue(obs.barometricPressure.value),
      seaLevelPressurePa: roundValue(obs.seaLevelPressure.value),
      visibilityM: roundValue(obs.visibility.value),
      relativeHumidityPct: roundValue(obs.relativeHumidity.value),
      heatIndexC: roundTenth(obs.heatIndex.value),
      windChillC: roundTenth(obs.windChill.value),
      precipitationLastHourMm: roundTenth(obs.precipitationLastHour.value),
      precipitationLast3HoursMm: roundTenth(obs.precipitationLast3Hours.value),
      precipitationLast6HoursMm: roundTenth(obs.precipitationLast6Hours.value),
      cloudLayers: obs.cloudLayers.map((l) => ({
        amount: l.amount,
        baseM: roundValue(l.base.value),
      })),
      rawMessage: obs.rawMessage,
    }));

    ctx.enrich({ shown: observations.length, ...clamp?.fields });

    // The page continues from its oldest observation only when the extra record
    // came back; otherwise the window has nothing older left to give.
    const oldest = observations.at(-1)?.timestamp;
    const { notice: retention } = checkRetention(window.start, {
      kept: "a station's observations",
      lost: 'observations',
    });
    if (oldest && hasOlder) {
      const guidance = `Returned ${observations.length} observations, the page limit; older observations remain in this window. Pass nextCursor back as cursor to continue from before ${oldest}.`;
      const lead = composeNotice(clamp?.notice, retention);
      ctx.enrich({ nextCursor: mintCursor(window, oldest) });
      ctx.enrich.truncated({
        shown: observations.length,
        cap: window.limit,
        guidance: lead ? `${lead} ${guidance}` : guidance,
      });
    } else {
      let pageNotice = retention;
      // An empty window names retention itself, so its notice replaces the sentence.
      if (observations.length === 0) {
        pageNotice = cursor
          ? `No observations remain ${describeWindow(window.start, window.end)} — that is the end of ${result.stationId}'s history in this window. NWS keeps about the last 7 days of a station's observations.`
          : window.start || window.end
            ? `No observations from ${result.stationId} ${describeWindow(window.start, window.end)}. NWS keeps about the last 7 days of a station's observations, so move the window inside that range, or omit start and end for the latest.`
            : `${result.stationId} has reported no observations in the ~7 days NWS keeps. Use nws_find_stations to pick an active station nearby.`;
      }
      const notice = composeNotice(clamp?.notice, pageNotice);
      if (notice) ctx.enrich.notice(notice);
    }

    return {
      stationId: result.stationId,
      stationName: result.stationName,
      timeZone: result.timeZone,
      observations,
    };
  },

  format: (result) => {
    const lines = [
      `## Observation History — ${escapeMarkdownInline(result.stationName)} (${escapeMarkdownInline(result.stationId)})`,
      `**Station time zone:** ${escapeMarkdownInline(result.timeZone ?? 'Not available')}`,
      '',
    ];

    if (result.observations.length === 0) {
      lines.push('No observations in this window. See the notice below.');
      return [{ type: 'text', text: lines.join('\n') }];
    }

    lines.push(
      `${result.observations.length} observation${result.observations.length === 1 ? '' : 's'}, newest first. ${MISSING} = not reported.`,
      '',
      '| Time | Conditions | Temperature | Dewpoint | Humidity | Wind | Altimeter | Sea-Level Pressure | Visibility | Heat Index | Wind Chill | Precipitation | Clouds | Raw Report |',
      '|:-----|:-----------|:------------|:---------|:---------|:-----|:----------|:-------------------|:-----------|:-----------|:-----------|:--------------|:-------|:-----------|',
    );

    for (const o of result.observations) {
      const cells = [
        formatTimestamp(o.timestamp, result.timeZone),
        o.textDescription || MISSING,
        formatTemp(o.temperatureC) ?? MISSING,
        formatTemp(o.dewpointC) ?? MISSING,
        o.relativeHumidityPct != null ? `${o.relativeHumidityPct}%` : MISSING,
        formatWind(o.windSpeedKmh, o.windDirectionDeg, o.windGustKmh) ?? MISSING,
        o.barometricPressurePa != null ? formatAltimeter(o.barometricPressurePa) : MISSING,
        o.seaLevelPressurePa != null ? formatSeaLevelPressure(o.seaLevelPressurePa) : MISSING,
        o.visibilityM != null ? formatVisibility(o.visibilityM) : MISSING,
        formatTemp(o.heatIndexC) ?? MISSING,
        formatTemp(o.windChillC) ?? MISSING,
        formatPrecipitation(
          o.precipitationLastHourMm,
          o.precipitationLast3HoursMm,
          o.precipitationLast6HoursMm,
        ) ?? MISSING,
        o.cloudLayers.length > 0 ? formatCloudLayers(o.cloudLayers) : MISSING,
      ];
      // A code span, not escaped text: escapeMarkdownInline would put backslashes inside
      // it. A GFM row splits on `|` before inline parsing, so the span's pipes are escaped.
      const rawReport = formatRawReport(o.rawMessage).replaceAll('|', '\\|') || MISSING;
      lines.push(`| ${[...cells.map(escapeMarkdownInline), rawReport].join(' | ')} |`);
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
