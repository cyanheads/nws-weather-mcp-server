/**
 * @fileoverview Shared observation staleness threshold and linear-time raw METAR
 * temperature presence check (issue #123). Does not decode METAR values.
 * @module services/nws/metar-temperature
 */

/** Age beyond which an NWS observation is considered stale (2 hours). */
export const STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000;

/** First `RMK` boundary separating the METAR body from remarks. */
const RMK_SPLIT_RE = /\sRMK(?:\s|$)/;

/**
 * METAR body temperature/dewpoint token (`22/17`, `M01/M02`, `15/`, `M05///`, `M05////`).
 * Bounded quantifiers only: rejects visibility fractions (`1/2SM`, `10/16SM`), RVR
 * (`R04L/2400FT`), slashed temperatures (`////`, `//12`), and runway state groups.
 */
const BODY_TEMP_RE = /(?:^|\s)M?\d{2}\/(?:M?\d{2}|\/{0,3})(?=\s|$)/;

/**
 * METAR remarks high-precision temperature group (`T02500172`, `T1056`).
 * Sign digit `0` (positive) or `1` (negative) followed by tenths of °C, optionally
 * followed by a 4-digit dewpoint group. Bounded quantifiers only.
 */
const REMARKS_T_GROUP_RE = /(?:^|\s)T[01]\d{3}(?:[01]\d{3})?(?=\s|$)/;

/**
 * Whether a station's raw report carries a METAR temperature token in its body
 * (before `RMK`) or a `T`-group in its remarks. Used to retain stations such as
 * `PHNL`, `TJSJ`, `PGUM`, and `KIMT` when NWS leaves `temperature.value` null
 * without decoding the METAR into structured fields.
 */
export function hasRawMetarTemperature(rawMessage: string): boolean {
  if (!rawMessage) return false;
  const rmk = RMK_SPLIT_RE.exec(rawMessage);
  const body = rmk ? rawMessage.slice(0, rmk.index) : rawMessage;
  if (BODY_TEMP_RE.test(body)) return true;
  if (!rmk) return false;
  const remarks = rawMessage.slice(rmk.index + rmk[0].length);
  return remarks.length > 0 && REMARKS_T_GROUP_RE.test(remarks);
}
