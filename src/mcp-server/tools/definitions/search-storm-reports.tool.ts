/**
 * @fileoverview Tool: nws_search_storm_reports — finds preliminary NWS storm reports
 * (snowfall, hail, wind, flooding, damage) around a point.
 * @module mcp-server/tools/definitions/search-storm-reports
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { decodeCursor, encodeCursor, escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import {
  countEventTypes,
  eventTypeTest,
  KNOWN_EVENT_TYPES,
  knownTypesMatching,
} from '@/services/storm-reports/event-types.js';
import {
  compareReportOrder,
  getStormReportService,
  type ReportOrder,
  type StormReport,
  type StormReportSearch,
} from '@/services/storm-reports/storm-report-service.js';
import { COORDINATE_ALIASES } from '../coordinate-aliases.js';
import { parseDateTime, utcDateTime } from '../date-time.js';
import { formatDistanceKm, formatTimestamp, fToC, roundTenth } from '../format-utils.js';
import {
  clampPageLimit,
  composeNotice,
  invalidCursor,
  type PageLimit,
  pageLimitInput,
} from '../page-limit.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/**
 * Upper bound on reports per page. The whole match set is gathered on every call and no
 * request bounds it, so this is this server's own choice, in line with the other paged tools.
 */
const MAX_REPORTS = 500;
const DEFAULT_REPORTS = 25;
const MAX_RADIUS_KM = 500;
/** NWS keeps its text products about 7 days. */
const MAX_HOURS = 168;
const HOUR_MS = 3_600_000;

/** What a search covers: everything but the page. A cursor carries it whole. */
interface SearchQuery {
  /** Caller's terms, trimmed; undefined for every type. */
  readonly eventTypes?: readonly string[] | undefined;
  readonly latitude: number;
  readonly longitude: number;
  readonly radiusKm: number;
  /** Earliest event time (inclusive), fixed by the first page so that later ones share it. */
  readonly since: string;
}

/** The query and position a continuation token carries beside the generic `offset` and `limit`. */
const carriedSchema = z.object({
  query: z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      radiusKm: z.number().positive().max(MAX_RADIUS_KM),
      since: z.string().refine((value) => parseDateTime(value) !== undefined),
      eventTypes: z
        .array(z.string().refine((term) => knownTypesMatching(term).length > 0))
        .min(1)
        .optional(),
    })
    .strict(),
  after: z
    .object({
      timeMs: z.number().int(),
      metres: z.number().int().min(0),
      hash: z.string().min(1).max(64),
    })
    .strict(),
});

/** Where a continued page resumes. */
interface Continuation {
  /** The last report of the page before. */
  readonly after: ReportOrder;
  readonly limit: number;
  readonly query: SearchQuery;
}

const INVALID_CURSOR_HINT =
  'Omit cursor to start from the first page, or pass the nextCursor from the previous response unchanged.';

/**
 * Decode a continuation token before any request. It fails as `invalid_cursor` when this tool
 * did not mint it, and when the call's coordinates are not the ones it was minted for: they
 * are required inputs, so a different pair asks for a different search.
 */
function readCursor(cursor: string, latitude: number, longitude: number, ctx: Context) {
  const { limit, ...carried } = decodeCursor(cursor, ctx);
  const parsed = carriedSchema.safeParse(carried);
  if (!parsed.success) throw invalidCursor(cursor, INVALID_CURSOR_HINT);
  const { after, query } = parsed.data;
  if (query.latitude !== latitude || query.longitude !== longitude) {
    throw invalidCursor(
      cursor,
      `This cursor continues a search around latitude ${query.latitude}, longitude ${query.longitude}. Send those coordinates with it, or omit cursor to search around another point.`,
    );
  }
  return { after, limit, query } satisfies Continuation;
}

/** Trim the terms and drop blanks and repeats; a list left empty is unset. */
function normalizeTerms(terms: readonly string[] | undefined): string[] | undefined {
  const normalized = [...new Set(terms?.map((term) => term.trim()).filter(Boolean))];
  return normalized.length > 0 ? normalized : undefined;
}

/** The report types any of `terms` selects, among those that occur in `reports`, lowercased. */
function selectedTypes(terms: readonly string[], reports: readonly StormReport[]): Set<string> {
  const tests = terms.map(eventTypeTest);
  const types = new Set(reports.map(({ eventType }) => eventType.toLowerCase()));
  return new Set([...types].filter((type) => tests.some((test) => test(type))));
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * What NWS filed that the answer may lack, and what the caller can do about it. `hasMore`
 * warns a caller about to page on: a later page starts past this one, so it would not go
 * back for a report found since.
 */
function gapsNotice(
  { gaps, productsListed }: StormReportSearch,
  isFirstPage: boolean,
  hasMore: boolean,
): string | undefined {
  const { failedProducts, listedBackTo, unreached } = gaps;
  const products = plural(productsListed, 'storm report product');
  const causes = [
    failedProducts > 0 && `${failedProducts} of ${products} could not be read`,
    unreached &&
      `this call ran out of time before reading ${unreached.count} of ${products}, issued at or before ${unreached.newestIssuedAt}`,
    listedBackTo &&
      `the NWS product list could be read only back to ${listedBackTo}, so products issued before then are not in it`,
  ].filter((cause) => typeof cause === 'string');
  if (causes.length === 0) return;
  const list = causes.join('; ');
  const same = isFirstPage ? 'the same inputs' : 'the same cursor';
  const before = hasMore ? ' before paging on' : '';
  return `Reports may be missing and totalCount is not complete: ${list}. Call again with ${same}${before} to try for the rest; products already read are kept.`;
}

function unreadableNotice({ gaps }: StormReportSearch): string | undefined {
  const { count, offices } = gaps.unreadableEntries;
  if (count === 0) return;
  // A product that names no office is found only in the list of every office's.
  const products = offices.map(
    (office) => `https://api.weather.gov/products/types/LSR${office && `/locations/${office}`}`,
  );
  const entries = count === 1 ? '1 report entry is' : `${count} report entries are`;
  return `${entries} left out for want of a readable time, position, or type, and may belong to this search. The products are at ${products.join(' and ')}.`;
}

const inchesToMm = (value: number) => `${Math.round(value * 254) / 10} mm`;
const milesToKm = (value: number) => `${roundTenth(value * 1.609344)} km`;

/** The metric value shown beside an amount, by NWS's unit name in lower case. */
const METRIC: ReadonlyMap<string, (value: number) => string> = new Map([
  ['inch', inchesToMm],
  ['inches', inchesToMm],
  ['mile', milesToKm],
  ['miles', milesToKm],
  ['mph', (value) => `${Math.round(value * 1.609344)} km/h`],
  ['f', (value) => `${fToC(value)}°C`],
]);

const outputReportSchema = z
  .object({
    eventType: z
      .string()
      .describe(
        'Report type as NWS writes it: Tstm is thunderstorm, Wnd wind, Gst gust, Dmg damage (e.g., "Snow", "Tstm Wnd Dmg").',
      ),
    time: z
      .string()
      .describe(
        'When the event happened or was measured, not when it was filed (ISO 8601, UTC). The remarks can give the period an amount covers.',
      ),
    place: z
      .string()
      .nullable()
      .describe(
        'Distance in miles and direction from a town, then the town ("2 S Clayton" is 2 miles south of Clayton), cut by NWS at 23 characters.',
      ),
    county: z
      .string()
      .nullable()
      .describe('County or parish, cut by NWS at 19 characters, or a marine zone code ("GMZ054").'),
    state: z
      .string()
      .nullable()
      .describe('State or territory code, or the 2-letter prefix of a marine zone ("GM").'),
    latitude: z.number().describe('Latitude, to the hundredth of a degree NWS gives.'),
    longitude: z.number().describe('Longitude, to the hundredth of a degree NWS gives.'),
    distanceKm: z.number().describe('Distance from the search point in kilometers.'),
    bearing: z
      .string()
      .nullable()
      .describe('Compass direction from the search point (e.g., "NW"); null at the point itself.'),
    magnitude: z
      .string()
      .nullable()
      .describe(
        'Amount at the precision NWS gave (e.g., "10.2"). "T" is a trace, too little to measure. Null when none was given, which is not zero.',
      ),
    magnitudeUnit: z
      .string()
      .nullable()
      .describe('Unit of the amount as NWS writes it (e.g., "inch", "mph").'),
    magnitudeBasis: z
      .enum(['measured', 'estimated', 'unknown'])
      .nullable()
      .describe('How the amount is known, as NWS marked it; null when it did not say.'),
    source: z
      .string()
      .nullable()
      .describe('Who reported it, cut by NWS (e.g., "Trained Spotter", "Department of Hig").'),
    remarks: z
      .string()
      .nullable()
      .describe(
        'The office\'s remarks in full. Deaths and injuries, when reported, open them ("*** 1 FATAL, 2 INJ ***").',
      ),
    office: z
      .string()
      .describe('Forecast office that filed it, as nws_get_office_discussion takes it.'),
    issuedAt: z.string().describe('When the office filed it (ISO 8601, UTC).'),
    correction: z
      .boolean()
      .describe(
        'Whether it was filed in a product NWS marked as a correction. An earlier version of the report can be listed too, since NWS does not say which report a correction replaces.',
      ),
  })
  .describe('One preliminary storm report');

type OutputReport = z.infer<typeof outputReportSchema>;

/** The amount as text: `10.2 inch (259.1 mm), measured`. */
function formatAmount({ magnitude, magnitudeBasis, magnitudeUnit }: OutputReport): string {
  if (magnitude === null) return 'none given';
  const given = magnitudeUnit ? `${magnitude} ${magnitudeUnit}` : magnitude;
  const metric = /^[-+]?[\d.]+$/.test(magnitude)
    ? METRIC.get(magnitudeUnit?.toLowerCase() ?? '')?.(Number(magnitude))
    : undefined;
  return [
    magnitude === 'T' ? `trace (${given})` : given,
    metric && ` (${metric})`,
    magnitudeBasis && `, ${magnitudeBasis === 'unknown' ? 'basis unknown' : magnitudeBasis}`,
  ]
    .filter(Boolean)
    .join('');
}

function reportLines(report: OutputReport, timeZone: string | null): string[] {
  const time = (iso: string) => escapeMarkdownInline(formatTimestamp(iso, timeZone));
  const text = (value: string | null) =>
    value === null ? 'not given' : escapeMarkdownInline(value);
  const area = [report.county, report.state].filter((part) => part !== null).join(', ');
  return [
    `### ${escapeMarkdownInline(report.eventType)}: ${report.place === null ? 'place not given' : escapeMarkdownInline(report.place)}`,
    `**Time:** ${time(report.time)}`,
    `**County or zone:** ${text(area || null)}`,
    `**Position:** ${report.latitude}, ${report.longitude}; ${formatDistanceKm(report.distanceKm)}${report.bearing ? ` ${report.bearing}` : ''} from the search point`,
    `**Amount:** ${escapeMarkdownInline(formatAmount(report))}`,
    `**Reported by:** ${text(report.source)}`,
    `**Filed:** ${escapeMarkdownInline(report.office)}, ${time(report.issuedAt)}${report.correction ? ', in a correction' : ''}`,
    ...(report.remarks === null ? [] : [`**Remarks:** ${escapeMarkdownInline(report.remarks)}`]),
  ];
}

export const searchStormReportsTool = tool('nws_search_storm_reports', {
  description:
    'Find preliminary NWS storm reports around a point: snowfall, rain, hail, and wind amounts, flooding, wind damage, tornadoes, and other effects that observers reported to forecast offices in the last 7 days. Use it for what happened; forecasts and alerts give what was expected. Returns reports newest first with time, place, amount, who reported it, and remarks. Reports are often filed hours after the event, so an empty result does not show that nothing happened.',
  annotations: { readOnlyHint: true },
  errors: [
    {
      reason: 'out_of_scope',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No NWS forecast office covers any part of the search area',
      recovery:
        'Provide coordinates within US states, territories, or their coastal waters, or raise radius_km until the area reaches them.',
      severity: 'notice',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_event_type',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An event_types term matches no NWS storm report type',
      recovery:
        'Use a type listed in this error or a word from one (e.g., "snow", "hail", "flood", "wind damage"), or omit event_types for every type.',
      severity: 'notice',
    },
  ],

  inputAliases: {
    ...COORDINATE_ALIASES,
    event: 'event_types',
    event_type: 'event_types',
  },
  input: z.object({
    latitude: z.number().min(-90).max(90).describe('Latitude of the point to search around.'),
    longitude: z.number().min(-180).max(180).describe('Longitude of the point to search around.'),
    radius_km: z
      .number()
      .positive()
      .max(MAX_RADIUS_KM)
      .default(50)
      .describe(`Search radius in kilometers (default 50, at most ${MAX_RADIUS_KM}).`),
    hours: z
      .number()
      .int()
      .min(1)
      .max(MAX_HOURS)
      .default(24)
      .describe(
        `How far back to search, in hours before now, by when the event happened (default 24, at most ${MAX_HOURS}, about as long as NWS keeps reports). A report filed late counts by its event time.`,
      ),
    event_types: z
      .array(z.string())
      .optional()
      .describe(
        'Report types to keep, each a type or a word from one, in any case (e.g., ["snow"], ["wind damage", "hail"]). "flood" keeps every flood type, and "thunderstorm wind" leaves out the Non-Tstm types. matchedEventTypes lists what the terms selected. Omit for every type.',
      ),
    limit: pageLimitInput({
      cap: MAX_REPORTS,
      defaultLimit: DEFAULT_REPORTS,
      subject: 'Reports per page',
      guidance:
        'totalCount and typeCounts still cover every matching report; pass the returned nextCursor as cursor to reach the rest.',
    }),
    cursor: z
      .string()
      .optional()
      .describe(
        "Opaque continuation token from a previous response's nextCursor. Send it with the same latitude and longitude. It carries that search's radius, window, types, and page size, so the other inputs apply to the first page only. Pages neither repeat nor skip a report when new ones are filed in between; a new report of a later event than the last one returned is found by a new search.",
      ),
  }),

  output: z.object({
    reports: z
      .array(outputReportSchema)
      .describe('Matching reports of this page, newest event first, nearest first at one time'),
    typeCounts: z
      .array(
        z
          .object({
            eventType: z.string().describe('Report type'),
            count: z.number().describe('Matching reports of this type'),
          })
          .describe('One report type and how many matched'),
      )
      .describe('Matching reports by type across every page, most first'),
    timeZone: z
      .string()
      .nullable()
      .describe(
        'IANA time zone of the search point, which the text shows local times in; null when NWS gives none.',
      ),
    windowStart: z
      .string()
      .describe('Earliest event time searched, inclusive (ISO 8601, UTC); the same on every page'),
    offices: z
      .array(z.string())
      .describe(
        'Forecast offices whose reports were searched: every one whose area is in or just outside the circle',
      ),
  }),

  enrichment: {
    totalCount: z
      .number()
      .describe(
        'Distinct reports that match, before the page limit, as NWS has them at this call. A report repeated in a summary counts once. Compare it with shown to tell whether reports were left for later pages. Not complete when the notice says reports may be missing.',
      ),
    shown: z.number().describe('Number of reports in this page'),
    appliedFilters: z
      .string()
      .describe('The area, window, and report types searched, which a cursor carries'),
    matchedEventTypes: z
      .array(z.string())
      .optional()
      .describe('Report types the event_types terms selected; absent without them'),
    nextCursor: z
      .string()
      .optional()
      .describe(
        'Opaque token for the next page: pass it back as `cursor` with the same latitude and longitude. Omitted on the last page.',
      ),
    requestedLimit: z
      .number()
      .optional()
      .describe(
        `The limit asked for, when it exceeded the ${MAX_REPORTS}-report page cap; absent otherwise.`,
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
        'What may be missing from the result and why, what an empty result means, how many reports of other types a filter left out, and how to reach the next page.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value) => `> ${escapeMarkdownInline(String(value))}` },
    totalCount: { label: 'Total Reports' },
    shown: { label: 'Shown' },
    appliedFilters: { label: 'Search' },
    matchedEventTypes: {
      render: (types) => `**Matched Types:** ${types?.map(escapeMarkdownInline).join(', ')}`,
    },
    nextCursor: { label: 'Next Cursor' },
    requestedLimit: { label: 'Requested Limit' },
    effectiveLimit: { label: 'Applied Limit' },
  },

  async handler(input, ctx) {
    const { latitude, longitude } = input;
    const cursor = unsetIfBlank(input.cursor);
    const continuation: Continuation | undefined =
      cursor === undefined ? undefined : readCursor(cursor, latitude, longitude, ctx);
    const query: SearchQuery = continuation?.query ?? {
      latitude,
      longitude,
      radiusKm: input.radius_km,
      since: utcDateTime(Math.floor(Date.now() / 1000) * 1000 - input.hours * HOUR_MS),
      eventTypes: normalizeTerms(input.event_types),
    };
    const { eventTypes: terms, radiusKm, since } = query;

    const unknown = terms?.filter((term) => knownTypesMatching(term).length === 0) ?? [];
    if (unknown.length > 0) {
      throw ctx.fail(
        'unknown_event_type',
        `No NWS storm report type matches ${unknown.map((term) => `"${term}"`).join(', ')}. The types are: ${KNOWN_EVENT_TYPES.join(', ')}.`,
        { unknown, eventTypes: [...KNOWN_EVENT_TYPES] },
      );
    }

    const { effectiveLimit, clamp }: PageLimit = continuation
      ? { effectiveLimit: Math.min(continuation.limit, MAX_REPORTS) }
      : clampPageLimit(input.limit, MAX_REPORTS, 'nws_search_storm_reports', ctx);

    const result = await getStormReportService().search(
      { latitude, longitude, radiusKm, windowStartMs: Date.parse(since) },
      ctx,
    );

    const selected = terms && selectedTypes(terms, result.reports);
    const matches = selected
      ? result.reports.filter(({ eventType }) => selected.has(eventType.toLowerCase()))
      : result.reports;
    const typeCounts = countEventTypes(matches.map(({ eventType }) => eventType));
    const after = continuation?.after;
    const remaining = after
      ? matches.filter(({ order }) => compareReportOrder(order, after) > 0)
      : matches;
    const page = remaining.slice(0, effectiveLimit);
    const last = remaining.length > page.length ? page.at(-1) : undefined;

    const area = `within ${radiusKm} km of (${latitude}, ${longitude})`;
    ctx.enrich({
      totalCount: matches.length,
      shown: page.length,
      appliedFilters: `${area}, events since ${since}${terms ? `, event_types=${terms.join(', ')}` : ''}`,
      ...(terms && {
        // A type NWS adds later is in no list here, so the ones found count too.
        matchedEventTypes: [
          ...new Set([
            ...terms.flatMap(knownTypesMatching),
            ...typeCounts.map(({ eventType }) => eventType),
          ]),
        ].sort((a, b) => a.localeCompare(b)),
      }),
      ...(last && {
        nextCursor: encodeCursor({ offset: 0, limit: effectiveLimit, query, after: last.order }),
      }),
      ...clamp?.fields,
    });

    // A later page continues matches already described, so only an empty one says it again.
    const others =
      selected && (!continuation || matches.length === 0)
        ? countEventTypes(
            result.reports.flatMap(({ eventType }) =>
              selected.has(eventType.toLowerCase()) ? [] : [eventType],
            ),
          )
        : [];
    const otherCounts = others.map(({ count, eventType }) => `${eventType} ${count}`).join(', ');

    let pageNotice: string | undefined;
    if (matches.length === 0) {
      pageNotice = composeNotice(
        `No ${terms ? 'matching ' : ''}storm reports were found ${area} for events since ${since}.`,
        otherCounts ? `Reports of other types there: ${otherCounts}.` : undefined,
        'Reports are preliminary and often filed hours after the event, so this does not show that nothing happened.',
      );
    } else if (page.length === 0) {
      pageNotice = 'No reports remain past the previous page.';
    } else if (last) {
      pageNotice = `This page holds ${page.length} of ${plural(matches.length, 'report')}. Pass nextCursor back as cursor, with the same latitude and longitude, for the next page.`;
    }
    const notice = composeNotice(
      clamp?.notice,
      gapsNotice(result, continuation === undefined, last !== undefined),
      unreadableNotice(result),
      page.length > 0 && result.timeZone === undefined
        ? 'NWS gave no time zone for this point, so times are in UTC only.'
        : undefined,
      matches.length > 0 && otherCounts
        ? `Other reports in the area, left out by event_types: ${otherCounts}.`
        : undefined,
      pageNotice,
    );
    if (notice) ctx.enrich.notice(notice);

    return {
      reports: page.map(({ order, ...report }) => report),
      typeCounts,
      timeZone: result.timeZone ?? null,
      windowStart: since,
      offices: [...result.offices],
    };
  },

  format: ({ offices, reports, timeZone, typeCounts, windowStart }) => {
    const summary = [
      `**Events since:** ${escapeMarkdownInline(formatTimestamp(windowStart, timeZone))}`,
      `**Time zone:** ${timeZone === null ? 'not known; times are UTC' : escapeMarkdownInline(timeZone)}`,
      `**All matches by type:** ${typeCounts.map(({ count, eventType }) => `${escapeMarkdownInline(eventType)} ${count}`).join(', ') || 'none'}`,
      `**Offices searched:** ${offices.map(escapeMarkdownInline).join(', ')}`,
    ];
    const heading =
      reports.length === 0
        ? 'No storm reports in this page. See the notice below for what that means.'
        : `## ${plural(reports.length, 'Preliminary Storm Report')}`;
    const blocks = reports.map((report) => reportLines(report, timeZone).join('\n'));
    return [{ type: 'text', text: [heading, summary.join('\n'), ...blocks].join('\n\n') }];
  },
});
