/**
 * @fileoverview Tests for `requestJson` on an API with a request limit: every attempt takes
 * a turn in the pacer, and a rate limit is never retried.
 * @module tests/services/upstream/json-request-pacing
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { createPacer, type Pacer } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestJson, type UpstreamApi } from '@/services/upstream/json-request.js';

const URL_A = 'https://upstream.test/a';
const UNPACED: UpstreamApi = { name: 'Gauge', accept: 'application/json' };

const mockFetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
const answer = (body: unknown, status = 200) =>
  mockFetch.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

let pacer: Pacer;
let paced: UpstreamApi;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  pacer = createPacer({
    name: 'test-gauge',
    limits: [{ requests: 3, perMs: 60_000 }],
    cooldown: { baseMs: 30_000, maxMs: 60_000 },
  });
  paced = { ...UNPACED, pacing: { pacer, maxWaitMs: 5_000 } };
});

afterEach(() => {
  pacer.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle(request: Promise<unknown>): Promise<unknown> {
  const settled = request.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(20_000);
  return settled;
}

describe('requestJson on a paced API', () => {
  it('spends one request on a rate limit, where an unpaced API spends three', async () => {
    answer({ message: 'slow down' }, 429);

    expect(await settle(requestJson(paced, URL_A, createMockContext()))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { url: URL_A },
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    mockFetch.mockClear();
    await settle(requestJson(UNPACED, URL_A, createMockContext()));
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('closes the gate on a rate limit, so the next request is shed unsent', async () => {
    answer({ message: 'slow down' }, 429);
    const first = requestJson(paced, URL_A, createMockContext()).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    await first;
    expect(pacer.cooldown.remainingMs).toBe(30_000);

    answer({ ok: true });
    expect(await settle(requestJson(paced, URL_A, createMockContext()))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'pacer_shed', retryAfter: 30 },
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('counts each retry of a failed request against the limit', async () => {
    answer({}, 500);
    expect(await settle(requestJson(paced, URL_A, createMockContext()))).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
    expect(mockFetch).toHaveBeenCalledTimes(3);

    answer({ ok: true });
    expect(await settle(requestJson(paced, URL_A, createMockContext()))).toMatchObject({
      data: { reason: 'pacer_shed' },
    });
  });

  it('waits for a slot that opens in time', async () => {
    answer({ ok: true });
    const wide = { ...paced, pacing: { pacer, maxWaitMs: 60_000 } };
    for (let i = 0; i < 3; i++) await requestJson(wide, URL_A, createMockContext());

    const waiting = requestJson(wide, URL_A, createMockContext());
    await vi.advanceTimersByTimeAsync(59_000);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(waiting).resolves.toEqual({ ok: true });
  });

  it('reports a caller that leaves while queued as a cancellation', async () => {
    answer({ ok: true });
    const wide = { ...paced, pacing: { pacer, maxWaitMs: 60_000 } };
    for (let i = 0; i < 3; i++) await requestJson(wide, URL_A, createMockContext());

    const controller = new AbortController();
    const waiting = requestJson(
      wide,
      URL_A,
      createMockContext({ signal: controller.signal }),
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    expect(await waiting).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      data: { url: URL_A },
    });
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});
