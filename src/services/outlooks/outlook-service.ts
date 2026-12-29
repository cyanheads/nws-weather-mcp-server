/**
 * @fileoverview National point outlooks orchestration across all 10 NOAA MapServices:
 * parallel `identify` calls under the shared 55s call deadline, best-effort `readTimeZone`,
 * conditional `nws_reference_map` layer 3 CONUS state check, cached best-effort single-record
 * metadata lookups for quiet CONUS periods, and partial vs total failure semantics.
 * @module services/outlooks/outlook-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { McpError, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { BoundedCache } from '@cyanheads/mcp-ts-core/utils';
import type { Coordinates } from '@/services/geo.js';
import { getNwsService } from '@/services/nws/nws-service.js';
import { withCallDeadline } from '@/services/upstream/call-deadline.js';
import { readBestEffort } from '@/services/upstream/json-request.js';
import {
  type IdentifyHit,
  identifyMapService,
  queryMapLayer,
} from '@/services/upstream/map-service.js';
import {
  CONUS_STATES,
  CPC_6_10_SERVICE,
  CPC_8_14_SERVICE,
  CPC_MONTHLY_PRECIP_SERVICE,
  CPC_MONTHLY_TEMP_SERVICE,
  CPC_SEASONAL_PRECIP_SERVICE,
  CPC_SEASONAL_TEMP_SERVICE,
  EXCESSIVE_RAIN_PERIODS,
  EXCESSIVE_RAIN_SERVICE,
  FIRE_PERIODS,
  FIRE_SERVICE,
  type MetadataLayerSpec,
  normalizeRequestedOutlooks,
  SEVERE_PERIODS,
  SEVERE_SERVICE,
  STATES_BORDERS_LAYER,
  WINTER_PERIODS,
  WINTER_SERVICE,
} from './catalog.js';
import {
  type ParsedConusPeriods,
  parseCpcExtendedHits,
  parseCpcMonthlyHits,
  parseCpcSeasonalHits,
  parseExcessiveRainHits,
  parseFireHits,
  parseLayerTimeMetadata,
  parseSevereHits,
  parseWinterHits,
} from './parsers.js';
import type {
  ExcessiveRainOutlook,
  ExtendedOutlook,
  ExtendedPeriod,
  FireOutlook,
  LayerTimeMetadata,
  MonthlyOutlook,
  OutlookCategory,
  PointOutlooksResult,
  SeasonalOutlook,
  SevereOutlook,
  WinterOutlook,
} from './types.js';

/** Layer valid/issue timestamps stay current across the 15-minute cache window. */
const METADATA_CACHE_TTL_MS = 15 * 60_000;
const METADATA_CACHE_MAX_ENTRIES = 64;
const METADATA_CACHE_MAX_BYTES = 256 * 1024;

const EMPTY_META: LayerTimeMetadata = { validStart: null, validEnd: null, issuedAt: null };
const stateBorderRecordSchema = z.object({ state: z.string().nullish() });
const rawAttributesSchema = z.record(z.string(), z.unknown());

type ServiceOutcome =
  | { readonly hits: IdentifyHit[]; readonly ok: true }
  | { readonly error: McpError; readonly ok: false };

type ConusCheckOutcome =
  | { readonly inConus: boolean; readonly ok: true }
  | { readonly error: McpError; readonly ok: false };

type ServiceKey =
  | 'severe'
  | 'excessive_rain'
  | 'winter'
  | 'fire'
  | 'cpc_6_10'
  | 'cpc_8_14'
  | 'cpc_monthly_temp'
  | 'cpc_monthly_precip'
  | 'cpc_seasonal_temp'
  | 'cpc_seasonal_precip';

const SERVICE_PATHS: Record<ServiceKey, string> = {
  severe: SEVERE_SERVICE,
  excessive_rain: EXCESSIVE_RAIN_SERVICE,
  winter: WINTER_SERVICE,
  fire: FIRE_SERVICE,
  cpc_6_10: CPC_6_10_SERVICE,
  cpc_8_14: CPC_8_14_SERVICE,
  cpc_monthly_temp: CPC_MONTHLY_TEMP_SERVICE,
  cpc_monthly_precip: CPC_MONTHLY_PRECIP_SERVICE,
  cpc_seasonal_temp: CPC_SEASONAL_TEMP_SERVICE,
  cpc_seasonal_precip: CPC_SEASONAL_PRECIP_SERVICE,
};

function serviceKeysFor(categories: readonly OutlookCategory[]): ServiceKey[] {
  const keys: ServiceKey[] = [];
  for (const category of categories) {
    switch (category) {
      case 'severe':
        keys.push('severe');
        break;
      case 'excessive_rain':
        keys.push('excessive_rain');
        break;
      case 'winter':
        keys.push('winter');
        break;
      case 'fire':
        keys.push('fire');
        break;
      case 'extended':
        keys.push('cpc_6_10', 'cpc_8_14');
        break;
      case 'monthly':
        keys.push('cpc_monthly_temp', 'cpc_monthly_precip');
        break;
      case 'seasonal':
        keys.push('cpc_seasonal_temp', 'cpc_seasonal_precip');
        break;
    }
  }
  return keys;
}

function needsMetadata(period: LayerTimeMetadata): boolean {
  return period.validStart === null && period.validEnd === null;
}

function mergeMetadata<P extends LayerTimeMetadata>(
  periods: readonly P[],
  specs: readonly { readonly metadata?: MetadataLayerSpec }[],
  loaded: ReadonlyMap<string, LayerTimeMetadata>,
): P[] {
  return periods.map((period, index) => {
    if (!needsMetadata(period)) return period;
    const spec = specs[index]?.metadata;
    if (!spec) return period;
    const meta = loaded.get(spec.layerPath);
    if (!meta) return period;
    return {
      ...period,
      validStart: meta.validStart,
      validEnd: meta.validEnd,
      issuedAt: meta.issuedAt,
    };
  });
}

export class OutlookService {
  /**
   * Single-record valid/issue metadata per CONUS MapServer layer, shared across concurrent
   * callers via `getOrLoad`. Never caches failures so transient outages can recover immediately.
   */
  private readonly layerMetaCache = new BoundedCache<LayerTimeMetadata>({
    name: 'nws-outlook-layer-metadata',
    maxBytes: METADATA_CACHE_MAX_BYTES,
    maxEntries: METADATA_CACHE_MAX_ENTRIES,
    ttlMs: METADATA_CACHE_TTL_MS,
  });

  /**
   * Resolve national outlooks for `latitude, longitude` across the selected categories.
   * Runs all selected MapServer `identify` requests and best-effort `readTimeZone` in parallel
   * under the shared 55-second call deadline.
   */
  async getPointOutlooks(
    latitude: number,
    longitude: number,
    outlooks: readonly OutlookCategory[] | undefined,
    ctx: Context,
  ): Promise<PointOutlooksResult> {
    const requestedOutlooks = normalizeRequestedOutlooks(outlooks);
    const point: Coordinates = { latitude, longitude };
    const serviceKeys = serviceKeysFor(requestedOutlooks);

    const hasConusCategory = requestedOutlooks.some(
      (cat) => cat === 'severe' || cat === 'excessive_rain' || cat === 'winter' || cat === 'fire',
    );

    return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
      // Phase 1: run all selected identify calls and (only when CONUS categories are requested)
      // best-effort timeZone lookup in parallel; CPC-only calls emit unshifted YYYY-MM-DD dates.
      const [serviceResults, timeZone] = await Promise.all([
        this.identifySelectedServices(serviceKeys, point, deadlineCtx, callerSignal),
        hasConusCategory
          ? getNwsService().readTimeZone(latitude, longitude, deadlineCtx, callerSignal)
          : Promise.resolve(undefined),
      ]);

      if (callerSignal.aborted) {
        throw requestCancelled('National outlook lookup cancelled — the caller disconnected.');
      }

      // If every requested service failed, propagate the underlying McpError.
      let succeededCount = 0;
      let firstFailure: McpError | undefined;
      for (const key of serviceKeys) {
        const outcome = serviceResults.get(key);
        if (outcome?.ok) succeededCount++;
        else if (outcome && !outcome.ok) firstFailure ??= outcome.error;
      }
      if (succeededCount === 0 && firstFailure) throw firstFailure;

      // Parse succeeded CONUS services so we know if any had 0 real hits.
      const parsedConus = {
        severe: this.parseIfOk(serviceResults.get('severe'), parseSevereHits),
        excessive_rain: this.parseIfOk(
          serviceResults.get('excessive_rain'),
          parseExcessiveRainHits,
        ),
        winter: this.parseIfOk(serviceResults.get('winter'), parseWinterHits),
        fire: this.parseIfOk(serviceResults.get('fire'), parseFireHits),
      };

      const hasZeroHitConus = Object.values(parsedConus).some(
        (parsed) => parsed !== undefined && !parsed.hasRealHits,
      );

      // Phase 2: query NWS States Borders layer 3 ONLY when ≥1 CONUS outlook succeeded with 0 real hits.
      const conusCheck: ConusCheckOutcome | undefined = hasZeroHitConus
        ? await this.checkConusPoint(point, deadlineCtx, callerSignal)
        : undefined;

      // Collect metadata specs needed for CONUS outlooks that resolved to active or none.
      const neededSpecs = new Map<string, MetadataLayerSpec>();
      const queueSpecs = <P extends LayerTimeMetadata>(
        parsed: ParsedConusPeriods<P> | undefined,
        specs: readonly { readonly metadata?: MetadataLayerSpec }[],
      ) => {
        if (!parsed) return;
        const isCovered = parsed.hasRealHits || (conusCheck?.ok === true && conusCheck.inConus);
        if (!isCovered) return;
        parsed.periods.forEach((period, index) => {
          const spec = specs[index]?.metadata;
          if (spec && needsMetadata(period)) neededSpecs.set(spec.layerPath, spec);
        });
      };

      queueSpecs(parsedConus.severe, SEVERE_PERIODS);
      queueSpecs(parsedConus.excessive_rain, EXCESSIVE_RAIN_PERIODS);
      queueSpecs(parsedConus.winter, WINTER_PERIODS);
      queueSpecs(parsedConus.fire, FIRE_PERIODS);

      // Phase 3: best-effort, cached single-record metadata lookups (never blocks identify calls).
      const loadedMeta = await this.loadLayerMetadata(
        [...neededSpecs.values()],
        deadlineCtx,
        callerSignal,
      );

      // Assemble all requested categories and collect unread notices.
      const unreadNotices: string[] = [];
      const stateCheckUnread: string[] = [];

      const resolveConus = <P extends LayerTimeMetadata>(
        category: 'severe' | 'excessive_rain' | 'winter' | 'fire',
        label: string,
        parsed: ParsedConusPeriods<P> | undefined,
        specs: readonly { readonly metadata?: MetadataLayerSpec }[],
      ): {
        readonly periods: readonly P[];
        readonly status: 'active' | 'none' | 'not_issued' | 'unread';
      } => {
        const outcome = serviceResults.get(category);
        if (!outcome?.ok || !parsed) {
          unreadNotices.push(`The ${label} outlook could not be read.`);
          return { status: 'unread', periods: [] };
        }
        if (parsed.hasRealHits) {
          return {
            status: 'active',
            periods: mergeMetadata(parsed.periods, specs, loadedMeta),
          };
        }
        if (!conusCheck?.ok) {
          stateCheckUnread.push(label);
          return { status: 'unread', periods: [] };
        }
        if (!conusCheck.inConus) {
          return { status: 'not_issued', periods: [] };
        }
        return {
          status: 'none',
          periods: mergeMetadata(parsed.periods, specs, loadedMeta),
        };
      };

      const requestedSet = new Set(requestedOutlooks);
      const severe: SevereOutlook | undefined = requestedSet.has('severe')
        ? resolveConus('severe', 'severe thunderstorm', parsedConus.severe, SEVERE_PERIODS)
        : undefined;
      const excessiveRain: ExcessiveRainOutlook | undefined = requestedSet.has('excessive_rain')
        ? resolveConus(
            'excessive_rain',
            'excessive rainfall',
            parsedConus.excessive_rain,
            EXCESSIVE_RAIN_PERIODS,
          )
        : undefined;
      const winter: WinterOutlook | undefined = requestedSet.has('winter')
        ? resolveConus('winter', 'winter storm severity (WSSI)', parsedConus.winter, WINTER_PERIODS)
        : undefined;
      const fire: FireOutlook | undefined = requestedSet.has('fire')
        ? resolveConus('fire', 'fire weather', parsedConus.fire, FIRE_PERIODS)
        : undefined;

      if (stateCheckUnread.length > 0) {
        unreadNotices.push(
          `Could not verify whether this point lies inside the contiguous US, so zero-hit CONUS outlooks (${stateCheckUnread.join(', ')}) are marked unread instead of none or not_issued.`,
        );
      }

      const extended: ExtendedOutlook | undefined = requestedSet.has('extended')
        ? this.resolveExtended(
            serviceResults.get('cpc_6_10'),
            serviceResults.get('cpc_8_14'),
            unreadNotices,
          )
        : undefined;

      const monthly: MonthlyOutlook | undefined = requestedSet.has('monthly')
        ? this.resolveMonthly(
            serviceResults.get('cpc_monthly_temp'),
            serviceResults.get('cpc_monthly_precip'),
            unreadNotices,
          )
        : undefined;

      const seasonal: SeasonalOutlook | undefined = requestedSet.has('seasonal')
        ? this.resolveSeasonal(
            serviceResults.get('cpc_seasonal_temp'),
            serviceResults.get('cpc_seasonal_precip'),
            unreadNotices,
          )
        : undefined;

      ctx.log.info('Point outlooks resolved', {
        latitude,
        longitude,
        outlooks: requestedOutlooks,
        unreadNotices: unreadNotices.length,
      });

      return {
        latitude,
        longitude,
        requestedOutlooks,
        timeZone: timeZone ?? null,
        unreadNotices,
        ...(severe && { severe }),
        ...(excessiveRain && { excessiveRain }),
        ...(winter && { winter }),
        ...(fire && { fire }),
        ...(extended && { extended }),
        ...(monthly && { monthly }),
        ...(seasonal && { seasonal }),
      };
    });
  }

  private parseIfOk<P>(
    outcome: ServiceOutcome | undefined,
    parser: (hits: readonly IdentifyHit[]) => ParsedConusPeriods<P>,
  ): ParsedConusPeriods<P> | undefined {
    return outcome?.ok ? parser(outcome.hits) : undefined;
  }

  private async identifySelectedServices(
    keys: readonly ServiceKey[],
    point: Coordinates,
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<Map<ServiceKey, ServiceOutcome>> {
    const entries = await Promise.all(
      keys.map(async (key): Promise<[ServiceKey, ServiceOutcome]> => {
        try {
          const hits = await identifyMapService(SERVICE_PATHS[key], point, ctx);
          return [key, { ok: true, hits }];
        } catch (error) {
          if (callerSignal.aborted || !(error instanceof McpError)) throw error;
          return [key, { ok: false, error }];
        }
      }),
    );
    return new Map(entries);
  }

  private async checkConusPoint(
    point: Coordinates,
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<ConusCheckOutcome> {
    try {
      const records = await queryMapLayer(
        STATES_BORDERS_LAYER,
        { at: point },
        ['state'],
        stateBorderRecordSchema,
        ctx,
      );
      const inConus = records.some(
        (record) => record.state != null && CONUS_STATES.has(record.state.trim().toUpperCase()),
      );
      return { ok: true, inConus };
    } catch (error) {
      if (callerSignal.aborted || !(error instanceof McpError)) throw error;
      ctx.log.info('NWS States Borders check failed; zero-hit CONUS outlooks marked unread', {
        code: error.code,
      });
      return { ok: false, error };
    }
  }

  private async loadLayerMetadata(
    specs: readonly MetadataLayerSpec[],
    ctx: Context,
    callerSignal: AbortSignal,
  ): Promise<Map<string, LayerTimeMetadata>> {
    if (specs.length === 0) return new Map();
    const entries = await Promise.all(
      specs.map(async (spec): Promise<[string, LayerTimeMetadata] | null> => {
        const read = await readBestEffort(ctx, callerSignal, async (readCtx) => {
          try {
            return await this.layerMetaCache.getOrLoad(
              spec.layerPath,
              (loadSignal) => this.fetchLayerMetadata(spec, { ...readCtx, signal: loadSignal }),
              { signal: readCtx.signal },
            );
          } catch (error) {
            // `getOrLoad` rejects waiting callers with the raw abort/timeout reason.
            if (readCtx.signal.aborted && !(error instanceof McpError)) {
              throw requestCancelled(
                'NWS map service metadata request cancelled.',
                { url: spec.layerPath },
                { cause: error },
              );
            }
            throw error;
          }
        });
        return read.ok ? [spec.layerPath, read.value] : null;
      }),
    );
    return new Map(entries.filter((entry) => entry !== null));
  }

  private async fetchLayerMetadata(
    spec: MetadataLayerSpec,
    ctx: Context,
  ): Promise<LayerTimeMetadata> {
    const [first] = await queryMapLayer(
      spec.layerPath,
      { where: `${spec.startField} IS NOT NULL` },
      spec.outFields,
      rawAttributesSchema,
      ctx,
      { resultRecordCount: 1 },
    );
    if (!first) return EMPTY_META;
    return parseLayerTimeMetadata(
      first,
      spec.startField,
      spec.endField,
      spec.issueField,
      spec.format,
    );
  }

  private resolveExtended(
    o610: ServiceOutcome | undefined,
    o814: ServiceOutcome | undefined,
    unreadNotices: string[],
  ): ExtendedOutlook {
    const ok610 = o610?.ok === true;
    const ok814 = o814?.ok === true;
    if (!ok610 && !ok814) {
      unreadNotices.push('The CPC extended (6–10 day and 8–14 day) outlooks could not be read.');
      return { status: 'unread', periods: [] };
    }
    const p610 = ok610 ? parseCpcExtendedHits('6-10 Day', o610.hits) : null;
    const p814 = ok814 ? parseCpcExtendedHits('8-14 Day', o814.hits) : null;
    const periods: ExtendedPeriod[] = [p610, p814].filter((p): p is ExtendedPeriod => p !== null);

    if (!ok610) unreadNotices.push('The CPC 6–10 day extended outlook could not be read.');
    if (!ok814) unreadNotices.push('The CPC 8–14 day extended outlook could not be read.');

    if (periods.length > 0) return { status: 'active', periods };
    if (!ok610 || !ok814) return { status: 'unread', periods: [] };
    return { status: 'not_issued', periods: [] };
  }

  private resolveMonthly(
    oTemp: ServiceOutcome | undefined,
    oPrecip: ServiceOutcome | undefined,
    unreadNotices: string[],
  ): MonthlyOutlook {
    const okTemp = oTemp?.ok === true;
    const okPrecip = oPrecip?.ok === true;
    const empty = { validSeason: null, issuedDate: null, temperature: null, precipitation: null };

    if (!okTemp && !okPrecip) {
      unreadNotices.push(
        'The CPC monthly temperature and precipitation outlooks could not be read.',
      );
      return { status: 'unread', ...empty };
    }
    const parsed = parseCpcMonthlyHits(okTemp ? oTemp.hits : [], okPrecip ? oPrecip.hits : []);
    if (!okTemp) unreadNotices.push('The CPC monthly temperature outlook could not be read.');
    if (!okPrecip) unreadNotices.push('The CPC monthly precipitation outlook could not be read.');

    if (parsed) return { status: 'active', ...parsed };
    if (!okTemp || !okPrecip) return { status: 'unread', ...empty };
    return { status: 'not_issued', ...empty };
  }

  private resolveSeasonal(
    oTemp: ServiceOutcome | undefined,
    oPrecip: ServiceOutcome | undefined,
    unreadNotices: string[],
  ): SeasonalOutlook {
    const okTemp = oTemp?.ok === true;
    const okPrecip = oPrecip?.ok === true;
    if (!okTemp && !okPrecip) {
      unreadNotices.push(
        'The CPC seasonal temperature and precipitation outlooks could not be read.',
      );
      return { status: 'unread', leads: [] };
    }
    const leads = parseCpcSeasonalHits(okTemp ? oTemp.hits : [], okPrecip ? oPrecip.hits : []);
    if (!okTemp) unreadNotices.push('The CPC seasonal temperature outlook could not be read.');
    if (!okPrecip) unreadNotices.push('The CPC seasonal precipitation outlook could not be read.');

    if (leads.length > 0) return { status: 'active', leads };
    if (!okTemp || !okPrecip) return { status: 'unread', leads: [] };
    return { status: 'not_issued', leads: [] };
  }
}

// ---------------------------------------------------------------------------
// Init/accessor pattern
// ---------------------------------------------------------------------------

let _service: OutlookService | undefined;

export function initOutlookService(): void {
  _service = new OutlookService();
}

export function getOutlookService(): OutlookService {
  if (!_service) {
    throw new Error('OutlookService not initialized: call initOutlookService() in setup()');
  }
  return _service;
}
