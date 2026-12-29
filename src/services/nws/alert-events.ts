/**
 * @fileoverview Alert event filter normalization, partial matching, retired NWS
 * hazard renames, and whole-word-verified plural resolution against `/alerts/types`.
 * @module services/nws/alert-events
 */

/** Reason a caller event search term was rewritten to a verified NWS event term. */
export type EventRewriteReason = 'plural' | 'retired';

/** One caller event term rewritten to one or more verified NWS event terms. */
export interface EventTermRewrite {
  readonly from: string;
  readonly reason: EventRewriteReason;
  /** Set when a single caller term expands into multiple current NWS terms (e.g. Wind Chill). */
  readonly targets?: readonly string[];
  readonly to: string;
}

/** Result of resolving caller `event` terms against the live `/alerts/types` catalog. */
export interface AlertEventResolution {
  /**
   * Terms to echo in `appliedFilters` and carry in `nextCursor`: rewritten terms
   * replace their inputs, deduplicated case-insensitively in caller order; unmatched
   * terms remain so `appliedFilters` still reflects what was asked.
   */
  readonly effectiveTerms: readonly string[];
  /**
   * Deduplicated matched and rewritten terms (excluding confirmed-unmatched terms)
   * used to re-filter active alerts in memory and echo valid terms on an empty page.
   */
  readonly matchedTerms: readonly string[];
  /**
   * Exact `/alerts/types` names matched by `matchedTerms`, in catalog order, sent
   * to `/alerts` on a windowed search. Empty when every term is unmatched.
   */
  readonly matchedTypes: readonly string[];
  /** Rewrites performed on this pass, in caller order. */
  readonly rewrites: readonly EventTermRewrite[];
  /** Caller terms that matched no NWS event type even after retired/plural checks. */
  readonly unmatched: readonly string[];
}

/**
 * Operational 2024–2025 NWS Hazard Simplification product renames and bare hazard
 * family prefixes. Rewrites apply only when each replacement matches the fetched
 * `/alerts/types` catalog; types still present in `/alerts/types` (e.g. `Lake Effect
 * Snow Warning`) match directly and never reach this table.
 */
const RETIRED_EVENT_RENAMES: ReadonlyMap<string, readonly string[]> = new Map([
  ['wind chill warning', ['Extreme Cold Warning']],
  ['wind chill watch', ['Extreme Cold Watch']],
  ['wind chill advisory', ['Cold Weather Advisory']],
  ['excessive heat warning', ['Extreme Heat Warning']],
  ['excessive heat watch', ['Extreme Heat Watch']],
  ['hard freeze warning', ['Freeze Warning']],
  ['hard freeze watch', ['Freeze Watch']],
  ['wind chill', ['Extreme Cold', 'Cold Weather Advisory']],
  ['excessive heat', ['Extreme Heat']],
  ['hard freeze', ['Freeze']],
]);

/** Shortest plural-stripped candidate accepted against `/alerts/types`. */
const MIN_PLURAL_CANDIDATE_LENGTH = 3;

/** Trim surrounding whitespace and collapse internal whitespace runs to one space. */
export function normalizeEventTerm(term: string): string {
  return term.trim().replace(/\s+/g, ' ');
}

/** Event search terms normalized and lowercased, with blanks dropped. */
export function eventTerms(terms: readonly string[] | undefined): string[] {
  return (terms ?? [])
    .map((term) => normalizeEventTerm(term).toLowerCase())
    .filter((term) => term.length > 0);
}

/** Whether `event` contains a normalized, lowercased search term, case-insensitively. */
export function matchesEventTerm(event: string, lowerTerm: string): boolean {
  return event.toLowerCase().includes(lowerTerm);
}

/** Whether an event name contains any of the normalized, lowercased `terms`. */
export function matchesEventTerms(event: string, lowerTerms: readonly string[]): boolean {
  const normalized = event.toLowerCase();
  return lowerTerms.some((term) => normalized.includes(term));
}

function isWordChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 97 && code <= 122) // a-z
  );
}

/**
 * Whether `lowerType` contains `lowerCandidate` bounded on both sides by a
 * non-alphanumeric character or string edge — equivalent to
 * `(?<![a-z0-9])<candidate>(?![a-z0-9])`, without dynamic regex compilation.
 */
function matchesWholeWord(lowerType: string, lowerCandidate: string): boolean {
  let offset = 0;
  while (offset <= lowerType.length - lowerCandidate.length) {
    const index = lowerType.indexOf(lowerCandidate, offset);
    if (index === -1) return false;
    const beforeOk = index === 0 || !isWordChar(lowerType.charCodeAt(index - 1));
    const afterIndex = index + lowerCandidate.length;
    const afterOk =
      afterIndex === lowerType.length || !isWordChar(lowerType.charCodeAt(afterIndex));
    if (beforeOk && afterOk) return true;
    offset = index + 1;
  }
  return false;
}

/** Whether `lower` ends in `-es` after `ch`, `sh`, `x`, `z`, `s`, or `o`. */
function endsWithEsPlural(lower: string): boolean {
  if (!lower.endsWith('es') || lower.length < 3) return false;
  const before = lower.slice(-4, -2);
  if (before === 'ch' || before === 'sh') return true;
  const prev = lower.charCodeAt(lower.length - 3);
  return prev === 120 || prev === 122 || prev === 115 || prev === 111; // x, z, s, o
}

/**
 * Candidate singular forms of `term` in precedence order: `-ies` → `-y`, then `-s`
 * (excluding `-ss`), then `-es` (after `ch|sh|x|z|s|o`). Ordering `-s` ahead of
 * `-es` yields `Freeze` (not `Freez`) from `Freezes` and `Avalanche` from `Avalanches`.
 */
function pluralCandidates(term: string, lower: string): string[] {
  const candidates: string[] = [];
  if (lower.endsWith('ies')) {
    candidates.push(`${term.slice(0, -3)}${term.endsWith('IES') ? 'Y' : 'y'}`);
  }
  if (lower.endsWith('s') && !lower.endsWith('ss')) {
    candidates.push(term.slice(0, -1));
  }
  if (endsWithEsPlural(lower)) {
    candidates.push(term.slice(0, -2));
  }
  return candidates;
}

/**
 * Resolve caller `event` terms against the fetched `/alerts/types` catalog.
 *
 * A term that already matches at least one catalog name by case-insensitive substring
 * is never rewritten. Otherwise, retired 2024–2025 NWS names (singular or plural)
 * rewrite when their replacement exists in `catalog`, and plurals rewrite when a
 * candidate of length ≥ 3 matches `catalog` at whole-word boundaries; accepted
 * rewrites then filter with normal partial matching. Remaining terms are reported
 * as `unmatched`.
 */
export function resolveAlertEventTerms(
  terms: readonly string[],
  catalog: readonly string[],
): AlertEventResolution {
  const catalogEntries = catalog.map((type) => ({ type, lower: type.toLowerCase() }));
  const canonicalByLower = new Map<string, string>(
    catalogEntries.map(({ type, lower }) => [lower, type]),
  );

  const effectiveTerms: string[] = [];
  const seenEffective = new Set<string>();
  const matchedTerms: string[] = [];
  const seenMatched = new Set<string>();
  const rewrites: EventTermRewrite[] = [];
  const seenRewrites = new Set<string>();
  const unmatched: string[] = [];
  const seenUnmatched = new Set<string>();

  const addEffective = (term: string) => {
    const key = term.toLowerCase();
    if (seenEffective.has(key)) return;
    seenEffective.add(key);
    effectiveTerms.push(term);
  };

  const addMatched = (term: string) => {
    const key = term.toLowerCase();
    if (seenMatched.has(key)) return;
    seenMatched.add(key);
    matchedTerms.push(term);
  };

  for (const rawTerm of terms) {
    const term = normalizeEventTerm(rawTerm);
    if (term.length === 0) continue;
    const lower = term.toLowerCase();

    if (catalogEntries.some(({ lower: typeLower }) => typeLower.includes(lower))) {
      addEffective(term);
      addMatched(term);
      continue;
    }

    const candidates = pluralCandidates(term, lower);

    const retiredKey = [lower, ...candidates.map((candidate) => candidate.toLowerCase())].find(
      (key) => RETIRED_EVENT_RENAMES.has(key),
    );
    const retiredTargets = retiredKey ? RETIRED_EVENT_RENAMES.get(retiredKey) : undefined;
    const verifiedRetired = retiredTargets
      ?.map((target) => {
        const targetLower = target.toLowerCase();
        const exact = canonicalByLower.get(targetLower);
        if (exact !== undefined) return exact;
        return catalogEntries.some(({ lower: typeLower }) => typeLower.includes(targetLower))
          ? target
          : undefined;
      })
      .filter((target): target is string => target !== undefined);
    if (verifiedRetired && verifiedRetired.length > 0) {
      for (const target of verifiedRetired) {
        addEffective(target);
        addMatched(target);
      }
      if (!seenRewrites.has(lower)) {
        seenRewrites.add(lower);
        rewrites.push({
          from: term,
          to: verifiedRetired.join(', '),
          ...(verifiedRetired.length > 1 ? { targets: verifiedRetired } : {}),
          reason: 'retired',
        });
      }
      continue;
    }

    let pluralMatch: string | undefined;
    for (const candidate of candidates) {
      if (candidate.length < MIN_PLURAL_CANDIDATE_LENGTH) continue;
      const candLower = candidate.toLowerCase();
      if (catalogEntries.some(({ lower: typeLower }) => matchesWholeWord(typeLower, candLower))) {
        pluralMatch = canonicalByLower.get(candLower) ?? candidate;
        break;
      }
    }
    if (pluralMatch !== undefined) {
      addEffective(pluralMatch);
      addMatched(pluralMatch);
      if (!seenRewrites.has(lower)) {
        seenRewrites.add(lower);
        rewrites.push({ from: term, to: pluralMatch, reason: 'plural' });
      }
      continue;
    }

    addEffective(term);
    if (!seenUnmatched.has(lower)) {
      seenUnmatched.add(lower);
      unmatched.push(term);
    }
  }

  const matchedLower = matchedTerms.map((term) => term.toLowerCase());
  const matchedTypes =
    matchedLower.length > 0
      ? catalogEntries
          .filter(({ lower: typeLower }) => matchedLower.some((term) => typeLower.includes(term)))
          .map(({ type }) => type)
      : [];

  return {
    effectiveTerms,
    matchedTerms,
    matchedTypes,
    rewrites,
    unmatched,
  };
}
