/**
 * @fileoverview The forecast grid's windGust layer: its interval grammar and unit, and
 * the peak gust over a forecast period.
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

const KMH_UNIT = 'wmoUnit:km_h-1';
const HOUR_MS = 3_600_000;

/**
 * `<start>/P[nD][T[nH]]`, the form NWS grid layers send (`2026-11-27T17:00:00+00:00/PT1H`):
 * a start with seconds and an offset, then a duration of whole days and hours. Anchored
 * and unambiguous — each `\d+` sits between two literals — so a scan stays linear in the
 * value's length.
 */
const GUST_INTERVAL_PATTERN =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}))\/P(?:(\d+)D)?(?:T(\d+)H)?$/;

const gridLayerSchema = z.object({ properties: z.object({ windGust: z.unknown() }) });
const windGustLayerSchema = z.object({
  uom: z.string().nullish(),
  values: z.array(z.object({ validTime: z.string(), value: z.number().nullable() })),
});

/** Parse one `validTime`, or undefined when it is outside the grammar or names no instant. */
function parseInterval(validTime: string): { startMs: number; endMs: number } | undefined {
  const match = GUST_INTERVAL_PATTERN.exec(validTime);
  if (!match) return;
  const [, start, days, hours] = match;
  const startMs = Date.parse(start as string);
  if ((days === undefined && hours === undefined) || Number.isNaN(startMs)) return;
  return { startMs, endMs: startMs + (Number(days ?? 0) * 24 + Number(hours ?? 0)) * HOUR_MS };
}

/**
 * Read the windGust layer of a `/gridpoints/{wfo}/{x},{y}` body. A missing layer, a unit
 * other than km/h, an unreadable layer, or any interval outside the grammar makes the whole
 * layer unusable, and the notice says which.
 */
export function readWindGustLayer(grid: unknown): WindGustLayer {
  const parsedGrid = gridLayerSchema.safeParse(grid);
  if (!parsedGrid.success || parsedGrid.data.properties.windGust === undefined) {
    return {
      ok: false,
      notice: 'Wind gusts unavailable: the NWS forecast grid has no windGust layer.',
    };
  }
  const layer = windGustLayerSchema.safeParse(parsedGrid.data.properties.windGust);
  if (!layer.success) {
    return { ok: false, notice: 'Wind gusts unavailable: the NWS windGust layer is unreadable.' };
  }
  if (layer.data.uom !== KMH_UNIT) {
    return { ok: false, notice: 'Wind gusts unavailable: the NWS windGust layer is not in km/h.' };
  }

  const intervals: WindGustInterval[] = [];
  for (const { validTime, value } of layer.data.values) {
    const interval = parseInterval(validTime);
    if (!interval) {
      return {
        ok: false,
        notice:
          'Wind gusts unavailable: the NWS windGust layer holds an interval that is not a start time with a duration in days and hours.',
      };
    }
    intervals.push({ ...interval, kmh: value });
  }
  return { ok: true, intervals };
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
  let peak: number | null = null;
  for (const interval of intervals) {
    if (interval.kmh === null || interval.startMs >= endMs || interval.endMs <= startMs) continue;
    if (peak === null || interval.kmh > peak) peak = interval.kmh;
  }
  return peak === null ? null : Math.round(peak);
}
