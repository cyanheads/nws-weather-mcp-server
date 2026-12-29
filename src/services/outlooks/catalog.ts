/**
 * @fileoverview Declarative catalog of all 10 NOAA outlook MapServers, their layer-to-period
 * mappings, metadata query field specs, and the NWS States Borders CONUS check table.
 * @module services/outlooks/catalog
 */

import type { OutlookCategory, SevereHazardKind, WinterComponentKind } from './types.js';

/** All supported outlook categories in canonical output order. */
export const OUTLOOK_CATEGORIES = [
  'severe',
  'excessive_rain',
  'winter',
  'fire',
  'extended',
  'monthly',
  'seasonal',
] as const satisfies readonly OutlookCategory[];

/** Categories queried when `outlooks` is omitted or empty (omits monthly and seasonal). */
export const DEFAULT_OUTLOOK_CATEGORIES: readonly OutlookCategory[] = [
  'severe',
  'excessive_rain',
  'winter',
  'fire',
  'extended',
];

/** Deduplicate requested categories and return them in canonical order (empty → defaults). */
export function normalizeRequestedOutlooks(
  requested?: readonly OutlookCategory[],
): readonly OutlookCategory[] {
  if (!requested || requested.length === 0) return DEFAULT_OUTLOOK_CATEGORIES;
  const wanted = new Set(requested);
  return OUTLOOK_CATEGORIES.filter((category) => wanted.has(category));
}

// ---------------------------------------------------------------------------
// MapServer service paths (under https://mapservices.weather.noaa.gov/)
// ---------------------------------------------------------------------------

export const SEVERE_SERVICE = 'vector/rest/services/outlooks/SPC_wx_outlks/MapServer';
export const EXCESSIVE_RAIN_SERVICE = 'vector/rest/services/hazards/wpc_precip_hazards/MapServer';
export const WINTER_SERVICE = 'vector/rest/services/outlooks/wpc_wssi/MapServer';
export const FIRE_SERVICE = 'vector/rest/services/fire_weather/SPC_firewx/MapServer';
export const CPC_6_10_SERVICE = 'vector/rest/services/outlooks/cpc_6_10_day_outlk/MapServer';
export const CPC_8_14_SERVICE = 'vector/rest/services/outlooks/cpc_8_14_day_outlk/MapServer';
export const CPC_MONTHLY_TEMP_SERVICE =
  'vector/rest/services/outlooks/cpc_mthly_temp_outlk/MapServer';
export const CPC_MONTHLY_PRECIP_SERVICE =
  'vector/rest/services/outlooks/cpc_mthly_precip_outlk/MapServer';
export const CPC_SEASONAL_TEMP_SERVICE =
  'vector/rest/services/outlooks/cpc_sea_temp_outlk/MapServer';
export const CPC_SEASONAL_PRECIP_SERVICE =
  'vector/rest/services/outlooks/cpc_sea_precip_outlk/MapServer';

/** NWS States Borders polygon layer used to distinguish CONUS `none` from outside `not_issued`. */
export const STATES_BORDERS_LAYER =
  'static/rest/services/nws_reference_maps/nws_reference_map/MapServer/3';

/** Contiguous US (48 states + DC) state postal codes; excludes AK, HI, and territories. */
export const CONUS_STATES: ReadonlySet<string> = new Set([
  'AL',
  'AR',
  'AZ',
  'CA',
  'CO',
  'CT',
  'DC',
  'DE',
  'FL',
  'GA',
  'IA',
  'ID',
  'IL',
  'IN',
  'KS',
  'KY',
  'LA',
  'MA',
  'MD',
  'ME',
  'MI',
  'MN',
  'MO',
  'MS',
  'MT',
  'NC',
  'ND',
  'NE',
  'NH',
  'NJ',
  'NM',
  'NV',
  'NY',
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
  'VA',
  'VT',
  'WA',
  'WI',
  'WV',
  'WY',
]);

// ---------------------------------------------------------------------------
// Layer-to-period specifications
// ---------------------------------------------------------------------------

/** Timestamp encoding carried by a CONUS metadata layer. */
export type MetadataTimeFormat = 'spc' | 'wpc_sql' | 'wssi';

/** Exact layer path and field names used by cached single-record metadata lookups. */
export interface MetadataLayerSpec {
  readonly endField: string;
  readonly format: MetadataTimeFormat;
  readonly issueField?: string;
  readonly layerPath: string;
  readonly outFields: readonly string[];
  readonly startField: string;
}

/** Role of a layer inside `SPC_wx_outlks`. */
export type SevereLayerRole =
  | { readonly dayIndex: number; readonly kind: 'categorical' }
  | { readonly dayIndex: number; readonly hazard: SevereHazardKind; readonly kind: 'probabilistic' }
  | {
      readonly dayIndex: number;
      readonly hazard: SevereHazardKind;
      readonly kind: 'conditional_intensity';
    };

export const SEVERE_PERIODS: readonly {
  readonly metadata?: MetadataLayerSpec;
  readonly period: string;
}[] = [
  ...(
    [
      ['Day 1', 1],
      ['Day 2', 9],
      ['Day 3', 17],
      ['Day 4', 21],
    ] as const
  ).map(([period, layerId]) => ({
    period,
    metadata: {
      layerPath: `${SEVERE_SERVICE}/${layerId}`,
      outFields: ['valid', 'expire', 'issue'],
      startField: 'valid',
      endField: 'expire',
      issueField: 'issue',
      format: 'spc' as const,
    },
  })),
  // Days 5–8 layers (22–25) have no valid/expire/issue columns on the MapServer.
  { period: 'Day 5' },
  { period: 'Day 6' },
  { period: 'Day 7' },
  { period: 'Day 8' },
];

export const SEVERE_LAYERS: ReadonlyMap<number, SevereLayerRole> = new Map([
  // Day 1
  [1, { dayIndex: 0, kind: 'categorical' }],
  [2, { dayIndex: 0, kind: 'conditional_intensity', hazard: 'tornado' }],
  [3, { dayIndex: 0, kind: 'probabilistic', hazard: 'tornado' }],
  [4, { dayIndex: 0, kind: 'conditional_intensity', hazard: 'hail' }],
  [5, { dayIndex: 0, kind: 'probabilistic', hazard: 'hail' }],
  [6, { dayIndex: 0, kind: 'conditional_intensity', hazard: 'wind' }],
  [7, { dayIndex: 0, kind: 'probabilistic', hazard: 'wind' }],
  // Day 2
  [9, { dayIndex: 1, kind: 'categorical' }],
  [10, { dayIndex: 1, kind: 'conditional_intensity', hazard: 'tornado' }],
  [11, { dayIndex: 1, kind: 'probabilistic', hazard: 'tornado' }],
  [12, { dayIndex: 1, kind: 'conditional_intensity', hazard: 'hail' }],
  [13, { dayIndex: 1, kind: 'probabilistic', hazard: 'hail' }],
  [14, { dayIndex: 1, kind: 'conditional_intensity', hazard: 'wind' }],
  [15, { dayIndex: 1, kind: 'probabilistic', hazard: 'wind' }],
  // Day 3
  [17, { dayIndex: 2, kind: 'categorical' }],
  [18, { dayIndex: 2, kind: 'conditional_intensity', hazard: 'severe' }],
  [19, { dayIndex: 2, kind: 'probabilistic', hazard: 'severe' }],
  // Days 4–8
  [21, { dayIndex: 3, kind: 'probabilistic', hazard: 'severe' }],
  [22, { dayIndex: 4, kind: 'probabilistic', hazard: 'severe' }],
  [23, { dayIndex: 5, kind: 'probabilistic', hazard: 'severe' }],
  [24, { dayIndex: 6, kind: 'probabilistic', hazard: 'severe' }],
  [25, { dayIndex: 7, kind: 'probabilistic', hazard: 'severe' }],
]);

export const EXCESSIVE_RAIN_PERIODS: readonly {
  readonly layerId: number;
  readonly metadata: MetadataLayerSpec;
  readonly period: string;
}[] = [0, 1, 2, 3, 4].map((layerId) => ({
  layerId,
  period: `Day ${layerId + 1}`,
  metadata: {
    layerPath: `${EXCESSIVE_RAIN_SERVICE}/${layerId}`,
    outFields: ['start_time', 'end_time', 'issue_time'],
    startField: 'start_time',
    endField: 'end_time',
    issueField: 'issue_time',
    format: 'wpc_sql',
  },
}));

/** Role of a feature layer inside `wpc_wssi`. */
export type WinterLayerRole =
  | { readonly kind: 'overall'; readonly periodIndex: number }
  | {
      readonly component: WinterComponentKind;
      readonly kind: 'component';
      readonly periodIndex: number;
    };

export const WINTER_PERIODS: readonly {
  readonly metadata: MetadataLayerSpec;
  readonly period: string;
}[] = (
  [
    [1, 'Day 1'],
    [2, 'Day 2'],
    [3, 'Day 3'],
    [4, 'Days 1-3'],
  ] as const
).map(([layerId, period]) => ({
  period,
  metadata: {
    layerPath: `${WINTER_SERVICE}/${layerId}`,
    outFields: ['start_time', 'end_time', 'issue_time'],
    startField: 'start_time',
    endField: 'end_time',
    issueField: 'issue_time',
    format: 'wssi',
  },
}));

export const WINTER_LAYERS: ReadonlyMap<number, WinterLayerRole> = new Map([
  // Overall Impact (layers 1–4)
  [1, { kind: 'overall', periodIndex: 0 }],
  [2, { kind: 'overall', periodIndex: 1 }],
  [3, { kind: 'overall', periodIndex: 2 }],
  [4, { kind: 'overall', periodIndex: 3 }],
  // Snow Amount (layers 6–9)
  [6, { kind: 'component', component: 'snow_amount', periodIndex: 0 }],
  [7, { kind: 'component', component: 'snow_amount', periodIndex: 1 }],
  [8, { kind: 'component', component: 'snow_amount', periodIndex: 2 }],
  [9, { kind: 'component', component: 'snow_amount', periodIndex: 3 }],
  // Snow Load (layers 11–14)
  [11, { kind: 'component', component: 'snow_load', periodIndex: 0 }],
  [12, { kind: 'component', component: 'snow_load', periodIndex: 1 }],
  [13, { kind: 'component', component: 'snow_load', periodIndex: 2 }],
  [14, { kind: 'component', component: 'snow_load', periodIndex: 3 }],
  // Ice Accumulation (layers 16–19)
  [16, { kind: 'component', component: 'ice_accumulation', periodIndex: 0 }],
  [17, { kind: 'component', component: 'ice_accumulation', periodIndex: 1 }],
  [18, { kind: 'component', component: 'ice_accumulation', periodIndex: 2 }],
  [19, { kind: 'component', component: 'ice_accumulation', periodIndex: 3 }],
  // Blowing Snow (layers 24–27; IDs 20–22 do not exist)
  [24, { kind: 'component', component: 'blowing_snow', periodIndex: 0 }],
  [25, { kind: 'component', component: 'blowing_snow', periodIndex: 1 }],
  [26, { kind: 'component', component: 'blowing_snow', periodIndex: 2 }],
  [27, { kind: 'component', component: 'blowing_snow', periodIndex: 3 }],
]);

/** Role of a feature layer inside `SPC_firewx` (note layer-order flip between Days 1–2 and 3–8). */
export interface FireLayerRole {
  readonly dayIndex: number;
  readonly isExtended: boolean;
  readonly kind: 'wind_rh' | 'dry_thunderstorm';
}

export const FIRE_PERIODS: readonly {
  readonly metadata: MetadataLayerSpec;
  readonly period: string;
}[] = [
  // Days 1–2 layers have `valid` and `expire` only (no `issue` column).
  {
    period: 'Day 1',
    metadata: {
      layerPath: `${FIRE_SERVICE}/1`,
      outFields: ['valid', 'expire'],
      startField: 'valid',
      endField: 'expire',
      format: 'spc',
    },
  },
  {
    period: 'Day 2',
    metadata: {
      layerPath: `${FIRE_SERVICE}/4`,
      outFields: ['valid', 'expire'],
      startField: 'valid',
      endField: 'expire',
      format: 'spc',
    },
  },
  // Days 3–8 Wind/RH layers carry `valid`, `expire`, and `issue`.
  ...(
    [
      ['Day 3', 8],
      ['Day 4', 11],
      ['Day 5', 14],
      ['Day 6', 17],
      ['Day 7', 20],
      ['Day 8', 23],
    ] as const
  ).map(([period, layerId]) => ({
    period,
    metadata: {
      layerPath: `${FIRE_SERVICE}/${layerId}`,
      outFields: ['valid', 'expire', 'issue'],
      startField: 'valid',
      endField: 'expire',
      issueField: 'issue',
      format: 'spc' as const,
    },
  })),
];

export const FIRE_LAYERS: ReadonlyMap<number, FireLayerRole> = new Map([
  // Days 1–2: Wind/RH is first (1, 4), DryT is second (2, 5).
  [1, { dayIndex: 0, kind: 'wind_rh', isExtended: false }],
  [2, { dayIndex: 0, kind: 'dry_thunderstorm', isExtended: false }],
  [4, { dayIndex: 1, kind: 'wind_rh', isExtended: false }],
  [5, { dayIndex: 1, kind: 'dry_thunderstorm', isExtended: false }],
  // Days 3–8: order flips — DryT is first (7, 10, ...), Wind/RH is second (8, 11, ...).
  [7, { dayIndex: 2, kind: 'dry_thunderstorm', isExtended: true }],
  [8, { dayIndex: 2, kind: 'wind_rh', isExtended: true }],
  [10, { dayIndex: 3, kind: 'dry_thunderstorm', isExtended: true }],
  [11, { dayIndex: 3, kind: 'wind_rh', isExtended: true }],
  [13, { dayIndex: 4, kind: 'dry_thunderstorm', isExtended: true }],
  [14, { dayIndex: 4, kind: 'wind_rh', isExtended: true }],
  [16, { dayIndex: 5, kind: 'dry_thunderstorm', isExtended: true }],
  [17, { dayIndex: 5, kind: 'wind_rh', isExtended: true }],
  [19, { dayIndex: 6, kind: 'dry_thunderstorm', isExtended: true }],
  [20, { dayIndex: 6, kind: 'wind_rh', isExtended: true }],
  [22, { dayIndex: 7, kind: 'dry_thunderstorm', isExtended: true }],
  [23, { dayIndex: 7, kind: 'wind_rh', isExtended: true }],
]);
