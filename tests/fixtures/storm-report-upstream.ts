/**
 * @fileoverview A stand-in for the upstreams behind storm report searches: the office map
 * layers, `/points`, and the product list and products of api.weather.gov. The list answers
 * as NWS does: newest first, 500 at most, `start` and `end` inclusive.
 * @module tests/fixtures/storm-report-upstream
 */

import { vi } from 'vitest';
import type { CapturedProduct } from './storm-report-products.js';

/** One report entry; every field but the time and position has a plain default. */
export interface FakeEntry {
  readonly county?: string;
  /** `12/27/2026`. */
  readonly date?: string;
  readonly eventType?: string;
  readonly magnitude?: string;
  readonly place?: string;
  /** `38.64N 121.39W`. */
  readonly position?: string;
  readonly remarks?: readonly string[];
  readonly source?: string;
  readonly state?: string;
  /** `0457 PM`. */
  readonly time: string;
}

export interface FakeProduct extends CapturedProduct {
  readonly id: string;
}

const DEFAULTS = {
  date: '12/27/2026',
  position: '39.30N 120.20W',
  eventType: 'Snow',
  place: 'Truckee',
  magnitude: '',
  county: 'Nevada',
  state: 'CA',
  source: 'Public',
  remarks: [],
} satisfies Omit<FakeEntry, 'time'>;

/** The two column-aligned lines of an entry, then its remarks. */
export function entryText(entry: FakeEntry): string {
  const e = { ...DEFAULTS, ...entry };
  return [
    `${e.time.padEnd(12)}${e.eventType.padEnd(17)}${e.place.padEnd(24)}${e.position}`,
    `${e.date.padEnd(12)}${e.magnitude.padEnd(17)}${e.county.padEnd(19)}${e.state}   ${e.source}`,
    '',
    ...e.remarks.map((line) => (line ? `            ${line}` : '')),
    '',
  ].join('\n');
}

/** A product of the Sacramento office in Pacific time, unless told otherwise. */
export function productText({
  entries,
  header = '512 AM PST Sun Dec 27 2026',
  office = 'STO',
  title = 'Preliminary Local Storm Report',
  wmoSuffix = '',
}: {
  readonly entries: readonly (FakeEntry | string)[];
  readonly header?: string;
  readonly office?: string;
  readonly title?: string;
  readonly wmoSuffix?: string;
}): string {
  return [
    '',
    '000',
    `NWUS56 K${office} 271312${wmoSuffix}`,
    `LSR${office}`,
    '',
    title,
    'National Weather Service Sacramento CA',
    header,
    '',
    '..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...',
    '..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....',
    '            ..REMARKS..',
    '',
    ...entries.map((entry) => (typeof entry === 'string' ? entry : entryText(entry))),
    '&&',
    '',
    '$$',
    'SP',
    '',
  ].join('\n');
}

export const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

const attributesResponse = (field: string, codes: readonly string[]) =>
  jsonResponse({ features: codes.map((code) => ({ attributes: { [field]: code } })) });

const griddedPoint = (timeZone: string) => ({
  properties: {
    type: 'land',
    gridId: 'REV',
    gridX: 23,
    gridY: 85,
    forecast: 'https://api.weather.gov/gridpoints/REV/23,85/forecast',
    forecastHourly: 'https://api.weather.gov/gridpoints/REV/23,85/forecast/hourly',
    observationStations: 'https://api.weather.gov/gridpoints/REV/23,85/stations',
    timeZone,
  },
});

export interface StormReportUpstream {
  /** Office codes of the land layer and of the marine layer. */
  land?: readonly string[];
  marine?: readonly string[];
  /** Answers a request in place of the default, or leaves it to the default. */
  override?: (url: URL, signal: AbortSignal | undefined) => Promise<Response> | undefined;
  products: readonly FakeProduct[];
  /** Zone of the point; null answers `/points` with a 404. */
  timeZone?: string | null;
}

/** What a request is for, as `requests()` names it. */
export type RequestKind = 'land' | 'list' | 'marine' | 'points' | 'product';

function kindOf({ hostname, pathname }: URL): RequestKind {
  if (hostname === 'mapservices.weather.noaa.gov') {
    return pathname.endsWith('/MapServer/1/query') ? 'land' : 'marine';
  }
  if (pathname.startsWith('/points/')) return 'points';
  return pathname === '/products' ? 'list' : 'product';
}

/** Stub `fetch` with an upstream whose state a test can change between calls. */
export function stubStormReportUpstream(state: StormReportUpstream) {
  const urls: URL[] = [];
  let inFlight = 0;
  let mostAtOnce = 0;

  const answer = (url: URL): Response => {
    switch (kindOf(url)) {
      case 'land':
        return attributesResponse('cwa', state.land ?? ['STO']);
      case 'marine':
        return attributesResponse('wfo', state.marine ?? []);
      case 'points': {
        const timeZone = state.timeZone === undefined ? 'America/Los_Angeles' : state.timeZone;
        return timeZone === null ? jsonResponse({}, 404) : jsonResponse(griddedPoint(timeZone));
      }
      case 'list': {
        const { searchParams: params } = url;
        const start = Date.parse(params.get('start') ?? '');
        const end = params.has('end') ? Date.parse(params.get('end') ?? '') : Infinity;
        const rows = state.products
          .map(({ id, issuanceTime }) => ({ id, issuanceTime, ms: Date.parse(issuanceTime) }))
          .filter(({ ms }) => ms >= start && ms <= end)
          .sort((a, b) => b.ms - a.ms)
          .slice(0, Number(params.get('limit')));
        return jsonResponse({
          '@graph': rows.map(({ id, issuanceTime }) => ({ id, issuanceTime })),
        });
      }
      case 'product': {
        const product = state.products.find(({ id }) => url.pathname === `/products/${id}`);
        return product ? jsonResponse(product) : jsonResponse({}, 404);
      }
    }
  };

  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    const counted = kindOf(url) === 'product';
    if (counted) mostAtOnce = Math.max(mostAtOnce, ++inFlight);
    try {
      return await (state.override?.(url, init?.signal ?? undefined) ?? answer(url));
    } finally {
      if (counted) inFlight--;
    }
  });

  return {
    /** Requests of one kind so far, in order. */
    requests: (kind: RequestKind) => urls.filter((url) => kindOf(url) === kind),
    count: () => urls.length,
    mostProductsAtOnce: () => mostAtOnce,
    clear: () => {
      urls.length = 0;
      mostAtOnce = 0;
    },
  };
}

/** A request that never answers until its signal aborts, as `fetch` behaves then. */
export function hang(signal: AbortSignal | undefined): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** An answer that takes `ms` on the (fake) clock. */
export function after(
  ms: number,
  response: () => Response,
  signal: AbortSignal | undefined,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    setTimeout(() => resolve(response()), ms);
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}
