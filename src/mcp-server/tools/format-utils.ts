/**
 * @fileoverview Shared formatting utilities for tool format() functions.
 * @module mcp-server/tools/format-utils
 */

import { markdown } from '@cyanheads/mcp-ts-core/utils';

const ISO_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Renders a timestamp's wall clock, already shifted into UTC fields. Built once:
 * every alert row formats several timestamps, and constructing a formatter per
 * call dominated the cost of rendering a page.
 */
const WALL_CLOCK_FORMAT = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
});

/**
 * Per-zone formatters for `formatTimestamp`. Built once per IANA zone: a
 * 499-alert page formats ~2,500 timestamps, and constructing a formatter per
 * call dominated rendering cost (~4 s per page vs ~4 ms cached).
 */
const TIMEZONE_FORMATS = new Map<string, Intl.DateTimeFormat>();
const MAX_TIMEZONE_FORMATS = 128;

function getTimeZoneFormat(timeZone: string): Intl.DateTimeFormat {
  let formatter = TIMEZONE_FORMATS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
      timeZoneName: 'short',
    });
    if (TIMEZONE_FORMATS.size < MAX_TIMEZONE_FORMATS) {
      TIMEZONE_FORMATS.set(timeZone, formatter);
    }
  }
  return formatter;
}

/**
 * Primary IANA time zone for each US state, territory, and DC. NWS zone codes
 * use a 2-letter state prefix (e.g., `WAZ315`, `OKC033`); the prefix is what
 * we look up here. States that span multiple zones (e.g., FL, ID, IN, KS, KY,
 * MI, ND, NE, OR, SD, TN, TX) resolve to their predominant zone — the
 * approximation is acceptable for display purposes since the alert's full
 * detail does not depend on the rendered abbreviation.
 */
const STATE_TZ_MAP: ReadonlyMap<string, string> = new Map([
  ['AL', 'America/Chicago'],
  ['AK', 'America/Anchorage'],
  ['AZ', 'America/Phoenix'],
  ['AR', 'America/Chicago'],
  ['CA', 'America/Los_Angeles'],
  ['CO', 'America/Denver'],
  ['CT', 'America/New_York'],
  ['DE', 'America/New_York'],
  ['DC', 'America/New_York'],
  ['FL', 'America/New_York'],
  ['GA', 'America/New_York'],
  ['HI', 'Pacific/Honolulu'],
  ['ID', 'America/Boise'],
  ['IL', 'America/Chicago'],
  ['IN', 'America/Indiana/Indianapolis'],
  ['IA', 'America/Chicago'],
  ['KS', 'America/Chicago'],
  ['KY', 'America/New_York'],
  ['LA', 'America/Chicago'],
  ['ME', 'America/New_York'],
  ['MD', 'America/New_York'],
  ['MA', 'America/New_York'],
  ['MI', 'America/Detroit'],
  ['MN', 'America/Chicago'],
  ['MS', 'America/Chicago'],
  ['MO', 'America/Chicago'],
  ['MT', 'America/Denver'],
  ['NE', 'America/Chicago'],
  ['NV', 'America/Los_Angeles'],
  ['NH', 'America/New_York'],
  ['NJ', 'America/New_York'],
  ['NM', 'America/Denver'],
  ['NY', 'America/New_York'],
  ['NC', 'America/New_York'],
  ['ND', 'America/Chicago'],
  ['OH', 'America/New_York'],
  ['OK', 'America/Chicago'],
  ['OR', 'America/Los_Angeles'],
  ['PA', 'America/New_York'],
  ['RI', 'America/New_York'],
  ['SC', 'America/New_York'],
  ['SD', 'America/Chicago'],
  ['TN', 'America/Chicago'],
  ['TX', 'America/Chicago'],
  ['UT', 'America/Denver'],
  ['VT', 'America/New_York'],
  ['VA', 'America/New_York'],
  ['WA', 'America/Los_Angeles'],
  ['WV', 'America/New_York'],
  ['WI', 'America/Chicago'],
  ['WY', 'America/Denver'],
  ['AS', 'Pacific/Pago_Pago'],
  ['GU', 'Pacific/Guam'],
  ['MP', 'Pacific/Guam'],
  ['PR', 'America/Puerto_Rico'],
  ['VI', 'America/Puerto_Rico'],
]);

const ZONE_CODE_RE = /^([A-Z]{2})[ZC]\d{3}$/;

/**
 * Derive a representative IANA timezone from an NWS zone or county code.
 *
 * @param zoneCode - NWS zone (`WAZ315`) or county code (`WAC033`).
 * @returns The state's primary IANA zone, or `undefined` when the code is
 *   missing, malformed, or its state prefix isn't in the map.
 */
export function zoneCodeToTimeZone(zoneCode: string | undefined | null): string | undefined {
  if (!zoneCode) return;
  const match = ZONE_CODE_RE.exec(zoneCode.toUpperCase());
  const statePrefix = match?.[1];
  if (!statePrefix) return;
  return STATE_TZ_MAP.get(statePrefix);
}

/** Convert Celsius to Fahrenheit. */
export function cToF(c: number): number {
  return Math.round(c * 1.8 + 32);
}

/** Convert Fahrenheit to Celsius. */
export function fToC(f: number): number {
  return Math.round(((f - 32) * 5) / 9);
}

/**
 * Round a nullable measurement to the integer precision the observation tools
 * render for wind, direction, pressure, visibility, humidity, and cloud base, so
 * structuredContent and content[] agree. Upstream ships long floats (e.g.
 * relativeHumidity 23.358035108353); format() shows those values via Math.round,
 * so the structured channel matches by rounding here too. A missing value stays
 * null rather than becoming 0.
 */
export function roundValue(value: number | null): number | null {
  return value != null ? Math.round(value) : null;
}

/**
 * Round a nullable measurement to one decimal — the precision of METAR temperature
 * tenths (T-group) and NWS's precipitation amounts. format() renders the same value,
 * so both surfaces agree. A whole number stays whole (17, not 17.0); null stays null.
 */
export function roundTenth(value: number | null): number | null {
  return value != null ? Math.round(value * 10) / 10 : null;
}

/** Convert km/h to mph. */
function kmhToMph(kmh: number): number {
  return Math.round(kmh * 0.621371);
}

/** Convert Pascals to inHg at the hundredths the METAR A group carries (`29.90`, not `29.9`). */
function paToInHg(pa: number): string {
  return (Math.round(pa * 0.0002953 * 100) / 100).toFixed(2);
}

/** Convert meters to miles. */
function mToMi(m: number): number {
  return Math.round(m * 0.000621371 * 10) / 10;
}

/** Convert meters to km. */
function mToKm(m: number): number {
  return Math.round(m / 100) / 10;
}

/** Convert meters to feet. */
function mToFt(m: number): number {
  return Math.round(m * 3.28084);
}

/**
 * Format a Celsius temperature at one decimal with the °F of that shown value
 * (`47°F (8.3°C)`), or null when it was not reported.
 */
export function formatTemp(value: number | null): string | null {
  const c = roundTenth(value);
  if (c == null) return null;
  return `${cToF(c)}°F (${c}°C)`;
}

/** Format a gust given in km/h as mph and whole km/h: `gusts 25 mph (41 km/h)`. */
export function formatGust(kmh: number): string {
  return `gusts ${kmhToMph(kmh)} mph (${Math.round(kmh)} km/h)`;
}

/**
 * Format wind speed with both mph and km/h, plus direction and gusts when reported.
 * A gust or direction renders even when the sustained speed is null (NWS sends that
 * shape on some 5-minute and hourly records). Null when no wind component was reported.
 */
export function formatWind(
  speed: number | null,
  direction: number | null,
  gust: number | null,
): string | null {
  const dir = direction != null ? `${Math.round(direction)}°` : '';
  const gusts = gust != null ? formatGust(gust) : '';
  if (speed == null) {
    if (!dir && !gusts) return null;
    return [dir, 'sustained not reported', gusts].filter(Boolean).join(', ');
  }
  if (Math.round(speed) === 0 && !gusts) return 'Calm';
  const sustained = `${dir} ${kmhToMph(speed)} mph (${Math.round(speed)} km/h)`.trim();
  return gusts ? `${sustained}, ${gusts}` : sustained;
}

/**
 * Format an altimeter setting in inHg, the unit of the METAR A group, then hPa and the
 * reported Pascals: `30.13 inHg (1020 hPa, 102030 Pa)`.
 */
export function formatAltimeter(pa: number): string {
  return `${paToInHg(pa)} inHg (${Math.round(pa / 100)} hPa, ${Math.round(pa)} Pa)`;
}

/**
 * Format sea-level pressure in hPa at the tenth the METAR SLP remark carries, then inHg
 * and the reported Pascals: `1012.9 hPa (29.91 inHg, 101290 Pa)`. A whole hPa stays whole.
 */
export function formatSeaLevelPressure(pa: number): string {
  return `${roundTenth(pa / 100)} hPa (${paToInHg(pa)} inHg, ${Math.round(pa)} Pa)`;
}

/**
 * Format the 1-, 3-, and 6-hour precipitation amounts (mm) as
 * `1 h: 0.13 in (3.3 mm), 3 h: 0.24 in (6.1 mm)`, inches to two decimals (the METAR
 * hundredths). A 0 is a METAR trace and renders `Trace`; a null amount is left out.
 * Null when no amount was reported.
 */
export function formatPrecipitation(
  lastHourMm: number | null,
  last3HoursMm: number | null,
  last6HoursMm: number | null,
): string | null {
  const parts: string[] = [];
  for (const [span, mm] of [
    ['1 h', lastHourMm],
    ['3 h', last3HoursMm],
    ['6 h', last6HoursMm],
  ] as const) {
    if (mm == null) continue;
    parts.push(`${span}: ${mm === 0 ? 'Trace' : `${(mm / 25.4).toFixed(2)} in (${mm} mm)`}`);
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/** Format visibility in miles, km, and the reported meters. */
export function formatVisibility(m: number): string {
  return `${mToMi(m)} mi (${mToKm(m)} km, ${Math.round(m)} m)`;
}

/**
 * Format an elevation in whole meters with the feet of that shown value:
 * `3890 m (12762 ft)`.
 */
export function formatElevation(m: number): string {
  const meters = Math.round(m);
  return `${meters} m (${mToFt(meters)} ft)`;
}

/**
 * Format a distance already rounded to the tenth of a kilometer the tools return, with
 * its miles at the same precision: `19.9 km (12.4 mi)`.
 */
export function formatDistanceKm(km: number): string {
  return `${km} km (${Math.round(km * 0.621371 * 10) / 10} mi)`;
}

/** Format cloud layers as `AMOUNT at <m>m (<ft> ft)`, omitting a base that was not reported. */
export function formatCloudLayers(
  layers: readonly { amount: string; baseM: number | null }[],
): string {
  return layers
    .map((l) => {
      const base = l.baseM != null ? ` at ${Math.round(l.baseM)}m (${mToFt(l.baseM)} ft)` : '';
      return `${l.amount}${base}`;
    })
    .join(', ');
}

/** The wall clock an ISO 8601 timestamp states, at its own offset; undefined when it states none. */
function formatStatedTime(iso: string): string | undefined {
  const match = ISO_WITH_OFFSET_RE.exec(iso);
  if (!match) return;

  const [, year, month, day, hour, minute, offset] = match;
  const wallClock = new Date(
    Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)),
  );
  const zone = offset === 'Z' ? 'UTC' : `UTC${offset}`;
  return `${WALL_CLOCK_FORMAT.format(wallClock)} ${zone}`;
}

/**
 * Format an ISO 8601 timestamp as its time in `timeZone`, or at its own offset without
 * one, followed by the value exactly as given:
 * `Mon, Dec 14, 8:53 PM EST (2026-12-15T01:53:32+00:00)`. The local time drops the
 * seconds and the year, so the value is what a text-only reader passes back as a
 * search time. A value with no readable time, or with no offset and no `timeZone`,
 * comes back alone.
 *
 * The result is plain text holding an upstream value, and one that parses can still
 * hold markup (`Date` ignores parenthesized text): the caller escapes it.
 */
export function formatTimestamp(iso: string, timeZone?: string | null): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;

  const local = timeZone ? getTimeZoneFormat(timeZone).format(d) : formatStatedTime(iso);
  return local === undefined ? iso : `${local} (${iso})`;
}

/**
 * Render a station's raw report (`rawMessage`) as one inline code span, so it reads
 * back byte-identical and opens no markdown of its own: `` `PHNL 111153Z 06013G24KT …` ``.
 * Each line break becomes a space first, which keeps the span on one line (a heading
 * or list on the next line would cut it) and is how a code span reads a line ending
 * anyway. `''` for an empty report. A GFM table cell also needs each `|` as `\|`.
 */
export function formatRawReport(rawMessage: string): string {
  return markdown()
    .inlineCode(rawMessage.replace(/\r\n|[\r\n]/g, ' '))
    .build();
}
