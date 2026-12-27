/**
 * @fileoverview Tests for the request layer shared by every upstream API: 200 bodies that
 * report an error, call-site failure naming, API names in messages, and parse causes.
 * @module tests/services/upstream/json-request
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parsePayload,
  readBestEffort,
  requestJson,
  type UpstreamApi,
} from '@/services/upstream/json-request.js';

const API: UpstreamApi = { name: 'Gauge', accept: 'application/json' };
const URL_A = 'https://upstream.test/a';

const mockFetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('requestJson', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', mockFetch);
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Settle a request whose retries sleep on the fake clock. */
  async function settle(request: Promise<unknown>): Promise<unknown> {
    const settled = request.then(
      (value) => value,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(30_000);
    return settled;
  }

  /** Reads a `{ error: { code } }` body the way an API that always answers 200 needs. */
  const rejectErrorBody = (data: unknown) => {
    const body = z.object({ error: z.object({ code: z.number() }).optional() }).parse(data);
    if (body.error?.code === 503) throw serviceUnavailable('busy');
    if (body.error) throw new McpError(JsonRpcErrorCode.InvalidParams, 'refused');
  };

  it('sends the Accept header of the API it is given and the configured User-Agent', async () => {
    mockFetch.mockResolvedValueOnce(json({ ok: 1 }));
    await expect(settle(requestJson(API, URL_A, createMockContext()))).resolves.toEqual({ ok: 1 });

    const headers = new Headers(mockFetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.get('user-agent')).toContain('nws-weather-mcp-server');
  });

  it('retries a 200 whose body reports a transient failure', async () => {
    mockFetch
      .mockResolvedValueOnce(json({ error: { code: 503 } }))
      .mockResolvedValueOnce(json({ rows: [] }));
    const result = await settle(
      requestJson(API, URL_A, createMockContext(), { assertAnswered: rejectErrorBody }),
    );
    expect(result).toEqual({ rows: [] });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry a 200 whose body reports a refusal', async () => {
    mockFetch.mockImplementation(async () => json({ error: { code: 400 } }));
    const result = await settle(
      requestJson(API, URL_A, createMockContext(), { assertAnswered: rejectErrorBody }),
    );
    expect(result).toMatchObject({ code: JsonRpcErrorCode.InvalidParams, message: 'refused' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('lets the call site name a failure and classifies the ones it leaves alone by status', async () => {
    mockFetch.mockImplementation(async (input) =>
      json({ message: 'no gauge' }, String(input) === URL_A ? 404 : 500),
    );
    const classifyFailure = ({ status, text }: { status: number; text: string }) =>
      status === 404 ? new McpError(JsonRpcErrorCode.NotFound, text) : undefined;

    const named = await settle(requestJson(API, URL_A, createMockContext(), { classifyFailure }));
    expect(named).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: '{"message":"no gauge"}',
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const shared = await settle(
      requestJson(API, 'https://upstream.test/b', createMockContext(), { classifyFailure }),
    );
    expect(shared).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it('names the API in the failures it words itself', async () => {
    mockFetch.mockImplementation(async () => {
      throw new TypeError('fetch failed');
    });
    expect(
      await settle(requestJson(API, URL_A, createMockContext(), { retries: 0 })),
    ).toMatchObject({ message: 'Gauge API unavailable after 1 attempt.', data: { url: URL_A } });

    mockFetch.mockImplementation(async () => new Response('<!DOCTYPE html><html></html>'));
    expect(
      await settle(requestJson(API, URL_A, createMockContext(), { retries: 0 })),
    ).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('Gauge API returned HTML'),
    });

    mockFetch.mockImplementation(async () => new Response('{"rows": ['));
    expect(await settle(requestJson(API, URL_A, createMockContext()))).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      message: 'Gauge API returned invalid JSON.',
    });
  });
});

describe('parsePayload', () => {
  it('keeps the ZodError as the cause and out of the message and data', () => {
    const schema = z.object({ stage: z.number() });
    let thrown: unknown;
    try {
      parsePayload(schema, { stage: 'high' }, 'Gauge response is unusable.', URL_A);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      message: 'Gauge response is unusable.',
      data: { url: URL_A },
    });
    const { cause } = thrown as McpError;
    expect(cause).toBeInstanceOf(z.ZodError);
    expect((cause as z.ZodError).issues[0]?.path).toEqual(['stage']);
  });
});

describe('readBestEffort', () => {
  it('resolves an upstream failure as data and lets a programmer error through', async () => {
    const ctx = createMockContext();
    const failure = serviceUnavailable('down');
    await expect(readBestEffort(ctx, ctx.signal, () => Promise.reject(failure))).resolves.toEqual({
      ok: false,
      error: failure,
    });
    await expect(
      readBestEffort(ctx, ctx.signal, () => Promise.reject(new RangeError('bug'))),
    ).rejects.toThrow('bug');
  });
});
