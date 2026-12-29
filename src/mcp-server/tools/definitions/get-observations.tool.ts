/**
 * @fileoverview Tool: nws_get_observations — retrieves current weather observations.
 * @module mcp-server/tools/definitions/get-observations
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { STALE_THRESHOLD_MS } from '@/services/nws/metar-temperature.js';
import { getNwsService, type PassedOverStation } from '@/services/nws/nws-service.js';
import { COORDINATE_ALIASES } from '../coordinate-aliases.js';
import {
  formatAltimeter,
  formatCloudLayers,
  formatDistanceKm,
  formatElevation,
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
import { composeNotice } from '../page-limit.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/**
 * Station ID shape advertised as a JSON Schema `pattern` (issue #54): letters and
 * digits in any case and length, with surrounding whitespace, or blank. NWS station
 * IDs run 3–10 characters with no letter-first rule ("000PG", "NTC1612401"). A
 * malformed ID still fails in the service as station_not_found; the pattern only
 * tells a client the shape. The trailing `\s*` sits inside the optional group so a
 * long whitespace run cannot split between two `\s*` and backtrack quadratically.
 */
export const STATION_ID_INPUT_PATTERN = /^\s*(?:[A-Za-z0-9]+\s*)?$/;

/** Human-readable skip reason for a passed-over nearer station. */
function formatPassedOverReason(entry: PassedOverStation): string {
  switch (entry.reason) {
    case 'no_observations':
      return 'no recent observations';
    case 'stale':
      return `${entry.ageHours}h old`;
    case 'unreadable_timestamp':
      return 'unreadable timestamp';
    case 'no_temperature':
      return 'no temperature in the last 2 hours';
    case 'unreadable':
      return 'observation could not be read';
  }
}

/** Build the passed-over nearer stations notice, omitting distance when null. */
function formatPassedOverNotice(
  passedOver: readonly PassedOverStation[] | undefined,
): string | undefined {
  if (!passedOver || passedOver.length === 0) return;
  const items = passedOver.map((entry) => {
    const reason = formatPassedOverReason(entry);
    return entry.distanceKm !== null
      ? `${entry.stationId} (${entry.distanceKm} km, ${reason})`
      : `${entry.stationId} (${reason})`;
  });
  return items.length === 1
    ? `Passed over nearer station ${items[0]}.`
    : `Passed over nearer stations ${items.join('; ')}.`;
}

export const getObservationsTool = tool('nws_get_observations', {
  description:
    'Get current weather observations (actual measured conditions). Accepts coordinates (resolves nearest station automatically) or a station ID directly (e.g., "KSEA").',
  annotations: { readOnlyHint: true },
  // Every reason is caller input, an unknown ID, or no current data to serve: a
  // modeled outcome, not a fault, so each logs at notice rather than error.
  errors: [
    {
      reason: 'missing_input',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither station_id nor a (latitude, longitude) pair was provided',
      recovery: 'Provide either station_id or both latitude and longitude.',
      severity: 'notice',
    },
    /**
     * The four reasons below are raised by the NWS service layer, which throws
     * each one carrying only its reason; the framework fills the entry's hint.
     * `thrownBy: 'service'` is lint-only metadata telling `error-contract-unthrown`
     * to stop looking for a literal `ctx.fail` in this handler — the handler-local
     * reason above keeps being checked. Typing, advertisement, and the wire
     * envelope are identical either way.
     */
    {
      reason: 'station_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Station ID does not exist in the NWS network',
      recovery: 'Use nws_find_stations to discover valid station IDs near a coordinate.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'no_observations',
      code: JsonRpcErrorCode.NotFound,
      when: 'Station has no recent observations available',
      recovery: 'Try a different station — use nws_find_stations to find alternatives nearby.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'no_stations_nearby',
      code: JsonRpcErrorCode.NotFound,
      when: 'No observation stations exist near the requested coordinates',
      recovery: 'Try a different location or broaden the search by moving inland.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'out_of_scope',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Coordinates fall outside US National Weather Service coverage',
      recovery: 'Provide coordinates within US states, territories, or adjacent marine areas.',
      severity: 'notice',
      thrownBy: 'service',
    },
  ],

  // `station` is the field this tool's own answer names the station in.
  inputAliases: { ...COORDINATE_ALIASES, station: 'station_id' },
  input: z.object({
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe(
        'Latitude for automatic station resolution. Use with longitude. Ignored if station_id is provided.',
      ),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe(
        'Longitude for automatic station resolution. Use with latitude. Ignored if station_id is provided.',
      ),
    station_id: z
      .string()
      .optional()
      .meta({ pattern: STATION_ID_INPUT_PATTERN.source })
      .describe(
        'Station identifier directly (e.g., "KSEA", "KORD"). Use nws_find_stations to discover station IDs.',
      ),
  }),

  output: z.object({
    stationId: z.string().describe('Observation station ID'),
    stationName: z.string().describe('Station name'),
    timestamp: z.string().describe('Observation time (ISO 8601)'),
    timeZone: z.string().nullable().describe('Station time zone when known'),
    stationElevationM: z
      .number()
      .nullable()
      .describe(
        'Station elevation in whole meters, from the observation record; null when NWS sends none. A reading taken far above or below the place you care about is not conditions there.',
      ),
    stationDistanceKm: z
      .number()
      .optional()
      .describe(
        'Distance in km, to 0.1 km, from the requested latitude/longitude to the station that served the observation. Present only when the station was resolved from coordinates; absent with station_id.',
      ),
    textDescription: z.string().describe('Conditions summary (e.g., "Mostly Cloudy")'),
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
        'Sea-level pressure in Pascals, from the SLP remark of an hourly METAR (SLP129 → 1012.9 hPa, 101290 Pa). Null on 5-minute records and whenever NWS sends none.',
      ),
    visibilityM: z.number().nullable().describe('Visibility in meters'),
    relativeHumidityPct: z.number().nullable().describe('Relative humidity in percent (0-100)'),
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
        'Raw report exactly as NWS received it from the station, a METAR on airport stations (e.g., "PHNL 111153Z 06013G24KT 10SM … 25/17 A3012 RMK AO2 SLP199 T02500172"); empty when NWS sends none. It can carry values NWS did not decode, which the fields above report as null.',
      ),
  }),

  // Result-set context for the agent — station echo (disjoint from output fields)
  // and notices covering fallback resolution, 2-hour history, staleness, and sparse data.
  enrichment: {
    station: z.string().describe('Station ID that served the observation (e.g., "KSEA")'),
    observedAt: z.string().describe('Observation timestamp (ISO 8601)'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance when an Alaska grid cell listed no stations and Alaska airport stations were used instead, when nearer stations were passed over for missing, stale, or temperature-less reports, when an earlier report within 2 hours supplied temperature, when the observation is more than 2 hours old, or when most measurements are unavailable from this station (pointing to rawMessage when present).',
      ),
  },

  enrichmentTrailer: {
    station: { label: 'Station' },
    observedAt: { label: 'Observed' },
  },

  async handler(input, ctx) {
    // A blank station_id is unset, so given coordinates resolve the nearest station (issue #46).
    const normalizedStationId = unsetIfBlank(input.station_id);

    if (!normalizedStationId && (input.latitude == null || input.longitude == null)) {
      throw ctx.fail('missing_input');
    }

    const result = await getNwsService().getObservation(
      {
        latitude: input.latitude,
        longitude: input.longitude,
        stationId: normalizedStationId,
      },
      ctx,
    );

    const obs = result.observation;

    ctx.enrich({
      station: obs.stationId,
      observedAt: obs.timestamp,
    });

    // Six slots; the altimeter setting and sea-level pressure share the pressure slot,
    // so either one counts as a pressure reading.
    const measurable = [
      obs.temperature.value,
      obs.dewpoint.value,
      obs.windSpeed.value,
      obs.barometricPressure.value ?? obs.seaLevelPressure.value,
      obs.visibility.value,
      obs.relativeHumidity.value,
    ];
    // NWS often leaves an hourly METAR's temperature, wind, and altimeter undecoded
    // (PHNL, TJSJ, PGUM) while the raw report carries them, so point there first.
    let limitedNotice: string | undefined;
    if (measurable.filter((value) => value == null).length >= 4) {
      limitedNotice = obs.rawMessage
        ? 'Limited data — most measurements unavailable from this station. Its raw report (rawMessage) is included and may carry values NWS did not decode; otherwise try a different station using nws_find_stations.'
        : 'Limited data — most measurements unavailable from this station. Try a different station using nws_find_stations.';
    }
    const alaskaNotice = result.alaskaFallback
      ? 'NWS listed no observation stations for this Alaska grid cell; resolved from Alaska airport stations by distance.'
      : undefined;
    const passedOverNotice = formatPassedOverNotice(result.passedOver);
    const earlierReportNotice = result.earlierReport
      ? `Using earlier report from ${result.earlierReport.selectedTimestamp} because the latest observation (${result.earlierReport.latestTimestamp}) reported no temperature.`
      : undefined;

    // Flag stale observations — NWS stations report roughly every hour.
    // Anything older than 2 hours warrants a notice.
    const observedMs = Date.parse(obs.timestamp);
    const nowMs = Date.now();
    let staleNotice: string | undefined;
    if (!Number.isNaN(observedMs) && nowMs - observedMs > STALE_THRESHOLD_MS) {
      const ageHours = Math.round(((nowMs - observedMs) / 3_600_000) * 10) / 10;
      const aged = `Observation is ${ageHours}h old — data may not reflect current conditions.`;
      // The limited-data notice, when it follows, already points at nws_find_stations.
      staleNotice = limitedNotice
        ? aged
        : `${aged} Try a different station using nws_find_stations.`;
    }
    const notice = composeNotice(
      alaskaNotice,
      passedOverNotice,
      earlierReportNotice,
      staleNotice,
      limitedNotice,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      stationId: obs.stationId,
      stationName: obs.stationName,
      timestamp: obs.timestamp,
      timeZone: obs.timeZone,
      stationElevationM: roundValue(obs.elevation.value),
      ...(result.stationDistanceKm !== undefined && {
        stationDistanceKm: result.stationDistanceKm,
      }),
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
    };
  },

  format: (result) => {
    const zoneSuffix = result.timeZone
      ? ` | Station time zone: ${escapeMarkdownInline(result.timeZone)}`
      : '';
    const observed = `Observed: ${escapeMarkdownInline(formatTimestamp(result.timestamp, result.timeZone))}${zoneSuffix}`;
    // textDescription is empty during METAR gaps — omit the bold segment so the
    // header doesn't render a bare `****`.
    const conditions = result.textDescription
      ? `**${escapeMarkdownInline(result.textDescription)}** | ${observed}`
      : observed;
    const lines = [
      `## Current Conditions — ${escapeMarkdownInline(result.stationName)} (${escapeMarkdownInline(result.stationId)})`,
      conditions,
    ];
    if (result.stationElevationM != null) {
      lines.push(`**Station Elevation:** ${formatElevation(result.stationElevationM)}`);
    }
    if (result.stationDistanceKm !== undefined) {
      lines.push(
        `**Station Distance:** ${formatDistanceKm(result.stationDistanceKm)} from the requested point`,
      );
    }
    lines.push('');

    const temp = formatTemp(result.temperatureC);
    if (temp) lines.push(`**Temperature:** ${temp}`);

    const dew = formatTemp(result.dewpointC);
    if (dew) lines.push(`**Dewpoint:** ${dew}`);

    if (result.relativeHumidityPct != null) {
      lines.push(`**Humidity:** ${Math.round(result.relativeHumidityPct)}%`);
    }

    lines.push(
      `**Wind:** ${formatWind(result.windSpeedKmh, result.windDirectionDeg, result.windGustKmh) ?? 'Not available'}`,
    );

    if (result.barometricPressurePa != null) {
      lines.push(`**Altimeter:** ${formatAltimeter(result.barometricPressurePa)}`);
    }

    if (result.seaLevelPressurePa != null) {
      lines.push(`**Sea-Level Pressure:** ${formatSeaLevelPressure(result.seaLevelPressurePa)}`);
    }

    if (result.visibilityM != null) {
      lines.push(`**Visibility:** ${formatVisibility(result.visibilityM)}`);
    }

    const heat = formatTemp(result.heatIndexC);
    if (heat) lines.push(`**Heat Index:** ${heat}`);

    const chill = formatTemp(result.windChillC);
    if (chill) lines.push(`**Wind Chill:** ${chill}`);

    const precipitation = formatPrecipitation(
      result.precipitationLastHourMm,
      result.precipitationLast3HoursMm,
      result.precipitationLast6HoursMm,
    );
    if (precipitation) lines.push(`**Precipitation:** ${precipitation}`);

    if (result.cloudLayers.length > 0) {
      lines.push(`**Clouds:** ${escapeMarkdownInline(formatCloudLayers(result.cloudLayers))}`);
    }

    const rawReport = formatRawReport(result.rawMessage);
    if (rawReport) lines.push(`**Raw report:** ${rawReport}`);

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
