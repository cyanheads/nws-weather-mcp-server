/**
 * @fileoverview Contract tests for nws_get_observation_history (issue #26). Every
 * case runs the real tool definition and the real NWS service through
 * `runToolContract` over a strict fetch fake, so station-ID validation, the
 * station-first classification, the time-window validator, the tool-owned cursor,
 * and both client surfaces are exercised with nothing below the tool mocked.
 * @module tests/tools/get-observation-history
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  type FetchMockHarness,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { encodeCursor } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatTimestamp } from '@/mcp-server/tools/format-utils.js';
import { observationFeature, stationInfoResponse } from '../fixtures/nws-responses.js';
import { recordCounters } from '../helpers/counter-recorder.js';

const API = 'https://api.weather.gov';
const STATION_URL = `${API}/stations/KSEA`;
const LIST_PATH = '/stations/KSEA/observations';

type HistoryTool =
  typeof import('@/mcp-server/tools/definitions/get-observation-history.tool.js')['getObservationHistoryTool'];
type Result = Awaited<ReturnType<typeof runToolContract>>;
type Observation = { timestamp: string; [key: string]: unknown };
type Success = {
  stationId: string;
  stationName: string;
  timeZone: string | null;
  observations: Observation[];
  shown: number;
  truncated?: boolean;
  cap?: number;
  nextCursor?: string;
  notice?: string;
  requestedLimit?: number;
  effectiveLimit?: number;
};
type ErrorEnvelope = {
  code: number;
  data?: { reason?: string; recovery?: { hint?: string }; [key: string]: unknown };
  message: string;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/geo+json' },
  });
}

/** `count` observation timestamps five minutes apart, newest first, in NWS's `+00:00` form. */
function history(count: number, newest = Date.UTC(2026, 8, 30, 12, 0, 0)): string[] {
  return Array.from({ length: count }, (_, i) =>
    new Date(newest - i * 5 * 60_000).toISOString().replace('.000Z', '+00:00'),
  );
}

/**
 * Serves /stations/KSEA/observations the way NWS does: newest first, `start`
 * inclusive, `end` exclusive, at most `limit` features. An unknown station would
 * also get a 200 with an empty collection, which `timestamps: []` reproduces.
 */
function observationsRoute(timestamps: readonly string[], overrides: Record<string, unknown> = {}) {
  return {
    match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
    respond: (request: Request) => {
      const params = new URL(request.url).searchParams;
      const start = params.get('start');
      const end = params.get('end');
      const startMs = start ? Date.parse(start) : Number.NEGATIVE_INFINITY;
      const endMs = end ? Date.parse(end) : Number.POSITIVE_INFINITY;
      const page = timestamps
        .filter((ts) => Date.parse(ts) >= startMs && Date.parse(ts) < endMs)
        .slice(0, Number(params.get('limit')));
      return json({ features: page.map((ts) => observationFeature(ts, overrides)) });
    },
  };
}

function stationRoute(body: unknown = stationInfoResponse, status = 200) {
  return { match: STATION_URL, respond: () => json(body, status) };
}

function successOf(result: Result): { data: Success; text: string } {
  expect(result.isError).toBeFalsy();
  return {
    data: result.structuredContent as Success,
    text: result.content.map((block) => (block as { text: string }).text).join('\n'),
  };
}

function errorOf(result: Result): { error: ErrorEnvelope; text: string } {
  expect(result.isError).toBe(true);
  return {
    error: (result.structuredContent as { error: ErrorEnvelope }).error,
    text: result.content.map((block) => (block as { text: string }).text).join('\n'),
  };
}

describe('nws_get_observation_history', () => {
  let tool: HistoryTool;
  let http: FetchMockHarness;
  let origSetTimeout: typeof globalThis.setTimeout;

  /** The observation-list requests made so far, as parsed URLs. */
  const listCalls = () =>
    http.calls.map((c) => new URL(c.request.url)).filter((u) => u.pathname === LIST_PATH);

  beforeEach(async () => {
    vi.resetModules();
    const service = await import('@/services/nws/nws-service.js');
    service.initNwsService();
    ({ getObservationHistoryTool: tool } = await import(
      '@/mcp-server/tools/definitions/get-observation-history.tool.js'
    ));
    // Strict: an unrouted URL rejects, so no test can reach live NWS.
    http = createFetchMock();
    http.install();
    // Retry backoff runs immediately so an exhausted 5xx settles fast.
    origSetTimeout = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', ((fn: () => void) => origSetTimeout(fn, 0)) as typeof setTimeout);
  });

  afterEach(() => {
    http.restore();
    vi.unstubAllGlobals();
  });

  // ---------------------------------------------------------------------------
  // Station ID and station-first classification
  // ---------------------------------------------------------------------------

  describe('station_id', () => {
    it('trims and uppercases the ID before requesting it', async () => {
      http.route(stationRoute(), observationsRoute(history(3)));

      const { data } = successOf(await runToolContract(tool, { station_id: '  ksea ' }));

      expect(data.stationId).toBe('KSEA');
      expect(http.calls.map((c) => new URL(c.request.url).pathname).sort()).toEqual([
        '/stations/KSEA',
        '/stations/KSEA/observations',
      ]);
    });

    it.each(['../KSEA', 'K/SEA', 'KS EA', 'KSEA%2F', '.'])(
      'fails %j as station_not_found with no request',
      async (stationId) => {
        const { error, text } = errorOf(await runToolContract(tool, { station_id: stationId }));

        expect(error.code).toBe(JsonRpcErrorCode.NotFound);
        expect(error.data?.reason).toBe('station_not_found');
        expect(text).toContain(
          `Recovery: ${tool.errors?.find((e) => e.reason === 'station_not_found')?.recovery}`,
        );
        expect(http.calls).toHaveLength(0);
      },
    );

    it('rejects a blank station_id at the schema, since the field is required', async () => {
      const { error } = errorOf(await runToolContract(tool, { station_id: '   ' }));

      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(http.calls).toHaveLength(0);
    });

    it('classifies an unknown station as station_not_found even though its observation list is 200 empty', async () => {
      http.route(
        { match: `${API}/stations/KZZQ`, respond: () => json({}, 404) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === '/stations/KZZQ/observations',
          respond: () => json({ features: [] }),
        },
      );

      const { error } = errorOf(await runToolContract(tool, { station_id: 'KZZQ' }));

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('station_not_found');
      expect(error.data?.recovery?.hint).toBe(
        tool.errors?.find((e) => e.reason === 'station_not_found')?.recovery,
      );
      expect(http.calls).toHaveLength(2);
    });

    it('prefers station_not_found when the station record 404s and the list fails too', async () => {
      http.route(
        { match: STATION_URL.replace('KSEA', 'KZZQ'), respond: () => json({}, 404) },
        {
          match: (request: Request) => new URL(request.url).pathname.endsWith('/observations'),
          respond: () => json({ status: 500 }, 500),
        },
      );

      const { error } = errorOf(await runToolContract(tool, { station_id: 'KZZQ' }));

      expect(error.data?.reason).toBe('station_not_found');
    });

    it('surfaces an exhausted list outage as ServiceUnavailable with no declared reason', async () => {
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () => json({ status: 503 }, 503),
      });

      const { error } = errorOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(error.data?.reason).toBeUndefined();
      // One first attempt plus the two retries.
      expect(listCalls()).toHaveLength(3);
    });

    it.each(['SEA', 'sea', ' sea '])(
      'surfaces KSEA suggestion and recovery hint on both surfaces for 3-letter %j (issue #94)',
      async (stationId) => {
        const kseaHint =
          'Retry with station_id "KSEA", or use nws_find_stations to discover valid station IDs near a coordinate.';
        http.route(
          { match: `${API}/stations/SEA`, respond: () => json({}, 404) },
          {
            match: (request: Request) =>
              new URL(request.url).pathname === '/stations/SEA/observations',
            respond: () => json({ features: [] }),
          },
          stationRoute(),
        );

        const { error, text } = errorOf(await runToolContract(tool, { station_id: stationId }));

        expect(error.code).toBe(JsonRpcErrorCode.NotFound);
        expect(error.message).toBe(
          "Station 'SEA' not found. Did you mean KSEA (Seattle, Seattle-Tacoma International Airport)?",
        );
        expect(error.data?.reason).toBe('station_not_found');
        expect(error.data?.recovery?.hint).toBe(kseaHint);
        expect(text).toContain(
          "Station 'SEA' not found. Did you mean KSEA (Seattle, Seattle-Tacoma International Airport)?",
        );
        expect(text).toContain(`Recovery: ${kseaHint}`);
      },
    );

    it('omits parentheses when K{id} station metadata has blank name (issue #94)', async () => {
      http.route(
        { match: `${API}/stations/SEA`, respond: () => json({}, 404) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === '/stations/SEA/observations',
          respond: () => json({ features: [] }),
        },
        stationRoute({ properties: { stationIdentifier: 'KSEA', name: '  ' } }),
      );

      const { error, text } = errorOf(await runToolContract(tool, { station_id: 'SEA' }));

      expect(error.message).toBe("Station 'SEA' not found. Did you mean KSEA?");
      expect(text).toContain("Station 'SEA' not found. Did you mean KSEA?");
      expect(text).not.toContain('()');
    });

    it('degrades to default contract recovery when K{id} misses or errors (issue #94)', async () => {
      const defaultRecovery = tool.errors?.find((e) => e.reason === 'station_not_found')?.recovery;
      http.route(
        { match: `${API}/stations/ANC`, respond: () => json({}, 404) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === '/stations/ANC/observations',
          respond: () => json({ features: [] }),
        },
        { match: `${API}/stations/KANC`, respond: () => json({}, 404) },
      );

      const { error, text } = errorOf(await runToolContract(tool, { station_id: 'ANC' }));

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.message).toBe("Station 'ANC' not found.");
      expect(error.data?.reason).toBe('station_not_found');
      expect(error.data?.recovery?.hint).toBe(defaultRecovery);
      expect(text).toContain(`Recovery: ${defaultRecovery}`);
      expect(text).not.toContain('Did you mean');
    });

    it.each(['123', 'S43'])('never probes K{id} for non-3-letter %j (issue #94)', async (id) => {
      const defaultRecovery = tool.errors?.find((e) => e.reason === 'station_not_found')?.recovery;
      http.route(
        { match: `${API}/stations/${id}`, respond: () => json({}, 404) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === `/stations/${id}/observations`,
          respond: () => json({ features: [] }),
        },
      );

      const { error } = errorOf(await runToolContract(tool, { station_id: id }));

      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.data?.reason).toBe('station_not_found');
      expect(error.data?.recovery?.hint).toBe(defaultRecovery);
      expect(http.calls).toHaveLength(2);
    });

    it('skips K{id} probe on primary 5xx and degrades on probe 5xx (issue #94)', async () => {
      const defaultRecovery = tool.errors?.find((e) => e.reason === 'station_not_found')?.recovery;
      http.route(
        { match: `${API}/stations/SEA`, respond: () => json({}, 503) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === '/stations/SEA/observations',
          respond: () => json({ features: [] }),
        },
      );

      const primary = errorOf(await runToolContract(tool, { station_id: 'SEA' }));
      expect(primary.error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(http.calls.some((c) => c.request.url.endsWith('/stations/KSEA'))).toBe(false);

      http.restore();
      http = createFetchMock([
        { match: `${API}/stations/SEA`, respond: () => json({}, 404) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === '/stations/SEA/observations',
          respond: () => json({ features: [] }),
        },
        { match: `${API}/stations/KSEA`, respond: () => json({}, 500) },
      ]);
      http.install();

      const degraded = errorOf(await runToolContract(tool, { station_id: 'SEA' }));
      expect(degraded.error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(degraded.error.message).toBe("Station 'SEA' not found.");
      expect(degraded.error.data?.recovery?.hint).toBe(defaultRecovery);
    });

    it('propagates RequestCancelled when caller aborts during K{id} probe (issue #94)', async () => {
      const controller = new AbortController();
      http.route(
        { match: `${API}/stations/SEA`, respond: () => json({}, 404) },
        {
          match: (request: Request) =>
            new URL(request.url).pathname === '/stations/SEA/observations',
          respond: () => json({ features: [] }),
        },
        {
          match: `${API}/stations/KSEA`,
          respond: (request: Request) =>
            new Promise<Response>((_resolve, reject) => {
              request.signal.addEventListener('abort', () => {
                reject(request.signal.reason ?? new DOMException('Aborted', 'AbortError'));
              });
              controller.abort(new DOMException('Caller disconnected', 'AbortError'));
            }),
        },
      );

      const { error } = errorOf(
        await runToolContract(
          tool,
          { station_id: 'SEA' },
          { context: { signal: controller.signal } },
        ),
      );
      expect(error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    });
  });

  // ---------------------------------------------------------------------------
  // Time window
  // ---------------------------------------------------------------------------

  describe('invalid_time_window', () => {
    it.each([
      ['end', '2026-02-30T00:00:00Z', 'Feb 30, which Date rolls to Mar 2'],
      ['end', '2027-02-29T00:00:00Z', 'Feb 29 outside a leap year'],
      ['start', '2026-13-01T00:00:00Z', 'month 13'],
      ['start', '2026-04-31T00:00:00Z', 'Apr 31'],
      ['start', '2026-09-30T24:00:00Z', 'hour 24'],
      ['end', '2026-09-30T10:60:00Z', 'minute 60'],
      ['end', '2026-09-30T10:00:60Z', 'second 60'],
      ['start', '2026-09-30', 'a date with no time'],
      ['start', '2026-09-30T10:00Z', 'a time with no seconds'],
      ['start', '2026-09-30T10:00:00', 'no offset'],
      [
        'start',
        '2026-09-30T10:00:00.1234567Z',
        'seven fractional-second digits, past the six NWS takes',
      ],
      ['end', '2026-09-30T10:00:00+24:00', 'offset hour 24'],
      ['end', '2026-09-30T10:00:00+05:60', 'offset minute 60'],
      ['end', 'yesterday', 'free text'],
    ])('rejects %s %j (%s) with no request', async (field, value) => {
      const { error, text } = errorOf(
        await runToolContract(tool, { station_id: 'KSEA', [field]: value }),
      );
      const hint = tool.errors?.find((e) => e.reason === 'invalid_time_window')?.recovery;

      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data?.reason).toBe('invalid_time_window');
      expect(error.data?.recovery?.hint).toBe(hint);
      expect(error.message).toContain(`${field} "${value}"`);
      expect(text).toContain(`Recovery: ${hint}`);
      expect(http.calls).toHaveLength(0);
    });

    it.each([
      ['equal instants', '2026-09-30T10:00:00Z', '2026-09-30T10:00:00+00:00'],
      ['start after end', '2026-09-30T11:00:00Z', '2026-09-30T10:00:00Z'],
      // 10:00-07:00 is 17:00Z, after the 12:00Z end, though its wall clock reads earlier.
      ['start after end once offsets apply', '2026-09-30T10:00:00-07:00', '2026-09-30T12:00:00Z'],
    ])('rejects %s with no request', async (_label, start, end) => {
      const { error } = errorOf(await runToolContract(tool, { station_id: 'KSEA', start, end }));

      expect(error.data?.reason).toBe('invalid_time_window');
      expect(error.message).toContain('is not before end');
      expect(http.calls).toHaveLength(0);
    });

    it.each([
      ['a leap day', '2028-02-29T00:00:00Z', '2028-03-01T00:00:00Z'],
      ['fractional seconds', '2026-09-30T10:00:00.5Z', '2026-09-30T10:00:00.500001Z'],
      [
        'an offset window whose wall clocks look inverted',
        '2026-09-30T12:00:00+05:00',
        '2026-09-30T08:00:00Z',
      ],
    ])('accepts %s and sends both values upstream verbatim', async (_label, start, end) => {
      http.route(stationRoute(), observationsRoute([]));

      successOf(await runToolContract(tool, { station_id: 'KSEA', start, end }));

      const [call] = listCalls();
      expect(call?.searchParams.get('start')).toBe(start);
      expect(call?.searchParams.get('end')).toBe(end);
    });
  });

  describe('blank optionals (issue #46)', () => {
    it.each([
      ['empty strings', ''],
      ['whitespace', '   '],
    ])('treats %s in start, end, and cursor as omitted', async (_label, blank) => {
      http.route(stationRoute(), observationsRoute(history(3)));

      const { data } = successOf(
        await runToolContract(tool, {
          station_id: 'KSEA',
          start: blank,
          end: blank,
          cursor: blank,
          limit: 2,
        }),
      );

      expect(data.observations).toHaveLength(2);
      // One past the page size, so the extra record says whether older ones remain.
      expect(Object.fromEntries(listCalls()[0]!.searchParams)).toEqual({ limit: '3' });
    });
  });

  // ---------------------------------------------------------------------------
  // Paging
  // ---------------------------------------------------------------------------

  describe('continuation', () => {
    /** Follows nextCursor from a first call until a page omits it, returning every page. */
    async function walk(first: Record<string, unknown>): Promise<Success[]> {
      const pages: Success[] = [];
      let args: Record<string, unknown> = { station_id: 'KSEA', ...first };
      for (let guard = 0; guard < 20; guard += 1) {
        const { data } = successOf(await runToolContract(tool, args as { station_id: string }));
        pages.push(data);
        if (!data.nextCursor) return pages;
        args = { station_id: 'KSEA', cursor: data.nextCursor };
      }
      throw new Error('continuation did not terminate');
    }

    it('walks three pages with no gap or overlap and ends on a short page', async () => {
      const all = history(13);
      http.route(stationRoute(), observationsRoute(all));

      const pages = await walk({ limit: 5 });
      const seen = pages.flatMap((p) => p.observations.map((o) => o.timestamp));

      expect(pages.map((p) => p.observations.length)).toEqual([5, 5, 3]);
      expect(seen).toEqual(all);
      expect(new Set(seen).size).toBe(seen.length);
      expect(pages.map((p) => p.shown)).toEqual([5, 5, 3]);
      expect(pages.map((p) => p.truncated)).toEqual([true, true, undefined]);
      expect(pages.map((p) => p.cap)).toEqual([5, 5, undefined]);
      expect(pages[2]!.notice).toBeUndefined();

      // Each request asks for one past the page size and moves end to the previous page's oldest.
      const ends = listCalls().map((u) => u.searchParams.get('end'));
      expect(ends).toEqual([null, all[4], all[9]]);
      expect(listCalls().map((u) => u.searchParams.get('limit'))).toEqual(['6', '6', '6']);
    });

    it('ends on a full final page in two list requests, with no empty third page', async () => {
      const all = history(10);
      http.route(stationRoute(), observationsRoute(all));

      const pages = await walk({ limit: 5 });

      expect(pages.map((p) => p.observations.length)).toEqual([5, 5]);
      expect(pages.flatMap((p) => p.observations.map((o) => o.timestamp))).toEqual(all);
      const last = pages[1]!;
      expect(last.nextCursor).toBeUndefined();
      expect(last.truncated).toBeUndefined();
      expect(last.cap).toBeUndefined();
      expect(last.notice).toBeUndefined();
      expect(listCalls()).toHaveLength(2);
    });

    it('returns a window holding exactly limit observations with no cursor, no truncation, and no notice', async () => {
      const all = history(5);
      http.route(stationRoute(), observationsRoute(all));

      const { data, text } = successOf(
        await runToolContract(tool, { station_id: 'KSEA', limit: 5 }),
      );

      expect(data.observations.map((o) => o.timestamp)).toEqual(all);
      expect(data.shown).toBe(5);
      expect(data).not.toHaveProperty('truncated');
      expect(data).not.toHaveProperty('cap');
      expect(data).not.toHaveProperty('nextCursor');
      expect(data).not.toHaveProperty('notice');
      expect(text).not.toContain('Next Cursor');
      expect(text).not.toContain('Page Full');
      expect(listCalls()).toHaveLength(1);
      expect(listCalls()[0]!.searchParams.get('limit')).toBe('6');
    });

    it('holds a limit + 1 window to limit, discloses it on both surfaces, and continues to the last one', async () => {
      const all = history(6);
      http.route(stationRoute(), observationsRoute(all));

      const first = successOf(await runToolContract(tool, { station_id: 'KSEA', limit: 5 }));

      const guidance = `Returned 5 observations, the page limit; older observations remain in this window. Pass nextCursor back as cursor to continue from before ${all[4]}.`;
      expect(first.data.observations.map((o) => o.timestamp)).toEqual(all.slice(0, 5));
      expect(first.data).toMatchObject({ shown: 5, truncated: true, cap: 5 });
      expect(first.data.nextCursor).toEqual(expect.any(String));
      expect(first.data.notice).toBe(guidance);
      expect(first.text).toContain(`**Next Cursor:** \`${first.data.nextCursor}\``);
      expect(first.text).toContain('**Page Full:** true');
      expect(first.text).toContain('**Page Limit:** 5');
      expect(first.text).toContain(guidance);

      const second = successOf(
        await runToolContract(tool, { station_id: 'KSEA', cursor: first.data.nextCursor! }),
      );

      expect(second.data.observations.map((o) => o.timestamp)).toEqual([all[5]]);
      expect(second.data).not.toHaveProperty('nextCursor');
      expect(second.data).not.toHaveProperty('truncated');
      expect(second.data).not.toHaveProperty('notice');
      const [, call] = listCalls();
      expect(Object.fromEntries(call!.searchParams)).toEqual({ limit: '6', end: all[4] });
    });

    it('keeps the empty-continuation notice when the remaining observations aged out', async () => {
      const all = history(4);
      http.route(stationRoute(), observationsRoute(all));
      // A cursor minted when older observations still existed, before NWS dropped them.
      const cursor = encodeCursor({ offset: 0, limit: 5, end: all[3] });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA', cursor }));

      const notice = `No observations remain before ${all[3]} — that is the end of KSEA's history in this window. NWS keeps about the last 7 days of a station's observations.`;
      expect(data.observations).toEqual([]);
      expect(data).not.toHaveProperty('nextCursor');
      expect(data.notice).toBe(notice);
      expect(text).toContain(notice);
    });

    it('carries the first call’s start and limit in the cursor, over any inputs sent with it', async () => {
      const all = history(20);
      const start = all[11]!;
      http.route(stationRoute(), observationsRoute(all));

      const first = successOf(await runToolContract(tool, { station_id: 'KSEA', start, limit: 4 }));
      const second = successOf(
        await runToolContract(tool, {
          station_id: 'KSEA',
          cursor: first.data.nextCursor!,
          // A cursor carries its own window; these apply to the first page only.
          start: '2026-09-01T00:00:00Z',
          end: '2026-02-30T00:00:00Z',
          limit: 50,
        }),
      );

      expect(second.data.observations.map((o) => o.timestamp)).toEqual(all.slice(4, 8));
      // The cursor's own page size, not the limit sent beside it, and no clamp disclosure.
      expect(second.data).not.toHaveProperty('requestedLimit');
      expect(second.data).not.toHaveProperty('effectiveLimit');
      const [, call] = listCalls();
      expect(Object.fromEntries(call!.searchParams)).toEqual({ limit: '5', start, end: all[3] });
    });

    it('stops at a full page whose oldest observation sits on start, with no empty follow-up', async () => {
      const all = history(20);
      http.route(stationRoute(), observationsRoute(all));

      // start = all[11] is inclusive, so the window holds exactly 12 observations.
      const pages = await walk({ start: all[11], limit: 4 });

      expect(pages.map((p) => p.observations.length)).toEqual([4, 4, 4]);
      expect(pages.flatMap((p) => p.observations.map((o) => o.timestamp))).toEqual(
        all.slice(0, 12),
      );
      expect(pages[2]!.nextCursor).toBeUndefined();
      expect(pages[2]!.truncated).toBeUndefined();
      expect(listCalls()).toHaveLength(3);
    });

    it('returns a short first page with no cursor and no notice', async () => {
      http.route(stationRoute(), observationsRoute(history(3)));

      const { data } = successOf(await runToolContract(tool, { station_id: 'KSEA', limit: 5 }));

      expect(data.shown).toBe(3);
      expect(data.nextCursor).toBeUndefined();
      expect(data.truncated).toBeUndefined();
      expect(data.notice).toBeUndefined();
    });

    it('discloses a truncated page on both surfaces, with no clamp for a limit within the cap', async () => {
      const all = history(8);
      http.route(stationRoute(), observationsRoute(all));

      const { data, text } = successOf(
        await runToolContract(tool, { station_id: 'KSEA', limit: 5 }),
      );

      expect(data).toMatchObject({ shown: 5, truncated: true, cap: 5 });
      expect(data.nextCursor).toEqual(expect.any(String));
      expect(data.notice).toContain(`continue from before ${all[4]}`);
      expect(text).toContain(`**Next Cursor:** \`${data.nextCursor}\``);
      expect(text).toContain('**Returned:** 5');
      expect(text).toContain(`continue from before ${all[4]}`);
      // A limit within the cap discloses no clamp: the notice is the continuation alone.
      expect(data).not.toHaveProperty('requestedLimit');
      expect(data).not.toHaveProperty('effectiveLimit');
      expect(data.notice).toBe(
        `Returned 5 observations, the page limit; older observations remain in this window. Pass nextCursor back as cursor to continue from before ${all[4]}.`,
      );
      expect(text).not.toContain('**Requested Limit:**');
      expect(text).not.toContain('**Applied Limit:**');
    });

    /** The hint `decodeCursor` sends for a token it cannot read or whose window is not a safe integer. */
    const DECODER_HINT =
      'Omit cursor to start from the first page, or pass the next-page cursor from the previous response unchanged.';
    /** The hint this tool sends for a token that decodes but that it never mints. */
    const TOOL_HINT =
      'Omit cursor to start from the latest observation, or pass the nextCursor from the previous response unchanged.';
    /** A raw token, for a window `encodeCursor` refuses to mint. */
    const raw = (state: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(state)).toString('base64url');

    it.each([
      ['not base64 JSON', '!!not-a-cursor!!', DECODER_HINT],
      ['a paging cursor with no end', encodeCursor({ offset: 0, limit: 5 }), TOOL_HINT],
      [
        'a calendar-invalid end',
        encodeCursor({ offset: 0, limit: 5, end: '2026-02-30T00:00:00+00:00' }),
        TOOL_HINT,
      ],
      [
        'a start not before end',
        encodeCursor({
          offset: 0,
          limit: 5,
          start: '2026-09-30T12:00:00Z',
          end: '2026-09-30T11:00:00+00:00',
        }),
        TOOL_HINT,
      ],
      [
        'a limit past the cap',
        encodeCursor({ offset: 0, limit: 500, end: '2026-09-30T11:00:00Z' }),
        TOOL_HINT,
      ],
      [
        'a fractional limit',
        raw({ offset: 0, limit: 2.5, end: '2026-09-30T11:00:00Z' }),
        DECODER_HINT,
      ],
      ['a zero limit', raw({ offset: 0, limit: 0, end: '2026-09-30T11:00:00Z' }), DECODER_HINT],
      [
        'a negative limit',
        raw({ offset: 0, limit: -3, end: '2026-09-30T11:00:00Z' }),
        DECODER_HINT,
      ],
      // The tool keys its pages by time and never reads `offset`, but the decoder still checks it.
      [
        'an offset past the safe-integer range',
        raw({ offset: 2 ** 53, limit: 5, end: '2026-09-30T11:00:00Z' }),
        DECODER_HINT,
      ],
    ])(
      'rejects a cursor that is %s as InvalidParams (invalid_cursor) with no request',
      async (_label, cursor, hint) => {
        const { error } = errorOf(await runToolContract(tool, { station_id: 'KSEA', cursor }));

        expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
        expect(error.data?.reason).toBe('invalid_cursor');
        expect(error.data?.recovery?.hint).toBe(hint);
        expect(http.calls).toHaveLength(0);
      },
    );
  });

  // ---------------------------------------------------------------------------
  // Windows that start before NWS's retention (issue #101)
  // ---------------------------------------------------------------------------

  describe('window starting before retention (issue #101)', () => {
    /** The clock every case runs at, and that instant less the 7 days NWS keeps. */
    const NOW = '2026-10-01T00:00:00Z';
    const CUTOFF = '2026-09-24T00:00:00Z';
    const RETENTION = `This window starts before ${CUTOFF}, about as far back as NWS keeps a station's observations (7 days), so observations before then may be missing from it.`;
    const TWO_WEEKS_BACK = '2026-09-17T00:00:00Z';
    const moreRemain = (shown: number, oldest: string) =>
      `Returned ${shown} observations, the page limit; older observations remain in this window. Pass nextCursor back as cursor to continue from before ${oldest}.`;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(NOW));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('returns the rows NWS still has and says earlier ones may be missing, on both surfaces', async () => {
      const all = history(12);
      http.route(stationRoute(), observationsRoute(all));

      const { data, text } = successOf(
        await runToolContract(tool, {
          station_id: 'KSEA',
          start: TWO_WEEKS_BACK,
          end: '2026-09-30T18:00:00Z',
          limit: 499,
        }),
      );

      expect(data.observations.map((o) => o.timestamp)).toEqual(all);
      expect(data).not.toHaveProperty('nextCursor');
      expect(data.notice).toBe(RETENTION);
      expect(text).toContain(RETENTION);
    });

    it('carries the sentence on every page of a walk, beside the continuation guidance', async () => {
      const all = history(23);
      http.route(stationRoute(), observationsRoute(all));

      const pages = [
        successOf(
          await runToolContract(tool, { station_id: 'KSEA', start: TWO_WEEKS_BACK, limit: 10 }),
        ),
      ];
      while (pages.at(-1)!.data.nextCursor) {
        pages.push(
          // The cursor alone: a continued page reads the window's start from it.
          successOf(
            await runToolContract(tool, {
              station_id: 'KSEA',
              cursor: pages.at(-1)!.data.nextCursor!,
            }),
          ),
        );
      }

      const notices = [
        `${RETENTION} ${moreRemain(10, all[9]!)}`,
        `${RETENTION} ${moreRemain(10, all[19]!)}`,
        RETENTION,
      ];
      expect(pages.map((page) => page.data.observations.length)).toEqual([10, 10, 3]);
      expect(pages.map((page) => page.data.notice)).toEqual(notices);
      for (const [i, page] of pages.entries()) expect(page.text).toContain(notices[i]);
    });

    it('composes the clamp, the retention sentence, and the continuation guidance in that order', async () => {
      const all = history(600);
      http.route(stationRoute(), observationsRoute(all));

      const { data, text } = successOf(
        await runToolContract(tool, { station_id: 'KSEA', start: TWO_WEEKS_BACK, limit: 500 }),
      );

      const notice = `Requested limit 500 exceeds the per-page cap of 499; this page holds up to 499. ${RETENTION} ${moreRemain(499, all[498]!)}`;
      expect(data.notice).toBe(notice);
      expect(text).toContain(notice);
    });

    it.each([
      [
        'a first page',
        { start: TWO_WEEKS_BACK, end: '2026-09-18T00:00:00Z' },
        `No observations from KSEA between ${TWO_WEEKS_BACK} and 2026-09-18T00:00:00Z. NWS keeps about the last 7 days of a station's observations, so move the window inside that range, or omit start and end for the latest.`,
      ],
      [
        'a continued page',
        {
          cursor: encodeCursor({
            offset: 0,
            limit: 5,
            start: TWO_WEEKS_BACK,
            end: '2026-09-18T00:00:00Z',
          }),
        },
        `No observations remain between ${TWO_WEEKS_BACK} and 2026-09-18T00:00:00Z — that is the end of KSEA's history in this window. NWS keeps about the last 7 days of a station's observations.`,
      ],
    ])('names retention once on %s that comes back empty', async (_label, args, notice) => {
      http.route(stationRoute(), observationsRoute(history(5)));

      const { data, text } = successOf(
        await runToolContract(tool, { station_id: 'KSEA', ...args }),
      );

      expect(data.observations).toEqual([]);
      expect(data.notice).toBe(notice);
      expect(text).toContain(notice);
      expect(text).not.toContain('This window starts before');
    });

    it.each([
      ['no start', {}],
      ['a start two days back', { start: '2026-09-29T00:00:00Z' }],
      ['a start exactly 7 days back', { start: CUTOFF }],
      ['an end and no start', { end: '2026-09-30T18:00:00Z' }],
    ])('adds nothing to a page with rows on %s', async (_label, args) => {
      const all = history(12);
      http.route(stationRoute(), observationsRoute(all));

      const whole = successOf(await runToolContract(tool, { station_id: 'KSEA', ...args }));
      const paged = successOf(
        await runToolContract(tool, { station_id: 'KSEA', ...args, limit: 5 }),
      );

      expect(whole.data.observations).toHaveLength(12);
      expect(whole.data).not.toHaveProperty('notice');
      expect(paged.data.notice).toBe(moreRemain(5, all[4]!));
      expect(whole.text + paged.text).not.toContain('This window starts before');
    });
  });

  // ---------------------------------------------------------------------------
  // Oversized limit (issues #53, #88)
  // ---------------------------------------------------------------------------

  describe('limit past the 499-observation cap', () => {
    const CLAMP = 'Requested limit 500 exceeds the per-page cap of 499; this page holds up to 499.';

    it('serves 499, discloses the clamp ahead of the truncation notice on both surfaces, and continues 499 per page', async () => {
      const all = history(1100);
      http.route(stationRoute(), observationsRoute(all));

      const first = successOf(await runToolContract(tool, { station_id: 'KSEA', limit: 500 }));

      expect(first.data.observations).toHaveLength(499);
      expect(first.data).toMatchObject({
        shown: 499,
        truncated: true,
        cap: 499,
        requestedLimit: 500,
        effectiveLimit: 499,
      });
      const notice = `${CLAMP} Returned 499 observations, the page limit; older observations remain in this window. Pass nextCursor back as cursor to continue from before ${all[498]}.`;
      expect(first.data.notice).toBe(notice);
      expect(first.text).toContain(notice);
      expect(first.text).toContain('**Requested Limit:** 500');
      expect(first.text).toContain('**Applied Limit:** 499');

      const second = successOf(
        await runToolContract(tool, { station_id: 'KSEA', cursor: first.data.nextCursor! }),
      );
      const third = successOf(
        await runToolContract(tool, { station_id: 'KSEA', cursor: second.data.nextCursor! }),
      );

      expect(second.data.observations.map((o) => o.timestamp)).toEqual(all.slice(499, 998));
      expect(third.data.observations.map((o) => o.timestamp)).toEqual(all.slice(998));
      expect(third.data).not.toHaveProperty('nextCursor');
      // Continued pages keep the applied 499 and disclose no clamp.
      expect(second.data.notice).toBe(
        `Returned 499 observations, the page limit; older observations remain in this window. Pass nextCursor back as cursor to continue from before ${all[997]}.`,
      );
      expect(third.data).not.toHaveProperty('notice');
      for (const page of [second, third]) {
        expect(page.data).not.toHaveProperty('requestedLimit');
        expect(page.data).not.toHaveProperty('effectiveLimit');
        expect(page.text).not.toContain('per-page cap');
      }
      // One past the page, NWS's own per-request maximum.
      expect(listCalls().map((u) => u.searchParams.get('limit'))).toEqual(['500', '500', '500']);
    });

    it('discloses the clamp alone when the window fits one page', async () => {
      const all = history(30);
      http.route(stationRoute(), observationsRoute(all));

      const { data, text } = successOf(
        await runToolContract(tool, { station_id: 'KSEA', limit: 1_000_000 }),
      );

      expect(data.observations).toHaveLength(30);
      expect(data).not.toHaveProperty('nextCursor');
      expect(data).not.toHaveProperty('truncated');
      expect(data).toMatchObject({ requestedLimit: 1_000_000, effectiveLimit: 499 });
      expect(data.notice).toBe(
        'Requested limit 1000000 exceeds the per-page cap of 499; this page holds up to 499.',
      );
      expect(text).toContain('**Applied Limit:** 499');
      expect(listCalls()[0]!.searchParams.get('limit')).toBe('500');
    });

    it('composes the clamp with the empty-window notice', async () => {
      http.route(stationRoute(), observationsRoute(history(5)));

      const { data } = successOf(
        await runToolContract(tool, {
          station_id: 'KSEA',
          start: '2026-09-01T00:00:00Z',
          end: '2026-09-02T00:00:00Z',
          limit: 500,
        }),
      );

      expect(data.notice).toBe(
        `${CLAMP} No observations from KSEA between 2026-09-01T00:00:00Z and 2026-09-02T00:00:00Z. NWS keeps about the last 7 days of a station's observations, so move the window inside that range, or omit start and end for the latest.`,
      );
    });

    it('serves a limit of exactly 499 with no clamp disclosure, asking NWS for 500', async () => {
      http.route(stationRoute(), observationsRoute(history(30)));

      const { data } = successOf(await runToolContract(tool, { station_id: 'KSEA', limit: 499 }));

      expect(data.observations).toHaveLength(30);
      expect(data).not.toHaveProperty('requestedLimit');
      expect(data).not.toHaveProperty('effectiveLimit');
      expect(data).not.toHaveProperty('notice');
      expect(listCalls()[0]!.searchParams.get('limit')).toBe('500');
    });

    it.each([
      ['0.12.1', 100],
      ['at the cap', 499],
    ])('continues a cursor carrying limit %s (%i) at that limit', async (_label, limit) => {
      const all = history(1100);
      http.route(stationRoute(), observationsRoute(all));
      const cursor = encodeCursor({ offset: 0, limit, end: all[9] });

      const { data } = successOf(await runToolContract(tool, { station_id: 'KSEA', cursor }));

      expect(data.observations.map((o) => o.timestamp)).toEqual(all.slice(10, 10 + limit));
      expect(listCalls()[0]!.searchParams.get('limit')).toBe(String(limit + 1));
    });

    it('counts the clamp under this tool’s name', async () => {
      const recorded = recordCounters();
      http.route(stationRoute(), observationsRoute(history(5)));

      successOf(await runToolContract(tool, { station_id: 'KSEA', limit: 500 }));

      expect(recorded).toEqual([
        {
          name: 'nws.limit.clamped',
          value: 1,
          attributes: { 'mcp.tool.name': 'nws_get_observation_history' },
        },
      ]);
    });

    it.each([
      ['past the safe-integer range', 2 ** 53],
      ['zero', 0],
      ['fractional', 2.5],
    ])('rejects a limit %s as invalid_arguments with no request', async (_label, limit) => {
      const { error } = errorOf(await runToolContract(tool, { station_id: 'KSEA', limit }));

      expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(error.data?.reason).toBe('invalid_arguments');
      expect(http.calls).toHaveLength(0);
    });

    describe('with NWS_CLAMP_LIMITS=false', () => {
      beforeEach(async () => {
        // The tool parses the server config at import, so re-import it under the switch.
        vi.resetModules();
        vi.stubEnv('NWS_CLAMP_LIMITS', 'false');
        const service = await import('@/services/nws/nws-service.js');
        service.initNwsService();
        ({ getObservationHistoryTool: tool } = await import(
          '@/mcp-server/tools/definitions/get-observation-history.tool.js'
        ));
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it('rejects a limit past the cap as invalid_arguments with no request', async () => {
        const { error } = errorOf(await runToolContract(tool, { station_id: 'KSEA', limit: 500 }));

        expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
        expect(error.data?.reason).toBe('invalid_arguments');
        expect(http.calls).toHaveLength(0);
      });

      it('serves a limit of 499 with no clamp fields', async () => {
        http.route(stationRoute(), observationsRoute(history(30)));

        const { data } = successOf(await runToolContract(tool, { station_id: 'KSEA', limit: 499 }));

        expect(data.observations).toHaveLength(30);
        expect(data).not.toHaveProperty('requestedLimit');
        expect(listCalls()[0]!.searchParams.get('limit')).toBe('500');
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Empty windows
  // ---------------------------------------------------------------------------

  describe('empty results', () => {
    it('answers an empty window with success, an empty list, and the retention notice', async () => {
      http.route(stationRoute(), observationsRoute(history(5)));

      const { data, text } = successOf(
        await runToolContract(tool, {
          station_id: 'KSEA',
          start: '2026-09-01T00:00:00Z',
          end: '2026-09-02T00:00:00Z',
        }),
      );

      expect(data.observations).toEqual([]);
      expect(data.shown).toBe(0);
      expect(data.nextCursor).toBeUndefined();
      expect(data.notice).toContain('between 2026-09-01T00:00:00Z and 2026-09-02T00:00:00Z');
      expect(data.notice).toContain('last 7 days');
      expect(text).toContain('No observations in this window.');
      expect(text).toContain('last 7 days');
    });

    it('routes a station with no history at all to nws_find_stations', async () => {
      http.route(stationRoute(), observationsRoute([]));

      const { data } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(data.notice).toContain('nws_find_stations');
    });
  });

  // ---------------------------------------------------------------------------
  // Output shape on both surfaces
  // ---------------------------------------------------------------------------

  describe('output', () => {
    it('rounds each measurement like nws_get_observations and renders one dual-unit row per observation', async () => {
      const [newest, older] = history(2);
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              observationFeature(newest!, {
                temperature: { value: 14.44, unitCode: 'wmoUnit:degC' },
                windGust: { value: 40.7, unitCode: 'wmoUnit:km_h-1' },
                relativeHumidity: { value: 65.2791, unitCode: 'wmoUnit:percent' },
                barometricPressure: { value: 101693.25, unitCode: 'wmoUnit:Pa' },
              }),
              observationFeature(older!),
            ],
          }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));
      const [first] = data.observations;

      expect(first).toMatchObject({
        timestamp: newest,
        textDescription: 'Mostly Cloudy',
        temperatureC: 14.4,
        dewpointC: 8.3,
        windSpeedKmh: 19,
        windDirectionDeg: 200,
        windGustKmh: 41,
        relativeHumidityPct: 65,
        barometricPressurePa: 101693,
        seaLevelPressurePa: 101320,
        visibilityM: 16093,
        cloudLayers: [{ amount: 'BKN', baseM: 1524 }],
        rawMessage: 'KSEA 031153Z 20010KT 10SM BKN050 14/08 A2992 RMK AO2 SLP132 T01440083',
      });

      const rows = text.split('\n').filter((line) => /^\| [A-Z][a-z]{2}, /.test(line));
      expect(rows).toHaveLength(2);
      expect(rows[0]).toBe(
        `| ${formatTimestamp(newest!, 'America/Los_Angeles')} | Mostly Cloudy | 58°F (14.4°C) | 47°F (8.3°C) | 65% | 200° 12 mph (19 km/h), gusts 25 mph (41 km/h) | 30.03 inHg (1017 hPa, 101693 Pa) | 1013.2 hPa (29.92 inHg, 101320 Pa) | 10 mi (16.1 km, 16093 m) | — | — | — | BKN at 1524m (5000 ft) | \`KSEA 031153Z 20010KT 10SM BKN050 14/08 A2992 RMK AO2 SLP132 T01440083\` |`,
      );
      expect(text).toContain(
        '| Time | Conditions | Temperature | Dewpoint | Humidity | Wind | Altimeter | Sea-Level Pressure | Visibility | Heat Index | Wind Chill | Precipitation | Clouds | Raw Report |',
      );
      expect(text).toContain(
        '## Observation History — Seattle, Seattle-Tacoma International Airport (KSEA)',
      );
      expect(text).toContain('**Station time zone:** America/Los_Angeles');
      expect(text).toContain('2 observations, newest first.');
    });

    it('keeps temperatures at one decimal, whole degrees without .0, and °F from the shown °C (issue #64)', async () => {
      // Newest: KPDX 2026-10-23T06:53Z (raw `08/03 … T00830033`, NWS wind chill float).
      // Older: KDEN 2026-10-23T04:25Z, a 5-minute record at whole degrees.
      // Oldest: a negative tenth with an NWS-computed heat index float.
      const [metar, fiveMinute, negative] = history(3);
      const degC = (value: number | null) => ({ value, unitCode: 'wmoUnit:degC' });
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              observationFeature(metar!, {
                temperature: degC(8.3),
                dewpoint: degC(3.3),
                windChill: degC(7.710126527509445),
              }),
              observationFeature(fiveMinute!, { temperature: degC(17), dewpoint: degC(7) }),
              observationFeature(negative!, {
                temperature: degC(-0.4),
                dewpoint: degC(-6.1),
                heatIndex: degC(24.151),
              }),
            ],
          }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(
        data.observations.map((o) => [o.temperatureC, o.dewpointC, o.heatIndexC, o.windChillC]),
      ).toEqual([
        [8.3, 3.3, null, 7.7],
        [17, 7, null, null],
        [-0.4, -6.1, 24.2, null],
      ]);
      const rows = text.split('\n').filter((line) => /^\| [A-Z][a-z]{2}, /.test(line));
      // Temperature, Dewpoint, Heat Index, Wind Chill cells.
      const temps = (row: string) => row.split(' | ').filter((_, i) => [2, 3, 9, 10].includes(i));
      expect(rows.map(temps)).toEqual([
        ['47°F (8.3°C)', '38°F (3.3°C)', '—', '46°F (7.7°C)'],
        ['63°F (17°C)', '45°F (7°C)', '—', '—'],
        ['31°F (-0.4°C)', '21°F (-6.1°C)', '76°F (24.2°C)', '—'],
      ]);
    });

    it('returns 1-, 3-, and 6-hour precipitation in mm, 0 as a trace, and — when none was reported (issue #65)', async () => {
      // Newest: KSLC 2026-10-23T02:54Z (`P0013 60024`). Next: KCOS 2026-10-23T02:54Z
      // (`P0000 60000`, two traces). Next: a dry hourly METAR (the base fixture, all
      // three null). Oldest: a 5-minute record (KDEN 2026-10-23T04:25Z) with the 1- and
      // 6-hour keys absent.
      const [rain, trace, dry, fiveMinute] = history(4);
      const mm = (value: number | null) => ({
        unitCode: 'wmoUnit:mm',
        value,
        qualityControl: value == null ? 'Z' : 'C',
      });
      const {
        precipitationLastHour: _1h,
        precipitationLast6Hours: _6h,
        ...fiveMinuteProperties
      } = observationFeature(fiveMinute!).properties;
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              observationFeature(rain!, {
                precipitationLastHour: mm(3.3),
                precipitationLast3Hours: mm(6.1),
                precipitationLast6Hours: mm(null),
              }),
              observationFeature(trace!, {
                precipitationLastHour: mm(0),
                precipitationLast3Hours: mm(0),
                precipitationLast6Hours: mm(null),
              }),
              observationFeature(dry!),
              { properties: fiveMinuteProperties },
            ],
          }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(
        data.observations.map((o) => [
          o.precipitationLastHourMm,
          o.precipitationLast3HoursMm,
          o.precipitationLast6HoursMm,
        ]),
      ).toEqual([
        [3.3, 6.1, null],
        [0, 0, null],
        [null, null, null],
        [null, null, null],
      ]);
      expect(text).toContain('| Precipitation |');
      const rows = text.split('\n').filter((line) => /^\| [A-Z][a-z]{2}, /.test(line));
      const precipitationCell = (row: string) => row.split(' | ')[11];
      expect(rows.map(precipitationCell)).toEqual([
        '1 h: 0.13 in (3.3 mm), 3 h: 0.24 in (6.1 mm)',
        '1 h: Trace, 3 h: Trace',
        '—',
        '—',
      ]);
    });

    it('keeps a sparse observation null on structuredContent and — in the table, never 0', async () => {
      const [ts] = history(1);
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              {
                properties: {
                  timestamp: ts,
                  // Every measurement omitted, as on a METAR gap.
                },
              },
            ],
          }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(data.observations[0]).toEqual({
        timestamp: ts,
        textDescription: '',
        temperatureC: null,
        dewpointC: null,
        windSpeedKmh: null,
        windDirectionDeg: null,
        windGustKmh: null,
        barometricPressurePa: null,
        seaLevelPressurePa: null,
        visibilityM: null,
        relativeHumidityPct: null,
        heatIndexC: null,
        windChillC: null,
        precipitationLastHourMm: null,
        precipitationLast3HoursMm: null,
        precipitationLast6HoursMm: null,
        cloudLayers: [],
        rawMessage: '',
      });
      // A whole line, so a row with a cell more or fewer cannot match as a prefix.
      expect(text.split('\n')).toContain(
        `| ${formatTimestamp(ts!, 'America/Los_Angeles')} | — | — | — | — | — | — | — | — | — | — | — | — | — |`,
      );
    });

    it('returns the altimeter setting and sea-level pressure in separate columns, — when not reported (issue #80)', async () => {
      // Newest: KLXV 2026-11-11T11:53Z (3,027 m), raw `… A3053 RMK AO2 SLP289 …`, both
      // decoded. Next: KDEN 2026-11-11T11:53Z, raw `… A3028 RMK AO2 SLP223 …`, the
      // altimeter dropped by NWS. Next: a KDEN 5-minute record carrying neither. Oldest:
      // KLXV 2026-11-11T13:10Z, a 5-minute record with the altimeter's exact conversion.
      const [both, seaLevelOnly, neither, altimeterOnly] = history(4);
      const pa = (value: number | null) => ({
        unitCode: 'wmoUnit:Pa',
        value,
        qualityControl: value == null ? 'Z' : 'V',
      });
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              observationFeature(both!, {
                barometricPressure: pa(103390),
                seaLevelPressure: pa(102890),
              }),
              observationFeature(seaLevelOnly!, {
                barometricPressure: pa(null),
                seaLevelPressure: pa(102230),
              }),
              observationFeature(neither!, {
                barometricPressure: pa(null),
                seaLevelPressure: pa(null),
              }),
              observationFeature(altimeterOnly!, {
                barometricPressure: pa(103386.45),
                seaLevelPressure: pa(null),
              }),
            ],
          }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(
        data.observations.map((o) => [o.timestamp, o.barometricPressurePa, o.seaLevelPressurePa]),
      ).toEqual([
        [both, 103390, 102890],
        [seaLevelOnly, null, 102230],
        [neither, null, null],
        [altimeterOnly, 103386, null],
      ]);
      expect(text).toContain('| Wind | Altimeter | Sea-Level Pressure | Visibility |');
      expect(text).not.toContain('| Pressure |');
      const rows = text.split('\n').filter((line) => /^\| [A-Z][a-z]{2}, /.test(line));
      const pressureCells = (row: string) => row.split(' | ').slice(6, 8);
      expect(rows.map(pressureCells)).toEqual([
        ['30.53 inHg (1034 hPa, 103390 Pa)', '1028.9 hPa (30.38 inHg, 102890 Pa)'],
        ['—', '1022.3 hPa (30.19 inHg, 102230 Pa)'],
        ['—', '—'],
        ['30.53 inHg (1034 hPa, 103386 Pa)', '—'],
      ]);
    });

    it('renders a reported gust whose sustained speed is null, and — only when no wind is reported (issue #61)', async () => {
      // Wind groups from KDEN 2026-10-23T04:25Z (a 5-minute record): sustained speed
      // and direction null, gust 44.46 km/h. The second row carries a direction
      // alone, which renders with the sustained speed marked not reported, matching
      // nws_get_observations. A row with no wind component at all renders `—`.
      const [gustOnly, directionOnly, noWind] = history(3);
      const nullWind = { value: null, unitCode: 'wmoUnit:km_h-1', qualityControl: 'Z' };
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              observationFeature(gustOnly!, {
                windSpeed: nullWind,
                windDirection: { value: null, unitCode: 'wmoUnit:degree_(angle)' },
                windGust: { value: 44.46, unitCode: 'wmoUnit:km_h-1', qualityControl: 'S' },
              }),
              observationFeature(directionOnly!, {
                windSpeed: nullWind,
                windDirection: { value: 180, unitCode: 'wmoUnit:degree_(angle)' },
                windGust: nullWind,
              }),
              observationFeature(noWind!, {
                windSpeed: nullWind,
                windDirection: { value: null, unitCode: 'wmoUnit:degree_(angle)' },
                windGust: nullWind,
              }),
            ],
          }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(data.observations[0]).toMatchObject({
        windSpeedKmh: null,
        windDirectionDeg: null,
        windGustKmh: 44,
      });
      expect(data.observations[1]).toMatchObject({
        windSpeedKmh: null,
        windDirectionDeg: 180,
        windGustKmh: null,
      });
      const rows = text.split('\n').filter((line) => /^\| [A-Z][a-z]{2}, /.test(line));
      const windCell = (row: string) => row.split(' | ')[5];
      expect(windCell(rows[0]!)).toBe('sustained not reported, gusts 27 mph (44 km/h)');
      expect(windCell(rows[1]!)).toBe('180°, sustained not reported');
      expect(data.observations[2]).toMatchObject({
        windSpeedKmh: null,
        windDirectionDeg: null,
        windGustKmh: null,
      });
      expect(windCell(rows[2]!)).toBe('—');
    });

    it('renders offset times and "Not available" when the station record has no time zone', async () => {
      const [ts] = history(1);
      http.route(
        stationRoute({ properties: { name: 'No Zone Station' } }),
        observationsRoute([ts!]),
      );

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(data.timeZone).toBeNull();
      expect(data.stationName).toBe('No Zone Station');
      expect(text).toContain('**Station time zone:** Not available');
      // No zone to convert into, so the time renders at its own offset.
      expect(text).toMatch(
        /^\| Wed, Sep 30(,| at) 12:00 PM UTC\+00:00 \(2026-09-30T12:00:00\+00:00\) \|/m,
      );
    });

    it('gives each row the station’s local time and the exact timestamp (issue #99)', async () => {
      const all = ['2026-10-01T02:53:07+00:00', '2026-09-30T18:53:00+00:00'];
      http.route(stationRoute(), observationsRoute(all));

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(data.observations.map((o) => o.timestamp)).toEqual(all);
      expect(text).toMatch(
        /^\| Wed, Sep 30(,| at) 7:53\sPM PDT \(2026-10-01T02:53:07\+00:00\) \|.*\n\| Wed, Sep 30(,| at) 11:53\sAM PDT \(2026-09-30T18:53:00\+00:00\) \|/m,
      );
    });

    it('escapes a timestamp that holds markup once, so the row keeps its cells (issue #99)', async () => {
      // `Date` ignores parenthesized text, so this parses as an ordinary date.
      const hostile = '2026-09-30 (a|b [x](y) <i>)';
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () => json({ features: [observationFeature(hostile)] }),
      });

      const { data, text } = successOf(await runToolContract(tool, { station_id: 'KSEA' }));

      expect(data.observations[0]!.timestamp).toBe(hostile);
      const row = text.split('\n').find((line) => line.includes('2026-09-30 ('))!;
      expect(row).toContain(' (2026-09-30 (a\\|b \\[x\\](y) \\<i>)) |');
      expect(row.slice(1, -1).split(/(?<!\\)\|/)).toHaveLength(14);
    });

    it('returns each raw report verbatim and renders it as one code-span cell, keeping every row at 14 cells (issue #83)', async () => {
      // TJSJ 2026-11-28T00:56Z, then reports built to break out of a cell: a backtick
      // run, pipes (the cell separator) with one already backslashed, HTML and
      // emphasis, a line break before a heading. Then an empty report and an absent key.
      const reports = [
        'TJSJ 280056Z 13003KT 10SM FEW027 27/24 A3003 RMK AO2 SLP168 P0013 T02670244 $',
        'A ``B`` C',
        'a|b \\| c',
        '<b>x</b> *x*',
        'KSEA 1\n# x',
        '',
      ];
      const timestamps = history(reports.length + 1);
      const { rawMessage: _raw, ...absent } = observationFeature(timestamps.at(-1)!).properties;
      http.route(stationRoute(), {
        match: (request: Request) => new URL(request.url).pathname === LIST_PATH,
        respond: () =>
          json({
            features: [
              ...reports.map((rawMessage, i) => observationFeature(timestamps[i]!, { rawMessage })),
              { properties: absent },
            ],
          }),
      });

      const { data, text } = successOf(
        await runToolContract(tool, { station_id: 'KSEA', limit: 10 }),
      );

      expect(data.observations.map((o) => o.rawMessage)).toEqual([...reports, '']);
      const rows = text.split('\n').filter((line) => /^\| [A-Z][a-z]{2}, /.test(line));
      expect(rows).toHaveLength(7);
      /** A row's cells as a GFM table splits them: at each `|` no backslash precedes. */
      const cells = (row: string) =>
        row
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((cell) => cell.trim());
      expect(rows.map((row) => cells(row).length)).toEqual(Array(7).fill(14));
      expect(rows.map((row) => cells(row).at(-1))).toEqual([
        '`TJSJ 280056Z 13003KT 10SM FEW027 27/24 A3003 RMK AO2 SLP168 P0013 T02670244 $`',
        '```A ``B`` C```',
        '`a\\|b \\\\| c`',
        '`<b>x</b> *x*`',
        '`KSEA 1 # x`',
        '—',
        '—',
      ]);
    });
  });
});
