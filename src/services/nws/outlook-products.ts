/**
 * @fileoverview The national centers' text products: severe storm outlooks (SWO, Storm
 * Prediction Center), excessive rainfall and heavy snow discussions (QPF, Weather
 * Prediction Center), and tropical outlooks and storm advisories (TWO, TCP, TCD,
 * National Hurricane Center and the Pacific offices). Each is filed under a location code
 * of its own (`DY1`, `ERD`, `AT`, `AT4`), never a WFO's: this module says what those
 * codes are, words the failure for a code with nothing on file, and says when the newest
 * product is one its center should have replaced.
 * @module services/nws/outlook-products
 */

import { type McpError, notFound } from '@cyanheads/mcp-ts-core/errors';
import { orList } from './zone-products.js';

/** The product types the national centers file under codes of their own. */
export const OUTLOOK_PRODUCT_TYPES = ['SWO', 'QPF', 'TWO', 'TCP', 'TCD'] as const;

export type OutlookProductType = (typeof OUTLOOK_PRODUCT_TYPES)[number];

/** Whether `productType` is one of the national centers' types. */
export function isOutlookProductType(productType: string): productType is OutlookProductType {
  return (OUTLOOK_PRODUCT_TYPES as readonly string[]).includes(productType);
}

/** The code the Storm Prediction Center files its mesoscale discussions under, as SWO. */
const MESOSCALE_DISCUSSION = 'MCD';

const STORM_CODES =
  'Each active storm has a code of its own, not its name: "AT" (Atlantic), "EP" (eastern Pacific), "CP" (central Pacific), or "PQ" (western Pacific, from Guam), then a digit from 1 to 5.';

/** What a type's location codes are, beside the ones with a product on file now. */
const FILING_CODES: Readonly<Record<OutlookProductType, string>> = {
  SWO: 'Severe storm outlooks for the contiguous US are filed by day, under "DY1", "DY2", "DY3", and "D48" (days 4 to 8), and mesoscale discussions under "MCD".',
  QPF: 'This type holds two discussions: "ERD" (excessive rainfall, days 1 to 5) and "HSD" (heavy snow and icing, days 1 to 3).',
  TWO: 'Tropical weather outlooks are filed by basin: "AT" (Atlantic, Caribbean, and Gulf), "EP" (eastern Pacific), and "CP" (central Pacific), with Spanish versions under "SAT" and "SEP". Outside hurricane season only special ones are issued.',
  TCP: STORM_CODES,
  TCD: STORM_CODES,
};

/** The codes each type is filed under, whether or not one has a product on file now. */
const CODES_IN_USE: Readonly<Record<OutlookProductType, RegExp>> = {
  SWO: /^(?:DY[123]|D48|MCD)$/,
  QPF: /^(?:ERD|HSD)$/,
  TWO: /^(?:AT|EP|CP|SAT|SEP)$/,
  TCP: /^(?:AT|EP|CP|PQ)[1-5]$/,
  TCD: /^(?:AT|EP|CP|PQ)[1-5]$/,
};

/** What a type's other codes hold, none of which answers for the one asked. */
const OTHER_CODES_HOLD: Readonly<Record<OutlookProductType, string>> = {
  SWO: 'other outlooks',
  QPF: 'the other subject',
  TWO: 'other basins or in Spanish',
  TCP: 'other storms',
  TCD: 'other storms',
};

/**
 * Terms that match every tropical wind watch and warning in the alert catalog. "Hurricane"
 * alone would also match `Hurricane Force Wind Warning`, issued for winter storms at sea.
 */
const TROPICAL_EVENTS = '["Hurricane Watch", "Hurricane Warning", "Tropical Storm", "Typhoon"]';
const TROPICAL_ALERTS = `For tropical watches and warnings in effect, call nws_search_alerts with event ${TROPICAL_EVENTS}.`;
const WEATHER_ALERTS = 'For watches and warnings in effect, call nws_search_alerts.';
const STORM_NEXT_STEP = `For systems that may still form, retry with product_type "TWO" and office "AT", "EP", or "CP". ${TROPICAL_ALERTS}`;

/** What answers the question instead when NWS has none of a type on file under any code. */
const NONE_ON_FILE_HINTS: Readonly<Record<OutlookProductType, string>> = {
  SWO: WEATHER_ALERTS,
  QPF: WEATHER_ALERTS,
  TWO: TROPICAL_ALERTS,
  TCP: STORM_NEXT_STEP,
  TCD: STORM_NEXT_STEP,
};

/**
 * The `no_products` failure for a code with no product of the type. NWS answers a code
 * that doesn't exist as it answers one with nothing on file, so the message says only
 * what is on file. `codesOnFile` is every code that has the type now, or undefined when
 * that list could not be read. Those answer a caller who sent no code of the type; for one
 * who did, they are another basin, storm, or subject, and are named as that.
 */
export function outlookNotFiled(
  productType: OutlookProductType,
  office: string,
  codesOnFile: readonly string[] | undefined,
): McpError {
  const nameStorm =
    productType === 'TCP' || productType === 'TCD' ? '; the text names the storm' : '';
  let state = '';
  let hint: string;
  if (codesOnFile === undefined) {
    state = ', and the codes that have one could not be read';
    hint =
      'Repeat the call in a few seconds to have the codes on file named, or retry with another code of the kind this error describes.';
  } else if (codesOnFile.length === 0) {
    state =
      ', nor under any other: NWS keeps about 7 days of products, so none was issued in that time';
    hint = NONE_ON_FILE_HINTS[productType];
  } else if (CODES_IN_USE[productType].test(office)) {
    state = ': NWS keeps about 7 days of products, so none was issued under it in that time';
    hint = `On file now for ${OTHER_CODES_HOLD[productType]}: product_type "${productType}" with office ${orList(codesOnFile)}${nameStorm}.`;
    if (productType === 'TWO') hint += ` ${TROPICAL_ALERTS}`;
  } else {
    hint = `Retry with product_type "${productType}" and office ${orList(codesOnFile)}, on file now${nameStorm}.`;
  }
  return notFound(
    `No ${productType} is on file under location code "${office}"${state}. ${FILING_CODES[productType]}`,
    { office, productType, reason: 'no_products', recovery: { hint } },
    { literals: [TROPICAL_EVENTS] },
  );
}

const HOUR_MS = 3_600_000;
/**
 * Two issuance cycles of the slowest code of each type. Storm advisories and in-season
 * tropical outlooks come every 6 hours (every 3 with coastal watches or warnings up). The
 * severe storm, rainfall, and snow outlooks come all year, 2 to 5 a day, at most about 14
 * hours apart.
 */
const OVERDUE_AFTER_HOURS: Readonly<Record<OutlookProductType, number>> = {
  SWO: 24,
  QPF: 24,
  TWO: 12,
  TCP: 12,
  TCD: 12,
};

/**
 * The notice a served national product owes: a mesoscale discussion is one of several
 * that can be in effect, and any other product two cycles old is one its center should
 * have replaced. NWS keeps a product about 7 days, so an advisory outlives its storm. A
 * mesoscale discussion carries a UGC expiry, which says when it ends, so its age says
 * nothing more. Undefined when the product owes none.
 */
export function outlookNotice(
  productType: OutlookProductType,
  office: string,
  issuanceTime: string,
): string | undefined {
  if (productType === 'SWO' && office === MESOSCALE_DISCUSSION) {
    return 'Several mesoscale discussions can be in effect at once, and this is only the newest one issued; the Storm Prediction Center lists the others at https://www.spc.noaa.gov/products/md/.';
  }
  const hours = OVERDUE_AFTER_HOURS[productType];
  if (!(Date.now() - Date.parse(issuanceTime) > hours * HOUR_MS)) return;

  const issued = `This ${productType} was issued more than ${hours} hours ago`;
  switch (productType) {
    case 'TCP':
    case 'TCD':
      return `${issued}, and advisories come at least every 6 hours while a storm is active, so this storm may no longer be active. Later storms reuse the code ${office}.`;
    case 'TWO':
      // A special outlook can name a next issuance a day away, so age alone never makes one outdated.
      return `${issued}, so it may not be current. One comes every 6 hours in hurricane season (May 15 to November 30; for "CP", from June 1). Outside it only special outlooks are issued, and each says when the next is due.`;
    case 'SWO':
    case 'QPF':
      return `${issued}, and a new one normally comes at least twice a day, so it is out of date. Its day numbers count from the day it was issued.`;
    default:
      return productType satisfies never;
  }
}
