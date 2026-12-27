/**
 * @fileoverview What a forecast series says about a gauge's highest forecast value: whether
 * it is the series' own, and whether the river rises to it, falls from it, or is still
 * rising when the forecast ends.
 * @module services/nwps/forecast-outlook
 */

import type { ForecastSeries, RiverForecast } from './types.js';

interface TimedValue {
  readonly time: string;
  readonly timeMs: number;
  readonly value: number;
}

/** Where the highest value still ahead falls in a series. */
export interface ForecastOutlook {
  /** The highest point still ahead, the first of any that tie. */
  readonly highest: { readonly time: string; readonly unit: string | null; readonly value: number };
  /**
   * `first`: the next point, so no later one is higher. `last`: the final point, so the
   * river may still be rising. `inside`: between them. Undefined with fewer than two points
   * ahead, which say nothing about a trend.
   */
  readonly highestIs: 'first' | 'inside' | 'last' | undefined;
  /** The final point's time. */
  readonly lastTime: string;
}

/** The series' points that hold its main value. */
function mainValues({ main, points }: ForecastSeries): TimedValue[] {
  return points.flatMap((point) => {
    const value = main === null ? null : point[main];
    const time = point.validTime;
    return value === null ? [] : [{ time, timeMs: Date.parse(time), value }];
  });
}

/** The points at or after `nowMs`, and the highest of them. */
function valuesAhead(values: readonly TimedValue[], nowMs: number) {
  const ahead = values.filter(({ timeMs }) => timeMs >= nowMs);
  const [next] = ahead;
  if (!next) return;
  const highest = ahead.reduce((best, point) => (point.value > best.value ? point : best), next);
  return { ahead, highest, next };
}

/** The outlook from `nowMs` on; undefined when the series holds no value ahead of it. */
export function forecastOutlook(
  series: ForecastSeries,
  nowMs: number,
): ForecastOutlook | undefined {
  const found = valuesAhead(mainValues(series), nowMs);
  if (!found) return;
  const { ahead, highest, next } = found;
  const last = ahead.at(-1) ?? next;
  const position = highest === next ? 'first' : highest === last ? 'last' : 'inside';
  return {
    highest: {
      time: highest.time,
      value: highest.value,
      unit: series.main === 'flow' ? series.flowUnit : series.levelUnit,
    },
    highestIs: ahead.length < 2 ? undefined : position,
    lastTime: last.time,
  };
}

/**
 * Whether a gauge record's highest value is of this series. NWS updates the two apart, so a
 * new forecast can reach one before the other. The record's own point can have passed since
 * NWS picked it, so it is looked for in the whole series, not compared with what is ahead.
 */
export function isSameForecast(
  series: ForecastSeries,
  recorded: RiverForecast,
  nowMs: number,
): boolean {
  const values = mainValues(series);
  const recordedValue = series.main === null ? null : recorded[series.main];
  if (recordedValue === null || recorded.validTime === null) return false;
  const recordedMs = Date.parse(recorded.validTime);
  const highest = valuesAhead(values, nowMs)?.highest;
  return (
    values.some(({ timeMs, value }) => timeMs === recordedMs && value === recordedValue) &&
    (highest === undefined || highest.value <= recordedValue)
  );
}
