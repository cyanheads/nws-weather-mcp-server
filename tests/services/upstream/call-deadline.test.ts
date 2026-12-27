/**
 * @fileoverview Unit tests for the shared multi-hop NWS call deadline wrapper.
 * @module tests/services/upstream/call-deadline
 */
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  requestCancelled,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALL_DEADLINE_MS, withCallDeadline } from '@/services/upstream/call-deadline.js';
import { fakeTimeoutSignals } from '../../helpers/fake-timeout-signals.js';

describe('withCallDeadline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fakeTimeoutSignals();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('passes a deadline-composed context and the original caller signal on normal completion', async () => {
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal });
    let seenCallerSignal: AbortSignal | undefined;
    let seenDeadlineSignal: AbortSignal | undefined;

    const result = await withCallDeadline(ctx, async (deadlineCtx, callerSignal) => {
      seenCallerSignal = callerSignal;
      seenDeadlineSignal = deadlineCtx.signal;
      expect(deadlineCtx.requestId).toBe(ctx.requestId);
      expect(deadlineCtx.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(seenCallerSignal).toBe(controller.signal);
    expect(seenDeadlineSignal).not.toBe(controller.signal);
  });

  it('keeps the composed signal live just before the 55-second boundary and aborts at it', async () => {
    const ctx = createMockContext();
    let abortedAt54999 = true;
    let abortedAt55000 = false;

    const result = await withCallDeadline(ctx, async (deadlineCtx) => {
      await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS - 1);
      abortedAt54999 = deadlineCtx.signal.aborted;
      await vi.advanceTimersByTimeAsync(1);
      abortedAt55000 = deadlineCtx.signal.aborted;
      return 'done';
    });

    expect(result).toBe('done');
    expect(abortedAt54999).toBe(false);
    expect(abortedAt55000).toBe(true);
  });

  it('reclassifies RequestCancelled as Timeout with hop url when the 55-second deadline expires', async () => {
    const ctx = createMockContext();
    const hopUrl = 'https://api.weather.gov/stations/KSEA/observations/latest';
    const underlying = requestCancelled('NWS API request cancelled — the caller disconnected.', {
      url: hopUrl,
    });

    const promise = withCallDeadline(ctx, async (deadlineCtx) => {
      await new Promise<void>((_, reject) => {
        deadlineCtx.signal.addEventListener('abort', () => reject(underlying), { once: true });
      });
    });
    const assertion = expect(promise).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      message: `NWS request exceeded the 55-second call deadline while fetching ${hopUrl}. Retry in a few seconds.`,
      data: { timeoutMs: CALL_DEADLINE_MS, url: hopUrl },
      cause: underlying,
    });

    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS);
    await assertion;
  });

  it.each([
    ['no data', undefined],
    ['empty url string', { url: '' }],
    ['non-string url', { url: 42 }],
  ])(
    'reclassifies RequestCancelled as Timeout without url when error has %s',
    async (_label, data) => {
      const ctx = createMockContext();
      const underlying = requestCancelled('NWS API request cancelled.', data);

      const promise = withCallDeadline(ctx, async (deadlineCtx) => {
        await new Promise<void>((_, reject) => {
          deadlineCtx.signal.addEventListener('abort', () => reject(underlying), { once: true });
        });
      });

      let caught: unknown;
      const settled = promise.catch((error) => {
        caught = error;
      });

      await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS);
      await settled;

      expect(caught).toBeInstanceOf(McpError);
      const mcpError = caught as McpError;
      expect(mcpError.code).toBe(JsonRpcErrorCode.Timeout);
      expect(mcpError.message).toBe(
        'NWS request exceeded the 55-second call deadline. Retry in a few seconds.',
      );
      expect(mcpError.data).toEqual({ timeoutMs: CALL_DEADLINE_MS });
      expect(mcpError.cause).toBe(underlying);
    },
  );

  it('honors a custom deadlineMs value', async () => {
    const ctx = createMockContext();
    const url = 'https://api.weather.gov/alerts';

    const promise = withCallDeadline(
      ctx,
      async (deadlineCtx) => {
        await new Promise<void>((_, reject) => {
          deadlineCtx.signal.addEventListener(
            'abort',
            () => reject(requestCancelled('cancelled', { url })),
            { once: true },
          );
        });
      },
      12_000,
    );
    const assertion = expect(promise).rejects.toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      message: `NWS request exceeded the 12-second call deadline while fetching ${url}. Retry in a few seconds.`,
      data: { timeoutMs: 12_000, url },
    });

    await vi.advanceTimersByTimeAsync(12_000);
    await assertion;
  });

  it('preserves RequestCancelled when the caller aborts before the deadline', async () => {
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal });
    const cancelled = requestCancelled('NWS API request cancelled — the caller disconnected.', {
      url: 'https://api.weather.gov/points/47.6,-122.3',
    });

    const promise = withCallDeadline(ctx, async (deadlineCtx) => {
      await new Promise<void>((_, reject) => {
        deadlineCtx.signal.addEventListener('abort', () => reject(cancelled), { once: true });
      });
    });

    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort(new DOMException('Caller disconnected', 'AbortError'));

    await expect(promise).rejects.toBe(cancelled);
  });

  it('never reclassifies RequestCancelled when both caller and deadline are aborted', async () => {
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal });
    const cancelled = requestCancelled('NWS API request cancelled — the caller disconnected.', {
      url: 'https://api.weather.gov/points/47.6,-122.3',
    });

    const promise = withCallDeadline(ctx, async (deadlineCtx) => {
      await new Promise<void>((_, reject) => {
        deadlineCtx.signal.addEventListener(
          'abort',
          () => {
            // Caller also disconnects before the catch runs (e.g. same tick as deadline).
            controller.abort(new DOMException('Caller disconnected', 'AbortError'));
            reject(cancelled);
          },
          { once: true },
        );
      });
    });
    const assertion = expect(promise).rejects.toBe(cancelled);

    await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS);
    await assertion;
  });

  it('preserves RequestCancelled when the caller signal was already aborted on entry', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Already cancelled', 'AbortError'));
    const ctx = createMockContext({ signal: controller.signal });
    const cancelled = requestCancelled('already cancelled', {
      url: 'https://api.weather.gov/points/47.6,-122.3',
    });

    await expect(
      withCallDeadline(ctx, async (deadlineCtx) => {
        expect(deadlineCtx.signal.aborted).toBe(true);
        throw cancelled;
      }),
    ).rejects.toBe(cancelled);
  });

  it.each([
    [
      'ServiceUnavailable',
      serviceUnavailable('upstream 503', { url: 'https://api.weather.gov/x' }),
    ],
    ['NotFound', notFound('missing resource')],
    ['Timeout from an attempt', timeout('attempt timed out', { timeoutMs: 10_000 })],
    ['plain Error', new Error('unexpected failure')],
  ])(
    'propagates non-RequestCancelled %s untouched even after the deadline expires',
    async (_label, error) => {
      const ctx = createMockContext();

      const promise = withCallDeadline(ctx, async (deadlineCtx) => {
        await new Promise<void>((_, reject) => {
          deadlineCtx.signal.addEventListener('abort', () => reject(error), { once: true });
        });
      });
      const assertion = expect(promise).rejects.toBe(error);

      await vi.advanceTimersByTimeAsync(CALL_DEADLINE_MS);
      await assertion;
    },
  );
});
