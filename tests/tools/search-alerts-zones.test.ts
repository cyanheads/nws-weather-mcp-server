/**
 * @fileoverview Tests for nws_search_alerts scoped by zone, run through the real
 * service over a fetch fake: an unknown or unchecked zone code never reads as an
 * all-clear, and the lookup that tells them apart runs only when it can matter.
 * @module tests/tools/search-alerts-zones
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AREA_INPUT_PATTERN,
  searchAlertsTool,
  ZONE_INPUT_PATTERN,
} from '@/mcp-server/tools/definitions/search-alerts.tool.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import {
  alertMessageFeature,
  alertTypesCatalogResponse,
  unexpectedProblem,
} from '../fixtures/nws-responses.js';
import { fakeTimeoutSignals } from '../helpers/fake-timeout-signals.js';

const mockFetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();

const NOW = '2026-12-15T12:00:00Z';
/** A window start inside the 7 days NWS keeps. */
const START = '2026-12-14T00:00:00Z';

/**
 * The records `/zones` holds for each code, by type, as served 2026-12-15. One code
 * can carry a public and a fire record. WAZ558, WAZ998, and WAZ999 have none.
 */
const ZONE_RECORDS: Record<string, readonly string[]> = {
  CAZ288: ['fire'],
  LMZ740: ['coastal'],
  NDZ040: ['fire', 'public'],
  PZZ131: ['coastal'],
  PZZ135: ['coastal'],
  PZZ800: ['offshore'],
  WAC033: ['county'],
  WAZ315: ['public'],
};

const CODE_SOURCES =
  'Zone codes come from forecastZone, county, or fireWeatherZone in the nws_get_forecast location, forecastZone or county in nws_find_stations, or affectedZones in an alert.';
const unknownNotice = (...codes: string[]) =>
  codes.length === 1
    ? `NWS has no current zone with code ${codes[0]}, so this result says nothing about any place for that code. ${CODE_SOURCES}`
    : `NWS has no current zone with codes ${codes.join(', ')}, so this result says nothing about any place for those codes. ${CODE_SOURCES}`;
const uncheckedNotice = (...codes: string[]) =>
  codes.length === 1
    ? `Zone code ${codes[0]} could not be checked against the NWS zone list, and NWS gives no sign when it has no zone with a code: if no alert here covers it, that may mean a wrong code, not an all-clear. Search again in a few seconds to check it.`
    : `Zone codes ${codes.join(', ')} could not be checked against the NWS zone list, and NWS gives no sign when it has no zone with a code: if no alert here covers one of them, that may mean a wrong code, not an all-clear. Search again in a few seconds to check them.`;
/** What an empty search by land forecast or fire zone codes alone leaves out. */
const COUNTY_GAP =
  'That does not cover alerts issued by county, such as a Flood Warning, which a forecast or fire zone code misses: search the county code as well (county in the nws_get_forecast location or in an nws_find_stations row).';
/** The same gap beside alerts the search did return. */
const COUNTY_GAP_BESIDE =
  'Alerts issued by county, such as a Flood Warning, are not among these: search the county code as well.';
const ACTIVE_GUIDANCE =
  'Try a broader area, remove severity or event filters, or use nws_list_alert_types to verify event names.';
const WINDOW_GUIDANCE =
  'NWS keeps alert messages for 7 days, back to 2026-12-08T12:00:00Z. Widen the window or remove filters, or omit start and end to search the alerts active now.';

interface Data {
  alerts: { id: string }[];
  appliedFilters: string;
  nextCursor?: string;
  notice?: string;
  shown: number;
  totalCount?: number;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/geo+json' },
  });
}

/** An alert message naming `zones` as the zones it affects. */
function alertFor(id: string, zones: readonly string[], minute = 0) {
  const sent = new Date(Date.parse(START) + (60 - minute) * 60_000).toISOString();
  const { properties } = alertMessageFeature(id, sent, 'Gale Warning', 'Alert');
  return {
    properties: {
      ...properties,
      affectedZones: zones.map((code) => `https://api.weather.gov/zones/forecast/${code}`),
    },
  };
}

/** `/zones?id=`: the records of the codes it knows, with nothing said of the rest. */
function zoneList(url: URL): Response {
  const codes = url.searchParams.get('id')?.split(',') ?? [];
  return jsonResponse({
    type: 'FeatureCollection',
    features: codes.flatMap((code) =>
      (ZONE_RECORDS[code] ?? []).map((type) => ({
        type: 'Feature',
        geometry: null,
        properties: { '@type': 'wx:Zone', id: code, type, name: code, gridIdentifier: 'SEW' },
      })),
    ),
  });
}

/**
 * Answer as NWS does: both alert endpoints return the messages that affect a listed
 * zone, each once, and ignore a code they do not know. Returns the requested URLs.
 */
function serveNws(
  messages: readonly ReturnType<typeof alertFor>[] = [],
  zones: (url: URL, init?: RequestInit) => Response | Promise<Response> = zoneList,
): URL[] {
  const requests: URL[] = [];
  mockFetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.pathname === '/zones') return zones(url, init);
    if (url.pathname === '/alerts/types') return jsonResponse(alertTypesCatalogResponse);
    if (url.pathname !== '/alerts' && url.pathname !== '/alerts/active') {
      throw new Error(`Unexpected fetch: ${url}`);
    }
    const zoneScope = url.searchParams.get('zone')?.split(',');
    const areaScope = url.searchParams.get('area')?.split(',');
    const limit = Number(url.searchParams.get('limit') ?? messages.length);
    const matched = messages.filter(({ properties }) =>
      properties.affectedZones
        .map((zone) => zone.slice(-6))
        .some(
          (code) =>
            (zoneScope?.includes(code) ?? true) && (areaScope?.includes(code.slice(0, 2)) ?? true),
        ),
    );
    return jsonResponse({ features: matched.slice(0, limit) });
  });
  return requests;
}

const paths = (requests: readonly URL[]) => requests.map((url) => url.pathname);

/** Start a call at NOW, let it run out every backoff and deadline, and return both surfaces. */
async function run(args: Record<string, unknown>, signal?: AbortSignal) {
  vi.setSystemTime(new Date(NOW));
  const pending = runToolContract(
    searchAlertsTool,
    args as never,
    signal && { context: { signal } },
  );
  await vi.advanceTimersByTimeAsync(60_000);
  const result = await pending;
  const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  return { result, text, data: result.structuredContent as unknown as Data };
}

beforeEach(() => {
  vi.useFakeTimers();
  fakeTimeoutSignals();
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  initNwsService();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a zone search that returns nothing (issue #98)', () => {
  it.each([
    ['active', {}, '/alerts/active'],
    ['windowed', { start: START }, '/alerts'],
  ] as const)(
    'says NWS has no such zone on an %s search of an unknown code, never that nothing matched',
    async (_mode, window, path) => {
      const requests = serveNws();

      const { result, data, text } = await run({ zone: 'waz999', ...window });

      expect(result.isError).toBeFalsy();
      expect(data).toMatchObject({ alerts: [], shown: 0, notice: unknownNotice('WAZ999') });
      expect(data.totalCount).toBe('start' in window ? undefined : 0);
      expect(text).toContain(`> ${unknownNotice('WAZ999')}`);
      expect(`${text}${data.notice}`).not.toMatch(/match/i);
      expect(paths(requests)).toEqual([path, '/zones']);
      expect(Object.fromEntries(requests[1]!.searchParams)).toEqual({
        id: 'WAZ999',
        include_geometry: 'false',
      });
    },
  );

  it.each(Object.keys(ZONE_RECORDS))(
    'keeps the no-match notice for %s, a zone NWS has a record of',
    async (zone) => {
      serveNws();
      const gap = ['CAZ288', 'NDZ040', 'WAZ315'].includes(zone) ? `${COUNTY_GAP} ` : '';

      const active = await run({ zone, severity: ['Severe'] });
      const windowed = await run({ zone, start: START });

      expect(active.data.notice).toBe(
        `No active alerts matched: zone=${zone}, severity=Severe. ${gap}${ACTIVE_GUIDANCE}`,
      );
      expect(windowed.data.notice).toBe(
        `No alert messages matched: zone=${zone}, start=${START}. ${gap}${WINDOW_GUIDANCE}`,
      );
      expect(active.text).toContain(`> ${active.data.notice}`);
      expect(windowed.text).toContain(`> ${windowed.data.notice}`);
    },
  );

  it.each([
    ['an exhausted 500', () => jsonResponse(unexpectedProblem, 500)],
    ['a 400', () => jsonResponse({ title: 'Bad Request' }, 400)],
    ['a 403', () => jsonResponse({}, 403)],
    ['a 404', () => jsonResponse({}, 404)],
    ['a 429', () => jsonResponse({}, 429)],
    ['an HTML page', () => new Response('<!DOCTYPE html><html></html>')],
    ['a truncated body', () => new Response('{"features":[')],
    ['a body without features', () => jsonResponse({})],
    ['a null body', () => jsonResponse(null)],
    ['null features', () => jsonResponse({ features: null })],
    [
      'a record without an id',
      () => jsonResponse({ features: [{ properties: { type: 'fire' } }] }),
    ],
    [
      'a network failure',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    [
      'no answer',
      (_url: URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    ],
  ])('says the code could not be checked when the lookup gets %s', async (_label, zones) => {
    serveNws([], zones);

    const active = await run({ zone: 'WAZ999' });
    const windowed = await run({ zone: 'WAZ999', start: START });

    const activeNotice = `${uncheckedNotice('WAZ999')} No active alerts were returned for: zone=WAZ999. ${COUNTY_GAP} ${ACTIVE_GUIDANCE}`;
    const windowNotice = `${uncheckedNotice('WAZ999')} No alert messages were returned for: zone=WAZ999, start=${START}. ${COUNTY_GAP} ${WINDOW_GUIDANCE}`;
    expect(active.result.isError).toBeFalsy();
    expect(active.data).toMatchObject({ alerts: [], totalCount: 0, notice: activeNotice });
    expect(windowed.data).toMatchObject({ alerts: [], notice: windowNotice });
    expect(active.text).toContain(`> ${activeNotice}`);
    expect(windowed.text).toContain(`> ${windowNotice}`);
    expect(`${active.text}${windowed.text}`).not.toMatch(/matched|no current zone/);
  });

  it('retries the lookup past a transient 500 before giving the code up as unchecked', async () => {
    let lookups = 0;
    serveNws([], (url) => {
      lookups += 1;
      return lookups === 1 ? jsonResponse(unexpectedProblem, 500) : zoneList(url);
    });

    const { data } = await run({ zone: 'WAZ999' });

    expect(data.notice).toBe(unknownNotice('WAZ999'));
    expect(lookups).toBe(2);
  });

  it('leads a window that starts past retention with the retention notice', async () => {
    serveNws();

    const { data } = await run({ zone: 'WAZ999', start: '2026-12-01T00:00:00Z' });

    expect(data.notice).toBe(
      `This window starts before 2026-12-08T12:00:00Z, about as far back as NWS keeps alert messages (7 days), so messages issued before then may be missing from it. ${unknownNotice('WAZ999')}`,
    );
  });

  it.each([
    [
      'an unknown code',
      'WAZ999',
      `${unknownNotice('WAZ999')} No NWS alert event type matches event=zzz. Use nws_list_alert_types to find valid event names.`,
    ],
    [
      'a known code',
      'CAZ288',
      'No NWS alert event type matches event=zzz, so no message can match. Use nws_list_alert_types to find valid event names.',
    ],
  ])('checks %s on a windowed search whose event matches no type', async (_label, zone, notice) => {
    const requests = serveNws();

    const { data, text } = await run({ zone, start: START, event: ['zzz'] });

    expect(data).toMatchObject({ alerts: [], notice });
    expect(text).toContain(`> ${notice}`);
    expect(paths(requests)).toEqual(['/alerts/types', '/zones']);
  });
});

describe('alerts issued by county, which a forecast or fire zone code misses (issue #108)', () => {
  const MODES = [
    ['active', {}, `No active alerts matched`, ACTIVE_GUIDANCE],
    ['windowed', { start: START }, `No alert messages matched`, WINDOW_GUIDANCE],
  ] as const;

  it.each(MODES)(
    'an empty %s search of land forecast and fire zones says so on both surfaces, with no extra request',
    async (_mode, window, _lead, guidance) => {
      const requests = serveNws();

      const { data, text } = await run({ zones: ['waz315', 'CAZ288', 'PZZ131'], ...window });

      expect(data.notice).toContain(`. ${COUNTY_GAP} ${guidance}`);
      expect(text).toContain(`> ${data.notice}`);
      expect(requests).toHaveLength(2);
    },
  );

  it.each(MODES)(
    'an empty %s search says nothing of counties when one was searched, or no land zone was',
    async (_mode, window, lead, guidance) => {
      serveNws();

      for (const zones of [['WAZ315', 'WAC033'], ['WAC033'], ['PZZ131', 'PZZ800', 'LMZ740']]) {
        const { data } = await run({ zones, ...window });
        expect(data.notice).toMatch(new RegExp(`^${lead}: zones=${zones.join(', ')}`));
        expect(data.notice).toContain(guidance);
        expect(data.notice).not.toMatch(/county/);
      }
    },
  );

  it.each(MODES)(
    'an empty %s search judges the gap on the codes NWS has a zone for',
    async (_mode, window, lead) => {
      serveNws();

      const landUnknown = await run({ zones: ['WAZ999', 'PZZ131'], ...window });
      expect(landUnknown.data.notice).toContain(`${lead}: zones=PZZ131`);
      expect(landUnknown.data.notice).not.toContain('issued by county');

      const countyUnknown = await run({ zones: ['WAC999', 'WAZ315'], ...window });
      expect(countyUnknown.data.notice).toContain(`${lead}: zones=WAZ315`);
      expect(countyUnknown.data.notice).toContain(COUNTY_GAP);
    },
  );

  it.each(MODES)(
    'an empty %s search judges a county code by its state, since it covers no zone of another',
    async (_mode, window) => {
      serveNws();

      const otherState = await run({ zones: ['WAC033', 'CAZ288'], ...window });
      expect(otherState.data.notice).toContain(COUNTY_GAP);

      const oneUncovered = await run({ zones: ['WAC033', 'WAZ315', 'CAZ288'], ...window });
      expect(oneUncovered.data.notice).toContain(COUNTY_GAP);
    },
  );

  it.each(MODES)(
    'a %s search that returned an alert says on both surfaces that county alerts are not among them',
    async (_mode, window) => {
      serveNws([alertFor('urn:test:1', ['WAZ315'])]);

      const single = await run({ zone: 'WAZ315', ...window });
      expect(single.data.alerts).toHaveLength(1);
      expect(single.data.notice).toBe(COUNTY_GAP_BESIDE);
      expect(single.text).toContain(COUNTY_GAP_BESIDE);

      const otherState = await run({ zones: ['WAZ315', 'NDZ040', 'WAC033'], ...window });
      expect(otherState.data.notice).toContain(COUNTY_GAP_BESIDE);
    },
  );

  it.each(MODES)(
    'a %s search that returned an alert says nothing of counties when the state has one searched, no land zone was, or no zone was',
    async (_mode, window) => {
      serveNws([alertFor('urn:test:1', ['WAZ315', 'PZZ131', 'WAC033'])]);

      for (const scope of [
        { zones: ['WAZ315', 'WAC033'] },
        { zone: 'WAC033' },
        { zone: 'PZZ131' },
        { zones: ['WAZ999', 'PZZ131'] },
        { area: 'WA' },
      ]) {
        const { data } = await run({ ...scope, ...window });
        expect(data.alerts).toHaveLength(1);
        expect(data.notice ?? '').not.toContain('issued by county');
      }
    },
  );

  it.each(MODES)('only the first page of a %s search says it', async (_mode, window) => {
    serveNws([alertFor('urn:test:1', ['WAZ315'], 1), alertFor('urn:test:2', ['WAZ315'], 2)]);

    const first = await run({ zone: 'WAZ315', limit: 1, ...window });
    expect(first.data.notice).toContain(`${COUNTY_GAP_BESIDE} Returning 1`);

    const second = await run({ cursor: first.data.nextCursor });
    expect(second.data.notice ?? '').not.toContain('issued by county');
  });

  it('an unchecked county code with no alerts omits what an alert for a county can name', async () => {
    serveNws([], () => jsonResponse({}));

    const { data } = await run({ zone: 'WAC033' });

    expect(data.notice).toBe(
      `${uncheckedNotice('WAC033')} No active alerts were returned for: zone=WAC033. ${ACTIVE_GUIDANCE}`,
    );
  });

  it('an empty continued page of a search with no zone filter keeps the plain no-match notice', async () => {
    serveNws([alertFor('urn:test:1', ['WAZ315'], 1), alertFor('urn:test:2', ['WAZ315'], 2)]);
    const first = await run({ area: 'WA', limit: 1 });
    serveNws();

    const { data } = await run({ cursor: first.data.nextCursor });

    expect(data.notice).toBe(`No active alerts matched: area=WA. ${ACTIVE_GUIDANCE}`);
  });
});

describe('when a zone search makes no lookup (issue #98)', () => {
  it.each([
    ['active', {}, '/alerts/active'],
    ['windowed', { start: START }, '/alerts'],
  ] as const)(
    'makes none on an %s search that returned an alert, even one naming another zone',
    async (_mode, window, path) => {
      const requests: URL[] = [];
      mockFetch.mockImplementation(async (input) => {
        requests.push(new URL(String(input)));
        return jsonResponse({ features: [alertFor('urn:test:1', ['WAZ315'])] });
      });

      const { data } = await run({ zone: 'WAC033', ...window });

      expect(data.alerts).toHaveLength(1);
      expect(data).not.toHaveProperty('notice');
      expect(paths(requests)).toEqual([path]);
    },
  );

  it.each([
    ['area', { area: 'WA' }],
    ['point', { point: '47.6,-122.3' }],
    ['region_type', { region_type: 'Marine' }],
    ['region', { region: ['GL'] }],
    ['no location filter', { severity: ['Extreme'] }],
    ['a blank zone', { zone: ' ' }],
  ])('makes none on an empty search by %s', async (_label, args) => {
    const requests = serveNws();

    const active = await run(args);
    const windowed = await run({ ...args, start: START });

    expect(active.data.notice).toMatch(/^No active alerts matched: /);
    expect(windowed.data.notice).toMatch(/^No alert messages matched: /);
    expect(paths(requests)).toEqual(['/alerts/active', '/alerts']);
  });

  it('makes none on a continued page', async () => {
    const requests = serveNws();
    const filters = { zone: 'WAZ999', status: 'Actual' };

    await run({ cursor: encodeCursor({ offset: 25, limit: 25, filters }) });
    await run({
      cursor: encodeCursor({
        offset: 0,
        limit: 25,
        filters: { ...filters, start: START },
        keyset: { sent: '2026-12-14T06:00:00Z', ids: [['urn:test:1']] },
      }),
    });

    expect(paths(requests)).toEqual(['/alerts/active', '/alerts']);
  });

  it.each(['not-a-zone', 'QQZ123'])('makes no request at all for %s', async (zone) => {
    const requests = serveNws();

    const { result } = await run({ zone });

    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_zone' } },
    });
    expect(requests).toEqual([]);
  });
});

describe('the zone codes tools give as examples (issue #98)', () => {
  it('names no retired zone in any description, schema, or recovery', async () => {
    const tools = Object.values(await import('@/mcp-server/tools/definitions/index.js'));

    for (const tool of tools) {
      const advertised = JSON.stringify([
        tool.description,
        tool.errors,
        z.toJSONSchema(tool.input, { io: 'input' }),
        z.toJSONSchema(tool.output),
      ]);
      expect(advertised, tool.name).not.toContain('WAZ558');
    }
  });
});

describe('which alerts each kind of zone code finds (issue #103)', () => {
  it('says so wherever a caller picks a code for zone', async () => {
    const { getForecastTool } = await import('@/mcp-server/tools/definitions/get-forecast.tool.js');

    expect(searchAlertsTool.input.shape.zone.description).toContain(
      'A county code finds alerts issued by county, forecast zone, and fire zone alike; a forecast zone code misses those issued by county (e.g., a Flood Warning), and a fire zone code that is not also a forecast zone code (e.g., "CAZ288") finds fire weather alerts alone.',
    );
    expect(getForecastTool.output.shape.location.shape.fireWeatherZone.description).toContain(
      'as zone to nws_search_alerts for fire weather alerts (county finds every kind)',
    );
  });
});

describe('the zone lookup against the clock and the caller (issue #98)', () => {
  /** A response that arrives after `delayMs`, or fails when its request is aborted first. */
  const delayed = (delayMs: number, response: () => Response, signal?: AbortSignal | null) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(response()), delayMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });

  it('settles at the 55-second call deadline, disclosing the code as unchecked', async () => {
    // Two slow hops leave the lookup 2 s: less than its own 8, so the call deadline cuts it.
    const attempts = new Map<string, number>();
    mockFetch.mockImplementation(async (input, init) => {
      const { pathname } = new URL(String(input));
      const attempt = (attempts.get(pathname) ?? 0) + 1;
      attempts.set(pathname, attempt);
      if (pathname === '/zones') return delayed(60_000, () => jsonResponse({}), init?.signal);
      // Two attempts time out at 10 s, and the third answers after 0.5 s: 26.5 s a hop.
      const body = pathname === '/alerts/types' ? alertTypesCatalogResponse : { features: [] };
      return delayed(attempt < 3 ? 60_000 : 500, () => jsonResponse(body), init?.signal);
    });

    vi.setSystemTime(new Date(NOW));
    let settledAt: number | undefined;
    const pending = runToolContract(searchAlertsTool, {
      zone: 'WAZ999',
      start: START,
      event: ['gale'],
    }).then((result) => {
      settledAt = Date.now() - Date.parse(NOW);
      return result;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await pending;

    expect(attempts).toEqual(
      new Map([
        ['/alerts/types', 3],
        ['/alerts', 3],
        ['/zones', 1],
      ]),
    );
    expect(settledAt).toBe(55_000);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      alerts: [],
      notice: expect.stringContaining(uncheckedNotice('WAZ999')),
    });
  });

  it('propagates the caller’s cancellation during the lookup instead of degrading', async () => {
    const caller = new AbortController();
    serveNws([], (_url, init) => {
      setTimeout(() => caller.abort(), 1_000);
      return delayed(60_000, () => jsonResponse({}), init?.signal);
    });

    const { result } = await run({ zone: 'WAZ999' }, caller.signal);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});

describe('a search of several areas or zones (issue #105)', () => {
  /** The `error` of a call that must fail. */
  const errorOf = ({ result }: Awaited<ReturnType<typeof run>>) => {
    expect(result.isError).toBe(true);
    return (
      result.structuredContent as {
        error: { code: number; data?: { reason?: string }; message: string };
      }
    ).error;
  };
  const MODES = [
    ['active', {}, '/alerts/active'],
    ['windowed', { start: START }, '/alerts'],
  ] as const;

  it.each(MODES)(
    'sends normalized areas as one %s request and returns a shared message once',
    async (_mode, window, path) => {
      const requests = serveNws([
        alertFor('urn:test:shared', ['MAZ020', 'RIZ008'], 0),
        alertFor('urn:test:me', ['MEZ028'], 1),
        alertFor('urn:test:wa', ['WAZ315'], 2),
      ]);

      const { data, text } = await run({ areas: ['ma', ' ME ', 'RI', 'MA', ''], ...window });

      expect(data.alerts.map((alert) => alert.id)).toEqual(['urn:test:shared', 'urn:test:me']);
      expect(data.totalCount).toBe('start' in window ? undefined : 2);
      expect(data.appliedFilters).toMatch(/^areas=MA, ME, RI(, start=|$)/);
      expect(text).toContain(`**Filters:** \`${data.appliedFilters}\``);
      expect(paths(requests)).toEqual([path]);
      expect(requests[0]!.searchParams.get('area')).toBe('MA,ME,RI');
    },
  );

  it.each(MODES)(
    'sends normalized zones as one %s request, each message once with all its zones',
    async (_mode, window, path) => {
      const requests = serveNws([alertFor('urn:test:gale', ['PZZ131', 'PZZ135', 'PZZ800'])]);

      const { data, text } = await run({ zones: ['pzz131', 'PZZ131', ' PZZ135 '], ...window });

      expect(data.alerts).toMatchObject([
        {
          id: 'urn:test:gale',
          affectedZones: [{ code: 'PZZ131' }, { code: 'PZZ135' }, { code: 'PZZ800' }],
        },
      ]);
      expect(data.appliedFilters).toMatch(/^zones=PZZ131, PZZ135(, start=|$)/);
      expect(text).toContain('zones=PZZ131, PZZ135');
      // Every listed zone is named by a returned alert, so nothing is left to look up.
      expect(paths(requests)).toEqual([path]);
      expect(requests[0]!.searchParams.get('zone')).toBe('PZZ131,PZZ135');
    },
  );

  it.each(MODES)(
    'looks up the zones no returned alert names on an %s search, and names the unknown ones',
    async (_mode, window, path) => {
      const requests = serveNws([alertFor('urn:test:gale', ['PZZ131'])]);

      const { data, text } = await run({
        zones: ['PZZ131', 'WAZ999', 'NDZ040', 'WAZ998'],
        ...window,
      });

      expect(data.alerts).toHaveLength(1);
      expect(data.notice).toBe(`${unknownNotice('WAZ999', 'WAZ998')} ${COUNTY_GAP_BESIDE}`);
      expect(text).toContain(`> ${data.notice}`);
      expect(paths(requests)).toEqual([path, '/zones']);
      expect(requests[1]!.searchParams.get('id')).toBe('WAZ999,NDZ040,WAZ998');
    },
  );

  it.each(MODES)(
    'adds no notice on an %s search whose unnamed zones are all real',
    async (_mode, window) => {
      serveNws([alertFor('urn:test:gale', ['PZZ131'])]);

      const { data } = await run({ zones: ['PZZ131', 'WAZ315', 'WAC033'], ...window });

      expect(data.alerts).toHaveLength(1);
      expect(data).not.toHaveProperty('notice');
    },
  );

  it.each(MODES)(
    'says which codes an %s search could not check beside the alerts it returned',
    async (_mode, window) => {
      serveNws([alertFor('urn:test:gale', ['PZZ131'])], () => jsonResponse({}));

      const { data } = await run({ zones: ['PZZ131', 'PZZ135', 'WAZ999'], ...window });

      expect(data.alerts).toHaveLength(1);
      expect(data.notice).toBe(`${uncheckedNotice('PZZ135', 'WAZ999')} ${COUNTY_GAP_BESIDE}`);
    },
  );

  it.each(MODES)(
    'never says a county has no alert on an %s search whose alert names only the forecast zones in it',
    async (_mode, window) => {
      // NWS answers a county search with the alerts for the forecast zones in the county, as
      // served 2026-12-15 for MEC009; `serveNws` matches by named code and cannot show that.
      mockFetch.mockImplementation(async (input) =>
        new URL(String(input)).pathname === '/zones'
          ? jsonResponse({}, 403)
          : jsonResponse({ features: [alertFor('urn:test:wind', ['MEZ029', 'MEZ030'])] }),
      );

      const { data, text } = await run({ zones: ['MEC009', 'WAZ999'], ...window });

      expect(data.alerts).toHaveLength(1);
      expect(data.notice).toBe(
        `Zone codes MEC009, WAZ999 could not be checked against the NWS zone list, and NWS gives no sign when it has no zone with a code: if no alert here covers one of them, that may mean a wrong code, not an all-clear. An alert that covers a county can name only the forecast zones in it. Search again in a few seconds to check them. ${COUNTY_GAP_BESIDE}`,
      );
      expect(text).toContain(`> ${data.notice}`);
    },
  );

  it.each([
    ['zones', { zones: ['PZZ131', 'WAZ999'] }, 'zones=PZZ131, WAZ999'],
    ['zone', { zone: 'PZZ131' }, 'zone=PZZ131'],
  ])(
    'never says nothing matched a %s search on a continued page whose alerts are gone, since it checks no code',
    async (_label, args, echo) => {
      serveNws([alertFor('urn:test:1', ['PZZ131'], 1), alertFor('urn:test:2', ['PZZ131'], 2)]);
      const first = await run({ ...args, limit: 1 });
      const requests = serveNws();

      const { data, text } = await run({ cursor: first.data.nextCursor });

      expect(data).toMatchObject({
        alerts: [],
        totalCount: 0,
        notice: `No active alerts were returned for: ${echo}. The alerts earlier pages matched are no longer active. Zone codes are checked on a first page only, so call again with those filters and no cursor before reading this as an all-clear.`,
      });
      expect(text).toContain(`> ${data.notice}`);
      expect(paths(requests)).toEqual(['/alerts/active']);
    },
  );

  it.each([
    [
      'every code is unknown',
      ['WAZ998', 'WAZ999'],
      zoneList,
      unknownNotice('WAZ998', 'WAZ999'),
      unknownNotice('WAZ998', 'WAZ999'),
    ],
    [
      'some codes are unknown',
      ['PZZ131', 'WAZ999', 'PZZ135'],
      zoneList,
      `${unknownNotice('WAZ999')} No active alerts matched: zones=PZZ131, PZZ135. ${ACTIVE_GUIDANCE}`,
      `${unknownNotice('WAZ999')} No alert messages matched: zones=PZZ131, PZZ135, start=${START}. ${WINDOW_GUIDANCE}`,
    ],
    [
      'every code is known',
      ['PZZ131', 'PZZ135'],
      zoneList,
      `No active alerts matched: zones=PZZ131, PZZ135. ${ACTIVE_GUIDANCE}`,
      `No alert messages matched: zones=PZZ131, PZZ135, start=${START}. ${WINDOW_GUIDANCE}`,
    ],
    [
      'no code could be checked',
      ['PZZ131', 'WAZ999'],
      () => jsonResponse({}),
      `${uncheckedNotice('PZZ131', 'WAZ999')} No active alerts were returned for: zones=PZZ131, WAZ999. ${COUNTY_GAP} ${ACTIVE_GUIDANCE}`,
      `${uncheckedNotice('PZZ131', 'WAZ999')} No alert messages were returned for: zones=PZZ131, WAZ999, start=${START}. ${COUNTY_GAP} ${WINDOW_GUIDANCE}`,
    ],
  ] as const)(
    'says what is true of each code when nothing came back and %s',
    async (_label, zones, lookup, activeNotice, windowNotice) => {
      serveNws([], lookup);

      const active = await run({ zones });
      const windowed = await run({ zones, start: START });

      expect(active.data).toMatchObject({ alerts: [], totalCount: 0, notice: activeNotice });
      expect(windowed.data).toMatchObject({ alerts: [], notice: windowNotice });
      // The echo keeps the search as sent, unknown codes included.
      expect(active.data.appliedFilters).toBe(`zones=${zones.join(', ')}`);
      expect(active.text).toContain(`> ${activeNotice}`);
      expect(windowed.text).toContain(`> ${windowNotice}`);
    },
  );

  it('counts a zone named past the active page as named, and leads the paging notice with the unknown code', async () => {
    const requests = serveNws([
      alertFor('urn:test:1', ['PZZ131']),
      alertFor('urn:test:2', ['PZZ135']),
    ]);

    const { data } = await run({ zones: ['PZZ131', 'PZZ135', 'WAZ999'], limit: 1 });

    expect(data).toMatchObject({ shown: 1, totalCount: 2 });
    expect(requests[1]!.searchParams.get('id')).toBe('WAZ999');
    expect(data.notice).toMatch(/Returning 1 of 2 matching alerts\. /);
    expect(data.notice!.startsWith(`${unknownNotice('WAZ999')} Returning 1 of 2`)).toBe(true);
  });

  it.each([
    ['zones on an active', { zones: ['pzz131', 'WAZ999'] }, 'zones=PZZ131, WAZ999'],
    ['areas on an active', { areas: ['pz', 'WA'] }, 'areas=PZ, WA'],
    ['zones on a windowed', { zones: ['pzz131', 'WAZ999'], start: START }, 'zones=PZZ131, WAZ999'],
    ['areas on a windowed', { areas: ['pz', 'WA'], start: START }, 'areas=PZ, WA'],
  ])(
    'continues %s search from nextCursor alone, with no second lookup',
    async (_label, args, echo) => {
      const requests = serveNws([
        alertFor('urn:test:1', ['PZZ131'], 1),
        alertFor('urn:test:2', ['PZZ131'], 2),
      ]);

      const first = await run({ ...args, limit: 1 });
      const searched = requests.length;
      const second = await run({ cursor: first.data.nextCursor });

      expect(first.data.alerts).toMatchObject([{ id: 'urn:test:1' }]);
      expect(second.data.alerts).toMatchObject([{ id: 'urn:test:2' }]);
      expect(second.data.appliedFilters).toBe(first.data.appliedFilters);
      expect(second.data.appliedFilters.startsWith(echo)).toBe(true);
      expect(second.data).not.toHaveProperty('nextCursor');
      expect(second.data).not.toHaveProperty('notice');
      expect(paths(requests.slice(searched))).toEqual([requests[0]!.pathname]);
    },
  );

  it('resumes a 0.13.0 token, which carries no list fields', async () => {
    const requests = serveNws([
      alertFor('urn:test:1', ['PZZ131']),
      alertFor('urn:test:2', ['PZZ131']),
    ]);
    const cursor = Buffer.from(
      '{"offset":1,"limit":1,"filters":{"zone":"PZZ131","status":"Actual"}}',
    ).toString('base64url');

    const { data } = await run({ cursor });

    expect(data.alerts).toMatchObject([{ id: 'urn:test:2' }]);
    expect(data.appliedFilters).toBe('zone=PZZ131');
    expect(requests.map(String)).toEqual([
      'https://api.weather.gov/alerts/active?zone=PZZ131&status=actual',
    ]);
  });

  it.each([
    ['an invalid zone', { zones: ['PZZ131', 'QQZ123'] }],
    ['an invalid area', { areas: ['ZZ'] }],
    ['a list beside its single-code filter', { area: 'WA', areas: ['OR'] }],
    ['more than 400 zones', { zones: Array(401).fill('PZZ131') }],
  ])('refuses a token whose list filters carry %s as invalid_cursor', async (_label, filters) => {
    const requests = serveNws();

    const error = errorOf(await run({ cursor: encodeCursor({ offset: 1, limit: 1, filters }) }));

    expect(error.data?.reason).toBe('invalid_cursor');
    expect(requests).toEqual([]);
  });

  it.each([
    [
      { zones: ['PZZ131', 'QQZ123', 'nope'] },
      'invalid_zone',
      'Invalid zones "QQZ123", "NOPE". Provide a 2-letter state/territory or marine code, then C or Z, then 3 digits (e.g., "WAZ315", "WAC033").',
    ],
    [
      { zones: ['PZZ131', 'WAZ31'] },
      'invalid_zone',
      'Invalid zone "WAZ31". Provide a 2-letter state/territory or marine code, then C or Z, then 3 digits (e.g., "WAZ315", "WAC033").',
    ],
    [
      { areas: ['WA', 'zz', 'Ohio'] },
      'invalid_area_code',
      'Invalid area codes "ZZ", "OHIO". Use a 2-letter US state/territory code (e.g., "WA", "OK", "PR") or marine area code (e.g., "GM").',
    ],
  ])(
    'refuses %j as %s, naming every bad code, before any request',
    async (args, reason, message) => {
      const requests = serveNws();

      const error = errorOf(await run(args));

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason },
        message,
      });
      expect(requests).toEqual([]);
    },
  );

  const LOCATION_FILTERS = {
    area: 'WA',
    areas: ['WA'],
    point: '47.6,-122.3',
    zone: 'WAZ315',
    zones: ['WAZ315'],
    region_type: 'Land',
    region: ['GL'],
  };
  const fields = Object.keys(LOCATION_FILTERS) as (keyof typeof LOCATION_FILTERS)[];

  it.each(fields.flatMap((a, index) => fields.slice(index + 1).map((b) => [a, b] as const)))(
    'refuses %s with %s as mutually exclusive',
    async (a, b) => {
      const requests = serveNws();

      const error = errorOf(await run({ [a]: LOCATION_FILTERS[a], [b]: LOCATION_FILTERS[b] }));

      expect(error.data?.reason).toBe('mutually_exclusive_filters');
      expect(error.message).toBe(
        `Provided ${a}, ${b}; only one of area, areas, point, zone, zones, region_type, or region is allowed.`,
      );
      expect(requests).toEqual([]);
    },
  );

  it.each([
    [{ areas: [] }, 'national (no filters)'],
    [{ zones: [''] }, 'national (no filters)'],
    [{ areas: [' '], zones: ['', '  '] }, 'national (no filters)'],
    [{ area: 'WA', areas: [], zones: [''] }, 'area=WA'],
  ])('reads %j as if the blank lists were omitted', async (args, appliedFilters) => {
    const requests = serveNws();

    const { result, data } = await run(args);

    expect(result.isError).toBeFalsy();
    expect(data.appliedFilters).toBe(appliedFilters);
    expect(paths(requests)).toEqual(['/alerts/active']);
    expect(requests[0]!.searchParams.has('zone')).toBe(false);
  });

  it('advertises each list with its code shape, and only zones with a most', () => {
    const { properties } = z.toJSONSchema(searchAlertsTool.input, { io: 'input' }) as {
      properties: Record<string, unknown>;
    };

    expect(properties.areas).toEqual({
      description: expect.any(String),
      type: 'array',
      items: { type: 'string', pattern: AREA_INPUT_PATTERN.source },
    });
    expect(properties.zones).toEqual({
      description: expect.stringContaining('at most 400'),
      type: 'array',
      maxItems: 400,
      items: { type: 'string', pattern: ZONE_INPUT_PATTERN.source },
    });
  });

  it('takes 400 zones in one request and refuses 401', async () => {
    const codes = Array.from(
      { length: 401 },
      (_, index) => `${index < 200 ? 'WA' : 'OR'}Z${String(index).padStart(3, '0')}`,
    );
    const requests = serveNws();

    const full = await run({ zones: codes.slice(0, 400) });
    const over = errorOf(await run({ zones: codes }));

    expect(full.result.isError).toBeFalsy();
    expect(paths(requests)).toEqual(['/alerts/active', '/zones']);
    for (const [url, param] of [
      [requests[0]!, 'zone'],
      [requests[1]!, 'id'],
    ] as const) {
      expect(url.searchParams.get(param)?.split(',')).toEqual(codes.slice(0, 400));
    }
    expect(over.data?.reason).toBe('invalid_arguments');
  });
});
