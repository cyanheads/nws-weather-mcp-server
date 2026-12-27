/**
 * @fileoverview The output of nws_get_river_forecast: the schema of a river gauge and of the
 * detail one gauge adds, and the markdown each renders as.
 * @module mcp-server/tools/river-gauge-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { RiverReading } from '@/services/nwps/types.js';
import { formatDistanceKm, formatTimestamp } from './format-utils.js';

/** One side of a gauge, observed or forecast. */
const readingFields = {
  measure: z
    .string()
    .nullable()
    .describe(
      'What the gauge\'s main value is (e.g., "river stage", "pool elevation", "tide height", "river discharge", "inflow"): the level or the flow, whichever NWS measures or forecasts here. The other one, when present, is secondary. Null without a value.',
    ),
  level: z
    .number()
    .nullable()
    .describe(
      "Water level in levelUnit, from the gauge's own reference (its zero, sea level, or a tide level), so levels at two gauges can't be compared. Can be negative. Null when not reported.",
    ),
  levelUnit: z.string().nullable().describe('Unit of level, "ft"; null without one'),
  flow: z.number().nullable().describe('Flow in flowUnit; null when not reported'),
  flowUnit: z
    .string()
    .nullable()
    .describe(
      'Unit of flow, "kcfs" (thousands of cubic feet per second; flood flows and impacts use "cfs"); null without one',
    ),
  floodCategory: z
    .string()
    .nullable()
    .describe(
      'NWS category: "major", "moderate", or "minor" flooding; "action", the level where preparation starts, below flood stage; "no_flooding"; "low_threshold", at or below the low-water threshold; "not_defined", NWS defines no category here, so flooding is unknown; "obs_not_current" or "fcst_not_current", no current value, and any value shown is not current; "out_of_service". Null when NWS lists none.',
    ),
  validTime: z.string().nullable().describe('Time of the value (ISO 8601, UTC)'),
};

const thresholds = (subject: string) => ({
  action: z.number().nullable().describe(`${subject} where preparation starts, below flooding`),
  minor: z.number().nullable().describe(`${subject} where minor flooding starts (flood stage)`),
  moderate: z.number().nullable().describe(`${subject} where moderate flooding starts`),
  major: z.number().nullable().describe(`${subject} where major flooding starts`),
});

/** A gauge, the same whether it comes from a search or is asked for by ID. */
export const riverGaugeSchema = z
  .object({
    gaugeId: z
      .string()
      .describe('NWS gauge ID (e.g., "MWEC1"). Pass it as gauge_id for the full record.'),
    name: z.string().describe('River and place'),
    state: z.string().nullable().describe('State or territory code'),
    latitude: z.number().nullable().describe('Null when NWS has no position for the gauge'),
    longitude: z.number().nullable().describe('Null when NWS has no position for the gauge'),
    distanceKm: z
      .number()
      .optional()
      .describe('Distance from the searched point in kilometers, to 0.1 km. Searches only.'),
    bearing: z
      .string()
      .optional()
      .describe('Compass direction from the searched point (e.g., "NW"). Searches only.'),
    office: z
      .string()
      .nullable()
      .describe(
        'Forecast office code (e.g., "MTR"); pass it as office to nws_get_office_discussion',
      ),
    observed: z.object(readingFields).describe('Latest observation'),
    highestForecast: z
      .object({
        ...readingFields,
        issuedTime: z
          .string()
          .nullable()
          .describe('When NWS issued the forecast (ISO 8601, UTC); null when not known'),
      })
      .describe(
        'The highest value in the official forecast from now to its end, and when it first occurs. Not always a crest: on a falling river it is the next forecast point, whose time can just have passed, and when it is the last point the river may still be rising. The series returned with gauge_id shows which.',
      ),
    floodStages: z
      .object({
        ...thresholds('Level'),
        unit: z.string().nullable().describe('Unit of the four levels, "ft"'),
      })
      .nullable()
      .describe(
        'Level where each flood category starts, null for one NWS does not define. Null as a whole when NWS defines none, or on a gauge measuring flow, where a search has no unit for them and gauge_id does.',
      ),
    lowWaterThreshold: z
      .object({
        value: z.number().describe('Level or flow, by its unit'),
        unit: z.string().nullable().describe('"ft", "kcfs", or null when not given'),
      })
      .nullable()
      .describe('Value at or below which NWS calls the water low; null when it defines none'),
  })
  .describe('One river gauge with its latest observation, forecast, and flood stages');

/** What the full record of one gauge adds. */
export const riverGaugeDetailSchema = z.object({
  usgsId: z.string().nullable().describe('USGS site number'),
  county: z.string().nullable().describe('County'),
  riverForecastCenter: z
    .string()
    .nullable()
    .describe('River Forecast Center that forecasts this basin (e.g., "CNRFC")'),
  upstreamGaugeId: z.string().nullable().describe('Next gauge upstream, usable as gauge_id'),
  downstreamGaugeId: z.string().nullable().describe('Next gauge downstream, usable as gauge_id'),
  outOfServiceMessage: z
    .string()
    .nullable()
    .describe("NWS's reason when the gauge is out of service; null when it is in service"),
  floodFlows: z
    .object({
      ...thresholds('Flow'),
      unit: z.string().nullable().describe('Unit of the four flows, "cfs"'),
    })
    .nullable()
    .describe('Flow where each flood category starts; null when NWS defines none'),
  impacts: z
    .array(
      z
        .object({
          value: z
            .number()
            .nullable()
            .describe('Level or flow, by its unit, at which the statement applies'),
          unit: z
            .string()
            .nullable()
            .describe('"ft" for a level, "cfs" for a flow; null when NWS does not say which'),
          statement: z.string().describe('What floods or is affected'),
        })
        .describe('What floods or is affected once the river reaches a value'),
    )
    .describe(
      'What floods at each level, highest first. Empty when NWS lists none, which is not a statement that nothing floods.',
    ),
  recordCrest: z
    .object({
      level: z.number().nullable().describe('Highest level on record, in levelUnit'),
      levelUnit: z.string().nullable().describe('Unit of level'),
      flow: z.number().nullable().describe('Flow at that crest in flowUnit; null when unrecorded'),
      flowUnit: z.string().nullable().describe('Unit of flow, "cfs"'),
      occurredTime: z
        .string()
        .nullable()
        .describe('When it crested (ISO 8601); 00:00:00Z usually means only the date is known'),
      olderDatum: z
        .boolean()
        .describe("True when measured from an earlier gauge zero, so not comparable with today's"),
    })
    .nullable()
    .describe('The crest NWS flags as the record; null when it flags none'),
  notes: z
    .array(
      z
        .object({
          statement: z.string().describe('Note text as NWS wrote it, sometimes with HTML'),
          effective: z.string().nullable().describe('Month and day it starts applying, MMDD'),
          expiration: z.string().nullable().describe('Month and day it stops applying, MMDD'),
        })
        .describe('A note on the gauge, such as ice affecting its readings'),
    )
    .describe('Notes on reading this gauge, in and out of season'),
  forecastSeries: z
    .object({
      levelUnit: z.string().nullable().describe('Unit of each level'),
      flowUnit: z.string().nullable().describe('Unit of each flow'),
      points: z
        .array(
          z
            .object({
              validTime: z.string().describe('Time of the point (ISO 8601, UTC)'),
              level: z.number().nullable().describe('Forecast level; null when not given'),
              flow: z.number().nullable().describe('Forecast flow; null when not given'),
            })
            .describe('One forecast point'),
        )
        .describe('Every point in time order, hourly or 6-hourly; the first few can be past'),
    })
    .nullable()
    .describe(
      'The whole forecast, issued at highestForecast.issuedTime, or at the time notice gives when the two differ. Null when there is no current forecast, or when notice says it could not be read.',
    ),
});

type RiverGaugeOutput = z.infer<typeof riverGaugeSchema>;
type ReadingOutput = Omit<RiverReading, 'main'>;
type DetailOutput = z.infer<typeof riverGaugeDetailSchema>;
type ThresholdsOutput = NonNullable<RiverGaugeOutput['floodStages']>;

const CATEGORY_TEXT: ReadonlyMap<string, string> = new Map([
  ['major', 'major flooding'],
  ['moderate', 'moderate flooding'],
  ['minor', 'minor flooding'],
  ['action', 'action stage (below flood stage)'],
  ['no_flooding', 'no flooding'],
  ['low_threshold', 'at or below the low-water threshold'],
  ['not_defined', 'flooding unknown: NWS defines no flood category here'],
  ['obs_not_current', 'not current'],
  ['fcst_not_current', 'not current'],
  ['out_of_service', 'gauge out of service'],
]);

/** A category in words; one NWS adds later reads as sent. */
function categoryText(category: string | null): string {
  if (category === null) return 'flood category not given';
  return CATEGORY_TEXT.get(category) ?? escapeMarkdownInline(category);
}

/** A value with its unit, and thousands of cfs as cfs too: `3.83 kcfs (3830 cfs)`. */
function quantity(value: number, unit: string | null): string {
  if (unit === null) return `${value} (unit not given)`;
  const inCfs = unit === 'kcfs' ? ` (${Number((value * 1000).toPrecision(12))} cfs)` : '';
  return `${value} ${escapeMarkdownInline(unit)}${inCfs}`;
}

const timeText = (time: string | null, timeZone: string | null) =>
  time === null ? 'time not given' : escapeMarkdownInline(formatTimestamp(time, timeZone));

/** Level and flow, whichever are present; undefined for neither. */
function levelAndFlowText(value: {
  flow: number | null;
  flowUnit: string | null;
  level: number | null;
  levelUnit: string | null;
}): string | undefined {
  const parts = [
    value.level === null ? undefined : quantity(value.level, value.levelUnit),
    value.flow === null ? undefined : quantity(value.flow, value.flowUnit),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/** A reading on one line: value, what it measures, category, time. */
function readingText(
  reading: ReadingOutput,
  noun: 'observation' | 'forecast',
  timeZone: string | null,
): string {
  const values = levelAndFlowText(reading);
  const { floodCategory, measure } = reading;
  if (values === undefined) {
    if (floodCategory === 'out_of_service') return 'none, gauge out of service';
    const missing = `none, NWS has no current ${noun} for this gauge`;
    return floodCategory === null || floodCategory.endsWith('_not_current')
      ? missing
      : `${missing} | ${categoryText(floodCategory)}`;
  }
  return [
    values,
    measure === null ? 'measure not given' : escapeMarkdownInline(measure),
    categoryText(floodCategory),
    timeText(reading.validTime, timeZone),
  ].join(' | ');
}

function thresholdsText({ action, minor, moderate, major, unit }: ThresholdsOutput): string {
  const levels = Object.entries({ action, minor, moderate, major }).map(
    ([category, value]) => `${category} ${value === null ? 'not defined' : value}`,
  );
  return `${levels.join(', ')} (${unit === null ? 'unit not given' : escapeMarkdownInline(unit)})`;
}

/** A gauge as a heading and a short list. */
export function riverGaugeLines(gauge: RiverGaugeOutput, timeZone: string | null): string[] {
  const { distanceKm, bearing, highestForecast, latitude, longitude, lowWaterThreshold } = gauge;
  const place = [
    distanceKm === undefined
      ? undefined
      : `${formatDistanceKm(distanceKm)}${bearing === undefined ? '' : ` ${escapeMarkdownInline(bearing)}`}`,
    latitude === null || longitude === null ? 'position not known' : `${latitude}, ${longitude}`,
    gauge.office === null ? undefined : `Office: ${escapeMarkdownInline(gauge.office)}`,
  ].filter(Boolean);
  const issued =
    highestForecast.issuedTime === null
      ? ''
      : ` | issued ${timeText(highestForecast.issuedTime, timeZone)}`;
  const lines = [
    `### ${escapeMarkdownInline(gauge.gaugeId)}: ${escapeMarkdownInline(gauge.name)}${gauge.state === null ? '' : ` (${escapeMarkdownInline(gauge.state)})`}`,
    place.join(' | '),
    `- **Observed:** ${readingText(gauge.observed, 'observation', timeZone)}`,
    `- **Highest forecast:** ${readingText(highestForecast, 'forecast', timeZone)}${issued}`,
    `- **Flood stages:** ${gauge.floodStages === null ? 'none given' : thresholdsText(gauge.floodStages)}`,
  ];
  if (lowWaterThreshold !== null) {
    lines.push(
      `- **Low-water threshold:** ${quantity(lowWaterThreshold.value, lowWaterThreshold.unit)}`,
    );
  }
  return lines;
}

function seriesLines(
  series: NonNullable<DetailOutput['forecastSeries']>,
  timeZone: string | null,
): string[] {
  const heading = (name: string, unit: string | null) =>
    unit === null ? name : `${name} (${escapeMarkdownInline(unit)})`;
  return [
    `| Time | ${heading('Level', series.levelUnit)} | ${heading('Flow', series.flowUnit)} |`,
    '|:-----|------:|-----:|',
    ...series.points.map(
      ({ validTime, level, flow }) =>
        `| ${timeText(validTime, timeZone)} | ${level ?? '—'} | ${flow ?? '—'} |`,
    ),
  ];
}

/** The full record's part of a gauge, below its `riverGaugeLines`. */
export function riverGaugeDetailLines(detail: DetailOutput, timeZone: string | null): string[] {
  const { floodFlows, impacts, notes, recordCrest } = detail;
  const facts: readonly (readonly [string, string | null])[] = [
    ['USGS site', detail.usgsId],
    ['County', detail.county],
    ['River Forecast Center', detail.riverForecastCenter],
    ['Upstream gauge', detail.upstreamGaugeId],
    ['Downstream gauge', detail.downstreamGaugeId],
    ['Out of service', detail.outOfServiceMessage],
  ];
  const crest = recordCrest && [
    levelAndFlowText(recordCrest) ?? 'value not given',
    recordCrest.occurredTime === null
      ? 'time not given'
      : escapeMarkdownInline(recordCrest.occurredTime),
    `older gauge zero: ${recordCrest.olderDatum ? 'yes' : 'no'}`,
  ];
  return [
    `- **Flood flows:** ${floodFlows === null ? 'none given' : thresholdsText(floodFlows)}`,
    `- **Record crest:** ${crest ? crest.join(' | ') : 'none flagged'}`,
    ...facts.flatMap(([label, value]) =>
      value === null ? [] : [`- **${label}:** ${escapeMarkdownInline(value)}`],
    ),
    '',
    '#### What floods at each level',
    '',
    ...(impacts.length === 0
      ? ['NWS lists no flood impacts for this gauge.']
      : impacts.map(
          ({ value, unit, statement }) =>
            `- **${value === null ? 'Level not given' : quantity(value, unit)}:** ${escapeMarkdownInline(statement)}`,
        )),
    ...(notes.length === 0
      ? []
      : [
          '',
          '#### Notes',
          '',
          ...notes.map(
            ({ statement, effective, expiration }) =>
              `- ${escapeMarkdownInline(statement)} (applies ${escapeMarkdownInline(effective ?? 'from a date not given')} to ${escapeMarkdownInline(expiration ?? 'a date not given')}, MMDD)`,
          ),
        ]),
    '',
    '#### Forecast series',
    '',
    ...(detail.forecastSeries === null
      ? ['None returned.']
      : seriesLines(detail.forecastSeries, timeZone)),
  ];
}
