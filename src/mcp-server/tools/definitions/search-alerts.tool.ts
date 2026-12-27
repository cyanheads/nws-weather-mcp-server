/**
 * @fileoverview Tool: nws_search_alerts — searches active weather alerts across the
 * US, or the alert messages issued in a recent time window.
 * @module mcp-server/tools/definitions/search-alerts
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { type AlertSearchResult, getNwsService } from '@/services/nws/nws-service.js';
import type { Alert } from '@/services/nws/types.js';
import { withCallDeadline } from '@/services/upstream/call-deadline.js';
import { alertMarkdownLines, alertOutputSchema, toAlertOutput } from '../alert-output.js';
import { DATE_TIME_INPUT_PATTERN, parseDateTime, utcDateTime } from '../date-time.js';
import {
  clampPageLimit,
  composeNotice,
  invalidCursor,
  type PageLimit,
  pageLimitInput,
} from '../page-limit.js';
import { checkRetention } from '../retention.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/** NWS's ceiling on an `/alerts` request's `limit`; a larger one is a 400. */
const MAX_UPSTREAM_LIMIT = 500;

/**
 * Upper bound on alerts per page, for active and windowed searches alike: what one
 * `/alerts` request serves, less the one message past the page a windowed search
 * asks for to learn whether more remain. `/alerts/active` rejects an upstream
 * `limit`, so the service fetches and filters the whole active collection and this
 * tool windows the result. Matches past the page are reachable through the
 * `nextCursor` continuation token. A larger `limit` is served up to this cap
 * rather than rejected.
 */
const MAX_ALERTS = MAX_UPSTREAM_LIMIT - 1;

/** Alerts per page when the caller sends no `limit`. */
const DEFAULT_ALERTS = 25;

/**
 * The most message IDs a windowed keyset carries: one request then still has room
 * for a page of one and the message past it. A walk that has returned more at
 * one instant ends there, since no request can page past them.
 */
const MAX_CARRIED_IDS = MAX_UPSTREAM_LIMIT - 2;

/**
 * Filters that scope the search geographically. NWS rejects any pairing of these
 * with a 400 — including region_type with region, which are incompatible with
 * each other as well as with area/point/zone — and takes `area` and `areas`, like
 * `zone` and `zones`, in one parameter, so one mutual-exclusion check over the
 * whole set covers every combination.
 */
const LOCATION_FILTER_FIELDS = [
  'area',
  'areas',
  'point',
  'zone',
  'zones',
  'region_type',
  'region',
] as const;

/**
 * The most zone codes one search takes: the longest list verified against NWS, sent
 * as one request of about 3,600 URL characters. NWS answers 900 with an HTTP 500.
 */
const MAX_ZONES = 400;

/** NWS marine region groups from the upstream MarineRegionCode enumeration. */
const MARINE_REGIONS = ['AL', 'AT', 'GL', 'GM', 'PA', 'PI'] as const;

/**
 * Strict coordinate pattern NWS enforces on the /alerts/active `point` filter.
 * Validating against it locally rejects malformed points ("47.6,", a lone value,
 * whitespace-split segments) with the declared invalid_point recovery instead of
 * leaking a raw upstream regex 400 (issue #20). A plain `.split(',').map(Number)`
 * let blank/padded segments coerce to 0 and slip through.
 */
const NWS_POINT_PATTERN = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;

/**
 * Shape NWS enforces on the /alerts/active `zone` filter: a 2-letter area prefix,
 * a C (county) or Z (forecast or fire) infix, and exactly 3 digits. The prefix is
 * checked against VALID_AREA_CODES rather than a bare [A-Z]{2} wildcard — that set is
 * character-for-character the enumeration in NWS's own zone-code pattern, and
 * "QQZ123" satisfies the wildcard while still leaking a raw upstream 400 (issue #20).
 * A real prefix with no matching zone ("WAZ999") stays valid here: NWS answers it
 * as it answers a quiet zone, and `searchCheckingZones` tells the two apart.
 */
const NWS_ZONE_PATTERN = /^([A-Z]{2})[CZ]\d{3}$/;

/**
 * Shapes advertised as JSON Schema `pattern`s on area, point, and zone, and on each
 * entry of areas and zones (issue #54).
 * A validating client applies a pattern to the raw value, so each admits every form
 * the handler accepts before it normalizes: any case, surrounding whitespace, a blank
 * or whitespace-only value (unset), and for point whitespace anywhere, which the
 * handler strips. Enforcement stays in the handler checks above — area and prefix
 * sets, coordinate bounds — with their declared reasons; a Zod `.regex()` would
 * reject first as a generic -32602. The trailing `\s*` sits inside the optional
 * group, and a minus sign carries its own `\s*`, so no two whitespace runs can split
 * one stretch of input between them and a backtracking engine stays linear on long
 * whitespace.
 */
export const AREA_INPUT_PATTERN = /^\s*(?:[A-Za-z]{2}\s*)?$/;
export const POINT_INPUT_PATTERN =
  /^\s*(?:(?:-\s*)?\d(?:\s*\d)*(?:\s*\.\s*\d(?:\s*\d)*)?\s*,\s*(?:-\s*)?\d(?:\s*\d)*(?:\s*\.\s*\d(?:\s*\d)*)?\s*)?$/;
export const ZONE_INPUT_PATTERN = /^\s*(?:[A-Za-z]{2}[CcZz]\d{3}\s*)?$/;

/** Where the codes `zone` and `zones` take come from, for the messages that refuse or question one. */
const ZONE_CODE_SOURCES =
  'Zone codes come from forecastZone, county, or fireWeatherZone in the nws_get_forecast location, forecastZone or county in nws_find_stations, or affectedZones in an alert.';

/** The area codes of NWS's marine zones, which have no counties. */
const MARINE_AREA_CODES = [
  'AM',
  'AN',
  'GM',
  'LC',
  'LE',
  'LH',
  'LM',
  'LO',
  'LS',
  'PH',
  'PK',
  'PM',
  'PS',
  'PZ',
  'SL',
] as const;

/** Valid area codes: US states, DC, territories, and marine areas. */
const VALID_AREA_CODES = new Set([
  // States + DC
  'AL',
  'AK',
  'AZ',
  'AR',
  'CA',
  'CO',
  'CT',
  'DE',
  'DC',
  'FL',
  'GA',
  'HI',
  'ID',
  'IL',
  'IN',
  'IA',
  'KS',
  'KY',
  'LA',
  'ME',
  'MD',
  'MA',
  'MI',
  'MN',
  'MS',
  'MO',
  'MT',
  'NE',
  'NV',
  'NH',
  'NJ',
  'NM',
  'NY',
  'NC',
  'ND',
  'OH',
  'OK',
  'OR',
  'PA',
  'RI',
  'SC',
  'SD',
  'TN',
  'TX',
  'UT',
  'VT',
  'VA',
  'WA',
  'WV',
  'WI',
  'WY',
  // Territories & freely associated states
  'AS',
  'FM',
  'GU',
  'MH',
  'MP',
  'PR',
  'PW',
  'VI',
  ...MARINE_AREA_CODES,
]);

/** The applied-filters echo of a search with no filters. */
const NATIONAL_SEARCH = 'national (no filters)';

/**
 * Build a human-readable summary of the applied search filters from the
 * normalized filters, where a blank string or empty array is already unset.
 */
function describeFilters(filters: SearchFilters): string {
  const parts: string[] = [];
  if (filters.area) parts.push(`area=${filters.area}`);
  if (filters.areas) parts.push(`areas=${filters.areas.join(', ')}`);
  if (filters.point) parts.push(`point=${filters.point}`);
  if (filters.zone) parts.push(`zone=${filters.zone}`);
  if (filters.zones) parts.push(`zones=${filters.zones.join(', ')}`);
  if (filters.region_type) parts.push(`region_type=${filters.region_type}`);
  if (filters.region) parts.push(`region=${filters.region.join(', ')}`);
  if (filters.event) parts.push(`event=${filters.event.join(', ')}`);
  if (filters.severity) parts.push(`severity=${filters.severity.join(', ')}`);
  if (filters.urgency) parts.push(`urgency=${filters.urgency.join(', ')}`);
  if (filters.certainty) parts.push(`certainty=${filters.certainty.join(', ')}`);
  if (filters.message_type) parts.push(`message_type=${filters.message_type}`);
  if (filters.status && filters.status !== 'Actual') parts.push(`status=${filters.status}`);
  if (filters.start) parts.push(`start=${filters.start}`);
  if (filters.end) parts.push(`end=${filters.end}`);
  return parts.length > 0 ? parts.join(', ') : NATIONAL_SEARCH;
}

/** An empty array filters nothing, so it is unset like an omitted one (issue #46). */
function nonEmpty<T>(values: T[] | undefined): T[] | undefined {
  return values?.length ? values : undefined;
}

/**
 * Trim free-text event terms and drop blanks, so the terms the service filters on
 * are exactly the terms `describeFilters()` echoes back (issue #30). An array of
 * nothing but blanks is unset.
 */
function normalizeEventFilter(events: string[] | undefined): string[] | undefined {
  return nonEmpty(events?.map((event) => event.trim()).filter((event) => event.length > 0));
}

/** Trim and upper-case a list of codes, dropping blanks and repeats; a list left empty is unset. */
function normalizeCodes(codes: string[] | undefined): string[] | undefined {
  const normalized = codes?.map((code) => code.trim().toUpperCase()).filter((code) => code);
  return nonEmpty([...new Set(normalized)]);
}

/**
 * A blank date-time is unset; one that parses takes its canonical spelling, the
 * form sent upstream and carried in a cursor; any other stays as sent, for the
 * window check to refuse.
 */
function normalizeDateTime(value: string | undefined): string | undefined {
  const trimmed = unsetIfBlank(value);
  return trimmed === undefined ? undefined : (parseDateTime(trimmed)?.text ?? trimmed);
}

/**
 * Reduce blank filters to unset and normalize the rest, keeping only the filter
 * fields; mutex and shape checks come after. `point` also drops internal whitespace
 * so "47.6, -122.3" salvages to the NWS-accepted "47.6,-122.3"; `zone` is upper-cased
 * like `area` and the sibling zone tools so "waz315" doesn't trip the upstream
 * zone-code regex (issue #20).
 */
function normalizeFilters(filters: SearchFilters): SearchFilters {
  return {
    area: unsetIfBlank(filters.area)?.toUpperCase(),
    areas: normalizeCodes(filters.areas),
    point: unsetIfBlank(filters.point)?.replace(/\s+/g, ''),
    zone: unsetIfBlank(filters.zone)?.toUpperCase(),
    zones: normalizeCodes(filters.zones),
    region_type: filters.region_type,
    region: nonEmpty(filters.region),
    event: normalizeEventFilter(filters.event),
    severity: nonEmpty(filters.severity),
    urgency: nonEmpty(filters.urgency),
    certainty: nonEmpty(filters.certainty),
    message_type: filters.message_type,
    status: filters.status,
    start: normalizeDateTime(filters.start),
    end: normalizeDateTime(filters.end),
  };
}

/** The location filters that carry a value; NWS accepts at most one. */
function locationFiltersSet(filters: SearchFilters): string[] {
  return LOCATION_FILTER_FIELDS.filter((fieldName) => filters[fieldName] !== undefined);
}

/** A normalized point NWS accepts: "lat,lon" within coordinate bounds. */
function isValidPoint(point: string): boolean {
  const match = NWS_POINT_PATTERN.exec(point);
  if (!match) return false;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/** A normalized zone code in the NWS zone-code shape, with a real area prefix. */
function isValidZone(zone: string): boolean {
  const [, areaPrefix] = NWS_ZONE_PATTERN.exec(zone) ?? [];
  return areaPrefix !== undefined && VALID_AREA_CODES.has(areaPrefix);
}

/** The codes a pair of location filters, the single-code one and its list, searches. */
function searchedCodes(code: string | undefined, codes: string[] | undefined): string[] {
  return codes ?? (code === undefined ? [] : [code]);
}

/** Refused codes as an error names them. */
function quotedList(codes: readonly string[]): string {
  return codes.map((code) => `"${code}"`).join(', ');
}

/** The normalized `area` or `areas` codes NWS has no state, territory, or marine area for. */
function invalidAreas({ area, areas }: SearchFilters): string[] {
  return searchedCodes(area, areas).filter((code) => !VALID_AREA_CODES.has(code));
}

/** The normalized `zone` or `zones` codes NWS would refuse. */
function invalidZones({ zone, zones }: SearchFilters): string[] {
  return searchedCodes(zone, zones).filter((code) => !isValidZone(code));
}

/** Whether a search covers an issuance window (`/alerts`) rather than the active alerts. */
function isWindowed(filters: SearchFilters): boolean {
  return filters.start !== undefined || filters.end !== undefined;
}

/**
 * What is wrong with a normalized window, or undefined when it is valid or there is
 * none. `start` alone, `end` alone, and `start` equal to `end` are all windows NWS
 * serves: both ends are inclusive. NWS answers a calendar-invalid date-time with a
 * 500, so nothing here reaches it unchecked.
 */
function timeWindowProblem(filters: SearchFilters): string | undefined {
  const { start, end } = filters;
  const startTime = start === undefined ? undefined : parseDateTime(start);
  const endTime = end === undefined ? undefined : parseDateTime(end);
  for (const [field, value, time] of [
    ['start', start, startTime],
    ['end', end, endTime],
  ] as const) {
    if (value !== undefined && time === undefined) {
      return `${field} "${value}" is not a valid ISO 8601 date-time with seconds and an offset (e.g., "2026-11-10T00:00:00Z"), or names a date that does not exist.`;
    }
  }
  if (startTime && endTime && startTime.epochMs > endTime.epochMs) {
    return `start "${start}" is after end "${end}"; the window would hold no messages.`;
  }
  return;
}

/**
 * Whether normalized filters pass every check the handler applies to the filter
 * inputs: one location filter at most, valid areas, point, and zones, and a valid
 * window.
 */
function passesFilterChecks(filters: SearchFilters): boolean {
  return (
    locationFiltersSet(filters).length <= 1 &&
    invalidAreas(filters).length === 0 &&
    (filters.point === undefined || isValidPoint(filters.point)) &&
    invalidZones(filters).length === 0 &&
    timeWindowProblem(filters) === undefined
  );
}

/** The ID prefix every CAP alert message shares, which a keyset leaves out. */
const CAP_ID_PREFIX = 'urn:oid:2.49.0.1.840.0.';

/** A CAP message ID: the shared prefix, the 40-hex message hash, then `segment.version`. */
const CAP_ID_PATTERN = /^urn:oid:2\.49\.0\.1\.840\.0\.([0-9a-f]{40})\.(\d{3}\.\d+)$/;

/**
 * Message IDs as a keyset carries them: grouped by message hash, each group
 * `[hash, ...segment.version]`, because one product issues dozens of segments at
 * one instant and a group spells its hash once. An ID of any other shape (a test
 * heartbeat) is a group of its own, `[id]`.
 */
function compactIds(ids: Iterable<string>): string[][] {
  const groups = new Map<string, string[]>();
  const loose: string[][] = [];
  for (const id of ids) {
    const [, hash, suffix] = CAP_ID_PATTERN.exec(id) ?? [];
    if (hash === undefined || suffix === undefined) {
      loose.push([id]);
      continue;
    }
    const group = groups.get(hash);
    if (group) group.push(suffix);
    else groups.set(hash, [hash, suffix]);
  }
  return [...groups.values(), ...loose];
}

/** The message IDs a keyset's groups spell out. */
function expandIds(groups: readonly (readonly [string, ...string[]])[]): Set<string> {
  const ids = new Set<string>();
  for (const [head, ...suffixes] of groups) {
    if (suffixes.length === 0) ids.add(head);
    for (const suffix of suffixes) ids.add(`${CAP_ID_PREFIX}${head}.${suffix}`);
  }
  return ids;
}

/**
 * The shape of a keyset as decoded. Message IDs only ever drop rows from a
 * response, so beyond their count and grouping nothing about them is checked.
 */
const keysetSchema = z
  .object({
    sent: z.string(),
    ids: z.array(z.tuple([z.string()], z.string())).min(1),
  })
  .strict();

/**
 * Where a windowed walk resumes: the `sent` instant the previous page ended at, and
 * the messages already returned at that instant. NWS orders a window newest first
 * by `sent` alone and reorders messages that share an instant from one request to
 * the next, so a position inside a tie has to be the set of IDs already returned.
 */
interface Keyset {
  /** Message IDs already returned at `sent`. */
  readonly seen: ReadonlySet<string>;
  /** The boundary instant, canonical. */
  readonly sent: string;
  readonly sentMs: number;
}

/**
 * Where a continued page resumes. A token this tool mints carries the normalized
 * filters of the query that minted it; a token from before the query was carried
 * (`{ offset, limit }` alone) has no `filters` and resumes against the filters
 * sent with it. A windowed search's token also carries its keyset, and its
 * `offset` is unused.
 */
interface Continuation {
  filters?: SearchFilters | undefined;
  keyset?: Keyset | undefined;
  limit: number;
  offset: number;
}

const INVALID_CURSOR_HINT =
  'Omit cursor and send the filters to start from the first page, or pass the nextCursor from the previous response unchanged.';

/**
 * Decode a continuation token before any request. Fails as InvalidParams
 * (`invalid_cursor`) for a token that does not decode — `decodeCursor` refuses an
 * `offset` that is not a non-negative safe integer and a `limit` that is not a
 * positive one — or carries filters that fail the input schema or the checks
 * the filter inputs get, and for a pairing no walk could have minted: an offset
 * token sent with `start` or `end` (`inputsWindowed`) or carrying a window, a
 * keyset without a window, or a keyset outside its window or carrying more IDs
 * than a minted one can.
 */
function readCursor(cursor: string, inputsWindowed: boolean, ctx: Context): Continuation {
  const { offset, limit, filters, keyset } = decodeCursor(cursor, ctx);
  const invalid = () => invalidCursor(cursor, INVALID_CURSOR_HINT);

  let carried: SearchFilters | undefined;
  if (filters !== undefined) {
    const parsed = carriedFiltersSchema.safeParse(filters);
    if (!parsed.success) throw invalid();
    carried = normalizeFilters(parsed.data);
    if (!passesFilterChecks(carried)) throw invalid();
  }

  if (keyset === undefined) {
    // An offset token pages the active alerts; no window walk mints one.
    if (inputsWindowed || (carried && isWindowed(carried))) throw invalid();
    return { offset, limit, filters: carried };
  }

  if (!carried || !isWindowed(carried)) throw invalid();
  const parsedKeyset = keysetSchema.safeParse(keyset);
  if (!parsedKeyset.success) throw invalid();
  const sent = parseDateTime(parsedKeyset.data.sent);
  const startMs = carried.start === undefined ? undefined : parseDateTime(carried.start)?.epochMs;
  const endMs = carried.end === undefined ? undefined : parseDateTime(carried.end)?.epochMs;
  const seen = expandIds(parsedKeyset.data.ids);
  if (
    sent === undefined ||
    (startMs !== undefined && sent.epochMs < startMs) ||
    (endMs !== undefined && sent.epochMs > endMs) ||
    seen.size > MAX_CARRIED_IDS
  ) {
    throw invalid();
  }
  return {
    offset,
    limit,
    filters: carried,
    keyset: { sent: sent.text, sentMs: sent.epochMs, seen },
  };
}

const searchAlertsInputSchema = z.object({
  area: z
    .string()
    .optional()
    .meta({ pattern: AREA_INPUT_PATTERN.source })
    .describe(
      'US state/territory code (e.g., "WA", "OK", "PR") or marine area code (e.g., "GM"). Use areas for several. Mutually exclusive with every other location filter.',
    ),
  areas: z
    .array(z.string().meta({ pattern: AREA_INPUT_PATTERN.source }))
    .optional()
    .describe(
      'Area codes to search together, each as area takes it (e.g., ["MA", "ME", "RI"]). An alert affecting several is returned and counted once. Mutually exclusive with every other location filter.',
    ),
  point: z
    .string()
    .optional()
    .meta({ pattern: POINT_INPUT_PATTERN.source })
    .describe(
      'Coordinates as "lat,lon" (e.g., "47.6,-122.3"). Returns alerts whose geometry contains this point. Mutually exclusive with every other location filter.',
    ),
  zone: z
    .string()
    .optional()
    .meta({ pattern: ZONE_INPUT_PATTERN.source })
    .describe(
      'NWS forecast zone (e.g., "WAZ315"), fire zone (e.g., "CAZ288"), or county zone (e.g., "WAC033"). A county code finds alerts issued by county, forecast zone, and fire zone alike; a forecast zone code misses those issued by county (e.g., a Flood Warning), and a fire zone code that is not also a forecast zone code (e.g., "CAZ288") finds fire weather alerts alone. A code NWS has no zone for returns no alerts, and the notice says so. Use zones for several. Mutually exclusive with every other location filter.',
    ),
  zones: z
    .array(z.string().meta({ pattern: ZONE_INPUT_PATTERN.source }))
    .max(MAX_ZONES)
    .optional()
    .describe(
      `Zone codes to search together, at most ${MAX_ZONES}, each as zone takes it (e.g., ["PZZ131", "PZZ135"]). An alert affecting several is returned and counted once, with every zone it affects. The notice names the codes NWS has no zone for. Mutually exclusive with every other location filter.`,
    ),
  region_type: z
    .enum(['Land', 'Marine'])
    .optional()
    .describe(
      'Restrict to land-based or marine alerts. Mutually exclusive with every other location filter.',
    ),
  region: z
    .array(z.enum(MARINE_REGIONS))
    .optional()
    .describe(
      'Restrict to NWS marine region groups: "AL" (Alaska waters), "AT" (Atlantic Ocean), "GL" (Great Lakes), "GM" (Gulf of Mexico), "PA" (Eastern Pacific and US West Coast), "PI" (Central and Western Pacific). Marine alerts only — a land alert never matches. Mutually exclusive with every other location filter.',
    ),
  event: z
    .array(z.string())
    .optional()
    .describe(
      'Filter to specific event types (e.g., ["Tornado Warning"]). Matches are case-insensitive and partial, so "tornado" matches both "Tornado Warning" and "Tornado Watch". Use nws_list_alert_types to discover valid names.',
    ),
  severity: z
    .array(z.enum(['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown']))
    .optional()
    .describe('Filter by severity level.'),
  urgency: z
    .array(z.enum(['Immediate', 'Expected', 'Future', 'Past', 'Unknown']))
    .optional()
    .describe('Filter by urgency level.'),
  certainty: z
    .array(z.enum(['Observed', 'Likely', 'Possible', 'Unlikely', 'Unknown']))
    .optional()
    .describe('Filter by certainty level.'),
  message_type: z
    .enum(['Alert', 'Update', 'Cancel'])
    .optional()
    .describe(
      'Filter by CAP message type: "Alert" for an original issuance, "Update" for a revision of an earlier message, "Cancel" for a cancellation. Applies to active and windowed searches alike.',
    ),
  status: z
    .enum(['Actual', 'Exercise', 'System', 'Test', 'Draft'])
    .default('Actual')
    .describe(
      'Alert status filter. Default "Actual". Use a different value only when you specifically need non-live alerts.',
    ),
  start: z
    .string()
    .optional()
    .meta({ pattern: DATE_TIME_INPUT_PATTERN.source })
    .describe(
      'Search the alert messages issued at or after this time instead of the alerts active now, as an ISO 8601 date-time with seconds and an offset (e.g., "2026-11-10T00:00:00Z" or "2026-11-09T18:00:00-06:00"). The window bounds when each message was sent, inclusive at both ends, not when its hazard was in effect: a warning issued before start is missed even while it was still in effect. A windowed search returns every message issued in the window, updates and cancellations included. NWS keeps alert messages for 7 days. Combines with every filter; omit start and end to search active alerts.',
    ),
  end: z
    .string()
    .optional()
    .meta({ pattern: DATE_TIME_INPUT_PATTERN.source })
    .describe(
      'Latest issuance time to include (inclusive), in the same format as start. On its own it searches every message NWS still keeps that was issued at or before it; equal to start, it searches that one instant. Omit start and end to search active alerts.',
    ),
  limit: pageLimitInput({
    cap: MAX_ALERTS,
    defaultLimit: DEFAULT_ALERTS,
    subject: 'Alerts per page',
    guidance:
      'On an active search totalCount still reports the full number of distinct matches, so a small limit returns a digest of broad or national searches without dropping the total; pass the returned nextCursor as cursor to reach the rest.',
  }),
  cursor: z
    .string()
    .optional()
    .describe(
      "Opaque continuation token from a previous response's nextCursor; send it on its own. Omit for the first page. It carries that query's filters, window, and page size, so the filter inputs, start, end, and limit apply to the first page only. An active search re-fetches the active-alert feed on every call, so alerts are contiguous within one response but not across calls — the active set changes continuously as alerts are issued and expire, so a continued page covers the collection as it stands at that moment. A windowed search continues from the oldest message already returned, so its pages neither repeat nor skip a message; a continued page holds fewer than its page size, with more still remaining, when the walk has already returned many messages sent at the instant it resumes from, since one NWS request serves at most 500.",
    ),
});

/**
 * The filter fields of the input — the window included — which a continuation
 * token carries. Strict, as the input is: a carried key that is not a filter is
 * refused, not stripped.
 */
const carriedFiltersSchema = searchAlertsInputSchema.omit({ limit: true, cursor: true }).strict();

type SearchFilters = z.infer<typeof carriedFiltersSchema>;

/** A window in words, for a heading or an empty result. */
function describeWindow(window: { end?: string | undefined; start?: string | undefined }): string {
  const start = window.start && escapeMarkdownInline(window.start);
  const end = window.end && escapeMarkdownInline(window.end);
  if (start && end) return `between ${start} and ${end}`;
  if (start) return `since ${start}`;
  return `at or before ${end}`;
}

/** What one page of a search hands back to the handler. */
interface SearchPage {
  readonly alerts: readonly Alert[];
  readonly nextCursor?: string | undefined;
  /** The page's own notice, composed after the limit clamp. */
  readonly notice?: string | undefined;
  /** Distinct matches before the page window; an active search's only. */
  readonly totalCount?: number | undefined;
}

/**
 * Zone codes of a search that its answer leaves open: NWS has no current zone for them
 * (`unknown`), or its zone list could not be read to tell (`unchecked`).
 */
interface OpenZones {
  readonly codes: readonly string[];
  readonly reason: 'unchecked' | 'unknown';
}

/**
 * The searched zone codes that `alerts` leave open: every listed one no alert names,
 * or a single `zone` that returned nothing. A `zone` that returned any alert is
 * settled, whatever that alert names.
 */
function unnamedZones({ zone, zones }: SearchFilters, alerts: readonly Alert[]): string[] {
  if (zones === undefined) return zone === undefined || alerts.length > 0 ? [] : [zone];
  const named = new Set(alerts.flatMap((alert) => alert.affectedZones.map(({ code }) => code)));
  return zones.filter((code) => !named.has(code));
}

/**
 * Run a search's requests and, on a first page scoped by zone, look up the codes its
 * answer leaves open. NWS ignores a code it has no zone for without a sign, so a code
 * no returned alert names is a quiet zone, a county whose alerts name only the forecast
 * zones in it, or no zone at all (issue #98).
 * `search` answers with every alert it returned, before a page is cut from them, or
 * undefined when no request could match one. A search that can take more than one
 * request runs whole under the shared call deadline.
 */
async function searchCheckingZones<T extends AlertSearchResult | undefined>(
  filters: SearchFilters,
  isFirstPage: boolean,
  search: (callCtx: Context) => Promise<T>,
  ctx: Context,
): Promise<{ openZones: OpenZones | undefined; result: T }> {
  const checksZones = isFirstPage && searchedCodes(filters.zone, filters.zones).length > 0;
  const resolvesEvents = isWindowed(filters) && filters.event !== undefined;
  if (!checksZones && !resolvesEvents) {
    return { result: await search(ctx), openZones: undefined };
  }
  return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
    const result = await search(deadlineCtx);
    const codes = checksZones ? unnamedZones(filters, result?.alerts ?? []) : [];
    if (codes.length === 0) return { result, openZones: undefined };
    const lookup = await getNwsService().lookUpZones(codes, deadlineCtx, callerSignal);
    if (lookup.status === 'unread') return { result, openZones: { codes, reason: 'unchecked' } };
    const unknown = codes.filter((code) => !lookup.known.has(code));
    return {
      result,
      openZones: unknown.length > 0 ? { codes: unknown, reason: 'unknown' } : undefined,
    };
  });
}

/**
 * What a page owes its caller about its open zone codes. An unchecked code may still be
 * covered by an alert beside it: one found by a county code can name only forecast zones.
 */
function openZonesNotice({ codes, reason }: OpenZones, hasAlerts: boolean): string {
  const [noun, those, it, anyOfThem] =
    codes.length === 1
      ? ['code', 'that code', 'it', 'it']
      : ['codes', 'those codes', 'them', 'one of them'];
  const list = codes.join(', ');
  if (reason === 'unknown') {
    return `NWS has no current zone with ${noun} ${list}, so this result says nothing about any place for ${those}. ${ZONE_CODE_SOURCES}`;
  }
  const county =
    hasAlerts && codes.some((code) => code[2] === 'C')
      ? ' An alert that covers a county can name only the forecast zones in it.'
      : '';
  return `Zone ${noun} ${list} could not be checked against the NWS zone list, and NWS gives no sign when it has no zone with a code: if no alert here covers ${anyOfThem}, that may mean a wrong code, not an all-clear.${county} Search again in a few seconds to check ${it}.`;
}

/** Whether a zone code is a forecast or fire zone on land, the kind that misses county alerts. */
function isLandZoneCode(code: string): boolean {
  return code[2] === 'Z' && !MARINE_AREA_CODES.some((area) => code.startsWith(area));
}

/**
 * Whether a search by `codes` can miss an alert issued by county, which NWS does not match to
 * the forecast or fire zones in that county: it holds a zone on land and no county code of its
 * state. A county code of another state covers none of that zone.
 */
function missesCountyAlerts(codes: readonly string[]): boolean {
  const countyStates = new Set(
    codes.filter((code) => code[2] === 'C').map((code) => code.slice(0, 2)),
  );
  return codes.some((code) => isLandZoneCode(code) && !countyStates.has(code.slice(0, 2)));
}

/** What an empty search by `codes` leaves out; undefined when it leaves nothing out. */
function countyGap(codes: readonly string[]): string | undefined {
  if (!missesCountyAlerts(codes)) return;
  return 'That does not cover alerts issued by county, such as a Flood Warning, which a forecast or fire zone code misses: search the county code as well (county in the nws_get_forecast location or in an nws_find_stations row).';
}

/**
 * The same gap beside alerts a first page did return, where a watch or advisory for the zone
 * would otherwise read as all there is. Judged on the codes NWS has a zone for.
 */
function countyGapBesideAlerts(
  { zone, zones }: SearchFilters,
  openZones: OpenZones | undefined,
): string | undefined {
  const unknown = openZones?.reason === 'unknown' ? openZones.codes : [];
  if (!missesCountyAlerts(searchedCodes(zone, zones).filter((code) => !unknown.includes(code)))) {
    return;
  }
  return 'Alerts issued by county, such as a Flood Warning, are not among these: search the county code as well.';
}

/**
 * What a first page that returned nothing says beside the notice for its open zones.
 * "No alerts matched" is said only of the codes NWS has a zone for, so a search
 * whose every code is unknown says nothing here, and one whose codes went unchecked
 * says only that nothing was returned. Either way a search by land forecast or fire
 * zones alone also says what it cannot find.
 */
function emptyPageNotice(
  subject: string,
  filters: SearchFilters,
  guidance: string,
  openZones: OpenZones | undefined,
): string | undefined {
  const searched = searchedCodes(filters.zone, filters.zones);
  if (openZones?.reason !== 'unknown') {
    const outcome = openZones ? 'were returned for' : 'matched';
    return composeNotice(
      `No ${subject} ${outcome}: ${describeFilters(filters)}.`,
      countyGap(searched),
      guidance,
    );
  }
  const zones = filters.zones?.filter((code) => !openZones.codes.includes(code));
  if (!zones?.length) return;
  // A county code NWS has no zone for covers nothing, so the gap is judged on the rest.
  return composeNotice(
    `No ${subject} matched: ${describeFilters({ ...filters, zones })}.`,
    countyGap(zones),
    guidance,
  );
}

/**
 * One page of the alerts active now. The service fetches and filters the whole
 * active collection — `/alerts/active` takes no upstream limit or cursor — and
 * the page is a window over that array, so continuation is local to one fetch.
 */
async function activePage(
  filters: SearchFilters,
  continuation: Continuation | undefined,
  limit: number,
  ctx: Context,
): Promise<SearchPage> {
  const { result, openZones } = await searchCheckingZones(
    filters,
    continuation === undefined,
    (callCtx) => getNwsService().searchAlerts(filters, callCtx),
    ctx,
  );
  // The service collapses upstream duplicates on id (issue #36), so this is a
  // distinct-alert count, which is what `totalCount` reports.
  const total = result.alerts.length;
  const appliedFilters = describeFilters(filters);
  const offset = continuation?.offset ?? 0;
  const alerts = result.alerts.slice(offset, offset + limit);
  const nextCursor =
    offset + limit < total ? encodeCursor({ offset: offset + limit, limit, filters }) : undefined;

  let notice: string | undefined;
  if (total === 0 && continuation && searchedCodes(filters.zone, filters.zones).length > 0) {
    // No lookup ran, so "matched" would claim more than this page knows of its codes.
    notice = `No active alerts were returned for: ${appliedFilters}. The alerts earlier pages matched are no longer active. Zone codes are checked on a first page only, so call again with those filters and no cursor before reading this as an all-clear.`;
  } else if (total === 0) {
    notice = emptyPageNotice(
      'active alerts',
      filters,
      'Try a broader area, remove severity or event filters, or use nws_list_alert_types to verify event names.',
      openZones,
    );
  } else if (nextCursor) {
    notice = `Returning ${alerts.length} of ${total} matching alerts. Pass nextCursor back as cursor for the next page. Alerts are contiguous within this response only — every call re-fetches the active-alert feed, so a continued page covers the collection as it stands at that moment, and alerts issued or expired in between can shift entries across the page boundary. Duplicate alerts are collapsed on id within each fetch, so the same id arriving on two pages means the active set moved between calls, not that one alert was returned twice.`;
  } else if (continuation && alerts.length === 0) {
    const restart =
      appliedFilters === NATIONAL_SEARCH
        ? `Call again with limit ${limit} and no cursor to restart from the first match.`
        : `To restart from the first match, call again with those filters, limit ${limit}, and no cursor.`;
    notice = `The cursor points past the end of the ${total} alerts matching: ${appliedFilters}. ${restart}`;
  }
  return {
    alerts,
    totalCount: total,
    nextCursor,
    notice: composeNotice(
      openZones && openZonesNotice(openZones, total > 0),
      !continuation && total > 0 ? countyGapBesideAlerts(filters, openZones) : undefined,
      notice,
    ),
  };
}

/**
 * One page of the alert messages issued in a window, newest first, walked with a
 * keyset this tool mints — never NWS's own cursor, which drops messages that share
 * a `sent` instant. A continued page asks for messages sent at or before the
 * boundary instant (`end` is inclusive), as many as were already returned there
 * plus a page plus one, and drops the ones already returned: whatever is left
 * holds the page, and one message more only when more remain. The response is the
 * newest messages at or before the boundary, so it holds the whole tie whenever
 * the tie is smaller than the request, and otherwise more unseen tie members than
 * a page; either way the extra message is exact. The request never passes NWS's
 * 500, so beside many carried IDs the page holds fewer than `limit`; the token
 * keeps `limit`, which the next boundary instant can fill again.
 */
async function windowPage(
  filters: SearchFilters,
  keyset: Keyset | undefined,
  limit: number,
  ctx: Context,
): Promise<SearchPage> {
  const service = getNwsService();
  const appliedFilters = describeFilters(filters);
  const { cutoff, notice: retention } = checkRetention(filters.start, {
    kept: 'alert messages',
    lost: 'messages issued',
  });
  const keptSince = retention ? '' : `NWS keeps alert messages for 7 days, back to ${cutoff}. `;

  const seen = keyset?.seen ?? new Set<string>();
  // `readCursor` holds `seen` to MAX_CARRIED_IDS, so a page holds at least one.
  const pageSize = Math.min(limit, MAX_UPSTREAM_LIMIT - 1 - seen.size);

  const fetchWindow = async (callCtx: Context): Promise<AlertSearchResult | undefined> => {
    // `/alerts` matches an event by its exact name, so each term resolves to the
    // type names it matches in part. A term that matches none must not reach NWS
    // as an empty filter, which would widen the search to every message.
    const eventTypes =
      filters.event && (await service.matchAlertEventTypes(filters.event, callCtx));
    if (eventTypes?.length === 0) return undefined;

    return service.searchAlertWindow(
      {
        ...filters,
        event: eventTypes,
        end: keyset?.sent ?? filters.end,
        limit: seen.size + pageSize + 1,
      },
      callCtx,
    );
  };

  const { result, openZones } = await searchCheckingZones(
    filters,
    keyset === undefined,
    fetchWindow,
    ctx,
  );
  if (!result) {
    return {
      alerts: [],
      notice: composeNotice(
        retention,
        openZones && openZonesNotice(openZones, false),
        `No NWS alert event type matches event=${filters.event?.join(', ')}${openZones ? '' : ', so no message can match'}. Use nws_list_alert_types to find valid event names.`,
      ),
    };
  }
  const unseen = result.alerts.filter((alert) => !seen.has(alert.id));
  const alerts = unseen.slice(0, pageSize);
  const last = unseen.length > pageSize ? alerts.at(-1) : undefined;

  let nextCursor: string | undefined;
  let pageNotice: string | undefined;
  if (last) {
    const boundaryMs = Date.parse(last.sent);
    const boundary = utcDateTime(boundaryMs);
    const atBoundary = alerts
      .filter((alert) => Date.parse(alert.sent) === boundaryMs)
      .map((alert) => alert.id);
    // Offsets differ across offices, so ties compare by instant, never by string.
    const carried = keyset?.sentMs === boundaryMs ? [...seen, ...atBoundary] : atBoundary;
    const returning = `Returning ${alerts.length} alert message${alerts.length === 1 ? '' : 's'}, newest first`;
    if (carried.length <= MAX_CARRIED_IDS) {
      nextCursor = encodeCursor({
        offset: 0,
        limit,
        filters,
        keyset: { sent: boundary, ids: compactIds(carried) },
      });
      pageNotice = `${returning}; older messages in this window remain. Pass nextCursor back as cursor for the next page, which picks up where this one ends; a walk returns each message once.`;
    } else {
      pageNotice = `${returning}. More remain, but this walk has already returned ${carried.length} issued at ${boundary}, more than one NWS request can page past; narrow the filters, or move end to just before ${boundary}, to reach the rest.`;
    }
  } else if (alerts.length === 0) {
    pageNotice = keyset
      ? `No alert messages remain past the previous page for: ${appliedFilters}. NWS keeps alert messages for 7 days, back to ${cutoff}; any that aged out since that page are gone.`
      : emptyPageNotice(
          'alert messages',
          filters,
          `${keptSince}Widen the window or remove filters, or omit start and end to search the alerts active now.`,
          openZones,
        );
  }
  return {
    alerts,
    nextCursor,
    notice: composeNotice(
      retention,
      openZones && openZonesNotice(openZones, alerts.length > 0),
      !keyset && alerts.length > 0 ? countyGapBesideAlerts(filters, openZones) : undefined,
      pageNotice,
    ),
  };
}

export const searchAlertsTool = tool('nws_search_alerts', {
  description:
    'Search weather alerts (watches, warnings, advisories) across the US: the alerts active now, or — with start and/or end — every alert message issued in that window within the last 7 days, updates and cancellations included, to answer whether a place was under a warning at a past time. Filter by one or more states or zones, coordinates, land/marine region, event type, severity, urgency, certainty, or message type. The location filters — area, areas, point, zone, zones, region_type, and region — are mutually exclusive: provide at most one. Omit all filters for a national search.',
  annotations: { readOnlyHint: true },
  // Every reason is caller input NWS cannot serve, so each logs at notice rather
  // than error. All are rejected before any request except invalid_point, which
  // the service also raises when NWS refuses a well-formed point outside its
  // coverage.
  errors: [
    {
      reason: 'mutually_exclusive_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than one of area, areas, point, zone, zones, region_type, or region provided',
      recovery:
        'Provide at most one of area, areas, point, zone, zones, region_type, or region — they are mutually exclusive filters.',
      severity: 'notice',
    },
    {
      reason: 'invalid_area_code',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An area or areas code is not a recognized US state, territory, or marine area',
      recovery:
        'Provide a 2-letter US state/territory code (e.g., "WA") or marine area code (e.g., "GM").',
      severity: 'notice',
    },
    {
      reason: 'invalid_point',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Point coordinates are malformed, outside valid bounds, or outside NWS coverage (US states, territories, and adjacent marine areas)',
      recovery:
        'Provide "lat,lon" with latitude -90 to 90 and longitude -180 to 180 (e.g., "47.6,-122.3") for a location NWS covers: the US states, territories, or adjacent marine areas.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_zone',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A zone or zones code does not match the NWS zone-code shape',
      recovery: `Provide a 2-letter state/territory or marine code, then C for a county zone or Z for a forecast or fire zone, then 3 digits (e.g., "WAZ315", "WAC033"). ${ZONE_CODE_SOURCES}`,
      severity: 'notice',
    },
    {
      reason: 'invalid_time_window',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start or end is not a valid ISO 8601 date-time with seconds and an offset, or start is after end',
      recovery:
        'Pass start and end as ISO 8601 date-times with seconds and an offset (e.g., "2026-11-10T00:00:00Z" or "2026-11-09T18:00:00-06:00") with start no later than end, or omit both to search the alerts active now.',
      severity: 'notice',
    },
  ],

  // The name nws_get_zone_forecast gives the same code.
  inputAliases: { zone_id: 'zone' },
  input: searchAlertsInputSchema,

  output: z.object({
    alerts: z
      .array(alertOutputSchema)
      .describe(
        'Matching alerts for this page — on a windowed search, the alert messages issued in the window, newest first (at most the applied limit)',
      ),
    window: z
      .object({
        start: z.string().optional().describe('Earliest issuance time searched (inclusive)'),
        end: z.string().optional().describe('Latest issuance time searched (inclusive)'),
      })
      .optional()
      .describe(
        'The issuance window a windowed search covered, as sent to NWS; absent on a search of the alerts active now',
      ),
  }),

  // Result-set context the agent reasons with — counts, applied filters echo, and empty-result
  // guidance. Populated via ctx.enrich(...) so it reaches structuredContent and content[] alike;
  // kept out of the domain return.
  enrichment: {
    totalCount: z
      .number()
      .optional()
      .describe(
        'Total distinct alerts matching the filters in this fetch, before the page window is applied. NWS repeats some alerts verbatim within one response; the copies are collapsed on id, so this counts each alert once. Compare against shown to tell whether matches were withheld from this page. Reported on every search of the active alerts; absent on a windowed search, for which NWS gives no total.',
      ),
    shown: z.number().describe('Number of alerts included in this response'),
    appliedFilters: z
      .string()
      .describe('Summary of applied search filters, the start and end of a window included'),
    nextCursor: z
      .string()
      .optional()
      .describe(
        "Opaque token for the next page of matches — pass it back as `cursor` on its own; it carries this query's filters, window, and page size. Omitted when this is the last page.",
      ),
    requestedLimit: z
      .number()
      .optional()
      .describe(
        `The limit asked for, when it exceeded the ${MAX_ALERTS}-alert page cap; absent otherwise.`,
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
        'Guidance when the requested limit exceeded the page cap, when no alerts matched (echoes applied filters and suggests how to broaden), when NWS has no current zone with a searched code or the code could not be checked (the result is then no all-clear for it), when matches remain beyond this page, when the supplied cursor points past the end of the match set, or when a window starts before the 7 days NWS keeps alert messages for.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value) => `> ${escapeMarkdownInline(String(value))}` },
    totalCount: { label: 'Total Alerts' },
    shown: { label: 'Shown' },
    appliedFilters: { label: 'Filters' },
    nextCursor: { label: 'Next Cursor' },
    requestedLimit: { label: 'Requested Limit' },
    effectiveLimit: { label: 'Applied Limit' },
  },

  async handler(input, ctx) {
    // The token is decoded before any request, so one this tool never minted
    // costs no fetch. A token it minted carries its query, which governs the
    // continued page: the filter inputs, like limit, shape the first page only.
    // A token without filters resumes against the filter inputs.
    const cursor = unsetIfBlank(input.cursor);
    // Blanks are unset from here on, so only filters that carry a value count
    // toward mutual exclusion and reach the shape checks below (issue #46).
    const inputFilters = normalizeFilters(input);
    const continuation =
      cursor === undefined ? undefined : readCursor(cursor, isWindowed(inputFilters), ctx);
    const filters = continuation?.filters ?? inputFilters;

    const activeLocationFilters = locationFiltersSet(filters);
    if (activeLocationFilters.length > 1) {
      throw ctx.fail(
        'mutually_exclusive_filters',
        `Provided ${activeLocationFilters.join(', ')}; only one of area, areas, point, zone, zones, region_type, or region is allowed.`,
      );
    }

    const badAreas = invalidAreas(filters);
    if (badAreas.length > 0) {
      throw ctx.fail(
        'invalid_area_code',
        `Invalid area code${badAreas.length === 1 ? '' : 's'} ${quotedList(badAreas)}. Use a 2-letter US state/territory code (e.g., "WA", "OK", "PR") or marine area code (e.g., "GM").`,
      );
    }

    if (filters.point && !isValidPoint(filters.point)) {
      throw ctx.fail(
        'invalid_point',
        `Invalid point "${filters.point}". Provide "lat,lon" with latitude -90 to 90 and longitude -180 to 180 (e.g., "47.6,-122.3").`,
      );
    }

    const badZones = invalidZones(filters);
    if (badZones.length > 0) {
      throw ctx.fail(
        'invalid_zone',
        `Invalid zone${badZones.length === 1 ? '' : 's'} ${quotedList(badZones)}. Provide a 2-letter state/territory or marine code, then C or Z, then 3 digits (e.g., "WAZ315", "WAC033").`,
      );
    }

    const windowProblem = timeWindowProblem(filters);
    if (windowProblem) {
      throw ctx.fail(
        'invalid_time_window',
        windowProblem,
        { start: filters.start, end: filters.end },
        { literals: ['start', 'end'] },
      );
    }

    // The cursor carries its own page size, held to the cap; a first page holds
    // `limit` to the cap and discloses the clamp.
    const { effectiveLimit, clamp }: PageLimit = continuation
      ? { effectiveLimit: Math.min(continuation.limit, MAX_ALERTS) }
      : clampPageLimit(input.limit, MAX_ALERTS, 'nws_search_alerts', ctx);
    const windowed = isWindowed(filters);
    const page = windowed
      ? await windowPage(filters, continuation?.keyset, effectiveLimit, ctx)
      : await activePage(filters, continuation, effectiveLimit, ctx);
    const appliedFilters = describeFilters(filters);

    ctx.log.info('Alerts search completed', {
      windowed,
      total: page.totalCount,
      shown: page.alerts.length,
      appliedFilters,
    });

    ctx.enrich({
      ...(page.totalCount === undefined ? {} : { totalCount: page.totalCount }),
      shown: page.alerts.length,
      appliedFilters,
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      ...clamp?.fields,
    });
    const notice = composeNotice(clamp?.notice, page.notice);
    if (notice) ctx.enrich.notice(notice);

    return {
      alerts: page.alerts.map(toAlertOutput),
      ...(windowed
        ? {
            window: {
              ...(filters.start ? { start: filters.start } : {}),
              ...(filters.end ? { end: filters.end } : {}),
            },
          }
        : {}),
    };
  },

  format: (result) => {
    const { alerts, window } = result;
    if (alerts.length === 0) {
      return [
        {
          type: 'text',
          // Why is the notice's to say: an unknown zone code returns nothing too.
          text: window
            ? `No alert messages issued ${describeWindow(window)} were returned. See the notice below for what that means and what to try next.`
            : 'No active alerts were returned. See the notice below for what that means and what to try next.',
        },
      ];
    }

    const plural = alerts.length === 1 ? '' : 's';
    const lines = [
      window
        ? `## ${alerts.length} Alert Message${plural} Issued ${describeWindow(window)}\n`
        : `## ${alerts.length} Active Alert${plural}\n`,
    ];

    for (const alert of alerts) {
      lines.push(...alertMarkdownLines(alert), '', '---', '');
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
