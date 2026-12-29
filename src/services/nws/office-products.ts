/**
 * @fileoverview Why a Weather Forecast Office's product list comes back empty, and the
 * call that works instead. NWS answers an office that doesn't exist, an office with
 * nothing of the type on file, and an office that files the type under another code with
 * the same empty list, so each builder here words one of those once the service has told
 * them apart. Every one is the `no_products` failure of nws_get_office_discussion.
 * @module services/nws/office-products
 */

import { type McpError, notFound } from '@cyanheads/mcp-ts-core/errors';
import { MARINE_FILING_LOCATIONS, type MarineProductType } from './zone-products.js';

/**
 * A fire weather zone code NWS can look up: a state or territory it forecasts for, `Z`,
 * and three digits. The areas are those of the `NWSZoneID` pattern in NWS's API schema,
 * less the marine ones, which have no fire zones.
 */
export const FIRE_ZONE_CODE_PATTERN =
  /^(?:A[KLRSZ]|C[AOT]|D[CE]|F[LM]|G[AU]|HI|I[ADLN]|K[SY]|LA|M[ADEHINOPST]|N[CDEHJMVY]|O[HKR]|P[ARW]|RI|S[CD]|T[NX]|UT|V[AIT]|W[AIVY])Z\d{3}$/;

/**
 * Anchorage's forecast grids, which `/points` names as the office there. Anchorage files
 * its ZFP and SPS under these codes, but its AFD and its office record are under `AFC`.
 */
const ANCHORAGE_GRIDS: ReadonlyMap<string, string> = new Map([
  ['AER', 'Anchorage East'],
  ['ALU', 'Anchorage West'],
]);
const ANCHORAGE_OFFICE = 'AFC';
const ANCHORAGE_DISCUSSION = `For the forecast discussion, retry with office "${ANCHORAGE_OFFICE}" and product_type "AFD".`;

/** Whether `office` is one of Anchorage's grid codes, which have no `/offices` record. */
export function isAnchorageGrid(office: string): boolean {
  return ANCHORAGE_GRIDS.has(office);
}

/**
 * Offices that file products under their code but that NWS has no `/offices` record for,
 * so a 404 there says nothing: American Samoa.
 */
export const OFFICES_WITHOUT_RECORD: ReadonlySet<string> = new Set(['PPG']);

/** Offices outside the contiguous US, which the Storm Prediction Center's outlooks don't cover. */
const OUTSIDE_SEVERE_OUTLOOK: ReadonlySet<string> = new Set([
  'AFC',
  'AFG',
  'AJK',
  'GUM',
  'HFO',
  'PPG',
  'SJU',
]);

const SEVERE_OUTLOOK_CALL =
  'For severe thunderstorm risk across the contiguous US, a separate product from the Storm Prediction Center, use product_type "SWO" with office "DY1" (today), "DY2", "DY3", or "D48" (days 4 to 8).';

function noProducts(office: string, productType: string, message: string, hint: string): McpError {
  return notFound(message, { office, productType, reason: 'no_products', recovery: { hint } });
}

/** The failure for a code that names no office: malformed, or 404 at `/offices/{code}`. */
export function unknownOffice(office: string, productType: string): McpError {
  return noProducts(
    office,
    productType,
    `No ${productType} products found for office "${office}". Verify the 3-letter WFO code (e.g., "SEW" for Seattle). The office code is the "location.office" field of nws_get_forecast output.`,
    'Use nws_get_forecast with coordinates to find the office code (the "office" field in the location object), then retry with that value.',
  );
}

/** The failure for a marine type, which names where the type is filed. */
export function marineNotFiled(office: string, productType: MarineProductType): McpError {
  return noProducts(
    office,
    productType,
    `No ${productType} is on file under location code "${office}". ${MARINE_FILING_LOCATIONS[productType]}`,
    'Retry with one of the location codes this error names, or call nws_get_zone_forecast with the marine zone code: when NWS serves no zone forecast for the zone, its error names the product and location that carry it.',
  );
}

/**
 * The failure for an Anchorage grid code. nws_get_forecast returns that code as its
 * office, so sending the caller back there for one would loop.
 */
export function anchorageGridNotFiled(office: string, productType: string): McpError {
  return noProducts(
    office,
    productType,
    `No ${productType} is on file under location code "${office}", which is one of Anchorage's forecast grids, not an office code. Anchorage's own office code is "${ANCHORAGE_OFFICE}".`,
    anchorageGridHint(office, productType),
  );
}

function anchorageGridHint(office: string, productType: string): string {
  if (productType === 'FWF') {
    return `Anchorage has no FWF on file: for fire weather alerts, call nws_search_alerts with the fire zone code as zone. ${ANCHORAGE_DISCUSSION}`;
  }
  if (productType === 'SPS') {
    const others = [...ANCHORAGE_GRIDS]
      .filter(([code]) => code !== office)
      .map(
        ([code, name]) =>
          `Anchorage also files SPS under "${code}" (${name}): retry with office "${code}" and product_type "SPS".`,
      );
    return [...others, ANCHORAGE_DISCUSSION].join(' ');
  }
  return ANCHORAGE_DISCUSSION;
}

/** The failure for an office that exists and has none of the type under its code. */
export function officeNotFiled(office: string, productType: string): McpError {
  if (productType === 'HWO' || productType === 'SPS') {
    return noProducts(
      office,
      productType,
      `No ${productType} products are on file for office "${office}". ${productType} products are issued only when conditions warrant, and NWS keeps about 7 days of them. Try a different product type (AFD is near-always available).`,
      episodicHint(office, productType),
    );
  }
  if (productType === 'FWF') {
    return noProducts(
      office,
      productType,
      `Office "${office}" has no FWF (Fire Weather Planning Forecast) on file — not every Weather Forecast Office issues one.`,
      'Retry with product_type "AFD" for this office\'s forecast discussion. For a fire zone from an alert, use the office in that alert\'s "office" field with product_type "FWF". For fire weather alerts, call nws_search_alerts with the fire zone code as zone.',
    );
  }
  if (productType === 'SRF') {
    return noProducts(
      office,
      productType,
      `Office "${office}" has no SRF (Surf Zone Forecast) on file — only coastal Weather Forecast Offices issue one, and many do so only during beach season.`,
      'Retry with product_type "CWF" for coastal marine forecasts or "AFD" for this office\'s forecast discussion, or call nws_search_alerts for active rip current statements and coastal hazards.',
    );
  }
  // AFD and ZFP are routine; an empty list means the office files them under another code.
  return noProducts(
    office,
    productType,
    `No ${productType} product is filed under location code "${office}". Some offices file a product under location codes other than their WFO code — Anchorage (AFC) files its ZFP under "AER" (Anchorage East) and "ALU" (Anchorage West), and San Juan (SJU) its ZFP under "PR".`,
    productType === 'ZFP'
      ? 'Retry with the location code the office files its ZFP under (Anchorage: "AER" or "ALU"; San Juan: "PR"), or use nws_get_zone_forecast with a zone code for one zone\'s text forecast.'
      : 'Confirm the WFO code from the "office" field of nws_get_forecast output and retry with it.',
  );
}

function episodicHint(office: string, productType: 'HWO' | 'SPS'): string {
  if (productType === 'SPS' && office === ANCHORAGE_OFFICE) {
    const codes = [...ANCHORAGE_GRIDS].map(([code, name]) => `"${code}" (${name})`).join(' and ');
    return `Anchorage files its SPS under ${codes}, not "${office}": retry with each of those as office and product_type "SPS". ${ANCHORAGE_DISCUSSION}`;
  }
  const discussion = `${productType} products are issued only when conditions warrant. Retry with product_type "AFD" for the always-available forecast discussion.`;
  return productType === 'HWO' && !OUTSIDE_SEVERE_OUTLOOK.has(office)
    ? `${discussion} ${SEVERE_OUTLOOK_CALL}`
    : discussion;
}
