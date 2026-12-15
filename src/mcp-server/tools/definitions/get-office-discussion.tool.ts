/**
 * @fileoverview Tool: nws_get_office_discussion — fetches the latest narrative product from a
 * Weather Forecast Office, or a marine text forecast filed under a lake or marine center
 * code. A product too large to inline comes back as an outline of its
 * sections, and `sections` selects AFD sections or zone segments from any product. A
 * response whose zone segments have all passed their UGC expiry says so in its notice.
 * @module mcp-server/tools/definitions/get-office-discussion
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  DEFAULT_OUTLINE_BUDGET_BYTES,
  escapeMarkdownInline,
  markdown,
} from '@cyanheads/mcp-ts-core/utils';
import { getNwsService } from '@/services/nws/nws-service.js';
import {
  latestUgcExpiry,
  type ProductPart,
  partitionProduct,
  partMatches,
} from '@/services/nws/product-sections.js';
import { MARINE_PRODUCT_TYPES } from '@/services/nws/zone-products.js';
import { composeNotice } from '../page-limit.js';

/**
 * Office code shape advertised as a JSON Schema `pattern` (issue #54): 2–3 letters
 * or digits in any case, with surrounding whitespace, which the schema trims. Every
 * NWS product location is one ("SEW", "PR", "PQ1"); a malformed code still fails in
 * the service as no_products.
 */
export const OFFICE_INPUT_PATTERN = /^\s*[A-Za-z0-9]{2,3}\s*$/;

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
 * segments a `sections` call chose rather than the whole product.
 */
function expiryNotice(
  carried: readonly ProductPart[],
  product: ProductRef,
  selection: boolean,
): string | undefined {
  const latest = latestUgcExpiry(carried, product.issuanceTime);
  if (latest === undefined || latest > Date.now()) return;

  // The token's own precision: UTC to the minute.
  const expiredAt = `${new Date(latest).toISOString().slice(0, 16)}Z`;
  const { office, productType } = product;
  const expired = selection
    ? `The selected sections of this ${productType} expired at ${expiredAt} and are no longer in effect`
    : `This ${productType} expired at ${expiredAt} and is no longer in effect`;
  const alerts =
    productType === 'SPS'
      ? ' For Special Weather Statements in effect now, call nws_search_alerts with event ["Special Weather Statement"].'
      : '';
  return `${expired}; it is the newest ${productType} on file for ${office}.${alerts}`;
}

export const getOfficeDiscussionTool = tool('nws_get_office_discussion', {
  description:
    'Get the latest narrative forecast product from a Weather Forecast Office (WFO) or a marine forecast center. The default product is AFD (Area Forecast Discussion), which explains the meteorological reasoning behind the forecast — synoptic setup, model guidance, and forecaster confidence. Other types: HWO (Hazardous Weather Outlook, 1-7 day severe/flood/winter outlook), ZFP (Zone Forecast Product, zone-by-zone text), SPS (Special Weather Statement, short-fuse advisory), FWF (Fire Weather Planning Forecast, one segment per fire weather zone), and the marine text forecasts, one segment per marine zone: CWF (Coastal Waters Forecast), NSH (Nearshore Marine Forecast, Great Lakes waters within 5 NM of shore), GLF (Great Lakes Open Lakes Forecast), and OFF (Offshore Waters Forecast). The office code is usually the 3-letter WFO identifier returned as the "office" field by nws_get_forecast; GLF is filed under lake codes and OFF under marine center codes instead, and nws_get_zone_forecast names the product and code for a land or marine zone it serves no zone forecast for. A product over 24,000 bytes (most ZFPs and FWFs, and the largest OFFs) comes back as an outline of its sections — AFD section names, or zone segments with their area names — with each section\'s size, instead of the text; re-call with sections to get the ones you need. sections also works on a product of any size, to read one AFD section or one zone\'s forecast. For a fire weather zone, pass product_type "FWF", the zone code in sections, and as office the "office" field that came with the code: the alert\'s, for an alert zone typed "fire" (Red Flag Warning, Fire Weather Watch), or the one nws_get_forecast returns, for its "fireWeatherZone" at a coordinate. The newest product on file can be past its expiry time, and a notice then names it: an SPS usually is, so for statements in effect now use nws_search_alerts with event ["Special Weather Statement"].',
  annotations: { readOnlyHint: true },
  errors: [
    {
      reason: 'no_products',
      code: JsonRpcErrorCode.NotFound,
      when: 'Office code is unknown, or no product of the requested type is filed under it: episodic types (SPS, HWO) are commonly empty, some offices file AFD or ZFP under other location codes, some offices issue no FWF, and the marine types are filed under their own location codes (lake codes for GLF, marine center codes for OFF), with an NSH suspended while nearshore waters are frozen',
      recovery:
        'For SPS or HWO, retry with product_type "AFD" — episodic types are issued only when conditions warrant. For ZFP, retry with the location code the office files under (Anchorage: "AER" or "ALU"; San Juan: "PR"), or use nws_get_zone_forecast for one zone\'s text forecast. For FWF, retry with product_type "AFD", or with the office in a fire weather alert\'s "office" field. For CWF, NSH, GLF, or OFF, retry with a location code the error names, or call nws_get_zone_forecast with the marine zone code: when NWS serves no zone forecast for the zone, its error names the product and location that carry it. If the code may be wrong, find the WFO code in the "office" field of nws_get_forecast output; for Anchorage, where that field is "AER" or "ALU", the AFD is under "AFC".',
      // An unknown office or no current product is an answer, not a fault.
      severity: 'notice',
      // Raised by the NWS service layer, which branches the hint on whether the
      // office probe resolves — not by a `ctx.fail` in this handler.
      thrownBy: 'service',
    },
    {
      reason: 'unknown_section',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A sections entry matches no section of the latest product',
      recovery:
        'Re-call with names from the available sections this error lists, or omit sections to get the whole product (or its outline when it is too large).',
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
        'Product location code of 2–3 letters or digits, case-insensitive — usually the 3-letter Weather Forecast Office (WFO) code (e.g., "SEW" for Seattle, "LOX" for Los Angeles), returned as the "office" field in nws_get_forecast output. Some offices file a product under other codes: Anchorage files its ZFP under "AER" (Anchorage East) and "ALU" (Anchorage West), the codes nws_get_forecast returns there, not "AFC", which its AFD is under; San Juan files its ZFP under "PR", Fairbanks files some of its ZFP zones under "WCZ" and "NSB" instead of "AFG", and Guam its SPS under "PQ1". Marine products have codes of their own: GLF is filed under lake codes ("LS", "LM", "LH", "LE", "LO", "SC", "SL"), OFF under marine center codes (e.g., "NT4" for the Gulf of America), and some CWFs under area codes (e.g., "PPG" for American Samoa); nws_get_zone_forecast names the code for a land or marine zone it serves no zone forecast for.',
      ),
    // A form client's blank "" takes the AFD default instead of failing the enum
    // (issue #46); the advertised schema is the inner enum's.
    product_type: z
      .preprocess(
        (value) => (value === '' ? undefined : value),
        z.enum(['AFD', 'HWO', 'ZFP', 'SPS', 'FWF', ...MARINE_PRODUCT_TYPES]).default('AFD'),
      )
      .describe(
        "Product type code. AFD (Area Forecast Discussion) — meteorological reasoning, model analysis, forecaster confidence. HWO (Hazardous Weather Outlook) — 1-7 day outlook for severe weather, flooding, winter weather. ZFP (Zone Forecast Product) — detailed zone-by-zone text forecast. SPS (Special Weather Statement) — short-fuse advisory for notable non-warning weather. FWF (Fire Weather Planning Forecast) — fire weather discussion plus a forecast segment per fire weather zone (e.g., humidity and wind); select a zone with sections, by its fire zone code, which can differ from the public zone's. CWF (Coastal Waters Forecast) — wind and seas per coastal marine zone. NSH (Nearshore Marine Forecast) — Great Lakes waters within 5 NM of shore, per zone; an office can suspend it while nearshore waters are frozen. GLF (Great Lakes Open Lakes Forecast) — open lake waters per zone, filed under a lake code. OFF (Offshore Waters Forecast) — offshore marine zones, filed under a marine center code. Select the forecast of one marine zone with sections.",
      ),
    sections: z
      .array(z.string().max(200))
      .max(100)
      .optional()
      .describe(
        'Sections to return instead of the whole product: AFD section names, case-insensitive (e.g., "DISCUSSION", "AVIATION"), or zone codes for every other type (e.g., "WAZ315" in a ZFP, "LMZ742" in an NSH; a code inside a listed range such as FLZ076>078 selects that segment). Take names from the outline. Returns the product header plus every matching section verbatim, in product order, followed by the product\'s closing lines (forecaster credits, links). Omit for the whole product, or its outline when it is too large.',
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
        'Set when the product is outlined (with a worked sections re-call), when sections selected part of it (how many of how many sections came back), or when the zone segments returned have all passed their expiry time, which it names: the product is no longer in effect, and for SPS it names the nws_search_alerts call for statements in effect now. AFD has no expiry time.',
      ),
  },

  enrichmentTrailer: {
    notice: { render: (value) => `> ${escapeMarkdownInline(String(value))}` },
  },

  async handler(input, ctx) {
    const office = input.office.toUpperCase();
    const result = await getNwsService().getOfficeDiscussion(office, input.product_type, ctx);
    const wanted = (input.sections ?? []).map((name) => name.trim()).filter(Boolean);

    ctx.log.info('Office discussion fetched', {
      office,
      productType: input.product_type,
      issuanceTime: result.issuanceTime,
      sections: wanted.length,
    });

    const full: DiscussionView = {
      issuanceTime: result.issuanceTime,
      issuingOffice: result.issuingOffice,
      productCode: result.productCode,
      productName: result.productName,
      productText: result.productText,
      wmoCollectiveId: result.wmoCollectiveId,
    };
    // Partitioned on every path, the whole product included: its segments' expiry
    // tokens decide whether the response owes an expiry notice.
    const { header, parts, trailer } = partitionProduct(result.productText, input.product_type);
    const product: ProductRef = {
      issuanceTime: result.issuanceTime,
      office,
      productType: input.product_type,
    };
    /** Sets the one notice a response carries, its parts joined in order (`ctx.enrich.notice` is last-wins). */
    const notify = (...notices: (string | undefined)[]) => {
      const notice = composeNotice(...notices);
      if (notice) ctx.enrich.notice(notice);
    };
    /** The whole product, with the notice it owes when every segment has expired. */
    const whole = () => {
      notify(expiryNotice(parts, product, false));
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
      const unmatched = wanted.filter((name) => !parts.some((part) => partMatches(part, name)));
      if (unmatched.length > 0) {
        const quoted = (names: readonly string[]) =>
          names.map((name) => JSON.stringify(name)).join(', ');
        const listed = parts
          .map((part) =>
            part.label ? `${quoted([part.name])} (${part.label})` : quoted([part.name]),
          )
          .join(', ');
        throw ctx.fail(
          'unknown_section',
          `No section of the latest ${office} ${input.product_type} matches ${quoted(unmatched)}. ${
            parts.length > 0
              ? `Available sections: ${listed}.`
              : 'This product has no sections to select; omit sections to get it whole.'
          }${
            input.product_type === 'FWF'
              ? " A few fire weather zones have their forecast in a neighboring office's FWF instead."
              : ''
          }`,
          { unmatched, available: parts.map((part) => part.name) },
        );
      }
      const selected = parts.filter((part) => wanted.some((name) => partMatches(part, name)));
      notify(
        expiryNotice(selected, product, true),
        `Returned ${selected.length} of ${parts.length} sections with the product header: ${selected.map((part) => part.name).join('; ')}. Omit sections for the whole product.`,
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
    const recall = example
      ? `Re-call with the same office and product_type plus sections:["${selectorFor(example.part)}"] to get that section (${example.bytes} bytes) with the product header. A selection returns the ${frameBytes}-byte product header and closing lines plus every section it names whole, so add up the listed sizes before naming several.`
      : `No single section fits the budget (the smallest is ${rows.at(-1)?.bytes} bytes); a sections:[...] selection still returns whole at any size.`;
    notify(
      expiryNotice(parts, product, false),
      `This ${input.product_type} is ${responseBytes} bytes, over the ${BUDGET_BYTES}-byte response budget, so its ${parts.length} sections are outlined instead of returned. ${recall}`,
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
