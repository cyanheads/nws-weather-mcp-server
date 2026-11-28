/**
 * @fileoverview The page-size contract of the paged tools: the `limit` input,
 * whose advertised maximum and strictness follow `NWS_CLAMP_LIMITS`; the clamp
 * that serves a larger first-page `limit` as the cap, discloses it, and counts
 * it; the rejection for a continuation token a tool did not mint; and the one
 * notice a page carries.
 * @module mcp-server/tools/page-limit
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { invalidParams } from '@cyanheads/mcp-ts-core/errors';
import { ATTR_MCP_TOOL_NAME, createCounter, logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';

/** A first page's size, with the disclosure owed when the caller asked for more. */
export interface PageLimit {
  /** Set only when the requested limit exceeded the cap. */
  readonly clamp?: {
    /** The `requestedLimit`/`effectiveLimit` enrichment pair. */
    readonly fields: { readonly effectiveLimit: number; readonly requestedLimit: number };
    /** The sentence that opens the page's notice. */
    readonly notice: string;
  };
  /** The page size to apply: the requested limit, held to the cap. */
  readonly effectiveLimit: number;
}

/** What a paged tool's `limit` input counts and closes with. */
export interface PageLimitInputOptions {
  /** The most one page holds. */
  readonly cap: number;
  /** The page size when the caller omits `limit`. */
  readonly defaultLimit: number;
  /** Tool-specific guidance that closes the description. */
  readonly guidance: string;
  /** What one unit of the limit counts, opening the description (e.g., `'Stations per page'`). */
  readonly subject: string;
}

/**
 * A paged tool's `limit` input. Tool schemas are built at import, before
 * `setup()` parses the server config, so the parts that follow
 * `NWS_CLAMP_LIMITS` read it late: `maximum` and the description are `.meta()`
 * getters, evaluated each time `tools/list` converts the schema, and the strict
 * check runs on each parse. Clamping on (the default), the schema keeps the
 * safe-integer `maximum` that `.int()` emits and takes any larger limit for
 * `clampPageLimit` to serve as the cap. Off, `maximum` is the cap and a larger
 * limit fails the parse, which the framework returns as `-32602`
 * `invalid_arguments`.
 */
export function pageLimitInput({ cap, defaultLimit, guidance, subject }: PageLimitInputOptions) {
  const clampLimits = () => getServerConfig().clampLimits;
  return z
    .number()
    .int()
    .min(1)
    .check((payload) => {
      if (payload.value > cap && !clampLimits()) {
        payload.issues.push({
          code: 'too_big',
          origin: 'number',
          maximum: cap,
          inclusive: true,
          input: payload.value,
        });
      }
    })
    .default(defaultLimit)
    .meta({
      get description() {
        const overCap = clampLimits()
          ? 'A larger limit is served at the cap and reported through requestedLimit and effectiveLimit.'
          : 'A larger limit is rejected.';
        return `${subject} (default ${defaultLimit}, at most ${cap}). ${overCap} ${guidance}`;
      },
      // The meta value replaces the one `.int()` emits, so clamping keeps that safe-integer bound.
      get maximum() {
        return clampLimits() ? Number.MAX_SAFE_INTEGER : cap;
      },
    });
}

/** Every clamp, by tool: how often callers ask for more than one page holds. */
const clampCounter = createCounter(
  'nws.limit.clamped',
  'First-page limits served at the per-page cap instead of as requested',
  '{clamps}',
);

/** Tools whose first clamp in this process has been logged. */
const clampLogged = new Set<string>();

/**
 * Hold a first page's requested `limit` to `cap`, naming the clamp when one
 * applied. Each clamp adds 1 to `nws.limit.clamped` under the tool's name, and
 * the first clamp on each tool in the process writes one info line to the server
 * log. That line goes through `logger`, not `ctx.log`, which also notifies the
 * calling client: a process-wide fact is the operator's, and the caller already
 * reads its own clamp in the page's notice.
 */
export function clampPageLimit(
  requestedLimit: number,
  cap: number,
  toolName: string,
  ctx: Context,
): PageLimit {
  if (requestedLimit <= cap) return { effectiveLimit: requestedLimit };
  clampCounter.add(1, { [ATTR_MCP_TOOL_NAME]: toolName });
  if (!clampLogged.has(toolName)) {
    clampLogged.add(toolName);
    logger.info(
      `${toolName} served limit ${requestedLimit} as its per-page cap of ${cap}. Only a tool's first clamp in this process is logged; nws.limit.clamped counts every clamp.`,
      withExtra(ctx, { toolName, requestedLimit, effectiveLimit: cap }),
    );
  }
  return {
    effectiveLimit: cap,
    clamp: {
      fields: { requestedLimit, effectiveLimit: cap },
      notice: `Requested limit ${requestedLimit} exceeds the per-page cap of ${cap}; this page holds up to ${cap}.`,
    },
  };
}

/** Parameter names a restart hint quotes, rendered as code spans in `content[]`. */
const CURSOR_LITERALS = ['cursor', 'nextCursor'] as const;

/** The longest rejected cursor `data.cursor` echoes whole, as `decodeCursor`'s rejection does. */
const CURSOR_ECHO_MAX = 50;

/**
 * A rejected cursor as its error echoes it, the way `decodeCursor` echoes one
 * (the framework's helper is internal): whole up to 50 characters, past that
 * its first 50 and `...`. The cut ends a unit early rather than split a
 * surrogate pair, since a lone half serializes to an escape strict JSON parsers
 * reject.
 */
function echoCursor(cursor: string): string {
  if (cursor.length <= CURSOR_ECHO_MAX) return cursor;
  const lastUnit = cursor.charCodeAt(CURSOR_ECHO_MAX - 1);
  const end = lastUnit >= 0xd800 && lastUnit <= 0xdbff ? CURSOR_ECHO_MAX - 1 : CURSOR_ECHO_MAX;
  return `${cursor.slice(0, end)}...`;
}

/**
 * The InvalidParams (`invalid_cursor`) a continuation token the tool would never
 * mint fails with; `hint` tells the caller how to restart, in plain text — the
 * parameter names it mentions render as code spans in `content[]`.
 */
export function invalidCursor(cursor: string, hint: string) {
  return invalidParams(
    'Invalid pagination cursor. The cursor may be corrupted or from a different tool.',
    { cursor: echoCursor(cursor), reason: 'invalid_cursor', recovery: { hint } },
    { literals: CURSOR_LITERALS },
  );
}

/** Join the notices a page owes into the one `notice` it carries, in order. */
export function composeNotice(...parts: readonly (string | undefined)[]): string | undefined {
  const text = parts.filter((part) => part).join(' ');
  return text || undefined;
}
