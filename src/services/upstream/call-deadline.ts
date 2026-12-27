/**
 * @fileoverview Shared call deadline for multi-hop NWS API paths. Bounds every hop,
 * attempt, body read, and retry backoff under one 55-second budget so the server
 * returns a structured Timeout before the 60-second MCP client timeout fires.
 * @module services/upstream/call-deadline
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, timeout } from '@cyanheads/mcp-ts-core/errors';

/** Shared ceiling for chained NWS requests, leaving headroom under the 60-second client timeout. */
export const CALL_DEADLINE_MS = 55_000;

/**
 * Run a multi-hop operation under a single call deadline composed with `ctx.signal`.
 *
 * Passes both the deadline-composed context and the original `callerSignal` so best-effort
 * side reads can distinguish a deadline expiry (degrade) from a caller disconnect (propagate).
 * If a required hop fails with `RequestCancelled` because the deadline fired while the caller
 * is still connected, reclassifies it as `Timeout` (`-32004`) carrying `timeoutMs` and any
 * active hop `url`. Genuine caller cancellations and all other errors propagate untouched.
 */
export async function withCallDeadline<T>(
  ctx: Context,
  run: (deadlineCtx: Context, callerSignal: AbortSignal) => Promise<T>,
  deadlineMs = CALL_DEADLINE_MS,
): Promise<T> {
  const callerSignal = ctx.signal;
  const deadline = AbortSignal.timeout(deadlineMs);
  const deadlineCtx: Context = {
    ...ctx,
    signal: AbortSignal.any([callerSignal, deadline]),
  };

  try {
    return await run(deadlineCtx, callerSignal);
  } catch (error) {
    if (
      !callerSignal.aborted &&
      deadline.aborted &&
      error instanceof McpError &&
      error.code === JsonRpcErrorCode.RequestCancelled
    ) {
      const url =
        typeof error.data?.url === 'string' && error.data.url.length > 0
          ? error.data.url
          : undefined;
      const seconds = deadlineMs / 1000;
      const message = url
        ? `NWS request exceeded the ${seconds}-second call deadline while fetching ${url}. Retry in a few seconds.`
        : `NWS request exceeded the ${seconds}-second call deadline. Retry in a few seconds.`;
      throw timeout(
        message,
        { timeoutMs: deadlineMs, ...(url !== undefined ? { url } : {}) },
        { cause: error },
      );
    }
    throw error;
  }
}
