/**
 * @fileoverview The forecast grid's interval layers (`windGust`, `skyCover`,
 * `apparentTemperature`, `wetBulbGlobeTemperature`): the interval grammar and unit check they
 * share, each forecast period's values from them, and the notice for each one that is missing.
 * @module services/nws/grid-layers
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { ForecastPeriod, PartialCoverage } from './types.js';

/** The time one grid interval covers, `[startMs, endMs)`. */
interface GridSpan {
  readonly endMs: number;
  readonly startMs: number;
}

/** One windGust grid interval and its gust in km/h (null when NWS has none). */
export interface WindGustInterval extends GridSpan {
  readonly kmh: number | null;
}

/** One skyCover grid interval and its sky cover in percent (null when NWS has none). */
export interface SkyCoverInterval extends GridSpan {
  readonly pct: number | null;
}

/** One temperature-layer grid interval and its value in °C (null when NWS has none). */
export interface TemperatureInterval extends GridSpan {
  readonly celsius: number | null;
}

/**
 * One layer of a grid body: its intervals and whether any holds a value, or the notice
 * naming why it could not be read.
 */
export type GridLayer<I extends GridSpan> =
  | { readonly ok: true; readonly hasValues: boolean; readonly intervals: readonly I[] }
  | { readonly ok: false; readonly notice: string };

interface GridLayerSpec {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  readonly unitLabel: string;
}

const WIND_GUST_SPEC: GridLayerSpec = {
  key: 'windGust',
  label: 'Wind gusts',
  unit: 'wmoUnit:km_h-1',
  unitLabel: 'km/h',
};

const SKY_COVER_SPEC: GridLayerSpec = {
  key: 'skyCover',
  label: 'Sky cover',
  unit: 'wmoUnit:percent',
  unitLabel: 'percent',
};

const APPARENT_TEMPERATURE_SPEC: GridLayerSpec = {
  key: 'apparentTemperature',
  label: 'Feels-like temperature',
  unit: 'wmoUnit:degC',
  unitLabel: '°C',
};

const WET_BULB_GLOBE_SPEC: GridLayerSpec = {
  key: 'wetBulbGlobeTemperature',
  label: 'Wet-bulb globe temperature',
  unit: 'wmoUnit:degC',
  unitLabel: '°C',
};

const HOUR_MS = 3_600_000;

/**
 * `<start>/P[nD][T[nH]]`, the form NWS grid layers send (`2026-11-27T17:00:00+00:00/PT1H`,
 * through multi-day spans such as `P1DT18H`): a start with seconds and an offset, then a
 * duration of whole days and hours. Anchored and unambiguous — each `\d+` sits between two
 * literals — so a scan stays linear in the value's length.
 */
const GRID_INTERVAL_PATTERN =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}))\/P(?:(\d+)D)?(?:T(\d+)H)?$/;

const gridPropertiesSchema = z.object({ properties: z.record(z.string(), z.unknown()) });
/** One grid layer's body: its unit and its `validTime` intervals. */
export const gridLayerSchema = z.object({
  uom: z.string().nullish(),
  values: z.array(z.object({ validTime: z.string(), value: z.number().nullable() })),
});

/** Parse one `validTime`, or undefined when it is outside the grammar or names no instant. */
function parseInterval(validTime: string): GridSpan | undefined {
  const match = GRID_INTERVAL_PATTERN.exec(validTime);
  if (!match) return;
  const [, start, days, hours] = match;
  const startMs = Date.parse(start as string);
  if ((days === undefined && hours === undefined) || Number.isNaN(startMs)) return;
  return { startMs, endMs: startMs + (Number(days ?? 0) * 24 + Number(hours ?? 0)) * HOUR_MS };
}

/**
 * Read one quantitative layer from a `/gridpoints/{wfo}/{x},{y}` body. A missing layer,
 * an unreadable layer, an unexpected unit, or any interval outside the grammar makes the
 * whole layer unusable, and the notice says which.
 */
function readGridLayer<I extends GridSpan>(
  grid: unknown,
  spec: GridLayerSpec,
  toInterval: (span: GridSpan, value: number | null) => I,
): GridLayer<I> {
  const unusable = (reason: string) =>
    ({ ok: false, notice: `${spec.label} unavailable: ${reason}` }) as const;

  const parsedGrid = gridPropertiesSchema.safeParse(grid);
  const rawLayer =
    parsedGrid.success && Object.hasOwn(parsedGrid.data.properties, spec.key)
      ? parsedGrid.data.properties[spec.key]
      : undefined;
  if (rawLayer === undefined) return unusable(`the NWS forecast grid has no ${spec.key} layer.`);

  const layer = gridLayerSchema.safeParse(rawLayer);
  if (!layer.success) return unusable(`the NWS ${spec.key} layer is unreadable.`);

  const { uom, values } = layer.data;
  // NWS leaves the unit off a layer it sends with no intervals, so that one holds nothing to
  // misread. A layer with intervals and no unit does.
  const unitless = uom == null && values.length === 0;
  if (uom !== spec.unit && !unitless) {
    return unusable(`the NWS ${spec.key} layer is not in ${spec.unitLabel}.`);
  }

  const intervals: I[] = [];
  for (const { validTime, value } of values) {
    const span = parseInterval(validTime);
    if (!span) {
      return unusable(
        `the NWS ${spec.key} layer holds an interval that is not a start time with a duration in days and hours.`,
      );
    }
    intervals.push(toInterval(span, value));
  }
  return { ok: true, hasValues: values.some(({ value }) => value !== null), intervals };
}

/** Read the windGust layer of a grid body; it must be in km/h. */
export const readWindGustLayer = (grid: unknown): GridLayer<WindGustInterval> =>
  readGridLayer(grid, WIND_GUST_SPEC, (span, kmh) => ({ ...span, kmh }));

/** Read the skyCover layer of a grid body; it must be in percent. */
export const readSkyCoverLayer = (grid: unknown): GridLayer<SkyCoverInterval> =>
  readGridLayer(grid, SKY_COVER_SPEC, (span, pct) => ({ ...span, pct }));

/** Read a temperature layer of a grid body; it must be in °C. */
const readTemperatureLayer = (grid: unknown, spec: GridLayerSpec): GridLayer<TemperatureInterval> =>
  readGridLayer(grid, spec, (span, celsius) => ({ ...span, celsius }));

/**
 * The intervals overlapping `[startTime, endTime)`, each with the time it spends inside. An
 * interval that only touches the period's edge is outside it, and bounds that are unreadable,
 * equal, or inverted hold nothing.
 */
function overlapping<I extends GridSpan>(
  intervals: readonly I[],
  startTime: string,
  endTime: string,
): { readonly interval: I; readonly overlapMs: number }[] {
  const periodStartMs = Date.parse(startTime);
  const periodEndMs = Date.parse(endTime);
  return intervals.flatMap((interval) => {
    const overlapMs =
      Math.min(interval.endMs, periodEndMs) - Math.max(interval.startMs, periodStartMs);
    return overlapMs > 0 ? [{ interval, overlapMs }] : [];
  });
}

/**
 * The highest gust among the intervals overlapping `[startTime, endTime)`, in whole km/h,
 * or null when no overlapping interval has a value.
 */
export function peakWindGustKmh(
  intervals: readonly WindGustInterval[],
  startTime: string,
  endTime: string,
): number | null {
  const gusts = overlapping(intervals, startTime, endTime).flatMap(
    ({ interval }) => interval.kmh ?? [],
  );
  return gusts.length === 0 ? null : Math.round(Math.max(...gusts));
}

/**
 * Duration-weighted mean sky cover across non-null intervals overlapping `[startTime, endTime)`,
 * rounded to whole percent without clamping. Weights only by covered non-null overlap duration
 * so uncovered or null hours never pull the mean toward 0%. Returns null when no non-null
 * interval overlaps; preserves 0 as 0.
 */
export function meanSkyCoverPct(
  intervals: readonly SkyCoverInterval[],
  startTime: string,
  endTime: string,
): number | null {
  let weightedSum = 0;
  let coveredMs = 0;
  for (const { interval, overlapMs } of overlapping(intervals, startTime, endTime)) {
    if (interval.pct === null) continue;
    weightedSum += interval.pct * overlapMs;
    coveredMs += overlapMs;
  }
  return coveredMs === 0 ? null : withoutNegativeZero(Math.round(weightedSum / coveredMs));
}

/**
 * The lowest and highest temperature among the intervals overlapping `[startTime, endTime)`,
 * in °C to one decimal, both null when no overlapping interval has a value.
 */
export function temperatureRangeC(
  intervals: readonly TemperatureInterval[],
  startTime: string,
  endTime: string,
): { readonly highC: number | null; readonly lowC: number | null } {
  const values = overlapping(intervals, startTime, endTime).flatMap(
    ({ interval }) => interval.celsius ?? [],
  );
  if (values.length === 0) return { lowC: null, highC: null };
  const tenth = (value: number) => withoutNegativeZero(Math.round(value * 10) / 10);
  return { lowC: tenth(Math.min(...values)), highC: tenth(Math.max(...values)) };
}

/**
 * The hours of `[startTime, endTime)` that intervals with a value cover, when they are some of
 * the period's and not all: a grid can end inside the last period, or skip an hour.
 */
function partialCoverage<I extends GridSpan>(
  fields: string,
  intervals: readonly I[],
  readValue: (interval: I) => number | null,
  { startTime, endTime }: ForecastPeriod,
): PartialCoverage[] {
  const coveredMs = overlapping(intervals, startTime, endTime).reduce(
    (total, { interval, overlapMs }) => (readValue(interval) === null ? total : total + overlapMs),
    0,
  );
  const periodMs = Date.parse(endTime) - Date.parse(startTime);
  if (coveredMs === 0 || coveredMs >= periodMs) return [];
  const hours = (ms: number) => Math.round((ms / HOUR_MS) * 10) / 10;
  return [{ fields, coveredHours: hours(coveredMs), periodHours: hours(periodMs) }];
}

/** `Math.round` gives -0 for a small negative value. */
function withoutNegativeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/** The forecast grid as a call that opted into grid layers read it. */
export type ForecastGrid =
  | { readonly kind: 'read'; readonly body: unknown }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'no_url' };

/** Notice when a requested grid layer cannot be served because the grid URL or response is unavailable. */
export function gridLayerUnavailableNotice(
  kind: 'no_url' | 'unavailable',
  label: string,
  flag: string,
): string {
  return kind === 'no_url'
    ? `${label} unavailable: NWS supplied no forecastGridData URL.`
    : `${label} unavailable from NWS; the main forecast is still available. Retry ${flag} on a later call.`;
}

/** The per-period layers a forecast call can ask for. */
export interface PeriodLayerFlags {
  /** Each period's lowest and highest apparentTemperature and highest wetBulbGlobeTemperature. */
  readonly feelsLike?: boolean;
  /** Each period's peak windGust. */
  readonly gusts?: boolean;
  /** Each period's duration-weighted mean skyCover. */
  readonly skyCover?: boolean;
}

/** Why requested per-period values are missing from every period; absent when none is owed. */
export interface PeriodLayerNotices {
  readonly feelsLikeNotice?: string;
  readonly gustsNotice?: string;
  readonly skyCoverNotice?: string;
}

/** The `ForecastPeriod` fields the grid layers fill. */
type PeriodLayerFields = Pick<
  ForecastPeriod,
  | 'feelsLikeHighC'
  | 'feelsLikeLowC'
  | 'partialCoverage'
  | 'skyCoverPct'
  | 'wetBulbGlobeHighC'
  | 'windGustKmh'
>;

/**
 * A layer ready to take period values from, or the notice naming why it is not. One NWS holds
 * no value for says nothing about any period, whether it arrives with no intervals or with
 * null ones (how the grid sends heatIndex in winter), so both are one gap for the whole grid.
 */
function usableLayer<I extends GridSpan>(
  layer: GridLayer<I>,
  { key, label }: GridLayerSpec,
): GridLayer<I> {
  if (!layer.ok || layer.hasValues) return layer;
  return {
    ok: false,
    notice: `${label} unavailable: NWS has no ${key} values for this grid.`,
  };
}

/**
 * Read every per-period layer a call asked for from one grid. `fieldsFor` gives a period its
 * values from its own start and end, so a page cut from anywhere in the period array carries
 * the right ones. A layer that is missing or unusable leaves its own fields off every period,
 * the other layers' in place, and says why in `notices`.
 */
export function readPeriodLayers(
  grid: ForecastGrid,
  flags: PeriodLayerFlags,
): {
  readonly fieldsFor: (period: ForecastPeriod) => PeriodLayerFields;
  readonly notices: PeriodLayerNotices;
} {
  if (grid.kind !== 'read') {
    const { kind } = grid;
    const notice = (label: string, flag: string) => gridLayerUnavailableNotice(kind, label, flag);
    return {
      fieldsFor: () => ({}),
      notices: {
        ...(flags.gusts && { gustsNotice: notice(WIND_GUST_SPEC.label, 'include_gusts') }),
        ...(flags.skyCover && {
          skyCoverNotice: notice(SKY_COVER_SPEC.label, 'include_sky_cover'),
        }),
        ...(flags.feelsLike && {
          feelsLikeNotice: notice(
            'Feels-like and wet-bulb globe temperatures',
            'include_feels_like',
          ),
        }),
      },
    };
  }

  const { body } = grid;
  const gusts = flags.gusts ? usableLayer(readWindGustLayer(body), WIND_GUST_SPEC) : undefined;
  const skyCover = flags.skyCover
    ? usableLayer(readSkyCoverLayer(body), SKY_COVER_SPEC)
    : undefined;
  const [apparent, wetBulbGlobe] = flags.feelsLike
    ? [APPARENT_TEMPERATURE_SPEC, WET_BULB_GLOBE_SPEC].map((spec) =>
        usableLayer(readTemperatureLayer(body, spec), spec),
      )
    : [];
  const feelsLikeNotice = [apparent, wetBulbGlobe]
    .flatMap((layer) => (layer?.ok === false ? layer.notice : []))
    .join(' ');

  return {
    fieldsFor: (period) => {
      const { startTime, endTime } = period;
      const fields: { -readonly [K in keyof PeriodLayerFields]: PeriodLayerFields[K] } = {};
      const partial: PartialCoverage[] = [];
      if (gusts?.ok) {
        const { intervals } = gusts;
        fields.windGustKmh = peakWindGustKmh(intervals, startTime, endTime);
        partial.push(...partialCoverage('windGustKmh', intervals, ({ kmh }) => kmh, period));
      }
      if (skyCover?.ok) {
        const { intervals } = skyCover;
        fields.skyCoverPct = meanSkyCoverPct(intervals, startTime, endTime);
        partial.push(...partialCoverage('skyCoverPct', intervals, ({ pct }) => pct, period));
      }
      if (apparent?.ok) {
        const { intervals } = apparent;
        const range = temperatureRangeC(intervals, startTime, endTime);
        fields.feelsLikeLowC = range.lowC;
        fields.feelsLikeHighC = range.highC;
        const names = 'feelsLikeLowC and feelsLikeHighC';
        partial.push(...partialCoverage(names, intervals, ({ celsius }) => celsius, period));
      }
      if (wetBulbGlobe?.ok) {
        const { intervals } = wetBulbGlobe;
        fields.wetBulbGlobeHighC = temperatureRangeC(intervals, startTime, endTime).highC;
        const name = 'wetBulbGlobeHighC';
        partial.push(...partialCoverage(name, intervals, ({ celsius }) => celsius, period));
      }
      if (partial.length > 0) fields.partialCoverage = partial;
      return fields;
    },
    notices: {
      ...(gusts?.ok === false && { gustsNotice: gusts.notice }),
      ...(skyCover?.ok === false && { skyCoverNotice: skyCover.notice }),
      ...(feelsLikeNotice && { feelsLikeNotice }),
    },
  };
}
