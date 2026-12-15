/**
 * @fileoverview How far back NWS keeps alert messages and station observations, and
 * the sentence a time window owes when it starts before that.
 * @module mcp-server/tools/retention
 */

import { parseDateTime, utcDateTime } from './date-time.js';

/**
 * NWS keeps alert messages and station observations for a rolling 7 days. Its purge
 * runs behind that mark, so a record from just before it can still be served.
 */
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Where retention stands now, and what it means for one window. */
export interface RetentionCheck {
  /** About the earliest time NWS still keeps, to the second. */
  readonly cutoff: string;
  /** The sentence a window that starts before the cutoff owes; absent for any other. */
  readonly notice?: string | undefined;
}

/**
 * Check a window's `start`, a date-time that already parsed, against NWS's
 * retention. Only a window that reaches past the cutoff loses records silently:
 * NWS returns what it still keeps, with no sign the rest is gone. `kept` names what
 * NWS retains and `lost` what the window may be missing, as the sentence reads them.
 */
export function checkRetention(
  start: string | undefined,
  { kept, lost }: { readonly kept: string; readonly lost: string },
): RetentionCheck {
  // Rounded up to the second, so the cutoff a notice names is the one the check uses.
  const cutoffMs = Math.ceil((Date.now() - RETENTION_MS) / 1000) * 1000;
  const cutoff = utcDateTime(cutoffMs);
  const startMs = start === undefined ? undefined : parseDateTime(start)?.epochMs;
  if (startMs === undefined || startMs >= cutoffMs) return { cutoff };
  return {
    cutoff,
    notice: `This window starts before ${cutoff}, about as far back as NWS keeps ${kept} (7 days), so ${lost} before then may be missing from it.`,
  };
}
