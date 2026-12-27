/**
 * @fileoverview JSON requests to the keyless public NOAA APIs this server reads: one
 * attempt's timeout and body read, retries around the whole of it, error
 * classification, schema parsing, and deadline-bound optional reads.
 * @module services/upstream/json-request
 */

import type { Context, z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  requestCancelled,
  serializationError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import {
  defaultIsTransient,
  httpErrorFromResponse,
  type Pacer,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';

/** Retries after a request's first attempt, unless the call site asks for fewer. */
export const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 2000;
const REQUEST_TIMEOUT_MS = 10_000;
/**
 * The deadline of an optional side read (the forecast grid, the zone source check),
 * shared across every request, attempt, body read, and backoff inside it.
 */
const BEST_EFFORT_TIMEOUT_MS = 8_000;

/** The API a request goes to, as its errors and logs name it. */
export interface UpstreamApi {
  /** `Accept` header sent with every request. */
  readonly accept: string;
  /** Short name: error messages read "<name> API …" and logs "Retrying <name> request". */
  readonly name: string;
  /**
   * Set for an API with a request limit: every attempt waits its turn in `pacer`, at most
   * `maxWaitMs`, and is shed as `RateLimited` when it can't start by then. A rate limit is
   * then never retried, since the retry would spend the same allowance.
   */
  readonly pacing?: { readonly maxWaitMs: number; readonly pacer: Pacer };
}

/** An upstream answer whose status is not 2xx, with its whole body. */
export interface FailedResponse {
  readonly status: number;
  readonly text: string;
}

export interface JsonRequestOptions {
  /**
   * Throws when a 2xx body reports a failure, for an API that answers an error with
   * status 200. Runs inside the retried attempt, so a transient error is retried.
   */
  readonly assertAnswered?: (data: unknown) => void;
  /**
   * The error for a non-2xx answer the call site can name. Undefined leaves the shared
   * classification by status.
   */
  readonly classifyFailure?: (failure: FailedResponse) => Error | undefined;
  /** Retries after the first attempt. Default `MAX_RETRIES`. */
  readonly retries?: number;
}

const cancelledMessage = (api: UpstreamApi) =>
  `${api.name} API request cancelled — the caller disconnected.`;

/**
 * Narrows the framework's default retry predicate by one case, and defers to it
 * for everything else.
 *
 * `defaultIsTransient` treats any non-`McpError` throw as transient. Every upstream
 * failure path in this module raises an `McpError`, so a throw that is not one
 * is a programmer error here and fails fast rather than burning the retry
 * budget. `TypeError` is the exception: `fetch` raises it for a network-level
 * failure, which is exactly what a retry is for.
 *
 * Composing rather than re-implementing keeps the transient code set and the
 * `data.retryable: false` opt-out (how a 501 arrives) on the framework's side,
 * where they cannot drift out of step with it.
 */
function isRetryable(error: unknown): boolean {
  if (!(error instanceof McpError)) return error instanceof TypeError;
  return defaultIsTransient(error);
}

const isRateLimited = (error: unknown) =>
  error instanceof McpError && error.code === JsonRpcErrorCode.RateLimited;

/** One request attempt: the response and its whole body, both read under the attempt's timeout. */
async function fetchText(
  api: UpstreamApi,
  url: string,
  ctx: Context,
): Promise<{ response: Response; text: string }> {
  const { userAgent } = getServerConfig();
  const signal = AbortSignal.any([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ctx.signal]);

  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': userAgent, Accept: api.accept },
      signal,
    });
    // The attempt's signal also governs the body stream, so a body that stalls past
    // the timeout or outlives the caller fails here and is classified as below.
    return { response, text: await response.text() };
  } catch (error) {
    /**
     * This path does not go through `fetchWithTimeout`, so the framework's own
     * abort classification never runs. A caller that went away is neither a
     * server failure nor a timeout: raising it as `RequestCancelled` keeps it
     * out of `withRetry` and answers the HTTP transport with 499.
     */
    if (ctx.signal.aborted) {
      throw requestCancelled(cancelledMessage(api), { url }, { cause: error });
    }

    const name = error instanceof Error ? error.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw timeout(
        `${api.name} API request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds. Retry in a few seconds.`,
        { url, timeoutMs: REQUEST_TIMEOUT_MS },
        { cause: error },
      );
    }

    throw error;
  }
}

function parseJson(api: UpstreamApi, text: string, url: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    // HTML body usually signals a transient CDN/edge intercept — keep retryable
    // (ServiceUnavailable). Anything else is a real serialization failure.
    const isHtml = /^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text);
    if (isHtml) {
      throw serviceUnavailable(
        `${api.name} API returned HTML instead of JSON. Retry in a few seconds.`,
        { url },
        { cause: error },
      );
    }
    throw serializationError(`${api.name} API returned invalid JSON.`, { url }, { cause: error });
  }
}

/**
 * Fetch JSON with the configured User-Agent, a timeout per attempt, and retries around
 * the request, body read, and parse together. Rejects with an `McpError` for every
 * upstream failure and for a caller that disconnects.
 */
export function requestJson(
  api: UpstreamApi,
  url: string,
  ctx: Context,
  { assertAnswered, classifyFailure, retries = MAX_RETRIES }: JsonRequestOptions = {},
): Promise<unknown> {
  const { pacing } = api;
  let attempts = 0;

  /** One attempt through its classification, so the pacer sees a rate limit as it is thrown. */
  const attempt = async (): Promise<unknown> => {
    const { response, text } = await fetchText(api, url, ctx);

    if (response.ok) {
      const data = parseJson(api, text, url);
      assertAnswered?.(data);
      return data;
    }

    const named = classifyFailure?.({ status: response.status, text });
    if (named) throw named;

    // Body already consumed by `fetchText` — captureBody: false avoids the helper
    // trying to read it again. The helper maps 504 to Timeout and every other 5xx
    // to ServiceUnavailable, both transient, which keeps NWS's well-known 500s
    // (especially grid forecast endpoints) retryable.
    throw await httpErrorFromResponse(response, {
      service: api.name,
      data: { url },
      captureBody: false,
    });
  };

  return withRetry(
    () => {
      attempts += 1;
      if (attempts > 1) {
        ctx.log.info(`Retrying ${api.name} request`, { url, attempt: attempts - 1 });
      }
      return pacing
        ? pacing.pacer.run(attempt, { signal: ctx.signal, maxWaitMs: pacing.maxWaitMs })
        : attempt();
    },
    {
      maxRetries: retries,
      baseDelayMs: RETRY_DELAY_MS,
      maxDelayMs: RETRY_DELAY_MS * Math.max(retries, 1),
      jitter: 0,
      operation: 'requestJson',
      context: requestContextService.createRequestContext({
        operation: 'requestJson',
        parentContext: {
          requestId: ctx.requestId,
          tenantId: ctx.tenantId,
          ...(ctx.auth ? { auth: ctx.auth } : {}),
        },
      }),
      signal: ctx.signal,
      isTransient: (error) => isRetryable(error) && !(pacing && isRateLimited(error)),
    },
  ).catch((error) => {
    /**
     * `withRetry` rejects with the raw abort reason when the caller disconnects
     * during a backoff sleep, so the classification above is bypassed. Without
     * this the DOMException named `AbortError` reads as a `Timeout` downstream.
     */
    if (ctx.signal.aborted && !(error instanceof McpError)) {
      throw requestCancelled(cancelledMessage(api), { url }, { cause: error });
    }

    /**
     * Once retries are spent, `withRetry` re-wraps a non-`McpError` in a plain
     * `Error` that keeps the original as `cause`, so a network `TypeError` is
     * read from there; without it the failure reaches the caller as InternalError.
     */
    const failure =
      error instanceof Error && error.cause instanceof TypeError ? error.cause : error;
    if (error instanceof McpError || !isRetryable(failure)) {
      throw error;
    }

    throw serviceUnavailable(
      `${api.name} API unavailable after ${attempts} attempt${attempts === 1 ? '' : 's'}.`,
      { url, retryAttempts: attempts },
      { cause: error },
    );
  });
}

/**
 * Parse an upstream payload once at the service boundary. Malformed data fails as
 * SerializationError, whose `cause` is the `ZodError` naming the field.
 */
export function parsePayload<S extends z.ZodType>(
  schema: S,
  data: unknown,
  message: string,
  url: string,
): z.infer<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw serializationError(message, { url }, { cause: parsed.error });
  }
  return parsed.data;
}

/** A best-effort side read's outcome: its value, or the failure it was dropped for. */
export type BestEffortRead<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: McpError };

/**
 * Run an optional upstream read beside a call's main answer, under one deadline
 * shared by every request, attempt, body read, and backoff inside `read`.
 * Every upstream failure (unreachable, throttled, refused, timed out, missing,
 * unusable) and the deadline itself resolve `{ ok: false }`, so the call still
 * answers and discloses the gap. A side read's URL comes from upstream data, or the
 * read runs only after the main read answered the same input, so a refusal (a 400
 * or 403) is an upstream fault there, never the caller's. The caller's cancellation
 * and programmer errors propagate.
 *
 * @param ctx - The call's context; its signal may also carry an outer deadline, which
 *   cuts the read like its own.
 * @param callerSignal - The tool call's own signal. Its abort is never absorbed as a
 *   degraded read.
 */
export async function readBestEffort<T>(
  ctx: Context,
  callerSignal: AbortSignal,
  read: (readCtx: Context) => Promise<T>,
): Promise<BestEffortRead<T>> {
  const deadline = AbortSignal.timeout(BEST_EFFORT_TIMEOUT_MS);
  try {
    const value = await read({ ...ctx, signal: AbortSignal.any([ctx.signal, deadline]) });
    return { ok: true, value };
  } catch (error) {
    if (callerSignal.aborted || !(error instanceof McpError)) throw error;
    return { ok: false, error };
  }
}
