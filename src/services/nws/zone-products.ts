/**
 * @fileoverview Where NWS files the text forecast of a zone its zone forecast endpoint
 * serves none for. A land zone usually has a UGC segment in its office's Zone Forecast
 * Product (ZFP); coastal, Great Lakes, and offshore zones each have one in a marine
 * product — CWF, NSH, GLF, or OFF. Each is filed under a location code that is not
 * always the issuing office's: the route tables below name the product type and the
 * candidate locations for a zone, and the recovery hints name the
 * nws_get_office_discussion call. No zone-number ranges: a row with several candidates
 * names them all, since NWS redraws zones and a wrong pick fails as unknown_section,
 * listing the zones that product does carry.
 * @module services/nws/zone-products
 */

import type { InteriorPoint } from './interior-point.js';

/** The marine text forecast types, each split into one UGC segment per marine zone. */
export const MARINE_PRODUCT_TYPES = ['CWF', 'NSH', 'GLF', 'OFF'] as const;

export type MarineProductType = (typeof MARINE_PRODUCT_TYPES)[number];

/** One product type and the location codes a zone's segment may be filed under, in order. */
interface ProductRoute {
  readonly locations: readonly string[];
  readonly productType: MarineProductType | 'ZFP';
}

/** A route to one marine product. */
export interface MarineProductRoute extends ProductRoute {
  readonly productType: MarineProductType;
}

/**
 * A marine zone as the route reads it. An offshore zone answers its zone forecast with
 * `MarineForecastNotSupported` before any record is fetched, so it routes by its code's
 * prefix; a coastal zone routes by its probed record's `gridIdentifier`.
 */
export type MarineZone =
  | { readonly kind: 'offshore'; readonly zoneId: string }
  | { readonly gridIdentifier: string; readonly kind: 'coastal'; readonly zoneId: string };

/** OFF locations by offshore zone prefix (NHC, OPC, Honolulu, and the Alaska offices). */
const OFFSHORE_LOCATIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['GMZ', ['NT4']],
  ['AMZ', ['NT3', 'NT5']],
  ['ANZ', ['NT1', 'NT2']],
  ['PZZ', ['PZ5', 'PZ6']],
  ['PMZ', ['PZ7', 'PZ8']],
  ['PHZ', ['HFO']],
  ['PKZ', ['AER', 'ALU', 'AFG', 'AJK']],
]);

/**
 * GLF lake code by Great Lakes zone prefix. A lake zone within 5 NM of shore is in its
 * office's NSH, filed under the record's `gridIdentifier`; an open-lake zone is in the
 * lake's GLF, and its record names the issuing office's grid, not the lake.
 */
const LAKE_LOCATIONS: ReadonlyMap<string, string> = new Map([
  ['LCZ', 'SC'],
  ['LEZ', 'LE'],
  ['LHZ', 'LH'],
  ['LMZ', 'LM'],
  ['LOZ', 'LO'],
  ['LSZ', 'LS'],
]);

/** St. Lawrence River zones have no NSH; their GLF is filed under `SL`. */
const ST_LAWRENCE_PREFIX = 'SLZ';
const ST_LAWRENCE_LOCATION = 'SL';

/**
 * CWF locations for a coastal record whose `gridIdentifier` is not one: American Samoa
 * (`STU`) files under `PPG`, eastern and western Micronesia under `PQ1` and `PQ2`, and the
 * Fairbanks and Juneau coasts under their area codes. Every other coastal grid is its
 * own CWF location.
 */
const CWF_LOCATIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['STU', ['PPG']],
  ['PQE', ['PQ1']],
  ['PQW', ['PQ2']],
  ['AFG', ['WCZ', 'NSB']],
  ['AJK', ['AJK', 'YAK', 'AEG']],
]);

/**
 * The products and locations that usually carry `zone`'s text forecast, most likely
 * first; empty for a zone prefix the table has no row for.
 */
export function marineProductRoutes(zone: MarineZone): readonly MarineProductRoute[] {
  const prefix = zone.zoneId.slice(0, 3);
  if (zone.kind === 'offshore') {
    const locations = OFFSHORE_LOCATIONS.get(prefix);
    return locations ? [{ productType: 'OFF', locations }] : [];
  }
  if (prefix === ST_LAWRENCE_PREFIX) {
    return [{ productType: 'GLF', locations: [ST_LAWRENCE_LOCATION] }];
  }
  const lake = LAKE_LOCATIONS.get(prefix);
  if (lake) {
    return [
      { productType: 'NSH', locations: [zone.gridIdentifier] },
      { productType: 'GLF', locations: [lake] },
    ];
  }
  return [
    {
      productType: 'CWF',
      locations: CWF_LOCATIONS.get(zone.gridIdentifier) ?? [zone.gridIdentifier],
    },
  ];
}

/**
 * ZFP locations for a land record whose `gridIdentifier` is not the one answer: San Juan
 * (`SJU`) files under `PR`, Fairbanks (`AFG`) splits its zones across three products, and
 * the Micronesia offices file none. Every other land grid is its own ZFP location.
 */
const ZFP_LOCATIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['SJU', ['PR']],
  ['AFG', ['WCZ', 'NSB', 'AFG']],
  ['PQE', []],
  ['PQW', []],
]);

/**
 * The ZFP locations that usually carry the text forecast of a land zone whose record
 * names `gridIdentifier`, most likely first; empty for an office that files no ZFP.
 */
export function landProductLocations(gridIdentifier: string): readonly string[] {
  return ZFP_LOCATIONS.get(gridIdentifier) ?? [gridIdentifier];
}

/** `"A"`, `"A" or "B"`, `"A", "B", or "C"`. */
export function orList(values: readonly string[]): string {
  const quoted = values.map((value) => `"${value}"`);
  if (quoted.length < 3) return quoted.join(' or ');
  return `${quoted.slice(0, -1).join(', ')}, or ${quoted.at(-1)}`;
}

/**
 * The `sections` argument a hint names, which the caller sends back as written. A tool
 * error renders it as code in `content[]` when passed as a literal.
 */
export function sectionsArgument(zoneId: string): string {
  return `["${zoneId}"]`;
}

/**
 * The sentence naming the nws_get_office_discussion call that returns `zoneId`'s text
 * forecast from `routes`, which must not be empty. Several candidates are tried in
 * turn: one that does not carry the zone fails as unknown_section.
 */
function productCall(zoneId: string, routes: readonly ProductRoute[]): string {
  const calls = routes
    .map((route) => `office ${orList(route.locations)} with product_type "${route.productType}"`)
    .join(' or ');
  const several = routes.length > 1 || (routes[0]?.locations.length ?? 0) > 1;
  return `Call nws_get_office_discussion with sections ${sectionsArgument(zoneId)} and ${calls}${
    several
      ? ', trying each in turn: a product that does not carry the zone fails as unknown_section'
      : ''
  }.`;
}

/** The recovery hint for a marine zone; `routes` must not be empty. */
export function marineForecastHint(zoneId: string, routes: readonly MarineProductRoute[]): string {
  return `${productCall(zoneId, routes)} For marine hazards, use nws_search_alerts with this zone code.`;
}

/**
 * The recovery hint for a land zone: the call for its ZFP segment, then a point inside
 * it for nws_get_forecast. A record with no location token, or of an office that files
 * no ZFP, gives the point alone, and one with no usable geometry the ZFP call alone;
 * undefined when there is neither to name.
 */
export function landForecastHint(
  zoneId: string,
  gridIdentifier: string | undefined,
  point: InteriorPoint | undefined,
): string | undefined {
  const locations = gridIdentifier === undefined ? [] : landProductLocations(gridIdentifier);
  const product =
    locations.length > 0
      ? `${productCall(zoneId, [{ productType: 'ZFP', locations }])} The zone's text forecast is usually a segment of its office's Zone Forecast Product.`
      : undefined;
  if (!point) return product;
  const pointCall = `nws_get_forecast with latitude ${point.latitude} and longitude ${point.longitude}, a point inside ${zoneId}, for its point forecast, which NWS usually serves.`;
  return product ? `${product} Or call ${pointCall}` : `Call ${pointCall}`;
}

/** Where each marine type is filed: the sentence the error for its empty product list carries. */
export const MARINE_FILING_LOCATIONS: Readonly<Record<MarineProductType, string>> = {
  CWF: 'Coastal Waters Forecasts are filed under each coastal office\'s WFO code (e.g., "SEW", "BOX", "HFO", "SJU"), and in Alaska and the Pacific under area codes: "AER" and "ALU" (Anchorage), "AJK", "YAK", and "AEG" (Juneau), "NSB" and "WCZ" (Fairbanks), "GUM", "PQ1", and "PQ2" (Guam and Micronesia), and "PPG" (American Samoa).',
  NSH: 'Nearshore Marine Forecasts are filed under the WFO codes of the Great Lakes offices: "APX", "BUF", "CLE", "DLH", "DTX", "GRB", "GRR", "IWX", "LOT", "MKX", and "MQT". An office can suspend its NSH while nearshore waters are frozen.',
  GLF: 'Great Lakes Open Lakes Forecasts are filed under lake codes, not office codes: "LS" (Lake Superior), "LM" (Lake Michigan), "LH" (Lake Huron), "LE" (Lake Erie), "LO" (Lake Ontario), "SC" (Lake St. Clair), and "SL" (St. Lawrence River).',
  OFF: 'Offshore Waters Forecasts are filed under marine center codes: "NT1" (New England), "NT2" (west central North Atlantic), "NT3" (Caribbean Sea and tropical North Atlantic), "NT4" (Gulf of America), "NT5" (southwest North Atlantic and the Bahamas), "PZ5" (Washington and Oregon), "PZ6" (California), "PZ7" (eastern Pacific off Mexico), "PZ8" (eastern Pacific off Central America, Colombia, and Ecuador), and "HFO" (Hawaii); in Alaska under "AER", "ALU", "AFG", and "AJK".',
};

/** Whether `productType` is one of the marine text forecast types. */
export function isMarineProductType(productType: string): productType is MarineProductType {
  return (MARINE_PRODUCT_TYPES as readonly string[]).includes(productType);
}
