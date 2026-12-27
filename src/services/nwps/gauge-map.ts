/**
 * @fileoverview River gauges from the NWS river gauge map service: the latest observation
 * and the highest forecast value of each, joined from the two layers that hold them. It has
 * no request limit, and runs up to about an hour behind the NWPS API.
 * @module services/nwps/gauge-map
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { type MapLayerScope, queryMapLayer } from '@/services/upstream/map-service.js';
import { codeKind, presentText, presentValue, toReading, toThresholds } from './reading.js';
import type { Measurement, RiverGauge } from './types.js';

const RIVER_GAUGES = 'eventdriven/rest/services/water/riv_gauges/MapServer';
const OBSERVED_LAYER = `${RIVER_GAUGES}/0`;
/** "Full Forecast Period Stages": the highest value of each gauge's whole forecast. */
const FORECAST_LAYER = `${RIVER_GAUGES}/15`;

/** Blank and `N/A` both stand for no text. */
const text = z
  .string()
  .nullish()
  .transform((value) => {
    const present = presentText(value);
    return present === 'N/A' ? null : present;
  });

/** Every measurement is sent as text. */
const numberText = text.transform((value) => {
  const number = value === null ? Number.NaN : Number(value);
  return Number.isFinite(number) ? presentValue(number) : null;
});

/** `2026-12-27 15:45:00`, in UTC. */
const utcTime = text.transform((value) =>
  value !== null && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replaceAll(' ', 'T')}Z`
    : null,
);

/** What both layers hold of a gauge, with the values the two agree on. */
const gaugeFields = {
  gaugelid: z.string().min(1),
  waterbody: text,
  location: text,
  state: text,
  wfo: text,
  latitude: z.number(),
  longitude: z.number(),
  pedts: text,
  status: text,
  units: text,
  secvalue: numberText,
  secunit: text,
  action: numberText,
  flood: numberText,
  moderate: numberText,
  major: numberText,
  lowthresh: numberText,
  lowthreshu: text,
};

const observedFields = { ...gaugeFields, observed: numberText, obstime: utcTime };
const forecastFields = {
  ...gaugeFields,
  forecast: numberText,
  fcsttime: utcTime,
  fcstissunc: utcTime,
};
const observedSchema = z.object(observedFields);
const forecastSchema = z.object(forecastFields);

type ObservedRecord = z.infer<typeof observedSchema>;
type ForecastRecord = z.infer<typeof forecastSchema>;

/**
 * Flood stages, whose unit the service doesn't give. They are feet on every gauge observed
 * as a level: read so, they reproduce NWS's own category on all 7,153 that have one. On
 * gauges observed as a flow they are feet on most and cfs on at least one (`ALFW1`), so
 * their unit is unknown there. A gauge with no observed record goes by its forecast.
 */
function readFloodStages(record: ObservedRecord | ForecastRecord) {
  const stages = toThresholds(
    {
      action: record.action,
      minor: record.flood,
      moderate: record.moderate,
      major: record.major,
    },
    'ft',
  );
  const inFeet = codeKind(record.pedts) === 'level' || record.units === 'ft';
  return {
    floodStages: inFeet ? stages : null,
    stageUnitUnknown: stages !== null && !inFeet,
  };
}

function readLowWaterThreshold(record: ObservedRecord | ForecastRecord): Measurement | null {
  return record.lowthresh === null ? null : { value: record.lowthresh, unit: record.lowthreshu };
}

/**
 * One gauge from its record in each layer. Undefined for a record without a name: the
 * forecast layer carries about 170, with no state or office either, all placed at 1.0, 1.0.
 */
function toGauge(
  observed: ObservedRecord | undefined,
  forecast: ForecastRecord | undefined,
): RiverGauge | undefined {
  // The two agree on every shared field but the readings, `pedts`, and `status`.
  const record = observed ?? forecast;
  if (!record?.waterbody) return;
  const { latitude, longitude } = record;
  return {
    gaugeId: record.gaugelid,
    // NWS joins the two with a word this source leaves out ("near", "at", "above").
    name: [record.waterbody, record.location].filter(Boolean).join(', '),
    state: record.state,
    office: record.wfo?.toUpperCase() ?? null,
    // The service places a gauge it has no position for at 0, 0.
    position: latitude === 0 && longitude === 0 ? null : { latitude, longitude },
    observed: toReading({
      code: observed?.pedts,
      main: { value: observed?.observed ?? null, unit: observed?.units },
      second: { value: observed?.secvalue ?? null, unit: observed?.secunit },
      category: observed?.status ?? null,
      time: observed?.obstime ?? null,
    }),
    highestForecast: {
      ...toReading({
        code: forecast?.pedts,
        main: { value: forecast?.forecast ?? null, unit: forecast?.units },
        second: { value: forecast?.secvalue ?? null, unit: forecast?.secunit },
        category: forecast?.status ?? null,
        time: forecast?.fcsttime ?? null,
      }),
      issuedTime: forecast?.forecast == null ? null : forecast.fcstissunc,
    },
    ...readFloodStages(record),
    lowWaterThreshold: readLowWaterThreshold(record),
  };
}

/** Every gauge in `scope`, whichever of the two layers holds it, in no set order. */
export async function readMapGauges(scope: MapLayerScope, ctx: Context): Promise<RiverGauge[]> {
  const [observed, forecast] = await Promise.all([
    queryMapLayer(OBSERVED_LAYER, scope, Object.keys(observedFields), observedSchema, ctx),
    queryMapLayer(FORECAST_LAYER, scope, Object.keys(forecastFields), forecastSchema, ctx),
  ]);
  const observedById = new Map(observed.map((record) => [record.gaugelid, record]));
  const forecastById = new Map(forecast.map((record) => [record.gaugelid, record]));
  const ids = new Set([...observedById.keys(), ...forecastById.keys()]);
  return [...ids].flatMap((id) => toGauge(observedById.get(id), forecastById.get(id)) ?? []);
}
