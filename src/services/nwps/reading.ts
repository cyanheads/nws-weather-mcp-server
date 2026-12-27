/**
 * @fileoverview What the two river gauge sources have in common: how a missing value is
 * written, which value is a level and which a flow, and what a gauge's SHEF code measures.
 * @module services/nwps/reading
 */

import type { FloodThresholds, MainValue, RiverReading } from './types.js';

/**
 * Written for "no value": -999 in readings and series, -9999 in flood thresholds. Only the
 * exact numbers, since real values reach far below zero (-265 ft in a deep tunnel, -956 kcfs
 * in a tidal channel) and zero is a real reading.
 */
const MISSING_VALUES = [-999, -9999];

/** A number, or null for a missing one. */
export function presentValue(value: number | null | undefined): number | null {
  return value == null || MISSING_VALUES.includes(value) ? null : value;
}

/** Trimmed text, or null when blank. */
export function presentText(text: string | null | undefined): string | null {
  return text?.trim() || null;
}

/** An ISO 8601 time, or null for the year 0001 NWPS writes when there is none. */
export function presentTime(time: string | null | undefined): string | null {
  const text = presentText(time);
  return text === null || text.startsWith('0001-') || Number.isNaN(Date.parse(text)) ? null : text;
}

/**
 * What the first two letters of a SHEF code measure (NWS SHEF code manual, table 1). None
 * names a datum: the manual gives `HM` one, and 20 of the gauges that use it name another.
 */
const MEASURES: ReadonlyMap<string, string> = new Map([
  ['HF', 'forebay elevation'],
  ['HG', 'river stage'],
  ['HH', 'water elevation'],
  ['HK', 'lake height'],
  ['HL', 'lake elevation'],
  ['HM', 'tide height'],
  ['HP', 'pool elevation'],
  ['HT', 'tailwater elevation'],
  ['QA', 'discharge adjusted for storage'],
  ['QI', 'inflow'],
  ['QR', 'river discharge'],
  ['QT', 'total project outflow'],
]);

/**
 * What a code outside `MEASURES` measures. The manual's meaning is wrong for the commonest
 * one: `HC` is ceiling height there, and the water level at 291 coastal gauges here.
 */
const GENERIC_MEASURES: Readonly<Record<MainValue, string>> = {
  level: 'water level',
  flow: 'flow',
};

/** Whether a unit is one of water level or of flow; undefined for a blank or unknown one. */
function valueKind(unit: string | null | undefined): MainValue | undefined {
  switch (unit?.trim().toLowerCase()) {
    case 'ft':
      return 'level';
    case 'kcfs':
    case 'cfs':
      return 'flow';
    default:
      return;
  }
}

/** A value and its unit, as both sources pair them. */
export interface SourceValue {
  readonly unit: string | null | undefined;
  readonly value: number | null;
}

/**
 * The level and the flow in a source's main and second values. The unit decides which is
 * which: the main value is a flow on some gauges, and a gauge can be observed as a level and
 * forecast as a flow. A value in neither kind of unit is left out.
 */
export function levelAndFlow(main: SourceValue, second: SourceValue) {
  const mainKind = valueKind(main.unit);
  const sides: Record<MainValue, SourceValue | undefined> = { level: undefined, flow: undefined };
  // The main value is written last, so it wins if both ever carry one kind of unit.
  for (const side of [second, main]) {
    const kind = valueKind(side.unit);
    if (kind && side.value !== null) sides[kind] = side;
  }
  return {
    level: sides.level?.value ?? null,
    levelUnit: sides.level?.unit?.trim() ?? null,
    flow: sides.flow?.value ?? null,
    flowUnit: sides.flow?.unit?.trim() ?? null,
    main: main.value === null ? null : (mainKind ?? null),
  };
}

/** One side of a gauge, observed or forecast, from its source's fields. */
export function toReading(side: {
  readonly category: string | null;
  /** The side's SHEF code, e.g. `HGIRG`. */
  readonly code: string | null | undefined;
  readonly main: SourceValue;
  readonly second: SourceValue;
  readonly time: string | null;
}): RiverReading {
  const values = levelAndFlow(side.main, side.second);
  return {
    ...values,
    measure:
      values.main &&
      (MEASURES.get(side.code?.trim().slice(0, 2).toUpperCase() ?? '') ??
        GENERIC_MEASURES[values.main]),
    floodCategory: side.category,
    // A time says nothing without the value it is of.
    validTime: values.level === null && values.flow === null ? null : side.time,
  };
}

/** Flood thresholds, or null when NWS defines none of the four. */
export function toThresholds(
  levels: Readonly<Record<'action' | 'minor' | 'moderate' | 'major', number | null>>,
  unit: string | null,
): FloodThresholds | null {
  const { action, minor, moderate, major } = levels;
  if ([action, minor, moderate, major].every((level) => level === null)) return null;
  return { action, minor, moderate, major, unit };
}

/** Whether a gauge's code says it measures a level (`H`) or a flow (`Q`); undefined when blank. */
export function codeKind(code: string | null | undefined): MainValue | undefined {
  switch (code?.trim().charAt(0).toUpperCase()) {
    case 'H':
      return 'level';
    case 'Q':
      return 'flow';
    default:
      return;
  }
}

/** Categories that say the value beside them is not one to go by. */
const NOT_CURRENT = new Set(['obs_not_current', 'fcst_not_current', 'out_of_service']);

/** Whether a side holds a value NWS counts as current. */
export function isCurrent(reading: RiverReading): boolean {
  return reading.main !== null && !NOT_CURRENT.has(reading.floodCategory ?? '');
}
