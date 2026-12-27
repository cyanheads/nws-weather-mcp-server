/**
 * @fileoverview Preliminary storm reports around a point, from the Local Storm Report
 * products (`LSR`) of every forecast office in reach. NWS serves the reports only as text
 * products, one request each; a product never changes once issued, so it is read once and
 * kept.
 * @module services/storm-reports/storm-report-service
 */

import { createHash } from 'node:crypto';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  McpError,
  requestCancelled,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { BoundedCache, createPacer } from '@cyanheads/mcp-ts-core/utils';
import { type Coordinates, compassBearing, distanceKm } from '@/services/geo.js';
import { getNwsService } from '@/services/nws/nws-service.js';
import { withCallDeadline } from '@/services/upstream/call-deadline.js';
import { parsePayload, requestJson, type UpstreamApi } from '@/services/upstream/json-request.js';
import { queryMapLayer } from '@/services/upstream/map-service.js';
import {
  type ProductReport,
  parseStormReportProduct,
  type StormReportProduct,
} from './lsr-product.js';
import { isoUtc } from './office-time.js';

const PRODUCTS_URL = 'https://api.weather.gov/products';
const NWS_API: UpstreamApi = { name: 'NWS', accept: 'application/ld+json' };

const REFERENCE_MAP = 'static/rest/services/nws_reference_maps/nws_reference_map/MapServer';
/** The land each forecast office covers. */
const WARNING_AREAS_LAYER = `${REFERENCE_MAP}/1`;
/** Coastal and Great Lakes marine zones, each with its office. */
const MARINE_ZONES_LAYER = `${REFERENCE_MAP}/5`;
/** American Samoa's waters are mapped to `STU`, which files nothing; its products are under `PPG`. */
const FILING_OFFICES: ReadonlyMap<string, string> = new Map([['STU', 'PPG']]);

/** The most products one list request returns. */
const LIST_PAGE_SIZE = 500;

/** Product requests in flight at once, across every call in the process. */
const PRODUCT_CONCURRENCY = 8;

/**
 * How long a call spends before it answers with the products read so far. It ends inside the
 * shared 55-second call deadline, which would fail the call instead.
 */
const READ_BUDGET_MS = 50_000;

/** NWS keeps a product about 7 days, so one held longer can no longer be asked for. */
const PRODUCT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * Room for about 10,000 products at the 3,200 bytes the average one is charged; a national
 * week is about 2,800. The charge is two bytes a character, which is what Bun keeps. Node
 * keeps half that.
 */
const PRODUCT_CACHE_BYTES = 32 * 1024 * 1024;

/** A product as the cache holds it, before it is written as JSON. */
interface IssuedProduct extends StormReportProduct {
  readonly issuedAt: string;
}

const issuanceTimeSchema = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid issuance time');

const productListSchema = z.object({
  '@graph': z.array(z.object({ id: z.string().min(1), issuanceTime: issuanceTimeSchema })),
});

const productSchema = z.object({ issuanceTime: issuanceTimeSchema, productText: z.string() });

/** The circle and window of a search. */
export interface StormReportQuery extends Coordinates {
  readonly radiusKm: number;
  /** Earliest event time to return (inclusive), epoch milliseconds. */
  readonly windowStartMs: number;
}

/**
 * Where a report stands in a search's order: newest event first, then nearest, then by a
 * hash of its content. The hash separates the many reports that share a time and place, the
 * same way on every call.
 */
export interface ReportOrder {
  readonly hash: string;
  readonly metres: number;
  readonly timeMs: number;
}

/** One report in the search circle. */
export interface StormReport extends ProductReport {
  /** Compass point from the search point to the report; null when it is at the point. */
  readonly bearing: string | null;
  /** Whether it was filed in a product NWS marked as a correction. */
  readonly correction: boolean;
  readonly distanceKm: number;
  /** When its product was issued: the first one, when several repeat it. */
  readonly issuedAt: string;
  readonly office: string;
  readonly order: ReportOrder;
}

/** What NWS has filed for a search and this answer may lack. */
export interface StormReportGaps {
  /** Report products NWS listed but did not serve, retries included. */
  readonly failedProducts: number;
  /**
   * Set when the product list could not be read to its end: products issued before this time
   * are unknown to the search.
   */
  readonly listedBackTo?: string | undefined;
  /** Set when the call ran out of time: the products not reached, and the newest one's issuance. */
  readonly unreached?: { readonly count: number; readonly newestIssuedAt: string } | undefined;
  /** Entries whose time, position, or type can't be read, so they may or may not belong here. */
  readonly unreadableEntries: { readonly count: number; readonly offices: readonly string[] };
}

export interface StormReportSearch {
  readonly gaps: StormReportGaps;
  /** Offices whose products were searched. */
  readonly offices: readonly string[];
  /** Report products NWS listed for those offices and the window. */
  readonly productsListed: number;
  /** Every distinct report in the circle and window, in `ReportOrder`. */
  readonly reports: readonly StormReport[];
  /** IANA time zone of the search point; undefined when NWS gives none. */
  readonly timeZone: string | undefined;
}

/** Sort comparison: negative when `a` comes first. */
export function compareReportOrder(a: ReportOrder, b: ReportOrder): number {
  if (a.timeMs !== b.timeMs) return b.timeMs - a.timeMs;
  if (a.metres !== b.metres) return a.metres - b.metres;
  if (a.hash === b.hash) return 0;
  return a.hash < b.hash ? -1 : 1;
}

/** A listed product: its ID and when it was issued. */
interface ListedProduct {
  readonly id: string;
  readonly issuedMs: number;
}

interface ProductList {
  readonly listedBackTo?: string | undefined;
  readonly products: readonly ListedProduct[];
}

/**
 * Gathers the reports of a search from products in any order. A summary product repeats
 * reports already filed, so one that matches another in everything but case and spacing is
 * the same report, filed when the first was. Any difference keeps both: NWS doesn't say
 * which of two replaces the other.
 */
class ReportCollector {
  private readonly query: StormReportQuery;
  /** By content hash. */
  private readonly reports = new Map<string, StormReport>();
  /** The office of each unreadable entry, by office and text. */
  private readonly unreadable = new Map<string, string>();

  constructor(query: StormReportQuery) {
    this.query = query;
  }

  add({ correction, issuedAt, office, reports, unreadable }: IssuedProduct): void {
    for (const report of reports) {
      const timeMs = Date.parse(report.time);
      const km = distanceKm(this.query, report);
      if (timeMs < this.query.windowStartMs || km > this.query.radiusKm) continue;
      const hash = contentHash(office, report);
      const held = this.reports.get(hash);
      if (held && Date.parse(held.issuedAt) <= Date.parse(issuedAt)) continue;
      const rounded = Math.round(km * 10) / 10;
      this.reports.set(hash, {
        ...report,
        office,
        issuedAt,
        correction,
        distanceKm: rounded,
        bearing: rounded === 0 ? null : compassBearing(this.query, report),
        order: { timeMs, metres: Math.round(km * 1000), hash },
      });
    }
    for (const { position, text, time } of unreadable) {
      const elsewhere = position && distanceKm(this.query, position) > this.query.radiusKm;
      const earlier = time !== undefined && Date.parse(time) < this.query.windowStartMs;
      if (!elsewhere && !earlier) this.unreadable.set(`${office} ${text}`, office);
    }
  }

  sortedReports(): StormReport[] {
    return [...this.reports.values()].sort((a, b) => compareReportOrder(a.order, b.order));
  }

  unreadableEntries(): StormReportGaps['unreadableEntries'] {
    return {
      count: this.unreadable.size,
      offices: [...new Set(this.unreadable.values())].sort(),
    };
  }
}

/** Identifies a report by its whole content, case and spacing aside. */
function contentHash(office: string, report: ProductReport): string {
  const content = JSON.stringify([
    office,
    report.time,
    report.eventType,
    report.latitude,
    report.longitude,
    report.place,
    report.county,
    report.state,
    report.magnitudeBasis,
    report.magnitude,
    report.magnitudeUnit,
    report.source,
    report.remarks?.replace(/\s+/g, ' '),
  ]).toLowerCase();
  return createHash('sha256').update(content).digest('base64url').slice(0, 16);
}

export class StormReportService {
  /**
   * Parsed products by ID, each held as one JSON string: it keeps no part of the response
   * alive, and every reader parses its own copy, so none can change another's.
   */
  private readonly products = new BoundedCache<string>({
    name: 'nws-storm-report-products',
    maxBytes: PRODUCT_CACHE_BYTES,
    ttlMs: PRODUCT_TTL_MS,
  });

  /** One line for every call's product requests; a 429 pauses all of them. */
  private readonly pacer = createPacer({
    name: 'nws-storm-report-products',
    maxConcurrent: PRODUCT_CONCURRENCY,
    cooldown: { baseMs: 5_000, maxMs: 30_000 },
  });

  /**
   * Every storm report filed in a circle since a time. Answers with what it could read, and
   * says in `gaps` what may be missing. Fails with `out_of_scope` when no forecast office
   * covers any part of the circle, and when none of the products listed could be read.
   */
  async search(query: StormReportQuery, ctx: Context): Promise<StormReportSearch> {
    return await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
      const readCtx: Context = {
        ...deadlineCtx,
        signal: AbortSignal.any([deadlineCtx.signal, AbortSignal.timeout(READ_BUDGET_MS)]),
      };
      const { latitude, longitude } = query;
      // Beside the whole search, so a slow time zone takes none of the time to read products.
      const [found, timeZone] = await Promise.all([
        this.gatherReports(query, deadlineCtx, readCtx, callerSignal),
        getNwsService().readTimeZone(latitude, longitude, deadlineCtx, callerSignal),
      ]);
      return { ...found, timeZone };
    });
  }

  /**
   * The search itself: offices, then their product list, then each product. `readCtx` carries
   * the reading budget, `ctx` the call deadline the required requests run under.
   */
  private async gatherReports(
    query: StormReportQuery,
    ctx: Context,
    readCtx: Context,
    callerSignal: AbortSignal,
  ): Promise<Omit<StormReportSearch, 'timeZone'>> {
    const offices = await this.findOffices(query, ctx);
    const list = await this.listProducts(offices, query, ctx, readCtx, callerSignal);
    const collector = new ReportCollector(query);
    const { failedProducts, unreached } = await this.readProducts(
      list.products,
      readCtx,
      callerSignal,
      (product) => collector.add(product),
    );
    const reports = collector.sortedReports();
    ctx.log.info('Storm report search completed', {
      offices: offices.length,
      productsListed: list.products.length,
      failedProducts,
      unreached: unreached?.count ?? 0,
      reports: reports.length,
    });
    return {
      offices,
      productsListed: list.products.length,
      reports,
      gaps: {
        failedProducts,
        unreached,
        listedBackTo: list.listedBackTo,
        unreadableEntries: collector.unreadableEntries(),
      },
    };
  }

  /**
   * The offices whose land or waters reach the circle. Some reports lie just outside the
   * mapped area of the office that filed them (up to 4 km in a national storm's 3,064), so
   * the circle asked for is that much wider; the reports are then held to the real one.
   */
  private async findOffices(
    { latitude, longitude, radiusKm }: StormReportQuery,
    ctx: Context,
  ): Promise<string[]> {
    const scope = { around: { latitude, longitude }, radiusKm: radiusKm * 1.01 + 5 };
    const [areas, zones] = await Promise.all([
      queryMapLayer(WARNING_AREAS_LAYER, scope, ['cwa'], z.object({ cwa: z.string() }), ctx),
      queryMapLayer(MARINE_ZONES_LAYER, scope, ['wfo'], z.object({ wfo: z.string() }), ctx),
    ]);
    const codes = [...areas.map(({ cwa }) => cwa), ...zones.map(({ wfo }) => wfo)];
    const offices = [...new Set(codes.map((code) => FILING_OFFICES.get(code) ?? code))].sort();
    if (offices.length === 0) {
      throw validationError(
        `No NWS forecast office covers any place within ${radiusKm} km of (${latitude}, ${longitude}).`,
        { latitude, longitude, radiusKm, reason: 'out_of_scope' },
      );
    }
    return offices;
  }

  /**
   * The report products those offices issued since the window start, newest first. A report
   * is filed after its event, so the window bounds issuance too. NWS returns the newest 500;
   * older ones are asked for up to the oldest issuance returned, inclusive, because several
   * can share it. The first page is required; a later one that fails leaves the list short.
   */
  private async listProducts(
    offices: readonly string[],
    { windowStartMs }: StormReportQuery,
    ctx: Context,
    readCtx: Context,
    callerSignal: AbortSignal,
  ): Promise<ProductList> {
    const listed = new Map<string, number>();
    const newestFirst = () =>
      [...listed]
        .map(([id, issuedMs]): ListedProduct => ({ id, issuedMs }))
        .sort((a, b) => b.issuedMs - a.issuedMs);
    let end: string | undefined;
    for (;;) {
      const url = new URL(PRODUCTS_URL);
      url.searchParams.set('type', 'LSR');
      url.searchParams.set('location', offices.join(','));
      url.searchParams.set('start', isoUtc(windowStartMs));
      if (end !== undefined) url.searchParams.set('end', end);
      url.searchParams.set('limit', String(LIST_PAGE_SIZE));

      let page: { id: string; issuanceTime: string }[];
      try {
        const data = await requestJson(NWS_API, url.href, end === undefined ? ctx : readCtx);
        page = parsePayload(
          productListSchema,
          data,
          'NWS storm report product list is unusable.',
          url.href,
        )['@graph'];
      } catch (error) {
        if (end === undefined || callerSignal.aborted || !(error instanceof McpError)) throw error;
        ctx.log.info('Storm report product list cut short', { listedBackTo: end });
        return { products: newestFirst(), listedBackTo: end };
      }

      const known = listed.size;
      let oldestMs = Number.POSITIVE_INFINITY;
      for (const { id, issuanceTime } of page) {
        const issuedMs = Date.parse(issuanceTime);
        oldestMs = Math.min(oldestMs, issuedMs);
        listed.set(id, issuedMs);
      }
      if (page.length < LIST_PAGE_SIZE) return { products: newestFirst() };
      end = isoUtc(oldestMs);
      // A full page of products already seen: more share this instant than a page holds.
      if (listed.size === known) return { products: newestFirst(), listedBackTo: end };
    }
  }

  /**
   * Read products, newest first, handing each to `visit`. A call keeps no more than the
   * process limit in line at once, so a search of thousands leaves room for a small one
   * beside it. A product NWS doesn't serve is counted and passed over.
   */
  private async readProducts(
    products: readonly ListedProduct[],
    ctx: Context,
    callerSignal: AbortSignal,
    visit: (product: IssuedProduct) => void,
  ): Promise<Pick<StormReportGaps, 'failedProducts' | 'unreached'>> {
    const stop = new AbortController();
    const readCtx: Context = { ...ctx, signal: AbortSignal.any([ctx.signal, stop.signal]) };
    const pending = new Set(products);
    // One iterator for every reader, so each product is taken once.
    const queue = products.values();
    let failedProducts = 0;
    let firstFailure: McpError | undefined;

    const readNext = async () => {
      for (const product of queue) {
        try {
          visit(await this.readProduct(product.id, readCtx));
          pending.delete(product);
        } catch (error) {
          if (callerSignal.aborted) {
            throw requestCancelled(
              'Storm report search cancelled: the caller disconnected.',
              {},
              { cause: error },
            );
          }
          // Out of time: this product and the rest stay pending.
          if (readCtx.signal.aborted) return;
          if (!(error instanceof McpError)) throw error;
          pending.delete(product);
          failedProducts++;
          firstFailure ??= error;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: PRODUCT_CONCURRENCY }, readNext));
    } finally {
      // One reader's throw ends the call, so it ends the others too.
      stop.abort();
    }

    const [newest] = pending;
    if (products.length > 0 && failedProducts + pending.size === products.length) {
      const count = `${products.length} storm report product${products.length === 1 ? '' : 's'}`;
      if (newest) {
        throw timeout(
          `NWS lists ${count} for this search and none could be read in ${READ_BUDGET_MS / 1000} seconds. Retry in a few seconds.`,
          { products: products.length, timeoutMs: READ_BUDGET_MS },
          { cause: firstFailure },
        );
      }
      throw serviceUnavailable(
        `NWS lists ${count} for this search and none could be read. Retry in a few seconds.`,
        { products: products.length },
        { cause: firstFailure },
      );
    }
    return {
      failedProducts,
      unreached: newest && { count: pending.size, newestIssuedAt: isoUtc(newest.issuedMs) },
    };
  }

  /**
   * One product, from memory or from NWS. Calls that want the same product at once share one
   * request, which ends only when all of them have left; each leaves at its own signal.
   */
  private async readProduct(id: string, ctx: Context): Promise<IssuedProduct> {
    const json = await this.products.getOrLoad(
      id,
      (loadSignal) =>
        this.pacer.run((signal) => this.fetchProduct(id, { ...ctx, signal }), {
          signal: loadSignal,
        }),
      { signal: ctx.signal },
    );
    return JSON.parse(json) as IssuedProduct;
  }

  /** Fetch and parse one product into the JSON the cache holds. */
  private async fetchProduct(id: string, ctx: Context): Promise<string> {
    const url = `${PRODUCTS_URL}/${encodeURIComponent(id)}`;
    const { issuanceTime, productText } = parsePayload(
      productSchema,
      await requestJson(NWS_API, url, ctx),
      'NWS storm report product is unusable.',
      url,
    );
    const product: IssuedProduct = {
      ...parseStormReportProduct(productText),
      issuedAt: isoUtc(Date.parse(issuanceTime)),
    };
    return JSON.stringify(product);
  }
}

let _service: StormReportService | undefined;

export function initStormReportService(): void {
  _service = new StormReportService();
}

export function getStormReportService(): StormReportService {
  if (!_service) {
    throw new Error('StormReportService not initialized: call initStormReportService() in setup()');
  }
  return _service;
}
