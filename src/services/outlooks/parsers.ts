/**
 * @fileoverview Pure parsers for all 10 NOAA outlook MapServers and their four distinct
 * timestamp/date encodings, dummy polygon filtering (`dn <= 0`), and highest-rank overlap
 * resolution.
 * @module services/outlooks/parsers
 */

import type { IdentifyHit } from '@/services/upstream/map-service.js';
import {
  EXCESSIVE_RAIN_PERIODS,
  FIRE_LAYERS,
  FIRE_PERIODS,
  type MetadataTimeFormat,
  SEVERE_LAYERS,
  SEVERE_PERIODS,
  WINTER_LAYERS,
  WINTER_PERIODS,
} from './catalog.js';
import type {
  CpcSignal,
  ExcessiveRainPeriod,
  ExtendedPeriod,
  FirePeriod,
  LayerTimeMetadata,
  MonthlyOutlook,
  SeasonalLead,
  SevereHazard,
  SevereHazardKind,
  SeverePeriod,
  WinterComponentImpact,
  WinterComponentKind,
  WinterPeriod,
} from './types.js';

const SPC_TIME_RE = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;
const WPC_SQL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
const WSSI_TIME_RE = /^(\d{2})Z (\d{4})\/(\d{2})\/(\d{2})$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DECIMAL_PROB_RE = /^0?\.\d+$/;
const CIG_LEVEL_RE = /^CIG(\d+)$/i;

const SPC_CATEGORICAL_BY_DN: ReadonlyMap<number, readonly [code: string, label: string]> = new Map([
  [2, ['TSTM', 'General Thunderstorms Risk']],
  [3, ['MRGL', 'Marginal Risk']],
  [4, ['SLGT', 'Slight Risk']],
  [5, ['ENH', 'Enhanced Risk']],
  [6, ['MDT', 'Moderate Risk']],
  [8, ['HIGH', 'High Risk']],
]);

const HAZARD_ORDER: readonly SevereHazardKind[] = ['tornado', 'hail', 'wind', 'severe'];
const HAZARD_TITLE: Record<SevereHazardKind, string> = {
  tornado: 'Tornado',
  hail: 'Hail',
  wind: 'Wind',
  severe: 'Severe',
};

const ERO_BY_DN: ReadonlyMap<number, string> = new Map([
  [1, 'Marginal (At Least 5%)'],
  [2, 'Slight (At Least 15%)'],
  [3, 'Moderate (At Least 40%)'],
  [4, 'High (At Least 70%)'],
]);

const WSSI_IMPACT_RANK: ReadonlyMap<string, number> = new Map([
  ['WINTER WEATHER AREA', 1],
  ['MINOR', 2],
  ['MODERATE', 3],
  ['MAJOR', 4],
  ['EXTREME', 5],
]);

const WINTER_COMPONENT_ORDER: readonly WinterComponentKind[] = [
  'snow_amount',
  'snow_load',
  'ice_accumulation',
  'blowing_snow',
];

/** SPC Fire Weather Days 1–2 renderer labels (layers 1, 4 omit `label`/`label2`/`issue`). */
const FIRE_WIND_RH_BY_DN: ReadonlyMap<number, string> = new Map([
  [5, 'Elevated'],
  [8, 'Critical'],
  [10, 'Extreme'],
]);

/** SPC Fire Weather Days 1–2 Dry Thunderstorm renderer labels (layers 2, 5). */
const FIRE_DRYT_BY_DN: ReadonlyMap<number, string> = new Map([
  [5, 'Iso DryT'],
  [8, 'Scattered DryT'],
]);

function readNonBlank(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatValidatedUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): string | null {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return null;
  }
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${p2(month)}-${p2(day)}T${p2(hour)}:${p2(minute)}:${p2(second)}Z`;
}

/** Parse SPC compact UTC timestamp `YYYYMMDDHHMM` to ISO 8601 UTC, or null. */
export function parseSpcTimestamp(value: unknown): string | null {
  const text = readNonBlank(value);
  if (!text) return null;
  const match = SPC_TIME_RE.exec(text);
  if (!match) return null;
  return formatValidatedUtc(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    0,
  );
}

/** Parse WPC ERO UTC timestamp `YYYY-MM-DD HH:MM:SS` to ISO 8601 UTC, or null. */
export function parseWpcSqlTimestamp(value: unknown): string | null {
  const text = readNonBlank(value);
  if (!text) return null;
  const match = WPC_SQL_TIME_RE.exec(text);
  if (!match) return null;
  return formatValidatedUtc(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  );
}

/** Parse WPC WSSI UTC timestamp `HHZ YYYY/MM/DD` to ISO 8601 UTC, or null. */
export function parseWssiTimestamp(value: unknown): string | null {
  const text = readNonBlank(value);
  if (!text) return null;
  const match = WSSI_TIME_RE.exec(text);
  if (!match) return null;
  return formatValidatedUtc(
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[1]),
    0,
    0,
  );
}

/**
 * Format a CPC UTC-midnight epoch millisecond value as an unshifted `YYYY-MM-DD` calendar date.
 * Never shifts into local time zones.
 */
export function parseCpcDate(value: unknown): string | null {
  const ms = readFiniteNumber(value);
  if (ms !== null) {
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().slice(0, 10);
  }
  const text = readNonBlank(value);
  if (!text) return null;
  const match = ISO_DATE_RE.exec(text);
  if (!match) return null;
  return (
    formatValidatedUtc(Number(match[1]), Number(match[2]), Number(match[3]), 0, 0, 0)?.slice(
      0,
      10,
    ) ?? null
  );
}

/** Dispatch timestamp parsing for a single CONUS layer metadata record. */
export function parseMetadataTimestamp(value: unknown, format: MetadataTimeFormat): string | null {
  switch (format) {
    case 'spc':
      return parseSpcTimestamp(value);
    case 'wpc_sql':
      return parseWpcSqlTimestamp(value);
    case 'wssi':
      return parseWssiTimestamp(value);
  }
}

/** Extract `validStart`/`validEnd`/`issuedAt` from a metadata feature attribute map. */
export function parseLayerTimeMetadata(
  attrs: Record<string, unknown>,
  startField: string,
  endField: string,
  issueField: string | undefined,
  format: MetadataTimeFormat,
): LayerTimeMetadata {
  return {
    validStart: parseMetadataTimestamp(attrs[startField], format),
    validEnd: parseMetadataTimestamp(attrs[endField], format),
    issuedAt: issueField ? parseMetadataTimestamp(attrs[issueField], format) : null,
  };
}

function spcTimes(attrs: Record<string, unknown>): LayerTimeMetadata {
  return {
    validStart: parseSpcTimestamp(attrs.valid),
    validEnd: parseSpcTimestamp(attrs.expire),
    issuedAt: parseSpcTimestamp(attrs.issue),
  };
}

function hasAnyTime(times: LayerTimeMetadata): boolean {
  return times.validStart !== null || times.validEnd !== null || times.issuedAt !== null;
}

function ciRank(label: string | null, dn: number): number {
  if (label) {
    const match = CIG_LEVEL_RE.exec(label);
    if (match) return Number(match[1]);
  }
  return dn;
}

const EMPTY_TIME_METADATA: LayerTimeMetadata = {
  validStart: null,
  validEnd: null,
  issuedAt: null,
};

function defaultCiCode(dn: number): string {
  const rounded = Math.round(dn);
  return rounded === 10 ? 'SIGN' : `CIG${rounded}`;
}

export interface ParsedConusPeriods<P> {
  readonly hasRealHits: boolean;
  readonly periods: readonly P[];
}

/** Parse `SPC_wx_outlks` identify hits across Days 1–8 (cat + prob + CIG1–CIG3; ignores `dn <= 0`). */
export function parseSevereHits(hits: readonly IdentifyHit[]): ParsedConusPeriods<SeverePeriod> {
  interface DayAccumulator {
    cat?: { category: string; categoryLabel: string; dn: number; times: LayerTimeMetadata };
    ci: Map<
      SevereHazardKind,
      { code: string; label: string; rank: number; times: LayerTimeMetadata }
    >;
    prob: Map<SevereHazardKind, { dn: number; label: string; times: LayerTimeMetadata }>;
  }

  const days: DayAccumulator[] = SEVERE_PERIODS.map(() => ({
    ci: new Map(),
    prob: new Map(),
  }));

  let hasRealHits = false;
  for (const hit of hits) {
    const role = SEVERE_LAYERS.get(hit.layerId);
    if (!role) continue;
    const dn = readFiniteNumber(hit.attributes.dn);
    // SPC places `dn: 0` dummy polygons (e.g., Atlantic triangle on Days 4–8).
    if (dn === null || dn <= 0) continue;

    hasRealHits = true;
    const bucket = days[role.dayIndex];
    if (!bucket) continue;
    const times = spcTimes(hit.attributes);

    if (role.kind === 'categorical') {
      if (!bucket.cat || dn > bucket.cat.dn) {
        const fallback = SPC_CATEGORICAL_BY_DN.get(Math.round(dn));
        const category = readNonBlank(hit.attributes.label) ?? fallback?.[0] ?? `CAT_${dn}`;
        const categoryLabel = readNonBlank(hit.attributes.label2) ?? fallback?.[1] ?? category;
        bucket.cat = { dn, category, categoryLabel, times };
      }
    } else if (role.kind === 'probabilistic') {
      const prev = bucket.prob.get(role.hazard);
      if (!prev || dn > prev.dn) {
        const pct = Math.round(dn);
        const label =
          readNonBlank(hit.attributes.label2) ?? `${pct}% ${HAZARD_TITLE[role.hazard]} Risk`;
        bucket.prob.set(role.hazard, { dn: pct, label, times });
      }
    } else {
      const code = readNonBlank(hit.attributes.label) ?? defaultCiCode(dn);
      const rank = ciRank(code, dn);
      const prev = bucket.ci.get(role.hazard);
      if (!prev || rank > prev.rank) {
        const label = readNonBlank(hit.attributes.label2) ?? code;
        bucket.ci.set(role.hazard, { code, label, rank, times });
      }
    }
  }

  const periods: SeverePeriod[] = SEVERE_PERIODS.map(({ period }, dayIndex) => {
    const bucket = days[dayIndex];
    if (!bucket) {
      return {
        period,
        category: null,
        categoryLabel: null,
        hazards: [],
        ...EMPTY_TIME_METADATA,
      };
    }

    const hazards: SevereHazard[] = [];
    let fallbackTimes: LayerTimeMetadata | undefined;
    for (const hazard of HAZARD_ORDER) {
      const prob = bucket.prob.get(hazard);
      const ci = bucket.ci.get(hazard);
      if (!prob && !ci) continue;
      if (!fallbackTimes) {
        if (prob && hasAnyTime(prob.times)) fallbackTimes = prob.times;
        else if (ci && hasAnyTime(ci.times)) fallbackTimes = ci.times;
      }
      hazards.push({
        hazard,
        probabilityPercent: prob ? prob.dn : null,
        conditionalIntensity: ci ? ci.code : null,
        label: prob ? prob.label : (ci?.label ?? null),
      });
    }

    const times =
      (bucket.cat && hasAnyTime(bucket.cat.times) ? bucket.cat.times : undefined) ??
      fallbackTimes ??
      EMPTY_TIME_METADATA;

    return {
      period,
      category: bucket.cat?.category ?? null,
      categoryLabel: bucket.cat?.categoryLabel ?? null,
      hazards,
      ...times,
    };
  });

  return { hasRealHits, periods };
}

function eroRank(dn: number | null, outlook: string | null): number {
  if (dn !== null && dn > 0) return dn;
  const upper = outlook?.toUpperCase() ?? '';
  if (upper.includes('HIGH')) return 4;
  if (upper.includes('MODERATE')) return 3;
  if (upper.includes('SLIGHT')) return 2;
  if (upper.includes('MARGINAL')) return 1;
  return 0;
}

/** Parse `wpc_precip_hazards` identify hits across Days 1–5. */
export function parseExcessiveRainHits(
  hits: readonly IdentifyHit[],
): ParsedConusPeriods<ExcessiveRainPeriod> {
  const best = new Map<number, { rank: number; risk: string; times: LayerTimeMetadata }>();
  let hasRealHits = false;

  for (const hit of hits) {
    if (hit.layerId < 0 || hit.layerId >= EXCESSIVE_RAIN_PERIODS.length) continue;
    const dn = readFiniteNumber(hit.attributes.dn);
    const outlook = readNonBlank(hit.attributes.outlook);
    const risk = outlook ?? (dn !== null ? (ERO_BY_DN.get(Math.round(dn)) ?? null) : null);
    if (!risk) continue;

    hasRealHits = true;
    const rank = eroRank(dn, risk);
    const prev = best.get(hit.layerId);
    if (!prev || rank > prev.rank) {
      best.set(hit.layerId, {
        rank,
        risk,
        times: {
          validStart: parseWpcSqlTimestamp(hit.attributes.start_time),
          validEnd: parseWpcSqlTimestamp(hit.attributes.end_time),
          issuedAt: parseWpcSqlTimestamp(hit.attributes.issue_time),
        },
      });
    }
  }

  const periods: ExcessiveRainPeriod[] = EXCESSIVE_RAIN_PERIODS.map(({ layerId, period }) => {
    const entry = best.get(layerId);
    return {
      period,
      risk: entry?.risk ?? null,
      validStart: entry?.times.validStart ?? null,
      validEnd: entry?.times.validEnd ?? null,
      issuedAt: entry?.times.issuedAt ?? null,
    };
  });

  return { hasRealHits, periods };
}

/** Parse `wpc_wssi` identify hits across Overall Days 1–3, Days 1–3 combined, and 4 sub-hazards. */
export function parseWinterHits(hits: readonly IdentifyHit[]): ParsedConusPeriods<WinterPeriod> {
  interface PeriodBucket {
    components: Map<
      WinterComponentKind,
      { impact: string; rank: number; times: LayerTimeMetadata }
    >;
    overall?: { impact: string; rank: number; times: LayerTimeMetadata };
  }

  const buckets: PeriodBucket[] = WINTER_PERIODS.map(() => ({ components: new Map() }));
  let hasRealHits = false;

  for (const hit of hits) {
    const role = WINTER_LAYERS.get(hit.layerId);
    if (!role) continue;
    const impact = readNonBlank(hit.attributes.impact);
    if (!impact) continue;

    hasRealHits = true;
    const bucket = buckets[role.periodIndex];
    if (!bucket) continue;
    const rank = WSSI_IMPACT_RANK.get(impact.toUpperCase()) ?? 0;
    const times: LayerTimeMetadata = {
      validStart: parseWssiTimestamp(hit.attributes.start_time),
      validEnd: parseWssiTimestamp(hit.attributes.end_time),
      issuedAt: parseWssiTimestamp(hit.attributes.issue_time),
    };

    if (role.kind === 'overall') {
      if (!bucket.overall || rank > bucket.overall.rank) {
        bucket.overall = { impact, rank, times };
      }
    } else {
      const prev = bucket.components.get(role.component);
      if (!prev || rank > prev.rank) {
        bucket.components.set(role.component, { impact, rank, times });
      }
    }
  }

  const periods: WinterPeriod[] = WINTER_PERIODS.map(({ period }, index) => {
    const bucket = buckets[index];
    if (!bucket) {
      return {
        period,
        overallImpact: null,
        components: [],
        ...EMPTY_TIME_METADATA,
      };
    }

    const components: WinterComponentImpact[] = [];
    let componentTimes: LayerTimeMetadata | undefined;
    for (const kind of WINTER_COMPONENT_ORDER) {
      const entry = bucket.components.get(kind);
      if (!entry) continue;
      if (!componentTimes && hasAnyTime(entry.times)) componentTimes = entry.times;
      components.push({
        component: kind,
        impact: entry.impact,
        issuedAt: entry.times.issuedAt,
      });
    }

    const times =
      (bucket.overall && hasAnyTime(bucket.overall.times) ? bucket.overall.times : undefined) ??
      componentTimes ??
      EMPTY_TIME_METADATA;

    return {
      period,
      overallImpact: bucket.overall?.impact ?? null,
      components,
      ...times,
    };
  });

  return { hasRealHits, periods };
}

function fireRiskLabel(
  kind: 'wind_rh' | 'dry_thunderstorm',
  isExtended: boolean,
  dn: number,
  attrs: Record<string, unknown>,
): string {
  if (!isExtended) {
    const mapped =
      kind === 'wind_rh'
        ? FIRE_WIND_RH_BY_DN.get(Math.round(dn))
        : FIRE_DRYT_BY_DN.get(Math.round(dn));
    if (mapped) return mapped;
    return readNonBlank(attrs.label2) ?? readNonBlank(attrs.label) ?? `Level ${dn}`;
  }
  const label2 = readNonBlank(attrs.label2);
  if (label2) return label2;
  const label = readNonBlank(attrs.label);
  if (label) {
    if (DECIMAL_PROB_RE.test(label)) {
      return `${Math.round(Number(label) * 100)}%`;
    }
    return label;
  }
  return `${Math.round(dn)}%`;
}

/**
 * Parse `SPC_firewx` identify hits across Days 1–8. Ignores `dn <= 0` dummy polygons
 * (including the Kansas dummy at 39.295, -98.047), maps Days 1–2 from `dn` with `issuedAt: null`,
 * and accounts for the Day 1–2 vs Day 3–8 layer-order flip.
 */
export function parseFireHits(hits: readonly IdentifyHit[]): ParsedConusPeriods<FirePeriod> {
  interface DayBucket {
    dryT?: { dn: number; risk: string; times: LayerTimeMetadata };
    windRh?: { dn: number; risk: string; times: LayerTimeMetadata };
  }

  const buckets: DayBucket[] = FIRE_PERIODS.map(() => ({}));
  let hasRealHits = false;

  for (const hit of hits) {
    const role = FIRE_LAYERS.get(hit.layerId);
    if (!role) continue;
    const dn = readFiniteNumber(hit.attributes.dn);
    if (dn === null || dn <= 0) continue;

    hasRealHits = true;
    const bucket = buckets[role.dayIndex];
    if (!bucket) continue;
    const times: LayerTimeMetadata = {
      validStart: parseSpcTimestamp(hit.attributes.valid),
      validEnd: parseSpcTimestamp(hit.attributes.expire),
      // Days 1–2 layers carry no `issue` column at all.
      issuedAt: role.isExtended ? parseSpcTimestamp(hit.attributes.issue) : null,
    };
    const risk = fireRiskLabel(role.kind, role.isExtended, dn, hit.attributes);

    if (role.kind === 'wind_rh') {
      if (!bucket.windRh || dn > bucket.windRh.dn) {
        bucket.windRh = { dn, risk, times };
      }
    } else if (!bucket.dryT || dn > bucket.dryT.dn) {
      bucket.dryT = { dn, risk, times };
    }
  }

  const periods: FirePeriod[] = FIRE_PERIODS.map(({ period }, index) => {
    const bucket = buckets[index];
    const times =
      (bucket?.windRh && hasAnyTime(bucket.windRh.times) ? bucket.windRh.times : undefined) ??
      (bucket?.dryT && hasAnyTime(bucket.dryT.times) ? bucket.dryT.times : undefined) ??
      EMPTY_TIME_METADATA;
    return {
      period,
      windRhRisk: bucket?.windRh?.risk ?? null,
      dryThunderstormRisk: bucket?.dryT?.risk ?? null,
      ...times,
    };
  });

  return { hasRealHits, periods };
}

interface ParsedCpcHit {
  readonly attrs: Record<string, unknown>;
  readonly rank: number;
  readonly signal: CpcSignal;
}

function parseBestCpcHitForLayer(
  hits: readonly IdentifyHit[],
  targetLayerId: number,
): ParsedCpcHit | undefined {
  let best: ParsedCpcHit | undefined;
  for (const hit of hits) {
    if (hit.layerId !== targetLayerId) continue;
    const category = readNonBlank(hit.attributes.cat);
    if (!category) continue;
    const prob = readFiniteNumber(hit.attributes.prob);
    const probabilityPercent = prob !== null ? Math.round(prob) : null;
    // Rank higher probability first; break ties in favor of non-EC categories.
    const rank = (probabilityPercent ?? 0) * 2 + (category.toUpperCase() === 'EC' ? 0 : 1);
    if (!best || rank > best.rank) {
      best = { attrs: hit.attributes, rank, signal: { category, probabilityPercent } };
    }
  }
  return best;
}

/** Parse one CPC extended MapServer (`cpc_6_10_day_outlk` or `cpc_8_14_day_outlk`). */
export function parseCpcExtendedHits(
  period: '6-10 Day' | '8-14 Day',
  hits: readonly IdentifyHit[],
): ExtendedPeriod | null {
  const temp = parseBestCpcHitForLayer(hits, 0);
  const precip = parseBestCpcHitForLayer(hits, 1);
  if (!temp && !precip) return null;

  return {
    period,
    startDate: parseCpcDate(temp?.attrs.start_date) ?? parseCpcDate(precip?.attrs.start_date),
    endDate: parseCpcDate(temp?.attrs.end_date) ?? parseCpcDate(precip?.attrs.end_date),
    issuedDate: parseCpcDate(temp?.attrs.fcst_date) ?? parseCpcDate(precip?.attrs.fcst_date),
    temperature: temp?.signal ?? null,
    precipitation: precip?.signal ?? null,
  };
}

/** Parse CPC monthly temperature and precipitation MapServer hits (layer 0 each). */
export function parseCpcMonthlyHits(
  tempHits: readonly IdentifyHit[],
  precipHits: readonly IdentifyHit[],
): Omit<MonthlyOutlook, 'status'> | null {
  const temp = parseBestCpcHitForLayer(tempHits, 0);
  const precip = parseBestCpcHitForLayer(precipHits, 0);
  if (!temp && !precip) return null;

  return {
    validSeason: readNonBlank(temp?.attrs.valid_seas) ?? readNonBlank(precip?.attrs.valid_seas),
    issuedDate: parseCpcDate(temp?.attrs.fcst_date) ?? parseCpcDate(precip?.attrs.fcst_date),
    temperature: temp?.signal ?? null,
    precipitation: precip?.signal ?? null,
  };
}

/** Parse CPC seasonal temperature and precipitation MapServer hits (layers 0–12 = Leads 1–13). */
export function parseCpcSeasonalHits(
  tempHits: readonly IdentifyHit[],
  precipHits: readonly IdentifyHit[],
): SeasonalLead[] {
  const layerIds = new Set<number>();
  for (const hit of tempHits) {
    if (hit.layerId >= 0 && hit.layerId <= 12) layerIds.add(hit.layerId);
  }
  for (const hit of precipHits) {
    if (hit.layerId >= 0 && hit.layerId <= 12) layerIds.add(hit.layerId);
  }

  const leads: SeasonalLead[] = [];
  for (const layerId of [...layerIds].sort((a, b) => a - b)) {
    const temp = parseBestCpcHitForLayer(tempHits, layerId);
    const precip = parseBestCpcHitForLayer(precipHits, layerId);
    if (!temp && !precip) continue;
    leads.push({
      lead: layerId + 1,
      validSeason: readNonBlank(temp?.attrs.valid_seas) ?? readNonBlank(precip?.attrs.valid_seas),
      issuedDate: parseCpcDate(temp?.attrs.fcst_date) ?? parseCpcDate(precip?.attrs.fcst_date),
      temperature: temp?.signal ?? null,
      precipitation: precip?.signal ?? null,
    });
  }
  return leads;
}
