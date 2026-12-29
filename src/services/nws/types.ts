/**
 * @fileoverview Type definitions for NWS API responses.
 * @module services/nws/types
 */

import type { AlertGeometry } from './interior-point.js';

/** NWS quantity value — many observation fields use this shape. */
export interface NwsValue {
  readonly unitCode: string;
  readonly value: number | null;
}

/** A /points cell inside the NWS forecast grid, with the URLs that route from it. */
export interface GriddedPoint {
  /**
   * 16-point compass direction from `city` to the point (`relativeLocation` bearing);
   * null when the distance is 0 or unknown, or NWS sends no bearing in degrees.
   */
  readonly bearingFromCity: string | null;
  /** The `relativeLocation` place NWS names for the point; `''` when it names none. */
  readonly city: string;
  readonly county: string;
  /**
   * km, to 0.1, from `city`'s boundary to the point (`relativeLocation` distance); 0 for
   * a point inside the place, null when NWS sends no distance in meters.
   */
  readonly distanceFromCityKm: number | null;
  /** Fire weather zone code, e.g. `CAZ288`, its own numbering beside `forecastZone`; null when NWS names none. */
  readonly fireWeatherZone: string | null;
  readonly forecastGridDataUrl: string | undefined;
  readonly forecastHourlyUrl: string;
  readonly forecastUrl: string;
  readonly forecastZone: string;
  readonly gridX: number;
  readonly gridY: number;
  readonly kind: 'gridded';
  readonly observationStationsUrl: string;
  readonly office: string;
  readonly state: string;
  readonly timeZone: string;
}

/**
 * An offshore marine point beyond the forecast grid. NWS answers `/points` with
 * HTTP 200, `type: "marine"`, and every grid field null — there is no forecast
 * or station URL to follow, only the marine zone the point falls in.
 */
export interface GridlessMarinePoint {
  /** Marine forecast zone code, e.g. `GMZ056`. */
  readonly forecastZone: string;
  readonly kind: 'gridless_marine';
}

/**
 * A land point NWS resolves but serves no forecast grid for (e.g. American Samoa
 * zones ASZ001–ASZ004 and northern Northern Mariana Islands zones MPZ005–MPZ007).
 * NWS answers `/points` with HTTP 200, `type: "land"`, and every grid field null;
 * only the forecast zone is real.
 */
export interface GridlessLandPoint {
  /** Public forecast zone code, e.g. `MPZ006`. */
  readonly forecastZone: string;
  readonly kind: 'gridless_land';
}

/** Resolved /points/{lat},{lon} metadata. */
export type PointsMetadata = GriddedPoint | GridlessMarinePoint | GridlessLandPoint;

/**
 * A single forecast period (shared by standard and hourly). A text field NWS leaves out is
 * `''`, as it sends an hour's `name` and `detailedForecast` itself.
 */
export interface ForecastPeriod {
  readonly detailedForecast: string;
  readonly dewpoint: NwsValue;
  readonly endTime: string;
  /**
   * °C to one decimal, the highest grid apparentTemperature among the intervals overlapping
   * this period; null when none has a value. Present, with `feelsLikeLowC`, only when the call
   * asked for feels-like values and the grid's apparentTemperature layer was usable.
   */
  readonly feelsLikeHighC?: number | null;
  /** °C to one decimal, the lowest of the values `feelsLikeHighC` is the highest of. */
  readonly feelsLikeLowC?: number | null;
  readonly name: string;
  /** The grid values above and below that the grid covers for only part of this period. */
  readonly partialCoverage?: readonly PartialCoverage[];
  readonly probabilityOfPrecipitation: NwsValue;
  readonly relativeHumidity: NwsValue;
  readonly shortForecast: string;
  /**
   * Whole percent, the duration-weighted mean of overlapping non-null grid skyCover
   * intervals; null when none has a value. Present only when the call asked for sky
   * cover and the grid's skyCover layer was usable.
   */
  readonly skyCoverPct?: number | null;
  readonly startTime: string;
  /** Null when NWS sends none, as it does for hours after the office's grid ends. */
  readonly temperature: number | null;
  /** `F` or `C`; null when NWS names none. It can be named with a null `temperature`. */
  readonly temperatureUnit: string | null;
  /**
   * °C to one decimal, the highest grid wetBulbGlobeTemperature among the intervals overlapping
   * this period; null when none has a value. Present only when the call asked for feels-like
   * values and the grid's wetBulbGlobeTemperature layer was usable.
   */
  readonly wetBulbGlobeHighC?: number | null;
  /** 16-point compass; `''` when NWS gives none, as at 0 mph. */
  readonly windDirection: string;
  /**
   * Whole km/h, the highest grid windGust among the intervals overlapping this period;
   * null when none has a value. Present only when the call asked for gusts and the
   * grid's gust layer was usable.
   */
  readonly windGustKmh?: number | null;
  /** Null when NWS sends none, as it does for periods after the office's wind grid ends. */
  readonly windSpeed: string | null;
}

/** A period's value taken from fewer grid hours than the period has. */
export interface PartialCoverage {
  readonly coveredHours: number;
  /** The output field or fields the value fills, as a caller reads them. */
  readonly fields: string;
  readonly periodHours: number;
}

/** Forecast response from /gridpoints/{wfo}/{x},{y}/forecast. */
export interface ForecastResponse {
  readonly generatedAt: string;
  readonly periods: readonly ForecastPeriod[];
  /** Null when NWS omits it; the OpenAPI spec marks it optional. */
  readonly updateTime: string | null;
}

/** Native quantitative grid layers; interval strings and missing measurements stay unchanged. */
export interface PrecipitationAmount {
  readonly layer: 'quantitativePrecipitation' | 'snowfallAmount' | 'iceAccumulation';
  readonly uom: string | null;
  readonly values: { readonly validTime: string; readonly value: number | null }[];
}

/**
 * One entry of an alert's `affectedZones`, with the zone type NWS encodes in the
 * zone URL path preserved alongside the code. The types are not interchangeable:
 * only `forecast` zones have a zone text forecast, so callers need the type to
 * know which codes chain into `nws_get_zone_forecast`.
 */
export interface AffectedZone {
  /** Zone code, e.g. `WAZ315` (forecast) or `WAC033` (county). */
  readonly code: string;
  /**
   * NWS zone type from the `/zones/{type}/{code}` URL — `forecast`, `county`, or
   * `fire`. `unknown` when the upstream value is not a zone URL.
   */
  readonly type: string;
}

/** A prior CAP message this alert supersedes, compacted to the identifying pair. */
export interface AlertReference {
  /** CAP identifier of the superseded message. */
  readonly identifier: string;
  /** When the superseded message was issued (ISO 8601). */
  readonly sent: string;
}

/** The CAP `parameters` hazard tags an alert can carry, under their NWS key names. */
export const ALERT_HAZARD_KEYS = [
  'maxHailSize',
  'maxWindGust',
  'hailThreat',
  'windThreat',
  'tornadoDetection',
  'tornadoDamageThreat',
  'thunderstormDamageThreat',
  'flashFloodDetection',
  'flashFloodDamageThreat',
  'waterspoutDetection',
  'eventMotionDescription',
] as const;

/** Hazard tags NWS sent, values verbatim; a key NWS did not send is absent, never null. */
export type AlertHazard = {
  readonly [K in (typeof ALERT_HAZARD_KEYS)[number]]?: string | undefined;
};

/** One alert message, as /alerts/active, /alerts, and /alerts/{id} all return it. */
export interface Alert {
  readonly affectedZones: readonly AffectedZone[];
  readonly areaDesc: string;
  readonly certainty: string;
  /** NWS omits this on some alerts (e.g. a Coastal Flood Advisory) — issue #37. */
  readonly description: string | null;
  readonly effective: string;
  readonly ends: string | null;
  readonly event: string;
  readonly expires: string | null;
  /**
   * GeoJSON Polygon or MultiPolygon footprint for storm-based warnings; null for
   * zone-based alerts or when NWS omits or sends a non-polygon/malformed geometry.
   */
  readonly geometry: AlertGeometry | null;
  /** Null when NWS sends none of the hazard keys. */
  readonly hazard: AlertHazard | null;
  readonly headline: string | null;
  readonly id: string;
  readonly instruction: string | null;
  readonly messageType: string;
  /** CAP `NWSheadline`, distinct from `headline`. */
  readonly nwsHeadline: string | null;
  /**
   * Issuing office code (`RIW`) from the WMO header's issuing centre — the code
   * `nws_get_office_discussion` takes. Null for a centre with no office
   * discussion, or a missing or malformed header.
   */
  readonly office: string | null;
  readonly onset: string | null;
  readonly references: readonly AlertReference[];
  readonly senderName: string;
  readonly sent: string;
  readonly severity: string;
  readonly status: string;
  readonly urgency: string;
  /** Raw P-VTEC strings; empty when NWS sends none. */
  readonly vtec: readonly string[];
}

/**
 * Active alert counts from /alerts/active/count, across every CAP status. Counts
 * key on each alert's UGC codes, so an alert covering several areas counts once
 * per area. The upstream `zones` map is not carried.
 */
export interface AlertCounts {
  /** Counts per state/territory or marine area code; only codes with an active alert appear. */
  readonly areas: Readonly<Record<string, number>>;
  readonly land: number;
  readonly marine: number;
  /** Counts per marine region (AL, AT, GL, GM, PA, PI); only regions with an active alert appear. */
  readonly regions: Readonly<Record<string, number>>;
  readonly total: number;
}

/** Latest observation from /stations/{id}/observations/latest. */
export interface Observation {
  /**
   * Pa, the altimeter setting: on METAR stations the A group (A3013 → 102030); other
   * networks (CWOP) fill it with their own reading. Not sea-level pressure.
   */
  readonly barometricPressure: NwsValue;
  readonly cloudLayers: readonly CloudLayer[];
  readonly dewpoint: NwsValue;
  /** m, the station's elevation as the observation record states it; null when none in meters. */
  readonly elevation: NwsValue;
  readonly heatIndex: NwsValue;
  /** mm, from the METAR 6-group on the 03/09/15/21 UTC reports; 0 is a trace, null no amount. */
  readonly precipitationLast3Hours: NwsValue;
  /** mm, from the METAR 6-group on the 00/06/12/18 UTC reports; 0 is a trace, null no amount. */
  readonly precipitationLast6Hours: NwsValue;
  /** mm, from the METAR P group; 0 is a trace, null no amount (the group is omitted when dry). */
  readonly precipitationLastHour: NwsValue;
  /**
   * The station's report as NWS received it (a METAR on airport stations), verbatim;
   * `""` when NWS sends none, as it does for most non-METAR networks.
   */
  readonly rawMessage: string;
  readonly relativeHumidity: NwsValue;
  /** Pa, from the SLP remark of an hourly METAR (SLP129 → 101290); null on 5-minute records. */
  readonly seaLevelPressure: NwsValue;
  readonly stationId: string;
  readonly stationName: string;
  readonly temperature: NwsValue;
  readonly textDescription: string;
  readonly timestamp: string;
  readonly timeZone: string | null;
  readonly visibility: NwsValue;
  readonly windChill: NwsValue;
  readonly windDirection: NwsValue;
  readonly windGust: NwsValue;
  readonly windSpeed: NwsValue;
}

/** Cloud layer from observation data. */
export interface CloudLayer {
  readonly amount: string;
  readonly base: NwsValue;
}

/** Observation station from /points/{lat},{lon}/stations. */
export interface Station {
  /** `[longitude, latitude]`, or null when NWS omits geometry or sends non-numeric coordinates. */
  readonly coordinates: readonly [longitude: number, latitude: number] | null;
  readonly county: string;
  readonly elevation: NwsValue;
  readonly forecastZone: string;
  readonly name: string;
  readonly stationId: string;
  readonly timeZone: string;
}

/** Single period from a zone forecast. */
export interface ZoneForecastPeriod {
  readonly detailedForecast: string;
  readonly name: string;
  readonly number: number;
}
