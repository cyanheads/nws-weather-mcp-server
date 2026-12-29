/**
 * @fileoverview Tool: nws_get_office_discussion — fetches a narrative product from a
 * Weather Forecast Office, a marine forecast center, a national center, or a climate/TAF
 * station — either the newest on file or the newest issued strictly before `issued_before`.
 * A product too large to inline comes back as an outline of its sections, and `sections`
 * selects AFD sections or zone segments from any product that has them. A response whose
 * zone segments have all passed their UGC expiry says so in its notice, as does a national
 * product its center should have replaced when reading the newest issuance.
 * @module mcp-server/tools/definitions/get-office-discussion
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  DEFAULT_OUTLINE_BUDGET_BYTES,
  escapeMarkdownInline,
  markdown,
} from '@cyanheads/mcp-ts-core/utils';
import {
  type FireZoneOffice,
  getNwsService,
  type OfficeDiscussionResult,
} from '@/services/nws/nws-service.js';
import { FIRE_ZONE_CODE_PATTERN } from '@/services/nws/office-products.js';
import {
  isOutlookProductType,
  OUTLOOK_PRODUCT_TYPES,
  outlookNotice,
} from '@/services/nws/outlook-products.js';
import {
  latestUgcExpiry,
  type ProductPart,
  type ProductPartition,
  partitionProduct,
  partMatches,
} from '@/services/nws/product-sections.js';
import { isStationProductType, STATION_PRODUCT_TYPES } from '@/services/nws/station-products.js';
import { MARINE_PRODUCT_TYPES } from '@/services/nws/zone-products.js';
import { withCallDeadline } from '@/services/upstream/call-deadline.js';
import { DATE_TIME_INPUT_PATTERN, type DateTime, parseDateTime } from '../date-time.js';
import { composeNotice } from '../page-limit.js';
import { unsetIfBlank } from '../unset-if-blank.js';

/**
 * Location/station code shape advertised as a JSON Schema `pattern` (issues #54, #126):
 * 2–4 letters or digits in any case, with surrounding whitespace, which the schema trims.
 * Covers 2–3 character WFO/marine/national codes ("SEW", "PR", "PQ1") and 4-character US
 * ICAO station IDs for CLI and TAF ("KSEA", "K1V4", "PAFA", "NSTU"); a malformed or
 * non-US code still fails in the service as no_products.
 */
export const OFFICE_INPUT_PATTERN = /^\s*[A-Za-z0-9]{2,4}\s*$/;

/** Per-surface byte budget past which a product is outlined instead of inlined. */
const BUDGET_BYTES = DEFAULT_OUTLINE_BUDGET_BYTES;

const encoder = new TextEncoder();
const utf8Bytes = (text: string) => encoder.encode(text).byteLength;

interface DiscussionView {
  issuanceTime: string;
  issuingOffice: string;
  outline?: { bytes: number; label?: string | undefined; name: string }[] | undefined;
  productCode: string;
  productName: string;
  productText?: string | undefined;
  wmoCollectiveId: string;
}

/**
 * The `content[0]` text, and the rendered surface the outline budget measures. Product
 * text goes in one `text` code block whose backtick fence outgrows any run inside it,
 * so a CommonMark client keeps NWS's fixed-width columns and indents verbatim.
 */
function renderText(result: DiscussionView): string {
  const lines = [
    `## ${escapeMarkdownInline(result.productName)} (${escapeMarkdownInline(result.productCode)})`,
    `**Office:** ${escapeMarkdownInline(result.issuingOffice)} | **Issued:** ${escapeMarkdownInline(result.issuanceTime)} | **WMO ID:** ${escapeMarkdownInline(result.wmoCollectiveId)}`,
  ];
  if (result.productText !== undefined) {
    lines.push('', markdown().codeBlock(result.productText, 'text').build());
  }
  if (result.outline) {
    lines.push('', `**${result.outline.length} sections** (largest first):`, '');
    for (const row of result.outline) {
      lines.push(
        `- ${markdown().inlineCode(row.name).build()}${row.label ? ` — ${escapeMarkdownInline(row.label)}` : ''} — ${row.bytes} bytes`,
      );
    }
  }
  return lines.join('\n');
}

/** The identifier a worked re-call names: an AFD section name, or a segment's first zone code. */
function selectorFor(part: ProductPart): string {
  const [first] = part.zones;
  return first ? `${first.prefix}${String(first.from).padStart(3, '0')}` : part.name;
}

/** The product a response comes from, as an expiry notice names it. */
interface ProductRef {
  readonly issuanceTime: string;
  readonly office: string;
  readonly productType: string;
}

/**
 * The notice owed when the zone segments a response carries are no longer in effect:
 * the latest of their UGC expiry times is not after now. AFD sections, and a product
 * with no UGC line, carry no expiry and owe none. `selection` words it for the
 * segments a `sections` call chose rather than the whole product; `historical` drops
 * the "newest on file" framing when `issued_before` requested an earlier issuance.
 */
function expiryNotice(
  carried: readonly ProductPart[],
  product: ProductRef,
  selection: boolean,
  historical: boolean,
): string | undefined {
  const latest = latestUgcExpiry(carried, product.issuanceTime);
  if (latest === undefined || latest > Date.now()) return;

  // The token's own precision: UTC to the minute.
  const expiredAt = `${new Date(latest).toISOString().slice(0, 16)}Z`;
  const { office, productType } = product;
  const expired = selection
    ? `The selected sections of this ${productType} expired at ${expiredAt} and are no longer in effect`
    : `This ${productType} expired at ${expiredAt} and is no longer in effect`;
  if (historical) return `${expired}.`;
  const alerts =
    productType === 'SPS'
      ? ' For Special Weather Statements in effect now, call nws_search_alerts with event ["Special Weather Statement"].'
      : '';
  return `${expired}; it is the newest ${productType} on file for ${office}.${alerts}`;
}

/**
 * What a response owes its caller about how current it is: the expiry of its zone
 * segments, then, for a national product fetched without `issued_before`, its center's
 * own terms.
 */
function currencyNotice(
  carried: readonly ProductPart[],
  product: ProductRef,
  selection: boolean,
  historical: boolean,
): string | undefined {
  const { issuanceTime, office, productType } = product;
  return composeNotice(
    expiryNotice(carried, product, selection, historical),
    !historical && isOutlookProductType(productType)
      ? outlookNotice(productType, office, issuanceTime)
      : undefined,
  );
}

/** A product as read, its partition, and what a `sections` call names that it lacks. */
interface ReadProduct {
  /** The offices NWS lists the unmatched fire zones under, when they are not this one. */
  readonly neighbors: readonly FireZoneOffice[];
  readonly partition: ProductPartition;
  readonly result: OfficeDiscussionResult;
  readonly unmatched: readonly string[];
}

/**
 * Read the requested product (newest, or newest strictly before `issuedBefore`) and match
 * `wanted` against its parts. A fire zone an FWF lacks is looked up, and the two run whole
 * under the shared call deadline; every other call is the product read alone, which has
 * that deadline itself.
 */
async function readProduct(
  office: string,
  productType: string,
  wanted: readonly string[],
  issuedBefore: DateTime | undefined,
  ctx: Context,
): Promise<ReadProduct> {
  const read = async (callCtx: Context) => {
    const result = issuedBefore
      ? await getNwsService().getOfficeDiscussion(office, productType, callCtx, { issuedBefore })
      : await getNwsService().getOfficeDiscussion(office, productType, callCtx);
    const partition = isStationProductType(productType)
      ? { header: result.productText, parts: [], trailer: '' }
      : partitionProduct(result.productText, productType);
    const unmatched = wanted.filter(
      (name) => !partition.parts.some((part) => partMatches(part, name)),
    );
    return { result, partition, unmatched };
  };
  if (productType !== 'FWF' || wanted.length === 0) return { ...(await read(ctx)), neighbors: [] };

  return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
    const product = await read(deadlineCtx);
    const codes = [...new Set(product.unmatched.map((name) => name.toUpperCase()))].filter((code) =>
      FIRE_ZONE_CODE_PATTERN.test(code),
    );
    const neighbors =
      codes.length > 0
        ? await getNwsService().findFireZoneOffices(codes, office, deadlineCtx, callerSignal)
        : [];
    return { ...product, neighbors };
  });
}

const quotedList = (names: readonly string[]) =>
  names.map((name) => JSON.stringify(name)).join(', ');

/** What an FWF lacking fire zones says of them, and the calls that return their forecasts. */
interface NeighborAdvice {
  /** The recovery hint; undefined leaves the contract's. */
  readonly hint?: string;
  /** Code arrays the hint names for the caller to send back. */
  readonly literals: readonly string[];
  /** The sentences that follow the available sections. */
  readonly statement: string;
}

/**
 * Words an FWF's unmatched zones by the office NWS lists each under. An office with no
 * FWF on file is not offered as a call, since that would fail as no_products. Its zone
 * gets the alert search instead.
 */
function adviseNeighbors(
  unmatched: readonly string[],
  neighbors: readonly FireZoneOffice[],
): NeighborAdvice {
  const placed = new Set(neighbors.flatMap(({ zones }) => zones));
  const unplaced = unmatched.filter((name) => !placed.has(name.toUpperCase()));
  const statements = neighbors.map(({ filesFwf, office, zones }) => {
    const tail =
      filesFwf === undefined
        ? '; whether it has an FWF on file could not be checked'
        : filesFwf
          ? ''
          : ', which has no FWF on file';
    return `NWS lists ${zones.join(', ')} under office "${office}"${tail}.`;
  });
  if (unplaced.length > 0) {
    statements.push(
      "A few fire weather zones have their forecast in a neighboring office's FWF instead.",
    );
  }
  const statement = statements.join(' ');
  if (neighbors.length === 0) return { literals: [], statement };

  const literals: string[] = [];
  const argument = (zones: readonly string[]) => {
    const json = JSON.stringify(zones);
    literals.push(json);
    return json;
  };
  const calls = neighbors
    .filter(({ filesFwf }) => filesFwf !== false)
    .map(
      ({ office, zones }) =>
        `Call nws_get_office_discussion with office "${office}", product_type "FWF", and sections ${argument(zones)}.`,
    );
  const unforecast = neighbors
    .filter(({ filesFwf }) => filesFwf === false)
    .flatMap(({ zones }) => zones);
  if (unforecast.length > 0) {
    calls.push(
      `For fire weather alerts in ${unforecast.join(', ')}, call nws_search_alerts with zones ${argument(unforecast)}.`,
    );
  }
  if (unplaced.length > 0) {
    calls.push(
      `For ${quotedList(unplaced)}, re-call with names from the available sections this error lists.`,
    );
  }
  return { hint: calls.join(' '), literals, statement };
}

export const getOfficeDiscussionTool = tool('nws_get_office_discussion', {
  description:
    'Get a narrative forecast, climate, or aviation text product from a Weather Forecast Office (WFO), a marine forecast center, a national center, or a climate/TAF station — either the newest on file or an earlier issuance from the ~7 days NWS retains via issued_before. The default product is AFD (Area Forecast Discussion), which explains the meteorological reasoning behind the forecast — synoptic setup, model guidance, and forecaster confidence. Other WFO types: HWO (Hazardous Weather Outlook, 1-7 day severe/flood/winter outlook), ZFP (Zone Forecast Product, zone-by-zone text), SPS (Special Weather Statement, short-fuse advisory), FWF (Fire Weather Planning Forecast, one segment per fire weather zone), and SRF (Surf Zone Forecast, surf height and rip current risk per coastal zone; issued by coastal offices, often seasonally). Marine text forecasts, one segment per marine zone: CWF (Coastal Waters Forecast), NSH (Nearshore Marine Forecast, Great Lakes waters within 5 NM of shore), GLF (Great Lakes Open Lakes Forecast), and OFF (Offshore Waters Forecast). National centers\' products: SWO (severe storm outlook, days 1 to 8, or MCD mesoscale discussions), QPF (excessive rainfall and heavy snow discussions), TWO (tropical weather outlook), and TCP and TCD (a tropical storm\'s public advisory and forecast discussion). Station products: CLI (Daily Climate Report — official daily highs/lows, precipitation, snow, normals, and records, typically issued twice daily as an afternoon/evening preliminary report and a post-midnight final report) and TAF (Terminal Aerodrome Forecast — aviation ceiling, visibility, and wind forecasts by airport). The office code is usually the 3-letter WFO identifier returned as the "office" field by nws_get_forecast; CLI and TAF take a 4-character US ICAO station ID (recommended for TAF, e.g., "KSEA", "KABE", "PABE", "PAFA", "PHOG", "TJSJ", "NSTU") or a 3-character site code; GLF is filed under lake codes, OFF under marine center codes, and the national products under codes of their own (see office) instead, and nws_get_zone_forecast names the product and code for a land or marine zone it serves no zone forecast for. Pass issued_before (an ISO 8601 date-time with seconds and an offset, such as a previous response\'s issuanceTime) to step back through earlier issuances on file; when older products remain, notice states how many and the oldest issuanceTime. A product over 24,000 bytes (most ZFPs and FWFs, and the largest OFFs and SRFs) comes back as an outline of its sections — AFD section names, or zone segments with their area names — with each section\'s size, instead of the text; re-call with sections to get the ones you need. sections also works on a product of any size that has sections, to read one AFD section or one zone\'s forecast (national outlooks, CLI, and TAF have no sections). For a fire weather zone, pass product_type "FWF", the zone code in sections, and as office the "office" field that came with the code: the alert\'s, for an alert zone typed "fire" (Red Flag Warning, Fire Weather Watch), or the one nws_get_forecast returns, for its "fireWeatherZone" at a coordinate. A few zones are in a neighboring office\'s FWF, and the error then names that office. On default calls, the newest product on file can be past its expiry time, and a notice then names it: an SPS usually is, so for statements in effect now use nws_search_alerts with event ["Special Weather Statement"]. A storm advisory stays on file for days after its storm ends, and a notice flags one old enough for that.',
  annotations: { readOnlyHint: true },
  errors: [
    {
      reason: 'no_products',
      code: JsonRpcErrorCode.NotFound,
      when: 'Location or station code is unknown, no product of the requested type is filed under it, or no product on file is older than issued_before: episodic types (SPS, HWO) are commonly empty, some offices file AFD or ZFP under other location codes, some offices issue no FWF, only coastal offices issue SRF (often seasonally), the marine types are filed under their own location codes (lake codes for GLF, marine center codes for OFF), with an NSH suspended while nearshore waters are frozen, the national types (SWO, QPF, TWO, TCP, TCD) are filed under codes of their own, with no storm advisory on file when no storm was active in about the past 7 days, and CLI/TAF cover major climate stations and forecast airports under 4-character US ICAO or 3-character station codes',
      recovery:
        'If issued_before predates the oldest product on file (named in the error), omit issued_before for the newest product or pass a later timestamp. For SPS or HWO, retry with product_type "AFD" — episodic types are issued only when conditions warrant. For ZFP, retry with the location code the office files under (Anchorage: "AER" or "ALU"; San Juan: "PR"), or use nws_get_zone_forecast for one zone\'s text forecast. For FWF, retry with product_type "AFD", or with the office in a fire weather alert\'s "office" field, or call nws_search_alerts with the fire zone code as zone. For SRF, retry with product_type "CWF" or "AFD", or call nws_search_alerts for coastal hazards. For CLI or TAF, use nws_find_stations near the location to find a nearby major airport\'s 4-character US ICAO station ID and retry with it. For SWO, QPF, TWO, TCP, or TCD, retry with a location code the error names as on file. For CWF, NSH, GLF, or OFF, retry with a location code the error names, or call nws_get_zone_forecast with the marine zone code: when NWS serves no zone forecast for the zone, its error names the product and location that carry it. If a WFO code may be wrong, find it in the "office" field of nws_get_forecast output; for Anchorage, where that field is "AER" or "ALU", the AFD is under "AFC".',
      // An unknown office/station, no current product, or nothing older than issued_before is an answer, not a fault.
      severity: 'notice',
      // Raised by the NWS service layer, which branches the hint on product type and
      // probe result — not by a `ctx.fail` in this handler.
      thrownBy: 'service',
    },
    {
      reason: 'unknown_section',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A sections entry matches no section of the product',
      recovery:
        'Re-call with names from the available sections this error lists, or omit sections to get the whole product (or its outline when it is too large).',
      severity: 'notice',
    },
    {
      reason: 'invalid_timestamp',
      code: JsonRpcErrorCode.ValidationError,
      when: 'issued_before is not a valid ISO 8601 date-time with seconds and an offset, or names a calendar date that does not exist',
      recovery:
        'Pass issued_before as an ISO 8601 date-time with seconds and an offset (e.g., "2026-12-29T11:00:00Z" or "2026-12-29T03:00:00-08:00"), or omit it for the newest product.',
      severity: 'notice',
    },
  ],

  input: z.object({
    office: z
      .string()
      .trim()
      .min(1)
      .meta({ pattern: OFFICE_INPUT_PATTERN.source })
      .describe(
        'Product location or station code of 2–4 letters or digits, case-insensitive — usually the 3-letter Weather Forecast Office (WFO) code (e.g., "SEW" for Seattle, "LOX" for Los Angeles, "MLB" for Melbourne SRF), returned as the "office" field in nws_get_forecast output. For CLI and TAF, pass a 4-character US ICAO station ID (recommended for TAF to disambiguate Alaska/CONUS collisions such as "KABE" vs "PABE", e.g., "KSEA", "K1V4", "PAFA", "PHOG", "TJSJ", "NSTU") or a 3-character site code (e.g., "SEA", "ORD", "NYC", "1V4"). Some offices file a product under other codes: Anchorage files its ZFP and SPS under "AER" (Anchorage East) and "ALU" (Anchorage West), the codes nws_get_forecast returns there, not "AFC", which its AFD is under; San Juan files its ZFP under "PR", Fairbanks files some of its ZFP zones under "WCZ" and "NSB" instead of "AFG", and Guam its SPS for Micronesia under "PQ1" and "PQ2". Marine products have codes of their own: GLF is filed under lake codes ("LS", "LM", "LH", "LE", "LO", "SC", "SL"), OFF under marine center codes (e.g., "NT4" for the Gulf of America), and some CWFs under area codes (e.g., "PPG" for American Samoa); nws_get_zone_forecast names the code for a land or marine zone it serves no zone forecast for. National products are filed under codes of their own: SWO "DY1", "DY2", "DY3", "D48" (days 4 to 8), or "MCD" (mesoscale discussions); QPF "ERD" (excessive rainfall) or "HSD" (heavy snow and icing); TWO a basin ("AT" Atlantic, "EP" eastern Pacific, "CP" central Pacific; "SAT" and "SEP" in Spanish); TCP and TCD the code of one storm, a basin and a digit. For the storms on file now, call TCP with "AT": the error lists their codes, in every basin.',
      ),
    product_type: z
      .enum([
        'AFD',
        'HWO',
        'ZFP',
        'SPS',
        'FWF',
        'SRF',
        ...MARINE_PRODUCT_TYPES,
        ...OUTLOOK_PRODUCT_TYPES,
        ...STATION_PRODUCT_TYPES,
      ])
      .default('AFD')
      .describe(
        "Product type code. AFD (Area Forecast Discussion) — meteorological reasoning, model analysis, forecaster confidence. HWO (Hazardous Weather Outlook) — 1-7 day outlook for severe weather, flooding, winter weather. ZFP (Zone Forecast Product) — detailed zone-by-zone text forecast. SPS (Special Weather Statement) — short-fuse advisory for notable non-warning weather. FWF (Fire Weather Planning Forecast) — fire weather discussion plus a forecast segment per fire weather zone (e.g., humidity and wind); select a zone with sections, by its fire zone code, which can differ from the public zone's. SRF (Surf Zone Forecast) — surf height, rip current risk, UV, and tides per coastal zone; issued by coastal WFOs (often seasonally) and partitioned into UGC zone segments for sections. CWF (Coastal Waters Forecast) — wind and seas per coastal marine zone. NSH (Nearshore Marine Forecast) — Great Lakes waters within 5 NM of shore, per zone; an office can suspend it while nearshore waters are frozen. GLF (Great Lakes Open Lakes Forecast) — open lake waters per zone, filed under a lake code. OFF (Offshore Waters Forecast) — offshore marine zones, filed under a marine center code. Select the forecast of one marine zone with sections. SWO (Severe Storm Outlook) — where severe thunderstorms are expected in the contiguous US, by day, or a mesoscale discussion of the next few hours. QPF (Quantitative Precipitation Forecast) — national discussion of excessive rainfall and its flash flood risk, or of heavy snow and icing. TWO (Tropical Weather Outlook) — systems that may become tropical storms within 7 days. TCP (Public Tropical Cyclone Advisory) — one active storm's position, strength, watches, warnings, and hazards. TCD (Tropical Cyclone Discussion) — the forecaster's reasoning for that storm's track and strength. CLI (Daily Climate Report) — official daily highs/lows, precipitation, snowfall, normals, and records for a climate station; typically issued twice daily (afternoon/evening preliminary report, then post-midnight final report — use issued_before to step between them). TAF (Terminal Aerodrome Forecast) — airport aviation forecast (ceiling, visibility, wind, weather); pass a 4-character US ICAO airport ID as office.",
      ),
    sections: z
      .array(z.string().max(200))
      .max(100)
      .optional()
      .describe(
        'Sections to return instead of the whole product: AFD section names, case-insensitive (e.g., "DISCUSSION", "AVIATION"), or zone codes for UGC products such as ZFP, HWO, SPS, FWF, SRF, CWF, NSH, GLF, and OFF (e.g., "WAZ315" in a ZFP, "FLZ141" in an SRF, "LMZ742" in an NSH; a code inside a listed range such as FLZ076>078 selects that segment). Take names from the outline. Returns the product header plus every matching section verbatim, in product order, followed by the product\'s closing lines (forecaster credits, links). National outlooks, storm advisories, CLI, and TAF have no sections to select. Omit for the whole product, or its outline when it is too large.',
      ),
    issued_before: z
      .string()
      .optional()
      .meta({ pattern: DATE_TIME_INPUT_PATTERN.source })
      .describe(
        'Return the newest product issued strictly before this instant (exclusive), as an ISO 8601 date-time with seconds and an offset (e.g., "2026-12-29T11:00:00Z" or "2026-12-29T03:00:00-08:00"). Pass a previous response\'s issuanceTime here to step back through the ~7 days of products NWS keeps on file. Omit for the newest product.',
      ),
  }),

  output: z.object({
    issuanceTime: z
      .string()
      .describe('When the product was issued (ISO 8601), e.g., "2026-05-30T10:33:00+00:00".'),
    issuingOffice: z
      .string()
      .describe(
        'Issuing office call sign (e.g., "KSEW"). Includes the K/P prefix, unlike the input office code.',
      ),
    productCode: z.string().describe('Product type code (e.g., "AFD").'),
    productName: z.string().describe('Full product name (e.g., "Area Forecast Discussion").'),
    productText: z
      .string()
      .optional()
      .describe(
        'Narrative product text as issued by the forecaster: the whole product, or the product header followed by each selected section when sections was given. Absent when outline is returned.',
      ),
    outline: z
      .array(
        z
          .object({
            name: z
              .string()
              .describe(
                'AFD section name (e.g., "AVIATION"), or a zone segment\'s zone codes as issued, ranges written NNN>MMM (e.g., "FLZ076>078, IDZ001"). Pass it, or any one zone code it covers, in sections.',
              ),
            label: z
              .string()
              .optional()
              .describe(
                'Area name line of a zone segment (e.g., "City of Seattle"); absent for a segment with none, such as a marine synopsis.',
              ),
            bytes: z.number().describe('Size of the section text in bytes.'),
          })
          .describe('One section of the product'),
      )
      .optional()
      .describe(
        'Sections of a product too large to inline, largest first. Present only in place of productText.',
      ),
    wmoCollectiveId: z
      .string()
      .describe(
        'WMO collective identifier (e.g., "FXUS66"). Identifies the product family in international message routing.',
      ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Set when the product is outlined (with a worked sections re-call, preserving issued_before when set), when sections selected part of it (how many of how many sections came back), when a 3-letter TAF code interleaves both CONUS (K*) and Alaska (P*) forecasts, when strictly older products are on file (naming their count, the oldest issuanceTime, and how to step back with issued_before), when a national outlook or storm advisory fetched without issued_before is old enough that a newer one was due or other mesoscale discussions may be in effect, or when the zone segments returned have all passed their expiry time, which it names. AFD, CLI, and TAF have no UGC expiry time.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value) => `> ${escapeMarkdownInline(String(value))}` },
  },

  async handler(input, ctx) {
    const office = input.office.toUpperCase();
    const wanted = (input.sections ?? []).map((name) => name.trim()).filter(Boolean);
    const issuedBeforeRaw = unsetIfBlank(input.issued_before);
    const issuedBefore = issuedBeforeRaw === undefined ? undefined : parseDateTime(issuedBeforeRaw);
    if (issuedBeforeRaw !== undefined && issuedBefore === undefined) {
      throw ctx.fail(
        'invalid_timestamp',
        `issued_before "${issuedBeforeRaw}" is not a valid ISO 8601 date-time with seconds and an offset (e.g., "2026-12-29T11:00:00Z"), or names a date that does not exist.`,
        { issued_before: issuedBeforeRaw },
      );
    }

    const { neighbors, partition, result, unmatched } = await readProduct(
      office,
      input.product_type,
      wanted,
      issuedBefore,
      ctx,
    );
    // Partitioned on every non-station path, the whole product included: its segments'
    // expiry tokens decide whether the response owes an expiry notice.
    const { header, parts, trailer } = partition;
    const historical = issuedBefore !== undefined;

    ctx.log.info('Office discussion fetched', {
      office,
      productType: input.product_type,
      issuanceTime: result.issuanceTime,
      sections: wanted.length,
      ...(issuedBefore ? { issuedBefore: issuedBefore.text } : {}),
    });

    const full: DiscussionView = {
      issuanceTime: result.issuanceTime,
      issuingOffice: result.issuingOffice,
      productCode: result.productCode,
      productName: result.productName,
      productText: result.productText,
      wmoCollectiveId: result.wmoCollectiveId,
    };
    const product: ProductRef = {
      issuanceTime: result.issuanceTime,
      office,
      productType: input.product_type,
    };
    const tafCollisionNotice = result.tafCollision
      ? `3-letter TAF code "${office}" carries forecasts for both ${result.tafCollision[0]} and ${result.tafCollision[1]}; pass the 4-character ICAO code (${result.tafCollision[0]} or ${result.tafCollision[1]}) as office to select one.`
      : undefined;
    const olderNotice = result.olderProducts
      ? result.olderProducts.count === 1
        ? `1 older ${input.product_type} is on file (oldest issued ${result.olderProducts.oldestIssuanceTime}); pass issued_before "${result.issuanceTime}" to read it.`
        : `${result.olderProducts.count} older ${input.product_type} products are on file (oldest issued ${result.olderProducts.oldestIssuanceTime}); pass issued_before "${result.issuanceTime}" to step back.`
      : undefined;
    /** Sets the one notice a response carries, its parts joined in order (`ctx.enrich.notice` is last-wins). */
    const notify = (...notices: (string | undefined)[]) => {
      const notice = composeNotice(...notices);
      if (notice) ctx.enrich.notice(notice);
    };
    /** The whole product, with any currency, disambiguation, or archive-depth notice it owes. */
    const whole = () => {
      notify(currencyNotice(parts, product, false, historical), tafCollisionNotice, olderNotice);
      return full;
    };

    const responseBytes = Math.max(utf8Bytes(JSON.stringify(full)), utf8Bytes(renderText(full)));
    if (wanted.length === 0 && responseBytes <= BUDGET_BYTES) return whole();

    const footer = trailer.trim();
    const { productText: _whole, ...metadata } = full;
    /** A selection's text: the header, the chosen parts, then the closing lines. */
    const assemble = (chosen: readonly ProductPart[]) =>
      [header, ...chosen.map((part) => part.text), footer].filter(Boolean).join('\n\n');

    if (wanted.length > 0) {
      if (unmatched.length > 0) {
        const listed = parts
          .map((part) =>
            part.label ? `${quotedList([part.name])} (${part.label})` : quotedList([part.name]),
          )
          .join(', ');
        const message = `No section of the ${office} ${input.product_type} matches ${quotedList(unmatched)}. ${
          parts.length > 0
            ? `Available sections: ${listed}.`
            : 'This product has no sections to select; omit sections to get it whole.'
        }`;
        const data = { unmatched, available: parts.map((part) => part.name) };
        if (input.product_type !== 'FWF') throw ctx.fail('unknown_section', message, data);

        const { hint, literals, statement } = adviseNeighbors(unmatched, neighbors);
        throw ctx.fail(
          'unknown_section',
          `${message} ${statement}`,
          { ...data, ...(hint && { recovery: { hint } }) },
          { literals },
        );
      }
      const selected = parts.filter((part) => wanted.some((name) => partMatches(part, name)));
      notify(
        currencyNotice(selected, product, true, historical),
        tafCollisionNotice,
        `Returned ${selected.length} of ${parts.length} sections with the product header: ${selected.map((part) => part.name).join('; ')}. Omit sections for the whole product.`,
        olderNotice,
      );
      return { ...metadata, productText: assemble(selected) };
    }

    // Over budget with nothing to choose between: the whole product, as before.
    if (parts.length < 2) return whole();

    const rows = parts
      .map((part) => ({ part, bytes: utf8Bytes(part.text) }))
      .sort((a, b) => b.bytes - a.bytes);
    // What a selection adds to its sections' own bytes: header, closing lines, separators.
    const frameBytes = utf8Bytes(assemble([])) + 2;
    const example = rows.find((row) => frameBytes + row.bytes <= BUDGET_BYTES);
    const recallScope = issuedBefore
      ? `the same office, product_type, and issued_before ("${issuedBefore.text}")`
      : 'the same office and product_type';
    const recall = example
      ? `Re-call with ${recallScope} plus sections:["${selectorFor(example.part)}"] to get that section (${example.bytes} bytes) with the product header. A selection returns the ${frameBytes}-byte product header and closing lines plus every section it names whole, so add up the listed sizes before naming several.`
      : `No single section fits the budget (the smallest is ${rows.at(-1)?.bytes} bytes); a sections:[...] selection${issuedBefore ? ` with the same issued_before ("${issuedBefore.text}")` : ''} still returns whole at any size.`;
    notify(
      currencyNotice(parts, product, false, historical),
      tafCollisionNotice,
      `This ${input.product_type} is ${responseBytes} bytes, over the ${BUDGET_BYTES}-byte response budget, so its ${parts.length} sections are outlined instead of returned. ${recall}`,
      olderNotice,
    );
    return {
      ...metadata,
      outline: rows.map(({ part, bytes }) => ({
        name: part.name,
        ...(part.label ? { label: part.label } : {}),
        bytes,
      })),
    };
  },

  format: (result) => [{ type: 'text', text: renderText(result) }],
});
