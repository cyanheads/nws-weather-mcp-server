/**
 * @fileoverview A gauge's record and its forecast series from the National Water Prediction
 * Service API ("NWPS"), parsed and mapped.
 * @module services/nwps/gauge-record
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  codeKind,
  levelAndFlow,
  presentText,
  presentTime,
  presentValue,
  toReading,
  toThresholds,
} from './reading.js';
import type {
  ForecastSeries,
  GaugeDetail,
  HighestObserved,
  ObservedSeries,
  RecordCrest,
  RiverGauge,
  SeriesPoint,
} from './types.js';

const text = z.string().nullish();
const number = z.number().nullish();
const named = z.object({ abbreviation: text }).nullish();

/** `status.observed` and `status.forecast`. */
const statusSchema = z.object({
  primary: number,
  primaryUnit: text,
  secondary: number,
  secondaryUnit: text,
  floodCategory: text,
  validTime: text,
});

const thresholdSchema = z.object({ stage: number, flow: number }).nullish();

const crestSchema = z.object({
  occurredTime: text,
  stage: number,
  flow: number,
  preliminary: text,
  olddatum: z.boolean().nullish(),
});

/** `GET /gauges/{id}`. Everything past the readings can be missing or null. */
export const gaugeRecordSchema = z.object({
  lid: z.string().min(1),
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  status: z.object({ observed: statusSchema, forecast: statusSchema }),
  pedts: z.object({ observed: text, forecast: text }).nullish(),
  state: named,
  wfo: named,
  rfc: named,
  usgsId: text,
  county: text,
  timeZone: text,
  upstreamLid: text,
  downstreamLid: text,
  inService: z.object({ enabled: z.boolean().nullish(), message: text }).nullish(),
  lowThreshold: z.object({ value: number, units: text }).nullish(),
  hydronotes: z.array(z.object({ statement: text, effective: text, expiration: text })).nullish(),
  flood: z
    .object({
      stageUnits: text,
      flowUnits: text,
      categories: z
        .object({
          action: thresholdSchema,
          minor: thresholdSchema,
          moderate: thresholdSchema,
          major: thresholdSchema,
        })
        .nullish(),
      crests: z.object({ historic: z.array(crestSchema).nullish() }).nullish(),
      impacts: z.array(z.object({ stage: number, statement: text })).nullish(),
    })
    .nullish(),
});

export type GaugeRecord = z.infer<typeof gaugeRecordSchema>;

const stageflowSideSchema = z.object({
  issuedTime: text,
  primaryUnits: text,
  secondaryUnits: text,
  data: z.array(z.object({ validTime: z.string(), primary: number, secondary: number })).nullish(),
});

/** `GET /gauges/{id}/stageflow/forecast`. */
export const forecastSeriesSchema = stageflowSideSchema;

/** `GET /gauges/{id}/stageflow`. */
export const stageflowSchema = z.object({
  observed: stageflowSideSchema.nullish(),
  forecast: stageflowSideSchema.nullish(),
});

/**
 * The time zones NWPS sends, written as POSIX rules, as IANA zones. `Intl` refuses `MST7`
 * and `YST9YDT`, and names the others "PST" on one runtime and "GMT-8" on another. A zone
 * not listed is looked up by position instead.
 */
const TIME_ZONES: ReadonlyMap<string, string> = new Map([
  ['CST6CDT', 'America/Chicago'],
  ['EST5EDT', 'America/New_York'],
  ['MST7', 'America/Phoenix'],
  ['MST7MDT', 'America/Denver'],
  ['PST8PDT', 'America/Los_Angeles'],
  ['YST9YDT', 'America/Anchorage'],
]);

/** A statement on one line: NWS wraps some of them as HTML source, with its line breaks. */
const presentProse = (statement: string | null | undefined) =>
  presentText(statement?.replace(/\s+/g, ' '));

function readReading(status: z.infer<typeof statusSchema>, code: string | null | undefined) {
  return toReading({
    code,
    main: { value: presentValue(status.primary), unit: status.primaryUnit },
    second: { value: presentValue(status.secondary), unit: status.secondaryUnit },
    category: presentText(status.floodCategory),
    time: presentTime(status.validTime),
  });
}

/** Flood stages in feet, and the flows of the same four categories. */
function readThresholds({ flood }: GaugeRecord) {
  const { action, minor, moderate, major } = flood?.categories ?? {};
  /** Some flow gauges repeat a category's flow as its stage (`ALFW1`: 85000 and 85000). */
  const stage = (threshold: z.infer<typeof thresholdSchema>) =>
    threshold?.stage === threshold?.flow ? null : presentValue(threshold?.stage);
  return {
    floodStages: toThresholds(
      {
        action: stage(action),
        minor: stage(minor),
        moderate: stage(moderate),
        major: stage(major),
      },
      presentText(flood?.stageUnits),
    ),
    floodFlows: toThresholds(
      {
        action: presentValue(action?.flow),
        minor: presentValue(minor?.flow),
        moderate: presentValue(moderate?.flow),
        major: presentValue(major?.flow),
      },
      presentText(flood?.flowUnits),
    ),
  };
}

/** The crest NWS flags `R`: the record, which was the highest of the list on all seven read. */
function readRecordCrest({ flood }: GaugeRecord): RecordCrest | null {
  const crest = flood?.crests?.historic?.find(({ preliminary }) => preliminary === 'R');
  if (!crest) return null;
  // A crest with no flow recorded says 0.
  const flow = crest.flow === 0 ? null : presentValue(crest.flow);
  const level = presentValue(crest.stage);
  return {
    level,
    levelUnit: level === null ? null : presentText(flood?.stageUnits),
    flow,
    flowUnit: flow === null ? null : presentText(flood?.flowUnits),
    occurredTime: presentTime(crest.occurredTime),
    olderDatum: crest.olddatum === true,
  };
}

/**
 * The unit of `impacts[].stage`: despite the name it is a flow, in `flowUnits`, on a gauge
 * observed as one (`ALFW1`: 138200 cfs).
 */
function impactUnit({ flood, pedts }: GaugeRecord): string | null {
  switch (codeKind(pedts?.observed)) {
    case 'level':
      return presentText(flood?.stageUnits);
    case 'flow':
      return presentText(flood?.flowUnits);
    default:
      return null;
  }
}

/** The part of a record the map service also has. */
function readGauge(record: GaugeRecord, floodStages: RiverGauge['floodStages']): RiverGauge {
  const { latitude, longitude, lowThreshold, pedts, status } = record;
  const lowWater = presentValue(lowThreshold?.value);
  return {
    gaugeId: record.lid,
    name: record.name.trim() || record.lid,
    state: presentText(record.state?.abbreviation),
    office: presentText(record.wfo?.abbreviation),
    position: latitude === 0 && longitude === 0 ? null : { latitude, longitude },
    observed: readReading(status.observed, pedts?.observed),
    // The record doesn't say when its forecast was issued; its series does.
    highestForecast: { ...readReading(status.forecast, pedts?.forecast), issuedTime: null },
    floodStages,
    stageUnitUnknown: false,
    lowWaterThreshold:
      lowWater === null ? null : { value: lowWater, unit: presentText(lowThreshold?.units) },
  };
}

/** A gauge and its detail from an NWPS record. */
export function mapGaugeRecord(record: GaugeRecord): { detail: GaugeDetail; gauge: RiverGauge } {
  const { floodFlows, floodStages } = readThresholds(record);
  const unit = impactUnit(record);
  return {
    gauge: readGauge(record, floodStages),
    detail: {
      usgsId: presentText(record.usgsId),
      county: presentText(record.county),
      riverForecastCenter: presentText(record.rfc?.abbreviation),
      timeZone: TIME_ZONES.get(record.timeZone?.trim() ?? ''),
      upstreamGaugeId: presentText(record.upstreamLid),
      downstreamGaugeId: presentText(record.downstreamLid),
      outOfServiceMessage:
        record.inService?.enabled === false
          ? (presentText(record.inService.message) ?? 'NWS gives no reason.')
          : null,
      floodFlows,
      impacts: (record.flood?.impacts ?? []).flatMap(({ stage, statement }) => {
        const said = presentProse(statement);
        const value = presentValue(stage);
        return said === null
          ? []
          : [{ value, unit: value === null ? null : unit, statement: said }];
      }),
      recordCrest: readRecordCrest(record),
      notes: (record.hydronotes ?? []).flatMap((note) => {
        const statement = presentProse(note.statement);
        return statement === null
          ? []
          : [
              {
                statement,
                effective: presentText(note.effective),
                expiration: presentText(note.expiration),
              },
            ];
      }),
    },
  };
}

/** A forecast series, or undefined when it holds no points. */
export function mapForecastSeries(
  series: z.infer<typeof forecastSeriesSchema> | null | undefined,
): ForecastSeries | undefined {
  if (!series?.data?.length) return;
  const points = series.data.map(({ validTime, primary, secondary }) => ({
    validTime,
    ...levelAndFlow(
      { value: presentValue(primary), unit: series.primaryUnits },
      { value: presentValue(secondary), unit: series.secondaryUnits },
    ),
  }));
  const unitOf = (key: 'levelUnit' | 'flowUnit') =>
    points.find((point) => point[key] !== null)?.[key] ?? null;
  return {
    issuedTime: presentTime(series.issuedTime),
    levelUnit: unitOf('levelUnit'),
    flowUnit: unitOf('flowUnit'),
    main: points.find((point) => point.main !== null)?.main ?? null,
    points: points.map(({ validTime, level, flow }) => ({ validTime, level, flow })),
  };
}

/** Observed readings from NWPS `/stageflow`, sorted newest first. */
export function mapObservedSeries(
  series: z.infer<typeof stageflowSideSchema> | null | undefined,
): ObservedSeries {
  if (!series?.data?.length) {
    return { levelUnit: null, flowUnit: null, main: null, points: [] };
  }
  const mapped = series.data.flatMap(({ validTime, primary, secondary }, index) => {
    const time = presentTime(validTime);
    if (time === null) return [];
    return [
      {
        index,
        timeMs: Date.parse(time),
        validTime: time,
        ...levelAndFlow(
          { value: presentValue(primary), unit: series.primaryUnits },
          { value: presentValue(secondary), unit: series.secondaryUnits },
        ),
      },
    ];
  });
  mapped.sort((a, b) => b.timeMs - a.timeMs || a.index - b.index);
  const unitOf = (key: 'levelUnit' | 'flowUnit') =>
    mapped.find((point) => point[key] !== null)?.[key] ?? null;
  return {
    levelUnit: unitOf('levelUnit'),
    flowUnit: unitOf('flowUnit'),
    main: mapped.find((point) => point.main !== null)?.main ?? null,
    points: mapped.map(({ validTime, level, flow }) => ({ validTime, level, flow })),
  };
}

/**
 * Highest observed main value across `points` (level on level gauges, flow on flow-primary or
 * flow-only gauges), preserving negatives and breaking ties by earliest timestamp.
 */
export function highestObserved(
  series: Pick<ObservedSeries, 'flowUnit' | 'levelUnit' | 'main'>,
  points: readonly SeriesPoint[],
): HighestObserved | null {
  if (series.main === null) return null;
  const unit = series.main === 'flow' ? series.flowUnit : series.levelUnit;
  let best: { timeMs: number; validTime: string; value: number } | undefined;
  for (const point of points) {
    const value = point[series.main];
    if (value === null) continue;
    const timeMs = Date.parse(point.validTime);
    if (
      best === undefined ||
      value > best.value ||
      (value === best.value && timeMs < best.timeMs)
    ) {
      best = { timeMs, validTime: point.validTime, value };
    }
  }
  return best ? { value: best.value, unit, validTime: best.validTime } : null;
}
