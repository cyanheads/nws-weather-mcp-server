/**
 * @fileoverview Forecast grid interval layers (`windGust` and `skyCover`): shared interval
 * grammar and unit checks, per-period peak wind gust, and duration-weighted mean sky cover.
 * @module services/nws/wind-gust
 */

import { z } from '@cyanheads/mcp-ts-core';

/** One windGust grid interval, `[startMs, endMs)`, and its gust in km/h (null when NWS has none). */
export interface WindGustInterval {
  readonly endMs: number;
  readonly kmh: number | null;
  readonly startMs: number;
}

/** The windGust layer of a grid body: its intervals, or the notice naming why there are none. */
export type WindGustLayer =
  | { readonly ok: true; readonly intervals: readonly WindGustInterval[] }
  | { readonly ok: false; readonly notice: string };

/** One skyCover grid interval, `[startMs, endMs)`, and its sky cover in percent (null when NWS has none). */
export interface SkyCoverInterval {
  readonly endMs: number;
  readonly pct: number | null;
  readonly startMs: number;
}

/** The skyCover layer of a grid body: its intervals, or the notice naming why there are none. */
export type SkyCoverLayer =
  | { readonly ok: true; readonly intervals: readonly SkyCoverInterval[] }
  | { readonly ok: false; readonly notice: string };

interface GridLayerSpec {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  readonly unitLabel: string;
}

interface RawGridInterval {
  readonly endMs: number;
  readonly startMs: number;
  readonly value: number | null;
}

type GridLayerResult =
  | { readonly ok: true; readonly intervals: readonly RawGridInterval[] }
  | { readonly ok: false; readonly notice: string };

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
const gridLayerSchema = z.object({
  uom: z.string().nullish(),
  values: z.array(z.object({ validTime: z.string(), value: z.number().nullable() })),
});

/** Parse one `validTime`, or undefined when it is outside the grammar or names no instant. */
function parseInterval(validTime: string): { startMs: number; endMs: number } | undefined {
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
function readGridLayer(grid: unknown, spec: GridLayerSpec): GridLayerResult {
  const parsedGrid = gridPropertiesSchema.safeParse(grid);
  const rawLayer =
    parsedGrid.success && Object.hasOwn(parsedGrid.data.properties, spec.key)
      ? parsedGrid.data.properties[spec.key]
      : undefined;
  if (rawLayer === undefined) {
    return {
      ok: false,
      notice: `${spec.label} unavailable: the NWS forecast grid has no ${spec.key} layer.`,
    };
  }
  const layer = gridLayerSchema.safeParse(rawLayer);
  if (!layer.success) {
    return {
      ok: false,
      notice: `${spec.label} unavailable: the NWS ${spec.key} layer is unreadable.`,
    };
  }
  if (layer.data.uom !== spec.unit) {
    return {
      ok: false,
      notice: `${spec.label} unavailable: the NWS ${spec.key} layer is not in ${spec.unitLabel}.`,
    };
  }

  const intervals: RawGridInterval[] = [];
  for (const { validTime, value } of layer.data.values) {
    const interval = parseInterval(validTime);
    if (!interval) {
      return {
        ok: false,
        notice: `${spec.label} unavailable: the NWS ${spec.key} layer holds an interval that is not a start time with a duration in days and hours.`,
      };
    }
    intervals.push({ ...interval, value });
  }
  return { ok: true, intervals };
}

/**
 * Read the windGust layer of a `/gridpoints/{wfo}/{x},{y}` body. A missing layer, a unit
 * other than km/h, an unreadable layer, or any interval outside the grammar makes the whole
 * layer unusable, and the notice says which.
 */
export function readWindGustLayer(grid: unknown): WindGustLayer {
  const read = readGridLayer(grid, WIND_GUST_SPEC);
  if (!read.ok) return read;
  return {
    ok: true,
    intervals: read.intervals.map(({ startMs, endMs, value }) => ({ startMs, endMs, kmh: value })),
  };
}

/**
 * The highest gust among the intervals overlapping `[startTime, endTime)`, in whole km/h,
 * or null when no overlapping interval has a value. An interval that only touches the
 * period's edge is outside it.
 */
export function peakWindGustKmh(
  intervals: readonly WindGustInterval[],
  startTime: string,
  endTime: string,
): number | null {
  const startMs = Date.parse(startTime);
  const endMs = Date.parse(endTime);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return null;
  }
  let peak: number | null = null;
  for (const interval of intervals) {
    if (interval.kmh === null || interval.startMs >= endMs || interval.endMs <= startMs) continue;
    if (peak === null || interval.kmh > peak) peak = interval.kmh;
  }
  return peak === null ? null : Math.round(peak);
}

/**
 * Read the skyCover layer of a `/gridpoints/{wfo}/{x},{y}` body. A missing layer, a unit
 * other than percent, an unreadable layer, or any interval outside the grammar makes the
 * whole layer unusable, and the notice says which.
 */
export function readSkyCoverLayer(grid: unknown): SkyCoverLayer {
  const read = readGridLayer(grid, SKY_COVER_SPEC);
  if (!read.ok) return read;
  return {
    ok: true,
    intervals: read.intervals.map(({ startMs, endMs, value }) => ({ startMs, endMs, pct: value })),
  };
}

/**
 * Duration-weighted mean sky cover across non-null intervals overlapping `[startTime, endTime)`,
 * rounded to whole percent without clamping. Weights only by covered non-null overlap duration
 * so uncovered or null hours never pull the mean toward 0%. Returns null when no non-null
 * interval overlaps or the period bounds are invalid; preserves 0 as 0.
 */
export function meanSkyCoverPct(
  intervals: readonly SkyCoverInterval[],
  startTime: string,
  endTime: string,
): number | null {
  const periodStartMs = Date.parse(startTime);
  const periodEndMs = Date.parse(endTime);
  if (Number.isNaN(periodStartMs) || Number.isNaN(periodEndMs) || periodEndMs <= periodStartMs) {
    return null;
  }

  let weightedSum = 0;
  let coveredMs = 0;
  for (const interval of intervals) {
    if (interval.pct === null) continue;
    const overlapMs =
      Math.min(interval.endMs, periodEndMs) - Math.max(interval.startMs, periodStartMs);
    if (overlapMs <= 0) continue;
    weightedSum += interval.pct * overlapMs;
    coveredMs += overlapMs;
  }
  if (coveredMs === 0) return null;
  const rounded = Math.round(weightedSum / coveredMs);
  return rounded === 0 ? 0 : rounded;
}
