/**
 * @fileoverview River gauge records, in the one shape both of their sources are read into:
 * the National Water Prediction Service API ("NWPS") and the NWS river gauge map service.
 * @module services/nwps/types
 */

import type { Coordinates } from '@/services/geo.js';

/** Which of a reading's two values the gauge measures or forecasts; the other is derived from it. */
export type MainValue = 'level' | 'flow';

/** One value of a river, observed or forecast, with the flood category NWS gives it. */
export interface RiverReading {
  /**
   * NWS's category as sent (`no_flooding`, `obs_not_current`, …); null when the source has
   * no record of this side of the gauge.
   */
  readonly floodCategory: string | null;
  readonly flow: number | null;
  readonly flowUnit: string | null;
  readonly level: number | null;
  readonly levelUnit: string | null;
  /** Null when there is no value. */
  readonly main: MainValue | null;
  /** What the main value measures, e.g. "river stage"; null when there is no value. */
  readonly measure: string | null;
  /** ISO 8601, UTC. */
  readonly validTime: string | null;
}

/** The highest value NWS forecasts from now to the forecast's end. */
export interface RiverForecast extends RiverReading {
  /** When NWS issued the forecast; null when the source doesn't say. */
  readonly issuedTime: string | null;
}

/** The levels or flows at which each flood category begins. */
export interface FloodThresholds {
  readonly action: number | null;
  readonly major: number | null;
  readonly minor: number | null;
  readonly moderate: number | null;
  readonly unit: string | null;
}

/** A value with the unit its source gives; null where the source doesn't establish one. */
export interface Measurement {
  readonly unit: string | null;
  readonly value: number;
}

export interface RiverGauge {
  /** Null when NWS defines no stages, or their unit isn't known (`stageUnitUnknown`). */
  readonly floodStages: FloodThresholds | null;
  readonly gaugeId: string;
  readonly highestForecast: RiverForecast;
  /** The level or flow at or below which the category is `low_threshold`. */
  readonly lowWaterThreshold: Measurement | null;
  readonly name: string;
  readonly observed: RiverReading;
  /** The forecast office's three-letter code. */
  readonly office: string | null;
  readonly position: Coordinates | null;
  /** The source lists flood stages for this gauge without saying what unit they are in. */
  readonly stageUnitUnknown: boolean;
  readonly state: string | null;
}

/** What floods, or starts to matter, once the river reaches a value. */
export interface FloodImpact {
  readonly statement: string;
  /** Null when the source doesn't establish whether the value is a level or a flow. */
  readonly unit: string | null;
  readonly value: number | null;
}

export interface RecordCrest {
  readonly flow: number | null;
  readonly flowUnit: string | null;
  readonly level: number | null;
  readonly levelUnit: string | null;
  readonly occurredTime: string | null;
  /** The level was measured from an older gauge datum than today's. */
  readonly olderDatum: boolean;
}

export interface GaugeNote {
  /** Month and day (MMDD) the note starts applying each year. */
  readonly effective: string | null;
  /** Month and day (MMDD) it stops. */
  readonly expiration: string | null;
  readonly statement: string;
}

/** What only the NWPS record of a gauge holds. */
export interface GaugeDetail {
  readonly county: string | null;
  readonly downstreamGaugeId: string | null;
  readonly floodFlows: FloodThresholds | null;
  readonly impacts: readonly FloodImpact[];
  readonly notes: readonly GaugeNote[];
  /** NWS's reason; null while the gauge is in service. */
  readonly outOfServiceMessage: string | null;
  readonly recordCrest: RecordCrest | null;
  readonly riverForecastCenter: string | null;
  /** IANA zone of the gauge; undefined when NWPS sends one this server doesn't know. */
  readonly timeZone: string | undefined;
  readonly upstreamGaugeId: string | null;
  readonly usgsId: string | null;
}

export interface SeriesPoint {
  readonly flow: number | null;
  readonly level: number | null;
  readonly validTime: string;
}

export type ForecastPoint = SeriesPoint;

/** A forecast's every point, in time order. */
export interface ForecastSeries {
  readonly flowUnit: string | null;
  readonly issuedTime: string | null;
  readonly levelUnit: string | null;
  readonly main: MainValue | null;
  readonly points: readonly SeriesPoint[];
}

/** Observed readings from NWPS `/stageflow`, newest first. */
export interface ObservedSeries {
  readonly flowUnit: string | null;
  readonly levelUnit: string | null;
  readonly main: MainValue | null;
  readonly points: readonly SeriesPoint[];
}

/** Highest observed main value in a window; earliest timestamp wins ties. */
export interface HighestObserved {
  readonly unit: string | null;
  readonly validTime: string;
  readonly value: number;
}
