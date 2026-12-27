/**
 * @fileoverview Tool: nws_get_zone_forecast — fetches the text forecast for an NWS forecast zone,
 * correcting the 12-hour misread NWS makes in its `updated` time and noting when the
 * product it comes from has expired.
 * @module mcp-server/tools/definitions/get-zone-forecast
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getNwsService, type ZoneSourceCheck } from '@/services/nws/nws-service.js';
import { composeNotice } from '../page-limit.js';

/**
 * Forecast-zone shape advertised as a JSON Schema `pattern` (issue #54): a 2-letter
 * prefix, a `Z` infix, and 3 digits, in any case and with surrounding whitespace,
 * which the schema trims. County (`C`) codes have no zone forecast. A malformed or
 * unknown code still fails in the service as zone_not_found.
 */
export const ZONE_ID_INPUT_PATTERN = /^\s*[A-Za-z]{2}[Zz]\d{3}\s*$/;

/** An ISO 8601 time split into date, hour, the rest of the clock time, and UTC offset. */
const UPDATED_FIELDS =
  /^(\d{4}-\d{2}-\d{2})T(\d{2})(:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:\d{2})$/;

const TWELVE_HOURS_MS = 12 * 3_600_000;

/**
 * `updated` as the instant of the issuance line it comes from, with the notice owed.
 * NWS takes `updated` from the header issuance line of the forecast's source product
 * and reads its `12xx AM` hour as noon, so a midnight-hour forecast reports a time 12
 * hours late; a misread lands at hour 12 or 00 in NWS's own offset. A future value at
 * either hour moves back 12 hours. A past hour-00 value moves forward 12 hours when
 * that is not after now: while NWS reads `12xx AM` as noon, no faithful reading lands
 * at 00. A moved value keeps NWS's offset. Any other future value stays, flagged as
 * untrustworthy; a value that does not parse passes through.
 */
function readUpdated(sent: string, now: number): { notice?: string; updated: string } {
  const at = Date.parse(sent);
  if (Number.isNaN(at)) return { updated: sent };
  const fields = UPDATED_FIELDS.exec(sent);
  const hour = fields?.[2];

  if (at > now) {
    if (fields && (hour === '12' || hour === '00')) return moveTwelveHours(sent, fields, 'back');
    return {
      updated: sent,
      notice: `NWS sent updated as ${sent}, later than this response, so it cannot be trusted as the forecast's update time; it is returned as sent.`,
    };
  }
  if (fields && hour === '00' && at + TWELVE_HOURS_MS <= now) {
    return moveTwelveHours(sent, fields, 'forward');
  }
  return { updated: sent };
}

/** `sent` 12 hours earlier or later, in its own UTC offset, with the notice naming `sent`. */
function moveTwelveHours(
  sent: string,
  [, date, hour, rest, offset]: RegExpExecArray,
  direction: 'back' | 'forward',
): { notice: string; updated: string } {
  // Wall-clock arithmetic in NWS's offset: 12 hours there is 12 hours anywhere.
  const wall =
    Date.parse(`${date}T${hour}:00:00Z`) + (direction === 'back' ? -1 : 1) * TWELVE_HOURS_MS;
  const updated = `${new Date(wall).toISOString().slice(0, 13)}${rest}${offset}`;
  return {
    updated,
    notice: `NWS sent updated as ${sent}, 12 hours off: NWS misreads the 12 o'clock hour of the issuance time it takes updated from. Moved ${direction} 12 hours to ${updated}.`,
  };
}

/** An instant in UTC to the minute, the precision of a UGC expiry token and a WMO heading. */
function utcMinute(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16)}Z`;
}

/**
 * The notice the source check owes, or none when the zone's segment of the newest product
 * is in effect. A verdict needs that product issued no earlier than `updated` as corrected
 * (the correction lives here, so the comparison does too): an older product is not the one
 * this forecast comes from, and its expiry says nothing about the forecast. A newer one's
 * does, since the newest product on file supersedes the forecast's own.
 */
function sourceNotice(
  check: ZoneSourceCheck,
  zoneId: string,
  updated: string,
  now: number,
): string | undefined {
  const unchecked = (why: string) =>
    `Could not check whether the product this forecast comes from has expired: ${why}.`;
  switch (check.status) {
    case 'record_unread':
      return unchecked('NWS did not return the zone record');
    case 'unlocated':
      return unchecked('the zone record names no ZFP or CWF location to read');
    case 'product_unread':
      return unchecked(
        `NWS did not return the newest ${check.productType} on file for ${check.location}`,
      );
    case 'read': {
      const updatedAt = Date.parse(updated);
      if (Number.isNaN(updatedAt)) return unchecked(`updated (${updated}) is not a readable time`);
      const issuedAt = Date.parse(check.issuanceTime);
      const newest = `newest ${check.productType} on file for ${check.location}, issued ${utcMinute(issuedAt)}`;
      if (issuedAt < updatedAt) {
        return unchecked(`the ${newest}, predates this forecast's updated time ${updated}`);
      }
      if (check.expiresAt === undefined) {
        return unchecked(`the ${newest}, carries no expiry time for ${zoneId}`);
      }
      if (check.expiresAt > now) return;
      return `The ${newest}, expired for ${zoneId} at ${utcMinute(check.expiresAt)}; this forecast's first periods may already have elapsed.`;
    }
    default:
      return check satisfies never;
  }
}

export const getZoneForecastTool = tool('nws_get_zone_forecast', {
  description:
    'Get the text forecast for an NWS forecast zone. Returns named forecast periods (e.g., "Today", "Tonight", "Monday") with detailed narrative text — the human-readable, zone-level forecast written by local forecasters. Completes the alert-to-forecast chain: nws_search_alerts returns each affected zone in "affectedZones" as a code plus a type, and nws_find_stations returns codes in the "forecastZone" column. Only affectedZones entries with type "forecast" work here; entries typed "county" have no text forecast upstream and will not resolve. An entry typed "fire", like the "fireWeatherZone" nws_get_forecast returns, has its forecast in a segment of the office\'s Fire Weather Planning Forecast: call nws_get_office_discussion with office set to the alert\'s "office" field (or the one nws_get_forecast returned), product_type "FWF", and sections set to the zone code; a fire zone code that is also a public zone code (e.g., "NDZ040") returns that public zone\'s forecast here, not the fire weather forecast. Marine zones vary by family: coastal zones on an ocean coast, bay, or sound (codes starting AMZ, ANZ, GMZ, PHZ, or PZZ, e.g., "PZZ251") usually serve a text forecast of wind and seas here, while Great Lakes, most Alaska, Guam, American Samoa, and offshore zones (e.g., "GMZ056") have no zone forecast: their text forecast is usually a segment of a marine product (CWF, NSH, GLF, or OFF), and the error names the nws_get_office_discussion call that returns it. A land zone NWS serves no zone forecast for (e.g., "PRZ001", some Alaska zones) usually still has its text forecast as a segment of its office\'s Zone Forecast Product (ZFP), and the error names that call and a point inside the zone for nws_get_forecast. Zone codes follow the pattern XXZ### (e.g., "WAZ315" for the City of Seattle). Each forecast is checked against the newest ZFP (CWF for a coastal zone) on file for the zone\'s office: when that product has expired for the zone, a notice names it and its expiry time, since the first periods may already have elapsed, and when the check cannot answer, a notice says why.',
  annotations: { readOnlyHint: true },
  // Every reason below is raised by the NWS service layer, not by a `ctx.fail` in
  // this handler; the framework fills the contract hint unless the throw names its
  // own (the ZFP or marine product that carries the zone, or a point inside it).
  // An unknown or marine zone is a modeled outcome and logs at notice.
  errors: [
    {
      reason: 'zone_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Zone code is not a valid NWS forecast zone',
      recovery:
        'Use an affectedZones entry from nws_search_alerts whose type is "forecast" (entries typed "county" have no forecast product), the "forecastZone" field from nws_get_forecast, or the "forecastZone" column from nws_find_stations. Zone codes follow the pattern XXZ### (e.g., "WAZ315"). For a fire weather zone (an entry typed "fire", or the "fireWeatherZone" from nws_get_forecast), call nws_get_office_discussion with office set to the alert\'s "office" field (or the one nws_get_forecast returned), product_type "FWF", and sections set to the zone code.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'zone_forecast_unavailable',
      code: JsonRpcErrorCode.NotFound,
      when: "Zone is a valid land forecast zone, but the NWS zone forecast endpoint serves none for it (HTTP 404, or HTTP 500 on every attempt); its text forecast is usually still a segment of its office's Zone Forecast Product (ZFP)",
      recovery:
        'Call nws_get_office_discussion with product_type "ZFP", sections set to this zone code, and office set to the zone\'s forecast office (the "office" field of nws_get_forecast; "PR" for Puerto Rico and the US Virgin Islands), whose Zone Forecast Product usually carries the zone\'s text forecast. Or call nws_get_forecast with coordinates inside this zone for its point forecast, which NWS usually serves.',
      // Also raised when the zone forecast endpoint fails outright while the zone
      // record answers, so an outage of that endpoint alone surfaces only as this
      // reason: warning keeps it visible without counting it as a fault.
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'marine_forecast_unsupported',
      code: JsonRpcErrorCode.NotFound,
      when: 'Zone is a marine forecast zone NWS serves no zone forecast for; its text forecast is usually a segment of a marine product (CWF, NSH, GLF, or OFF)',
      recovery:
        'Call nws_get_office_discussion with sections set to this zone code: product_type "CWF" with the coastal office\'s code for coastal waters, "NSH" with the office\'s code or "GLF" with the lake code for the Great Lakes, or "OFF" with a marine center code for offshore waters; a no_products error lists the codes each type is filed under. For marine hazards, use nws_search_alerts with this zone code.',
      severity: 'notice',
      thrownBy: 'service',
    },
  ],

  // The names this code has in alert searches and in a point forecast's location.
  inputAliases: { forecast_zone: 'zone_id', zone: 'zone_id' },
  input: z.object({
    zone_id: z
      .string()
      .trim()
      .min(1)
      .meta({ pattern: ZONE_ID_INPUT_PATTERN.source })
      .describe(
        'NWS forecast zone code (e.g., "WAZ315" for the City of Seattle, or a marine zone such as "PZZ251"). Returned as "forecastZone" by nws_get_forecast and nws_find_stations, or as the "code" of an "affectedZones" entry with type "forecast" in nws_search_alerts. Format: two-letter state or marine area code + "Z" + three-digit number.',
      ),
  }),

  output: z.object({
    zoneId: z.string().describe('Zone ID, uppercased (e.g., "WAZ315" for input "waz315").'),
    updated: z
      .string()
      .describe(
        "When the zone forecast was last updated (ISO 8601 with NWS's timezone offset): the issuance time of the product it comes from. A value NWS sent 12 hours off is corrected, and notice names the value NWS sent; a value later than the response that cannot be corrected is returned as sent, with a notice.",
      ),
    periods: z
      .array(
        z
          .object({
            number: z.number().describe('Period sequence number, starting at 1.'),
            name: z.string().describe('Period name (e.g., "Today", "Tonight", "Monday").'),
            detailedForecast: z
              .string()
              .describe(
                'Full narrative forecast for this period, written by local forecasters (e.g., "Partly cloudy. Highs in the upper 60s. Southwest winds 10 to 15 mph.").',
              ),
          })
          .describe('Single forecast period with name and narrative'),
      )
      .describe('Forecast periods in chronological order, typically covering 7 days.'),
  }),

  // Result-set context for the agent — period count so agents know forecast length.
  enrichment: {
    periodCount: z.number().describe('Number of forecast periods returned.'),
    notice: z
      .string()
      .optional()
      .describe(
        "Set when updated differs from the value NWS sent (12 hours off, which it names); when NWS sent a time later than the response, returned as sent and not to be trusted; when the newest ZFP (CWF for a coastal zone) on file for the zone's office has expired for this zone, which it names with the product's issuance and expiry times, so the first periods may already have elapsed; or when that expiry could not be checked, with the reason. Several conditions are joined into one notice. With no notice, updated is as NWS sent it and the zone's segment of the newest product is in effect.",
      ),
  },

  enrichmentTrailer: {
    periodCount: { label: 'Periods' },
    notice: { render: (value) => `> ${escapeMarkdownInline(String(value))}` },
  },

  async handler(input, ctx) {
    const zoneId = input.zone_id.toUpperCase();
    const result = await getNwsService().getZoneForecast(zoneId, ctx);
    const now = Date.now();
    const { updated, notice: updatedNotice } = readUpdated(result.updated, now);

    ctx.enrich({ periodCount: result.periods.length });
    // One call: `ctx.enrich.notice` is last-wins.
    const notice = composeNotice(
      updatedNotice,
      sourceNotice(result.sourceCheck, result.zoneId, updated, now),
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      zoneId: result.zoneId,
      updated,
      periods: result.periods.map((p) => ({
        number: p.number,
        name: p.name,
        detailedForecast: p.detailedForecast,
      })),
    };
  },

  format: (result) => {
    const lines = [
      `## Zone Forecast: ${escapeMarkdownInline(result.zoneId)}`,
      `**Updated:** ${escapeMarkdownInline(result.updated)}`,
      '',
    ];

    for (const p of result.periods) {
      lines.push(`### ${p.number}. ${escapeMarkdownInline(p.name)}`);
      lines.push(escapeMarkdownInline(p.detailedForecast));
      lines.push('');
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
