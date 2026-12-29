/**
 * @fileoverview Station-keyed NWS text products: daily climate reports (CLI) and
 * Terminal Aerodrome Forecasts (TAF). Unlike WFO products, these are filed under
 * 3-character station codes (628 CLI sites, 707 TAF airports), and callers commonly pass
 * 4-character US ICAO IDs (e.g., `KSEA`, `K1V4`, `PAFA`, `PABE`, `PHOG`, `TJSJ`, `NSTU`).
 * This module validates 4-character US ICAO prefixes, maps them to the NWS filing code
 * (including the 19 non-CONUS CLI sites whose code differs from `icao.slice(1)`), filters
 * `@graph` by `issuingOffice` region to disambiguate live Alaska/CONUS collisions and
 * reject wrong-region hits, detects mixed-region 3-letter TAF lists, and words `no_products`
 * errors without probing `/offices` or `/locations`.
 * @module services/nws/station-products
 */

import { type McpError, notFound } from '@cyanheads/mcp-ts-core/errors';

/** The station-keyed narrative product types filed under 3-character station codes. */
export const STATION_PRODUCT_TYPES = ['CLI', 'TAF'] as const;

export type StationProductType = (typeof STATION_PRODUCT_TYPES)[number];

/** Whether `productType` is a station-keyed product (`CLI` or `TAF`). */
export function isStationProductType(productType: string): productType is StationProductType {
  return (STATION_PRODUCT_TYPES as readonly string[]).includes(productType);
}

/** A 3-character station code as NWS files CLI/TAF products under (alphanumeric, e.g., `1V4`). */
const THREE_CHAR_STATION = /^[A-Z0-9]{3}$/;

/** A 4-character alphanumeric station ID (e.g., `KSEA`, `K1V4`, `PAFA`, `NSTU`). */
const FOUR_CHAR_STATION = /^[A-Z0-9]{4}$/;

/**
 * The 19 non-CONUS CLI sites whose NWS 3-character filing code differs from `icao.slice(1)`
 * (verified against all 29 live non-CONUS CLI sites). Every other US CLI site and every
 * NWS TAF site uses `icao.slice(1)`.
 */
const CLI_ICAO_EXCEPTIONS: ReadonlyMap<string, string> = new Map([
  // Alaska (11)
  ['PABE', 'BET'],
  ['PABR', 'BRW'],
  ['PACD', 'CDB'],
  ['PAFA', 'FAI'],
  ['PAJN', 'JNU'],
  ['PAKT', 'KTN'],
  ['PAMC', 'MCG'],
  ['PAOM', 'OME'],
  ['PAOT', 'OTZ'],
  ['PASN', 'SNP'],
  ['PAYA', 'YAK'],
  // Hawaii (3)
  ['PHLI', 'LIH'],
  ['PHOG', 'OGG'],
  ['PHTO', 'ITO'],
  // Puerto Rico (1)
  ['TJSJ', 'SJU'],
  // American Samoa (1)
  ['NSTU', 'PPG'],
  // Western Pacific — Yap, Palau, Marshall Islands (3)
  ['PTYA', 'T11'],
  ['PTRO', 'TKR'],
  ['PKMJ', 'KMR'],
]);

/** How an input station code resolves to an NWS product list location and optional region guard. */
export interface StationCodeResolution {
  /** 3-character location segment for `/products/types/{type}/locations/{location}`. */
  readonly location: string;
  /**
   * Predicate on `@graph[].issuingOffice` for 4-character US ICAO inputs; absent for
   * 3-character inputs.
   */
  readonly regionFilter?: (issuingOffice: string) => boolean;
}

/**
 * `@graph[].issuingOffice` region matcher for a 4-character US ICAO station ID, or
 * undefined when the prefix is not a US ICAO prefix.
 */
function regionFilterForIcao(code: string): ((issuingOffice: string) => boolean) | undefined {
  if (code.startsWith('K')) return (office) => office.startsWith('K');
  switch (code.slice(0, 2)) {
    case 'PA':
    case 'PF':
    case 'PO':
    case 'PP':
      return (office) => office.startsWith('PA');
    case 'PH':
    case 'PM':
      return (office) => office === 'PHFO';
    case 'NS':
      return (office) => office === 'NSTU' || office === 'PHFO';
    case 'PG':
    case 'PK':
    case 'PT':
      return (office) => office === 'PGUM' || office.startsWith('PT') || office.startsWith('PK');
    case 'TJ':
    case 'TI':
      return (office) => office === 'TJSJ';
    default:
      return undefined;
  }
}

/**
 * Resolve an uppercased caller station code for `CLI` or `TAF` into the NWS 3-character
 * location code and (for 4-character US ICAO IDs) its `issuingOffice` region filter.
 * Returns undefined for non-US 4-character prefixes or any other length/shape so the
 * caller fails directly as `no_products` without stripping or probing upstream.
 */
export function resolveStationCode(
  code: string,
  productType: StationProductType,
): StationCodeResolution | undefined {
  if (THREE_CHAR_STATION.test(code)) return { location: code };
  if (!FOUR_CHAR_STATION.test(code)) return undefined;
  const regionFilter = regionFilterForIcao(code);
  if (!regionFilter) return undefined;
  const location =
    productType === 'CLI' ? (CLI_ICAO_EXCEPTIONS.get(code) ?? code.slice(1)) : code.slice(1);
  return { location, regionFilter };
}

/**
 * Detect a 3-letter `TAF` list that interleaves CONUS (`K*`) and Alaska (`PA*`) issuing
 * offices (e.g., `ABE` mixing `KABE`/`KPHI` and `PABE`/`PAFC`), returning `[K<code>, P<code>]`.
 */
export function detectTafCollision(
  code: string,
  productType: string,
  items: readonly { readonly issuingOffice?: string | undefined }[],
): readonly [string, string] | undefined {
  if (productType !== 'TAF' || !THREE_CHAR_STATION.test(code)) return undefined;
  let hasConus = false;
  let hasAlaska = false;
  for (const item of items) {
    if (item.issuingOffice?.startsWith('K')) hasConus = true;
    else if (item.issuingOffice?.startsWith('PA')) hasAlaska = true;
    if (hasConus && hasAlaska) return [`K${code}`, `P${code}`];
  }
  return undefined;
}

/**
 * The `no_products` failure for `CLI` or `TAF`. Never probes `/offices/{code}` (most
 * station codes 404 there) or `/products/types/{type}/locations` (600+ codes).
 */
export function stationNotFiled(office: string, productType: StationProductType): McpError {
  const nonUsIcao = FOUR_CHAR_STATION.test(office) && regionFilterForIcao(office) === undefined;
  const qualifier = nonUsIcao ? ' — it is not a US ICAO station ID' : '';
  if (productType === 'CLI') {
    return notFound(
      `No CLI (Daily Climate Report) is on file for station code "${office}"${qualifier}. Daily climate reports are issued for major NWS climate stations under a 3-character site code (e.g., "SEA", "ORD", "NYC", "1V4") or a 4-character US ICAO station ID (e.g., "KSEA", "PAFA", "PHOG", "TJSJ", "NSTU"); not every observation station has a CLI.`,
      {
        office,
        productType,
        reason: 'no_products',
        recovery: {
          hint: "Use nws_find_stations near the location to find a nearby airport or major station's 4-character US ICAO ID and retry with it, or use nws_get_observations or nws_get_observation_history for a station without a daily climate report.",
        },
      },
    );
  }
  return notFound(
    `No TAF (Terminal Aerodrome Forecast) is on file for station code "${office}"${qualifier}. Terminal Aerodrome Forecasts are issued for forecast airports under a 4-character US ICAO airport ID (e.g., "KSEA", "KABE", "PABE", "PAFA", "PHOG", "TJSJ", "NSTU") or its 3-letter code; not every observation station has a TAF.`,
    {
      office,
      productType,
      reason: 'no_products',
      recovery: {
        hint: "Use nws_find_stations near the location to find a nearby airport's 4-character US ICAO ID (recommended over the 3-letter code) and retry with it, or use nws_get_forecast for general point weather.",
      },
    },
  );
}
