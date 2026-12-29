/**
 * @fileoverview Domain types for national point outlooks across SPC, WPC, WSSI, and CPC
 * NOAA Map Services.
 * @module services/outlooks/types
 */

/** Canonical outlook category names accepted by `nws_get_point_outlooks`. */
export type OutlookCategory =
  'severe' | 'excessive_rain' | 'winter' | 'fire' | 'extended' | 'monthly' | 'seasonal';

/**
 * Distinct per-outlook state:
 * - `active`: at least one real risk polygon covers the point.
 * - `none`: inside product coverage (CONUS) with zero real hits.
 * - `not_issued`: outside product coverage (e.g., CONUS-only product in AK/HI/PR/offshore/non-US,
 *   or CPC outside the 50 states + DC + Great Lakes).
 * - `unread`: upstream service failure (or CONUS state-check failure on a zero-hit CONUS service).
 */
export type OutlookStatus = 'active' | 'none' | 'not_issued' | 'unread';

/** UTC ISO 8601 valid window and issue instant for one outlook layer. */
export interface LayerTimeMetadata {
  readonly issuedAt: string | null;
  readonly validEnd: string | null;
  readonly validStart: string | null;
}

/** Severe weather hazard family surfaced on SPC convective layers. */
export type SevereHazardKind = 'tornado' | 'hail' | 'wind' | 'severe';

/** One probabilistic or conditional-intensity hazard signal for an SPC convective day. */
export interface SevereHazard {
  /** Conditional intensity group (e.g., `"CIG1"`–`"CIG3"`, `"SIGN"`); null when absent. */
  readonly conditionalIntensity: string | null;
  readonly hazard: SevereHazardKind;
  /** Upstream descriptive label (e.g., `"5% Wind Risk"`) or synthesized percentage label. */
  readonly label: string | null;
  /** Probability percentage (e.g., `2`, `5`, `15`, `30`); null if CI hit arrived without prob. */
  readonly probabilityPercent: number | null;
}

/** One SPC convective outlook day (Days 1–8). */
export interface SeverePeriod extends LayerTimeMetadata {
  /** Categorical code (`"TSTM"`, `"MRGL"`, `"SLGT"`, `"ENH"`, `"MDT"`, `"HIGH"`); null when absent. */
  readonly category: string | null;
  /** Full categorical label (e.g., `"Marginal Risk"`); null when absent. */
  readonly categoryLabel: string | null;
  readonly hazards: readonly SevereHazard[];
  readonly period: string;
}

export interface SevereOutlook {
  readonly periods: readonly SeverePeriod[];
  readonly status: OutlookStatus;
}

/** One WPC Excessive Rainfall Outlook day (Days 1–5). */
export interface ExcessiveRainPeriod extends LayerTimeMetadata {
  readonly period: string;
  /** Risk tier string (e.g., `"Moderate (At Least 40%)"`); null when no risk. */
  readonly risk: string | null;
}

export interface ExcessiveRainOutlook {
  readonly periods: readonly ExcessiveRainPeriod[];
  readonly status: OutlookStatus;
}

/** Active WSSI sub-hazard component family. */
export type WinterComponentKind = 'snow_amount' | 'snow_load' | 'ice_accumulation' | 'blowing_snow';

/** One active WSSI component impact for a day or 3-day combined window. */
export interface WinterComponentImpact {
  readonly component: WinterComponentKind;
  readonly impact: string;
  /** Component layers update asynchronously across cycles, so each carries its own issue time. */
  readonly issuedAt: string | null;
}

/** One WPC Winter Storm Severity Index window (`Day 1`, `Day 2`, `Day 3`, or `Days 1-3`). */
export interface WinterPeriod extends LayerTimeMetadata {
  readonly components: readonly WinterComponentImpact[];
  /** Overall WSSI impact (e.g., `"MODERATE"`, `"MAJOR"`, `"EXTREME"`); null when none. */
  readonly overallImpact: string | null;
  readonly period: string;
}

export interface WinterOutlook {
  readonly periods: readonly WinterPeriod[];
  readonly status: OutlookStatus;
}

/** One SPC Fire Weather outlook day (Days 1–8). */
export interface FirePeriod extends LayerTimeMetadata {
  /** Dry thunderstorm risk (e.g., `"Iso DryT"`, `"Scattered DryT"`, or Days 3–8 label); null when none. */
  readonly dryThunderstormRisk: string | null;
  readonly period: string;
  /** Wind/RH risk (e.g., `"Elevated"`, `"Critical"`, `"Extreme"`, or Days 3–8 label); null when none. */
  readonly windRhRisk: string | null;
}

export interface FireOutlook {
  readonly periods: readonly FirePeriod[];
  readonly status: OutlookStatus;
}

/** CPC probability category (`Above`, `Below`, `Normal`, `EC`) and percentage. */
export interface CpcSignal {
  readonly category: string;
  readonly probabilityPercent: number | null;
}

/** One CPC extended-range window (`6-10 Day` or `8-14 Day`). Dates are unshifted `YYYY-MM-DD`. */
export interface ExtendedPeriod {
  readonly endDate: string | null;
  readonly issuedDate: string | null;
  readonly period: '6-10 Day' | '8-14 Day';
  readonly precipitation: CpcSignal | null;
  readonly startDate: string | null;
  readonly temperature: CpcSignal | null;
}

export interface ExtendedOutlook {
  readonly periods: readonly ExtendedPeriod[];
  readonly status: OutlookStatus;
}

/** CPC next-month temperature and precipitation outlook. `issuedDate` is unshifted `YYYY-MM-DD`. */
export interface MonthlyOutlook {
  readonly issuedDate: string | null;
  readonly precipitation: CpcSignal | null;
  readonly status: OutlookStatus;
  readonly temperature: CpcSignal | null;
  readonly validSeason: string | null;
}

/** One 3-month CPC seasonal lead (Leads 1–13). `issuedDate` is unshifted `YYYY-MM-DD`. */
export interface SeasonalLead {
  readonly issuedDate: string | null;
  readonly lead: number;
  readonly precipitation: CpcSignal | null;
  readonly temperature: CpcSignal | null;
  readonly validSeason: string | null;
}

export interface SeasonalOutlook {
  readonly leads: readonly SeasonalLead[];
  readonly status: OutlookStatus;
}

/** Complete resolved outlook response returned by `OutlookService.getPointOutlooks`. */
export interface PointOutlooksResult {
  readonly excessiveRain?: ExcessiveRainOutlook;
  readonly extended?: ExtendedOutlook;
  readonly fire?: FireOutlook;
  readonly latitude: number;
  readonly longitude: number;
  readonly monthly?: MonthlyOutlook;
  readonly requestedOutlooks: readonly OutlookCategory[];
  readonly seasonal?: SeasonalOutlook;
  readonly severe?: SevereOutlook;
  readonly timeZone: string | null;
  /** Human-readable notices for unread services, failed CONUS check, or partial CPC halves. */
  readonly unreadNotices: readonly string[];
  readonly winter?: WinterOutlook;
}
