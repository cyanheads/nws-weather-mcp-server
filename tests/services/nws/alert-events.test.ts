/**
 * @fileoverview Unit, exhaustive live-catalog, and linear-time CPU scaling tests for
 * alert event normalization, retired NWS renames, and whole-word-verified plural matching.
 * @module tests/services/nws/alert-events
 */

import { describe, expect, it } from 'vitest';
import {
  eventTerms,
  matchesEventTerm,
  matchesEventTerms,
  normalizeEventTerm,
  resolveAlertEventTerms,
} from '@/services/nws/alert-events.js';
import { alertTypesCatalogResponse } from '../../fixtures/nws-responses.js';

const LIVE_EVENT_TYPES = alertTypesCatalogResponse.eventTypes;

/** Pluralize any NWS catalog event name the way a caller naturally writes it. */
function pluralizeEventName(name: string): string {
  if (name.endsWith('y')) return `${name.slice(0, -1)}ies`;
  if (/(?:ch|sh|x|z|s|o)$/i.test(name)) return `${name}es`;
  return `${name}s`;
}

describe('alert-events normalization and matching', () => {
  it('collapses internal whitespace runs and trims surrounding whitespace', () => {
    expect(normalizeEventTerm('  winter  storm   warning  ')).toBe('winter storm warning');
    expect(normalizeEventTerm('flood\t\n\r\nwarning')).toBe('flood warning');
    expect(normalizeEventTerm('   ')).toBe('');
  });

  it('normalizes, lowercases, and drops blank event terms', () => {
    expect(eventTerms(['  Winter   Storm  Warning ', '', '   ', '\tFlood\nWatch'])).toEqual([
      'winter storm warning',
      'flood watch',
    ]);
    expect(eventTerms(undefined)).toEqual([]);
  });

  it('matches event names case-insensitively by substring', () => {
    expect(matchesEventTerm('Winter Storm Warning', 'winter storm')).toBe(true);
    expect(matchesEventTerm('Winter Storm Warning', 'winter storm warnings')).toBe(false);
    expect(matchesEventTerms('Severe Thunderstorm Warning', ['tornado', 'thunderstorm'])).toBe(
      true,
    );
    expect(matchesEventTerms('Wind Advisory', ['tornado', 'flood'])).toBe(false);
  });
});

describe('resolveAlertEventTerms against all 111 live NWS event types', () => {
  it('matches every one of the 111 live event types directly without rewriting', () => {
    expect(LIVE_EVENT_TYPES).toHaveLength(111);
    for (const eventType of LIVE_EVENT_TYPES) {
      const resolved = resolveAlertEventTerms([eventType], LIVE_EVENT_TYPES);
      expect(resolved.rewrites, eventType).toEqual([]);
      expect(resolved.unmatched, eventType).toEqual([]);
      expect(resolved.effectiveTerms, eventType).toEqual([eventType]);
      expect(resolved.matchedTypes, eventType).toContain(eventType);

      // Whitespace-collapsed variants match directly with zero rewrites.
      const spaced = `  ${eventType.replaceAll(' ', '   ')}  `;
      const resolvedSpaced = resolveAlertEventTerms([spaced], LIVE_EVENT_TYPES);
      expect(resolvedSpaced.rewrites, spaced).toEqual([]);
      expect(resolvedSpaced.unmatched, spaced).toEqual([]);
      expect(resolvedSpaced.effectiveTerms, spaced).toEqual([eventType]);
    }
  });

  it('rewrites all 111 pluralized live event types cleanly to their exact singular type', () => {
    for (const eventType of LIVE_EVENT_TYPES) {
      const plural = pluralizeEventName(eventType);
      const resolved = resolveAlertEventTerms([plural], LIVE_EVENT_TYPES);
      expect(resolved.unmatched, plural).toEqual([]);
      expect(resolved.rewrites, plural).toEqual([
        { from: plural, to: eventType, reason: 'plural' },
      ]);
      expect(resolved.effectiveTerms, plural).toEqual([eventType]);
      expect(resolved.matchedTypes, plural).toContain(eventType);
    }
  });

  it.each([
    ['Wind Chill Warning', 'Extreme Cold Warning'],
    ['Wind Chill Warnings', 'Extreme Cold Warning'],
    ['Wind Chill Watch', 'Extreme Cold Watch'],
    ['Wind Chill Watches', 'Extreme Cold Watch'],
    ['Wind Chill Advisory', 'Cold Weather Advisory'],
    ['Wind Chill Advisories', 'Cold Weather Advisory'],
    ['Excessive Heat Warning', 'Extreme Heat Warning'],
    ['Excessive Heat Warnings', 'Extreme Heat Warning'],
    ['Excessive Heat Watch', 'Extreme Heat Watch'],
    ['Excessive Heat Watches', 'Extreme Heat Watch'],
    ['Hard Freeze Warning', 'Freeze Warning'],
    ['Hard Freeze Warnings', 'Freeze Warning'],
    ['Hard Freeze Watch', 'Freeze Watch'],
    ['Hard Freeze Watches', 'Freeze Watch'],
    ['  wind   chill   advisories  ', 'Cold Weather Advisory'],
  ] as const)('rewrites retired name "%s" to "%s"', (input, expected) => {
    const resolved = resolveAlertEventTerms([input], LIVE_EVENT_TYPES);
    expect(resolved.unmatched).toEqual([]);
    expect(resolved.rewrites).toEqual([
      { from: normalizeEventTerm(input), to: expected, reason: 'retired' },
    ]);
    expect(resolved.effectiveTerms).toEqual([expected]);
    expect(resolved.matchedTypes).toEqual([expected]);
  });

  it('does not rewrite a retired name if its target is absent from the catalog', () => {
    const partialCatalog = ['Tornado Warning', 'Flood Warning'];
    const resolved = resolveAlertEventTerms(['Wind Chill Advisory'], partialCatalog);
    expect(resolved.rewrites).toEqual([]);
    expect(resolved.unmatched).toEqual(['Wind Chill Advisory']);
    expect(resolved.matchedTypes).toEqual([]);
  });

  it.each([
    [
      'Wind Chill',
      ['Extreme Cold', 'Cold Weather Advisory'],
      ['Cold Weather Advisory', 'Extreme Cold Warning', 'Extreme Cold Watch'],
    ],
    [
      'Wind Chills',
      ['Extreme Cold', 'Cold Weather Advisory'],
      ['Cold Weather Advisory', 'Extreme Cold Warning', 'Extreme Cold Watch'],
    ],
    ['Excessive Heat', ['Extreme Heat'], ['Extreme Heat Warning', 'Extreme Heat Watch']],
    ['Excessive Heats', ['Extreme Heat'], ['Extreme Heat Warning', 'Extreme Heat Watch']],
    ['Hard Freeze', ['Freeze'], ['Freeze Warning', 'Freeze Watch']],
    ['Hard Freezes', ['Freeze'], ['Freeze Warning', 'Freeze Watch']],
  ] as const)(
    'rewrites bare retired hazard family "%s" to %j and matches all current catalog types',
    (input, expectedEffective, expectedTypes) => {
      const resolved = resolveAlertEventTerms([input], LIVE_EVENT_TYPES);
      expect(resolved.unmatched).toEqual([]);
      expect(resolved.effectiveTerms).toEqual([...expectedEffective]);
      expect(resolved.matchedTerms).toEqual([...expectedEffective]);
      expect(resolved.matchedTypes).toEqual([...expectedTypes]);
      expect(resolved.rewrites).toEqual([
        {
          from: input,
          to: expectedEffective.join(', '),
          ...(expectedEffective.length > 1 ? { targets: [...expectedEffective] } : {}),
          reason: 'retired',
        },
      ]);
    },
  );

  it.each([
    'Beach Hazards',
    'Hazardous Seas',
    'Hazardous Materials',
    'Lake Effect Snow Warning',
    's',
    'es',
    'ss',
    'tornado',
    'Flood',
  ])('never rewrites "%s", which already matches the catalog directly', (term) => {
    const resolved = resolveAlertEventTerms([term], LIVE_EVENT_TYPES);
    expect(resolved.rewrites).toEqual([]);
    expect(resolved.unmatched).toEqual([]);
    expect(resolved.effectiveTerms).toEqual([term]);
    expect(resolved.matchedTypes.length).toBeGreaterThan(0);
  });

  it.each([
    ['Winter Storm Warnings', 'Winter Storm Warning', ['Winter Storm Warning']],
    ['winter storm warnings', 'Winter Storm Warning', ['Winter Storm Warning']],
    ['Winter Storm Watches', 'Winter Storm Watch', ['Winter Storm Watch']],
    ['Flash Flood Watches', 'Flash Flood Watch', ['Flash Flood Watch']],
    ['Winter Weather Advisories', 'Winter Weather Advisory', ['Winter Weather Advisory']],
    ['Cold Weather Advisories', 'Cold Weather Advisory', ['Cold Weather Advisory']],
    ['Freezes', 'Freeze', ['Freeze Warning', 'Freeze Watch']],
    ['Avalanches', 'Avalanche', ['Avalanche Advisory', 'Avalanche Warning', 'Avalanche Watch']],
    ['Tornadoes', 'Tornado', ['Tornado Warning', 'Tornado Watch']],
    ['Tornados', 'Tornado', ['Tornado Warning', 'Tornado Watch']],
    ['Volcanoes', 'Volcano', ['Volcano Warning']],
    [
      'Emergencies',
      'Emergency',
      ['Child Abduction Emergency', 'Civil Emergency Message', 'Local Area Emergency'],
    ],
  ] as const)(
    'rewrites plural "%s" to "%s" and applies normal partial matching',
    (input, expectedTo, expectedTypes) => {
      const resolved = resolveAlertEventTerms([input], LIVE_EVENT_TYPES);
      expect(resolved.unmatched).toEqual([]);
      expect(resolved.rewrites).toEqual([{ from: input, to: expectedTo, reason: 'plural' }]);
      expect(resolved.effectiveTerms).toEqual([expectedTo]);
      expect(resolved.matchedTypes).toEqual(expectedTypes);
    },
  );

  it('rewrites broad plural words ("Floods", "Watches", "Advisories", "ADVISORIES") cleanly', () => {
    const floods = resolveAlertEventTerms(['Floods'], LIVE_EVENT_TYPES);
    expect(floods.rewrites).toEqual([{ from: 'Floods', to: 'Flood', reason: 'plural' }]);
    expect(floods.matchedTypes).toContain('Flood Warning');
    expect(floods.matchedTypes).toContain('Flash Flood Warning');
    expect(floods.matchedTypes).toContain('Coastal Flood Advisory');

    const watches = resolveAlertEventTerms(['Watches'], LIVE_EVENT_TYPES);
    expect(watches.rewrites).toEqual([{ from: 'Watches', to: 'Watch', reason: 'plural' }]);
    expect(watches.matchedTypes).toHaveLength(23);

    const advisories = resolveAlertEventTerms(['Advisories'], LIVE_EVENT_TYPES);
    expect(advisories.rewrites).toEqual([{ from: 'Advisories', to: 'Advisory', reason: 'plural' }]);
    expect(advisories.matchedTypes).toHaveLength(23);

    const upperAdvisories = resolveAlertEventTerms(['ADVISORIES'], LIVE_EVENT_TYPES);
    expect(upperAdvisories.rewrites).toEqual([
      { from: 'ADVISORIES', to: 'ADVISORY', reason: 'plural' },
    ]);
    expect(upperAdvisories.matchedTypes).toHaveLength(23);
  });

  it.each([
    'gas',
    'his',
    'ties',
    'ches',
    'shes',
    'ies',
    'ins',
    'was',
    'has',
    'its',
    'seass',
    'grass',
    'NotARealHazard',
    'Flibbertigibbets',
    '(a+)+s',
    '[a-z]+es',
    'foo.*ies',
  ])('keeps false-positive or bogus probe "%s" unmatched', (probe) => {
    const resolved = resolveAlertEventTerms([probe], LIVE_EVENT_TYPES);
    expect(resolved.rewrites).toEqual([]);
    expect(resolved.matchedTerms).toEqual([]);
    expect(resolved.matchedTypes).toEqual([]);
    expect(resolved.unmatched).toEqual([probe]);
    expect(resolved.effectiveTerms).toEqual([probe]);
  });

  it('deduplicates effective terms, rewrites, and unmatched terms case-insensitively while ignoring blanks', () => {
    const resolved = resolveAlertEventTerms(
      [
        'Winter Storm Warning',
        'Winter Storm Warnings',
        '  ',
        'NotARealHazard',
        'notarealhazard',
        'Wind Chill Warning',
        'wind chill warning',
      ],
      LIVE_EVENT_TYPES,
    );

    expect(resolved.effectiveTerms).toEqual([
      'Winter Storm Warning',
      'NotARealHazard',
      'Extreme Cold Warning',
    ]);
    expect(resolved.matchedTerms).toEqual(['Winter Storm Warning', 'Extreme Cold Warning']);
    expect(resolved.rewrites).toEqual([
      { from: 'Winter Storm Warnings', to: 'Winter Storm Warning', reason: 'plural' },
      { from: 'Wind Chill Warning', to: 'Extreme Cold Warning', reason: 'retired' },
    ]);
    expect(resolved.unmatched).toEqual(['NotARealHazard']);
    expect(resolved.matchedTypes).toEqual(['Extreme Cold Warning', 'Winter Storm Warning']);
  });
});

/**
 * Linear-time thread CPU scaling over worst-case caller-sized event strings on both
 * Bun and Node. Each shape warms the JIT (>= 20 calls), doubles across 64x (5k -> 320k
 * on shapes staying linear in both runtimes, 625 -> 40k on dense whitespace shapes below
 * JSC's engine tier switch), re-times baseline beside each larger size, asserts the
 * returned value at every size, and takes the least growth ratio across three pairs.
 */
describe('alert-events linear-time CPU scaling', () => {
  const cpuMicros = () => {
    const { user, system } = process.threadCpuUsage();
    return user + system;
  };

  const perCallMicros = <T>(
    run: (text: string) => T,
    text: string,
    calls: number,
    check: (value: T) => void,
  ): number => {
    let best = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < 3; attempt++) {
      const start = cpuMicros();
      for (let i = 0; i < calls; i++) {
        check(run(text));
      }
      best = Math.min(best, (cpuMicros() - start) / calls);
    }
    return best;
  };

  const shapes = [
    {
      name: 'repeated opener with no closer',
      short: 5_000,
      build: (n: number) => `${'('.repeat(n)}watches`,
      expectedNormalizedLen: (n: number) => n + 7,
    },
    {
      name: 'nested openers with trailing -ies',
      short: 5_000,
      build: (n: number) => `${'(['.repeat(n / 2)}advisories`,
      expectedNormalizedLen: (n: number) => n + 10,
    },
    {
      name: 'overlapping prefixes with trailing -es',
      short: 5_000,
      build: (n: number) => `${'winter storm '.repeat(Math.ceil(n / 13))}watches`,
      expectedNormalizedLen: (n: number) => Math.ceil(n / 13) * 13 + 7,
    },
    {
      name: 'unclosed opener plus long quantifier run',
      short: 5_000,
      build: (n: number) => `(${'a'.repeat(n)}es`,
      expectedNormalizedLen: (n: number) => n + 3,
    },
    {
      name: 'one long line ending in a break',
      short: 625,
      build: (n: number) => `${'a'.repeat(n)}\ny`,
      expectedNormalizedLen: (n: number) => n + 2,
    },
    {
      name: 'breaks throughout',
      short: 625,
      build: (n: number) => `${'  \r\n'.repeat(Math.ceil(n / 4))}s`,
      expectedNormalizedLen: () => 1,
    },
  ] as const;

  it('normalizeEventTerm and resolveAlertEventTerms stay linear across 64x on every worst-case shape', () => {
    const slow: string[] = [];

    for (const shape of shapes) {
      const span = shape.short * 64;
      const shortText = shape.build(shape.short);
      const expectedShortLen = shape.expectedNormalizedLen(shape.short);

      // Warm up JIT (>= 20 calls) before measuring on Node and Bun.
      for (let i = 0; i < 24; i++) {
        expect(normalizeEventTerm(shortText).length).toBe(expectedShortLen);
        const warmResolved = resolveAlertEventTerms([shortText], LIVE_EVENT_TYPES);
        expect(warmResolved.rewrites).toEqual([]);
      }

      for (let length = shape.short * 2; length <= span; length *= 2) {
        const longText = shape.build(length);
        const expectedLongLen = shape.expectedNormalizedLen(length);

        const normLong = perCallMicros(normalizeEventTerm, longText, 1, (out) => {
          expect(out.length).toBe(expectedLongLen);
        });
        if (normLong >= 250_000) {
          slow.push(`normalizeEventTerm on ${shape.name}: ${normLong.toFixed(0)} us at ${length}`);
          break;
        }

        const resolveRun = (text: string) => resolveAlertEventTerms([text], LIVE_EVENT_TYPES);
        const resolveLong = perCallMicros(resolveRun, longText, 1, (out) => {
          expect(out.rewrites).toEqual([]);
          expect(out.effectiveTerms).toHaveLength(1);
          expect(out.effectiveTerms[0]!.length).toBe(expectedLongLen);
        });
        if (resolveLong >= 500_000) {
          slow.push(
            `resolveAlertEventTerms on ${shape.name}: ${resolveLong.toFixed(0)} us at ${length}`,
          );
          break;
        }

        if (length < span) continue;

        // Re-time baseline beside the full 64x size and take the least growth across 3 pairs.
        let normRatio = Number.POSITIVE_INFINITY;
        let resolveRatio = Number.POSITIVE_INFINITY;
        for (let pair = 0; pair < 3; pair++) {
          const normBase = Math.max(
            perCallMicros(normalizeEventTerm, shortText, 32, (out) => {
              expect(out.length).toBe(expectedShortLen);
            }),
            2,
          );
          const normTop = perCallMicros(normalizeEventTerm, longText, 1, (out) => {
            expect(out.length).toBe(expectedLongLen);
          });
          normRatio = Math.min(normRatio, normTop / normBase);

          const resolveBase = Math.max(
            perCallMicros(resolveRun, shortText, 16, (out) => {
              expect(out.rewrites).toEqual([]);
            }),
            5,
          );
          const resolveTop = perCallMicros(resolveRun, longText, 1, (out) => {
            expect(out.rewrites).toEqual([]);
          });
          resolveRatio = Math.min(resolveRatio, resolveTop / resolveBase);
        }

        if (normRatio >= 256) {
          slow.push(
            `normalizeEventTerm on ${shape.name}: ratio ${normRatio.toFixed(0)}x at ${span}`,
          );
        }
        if (resolveRatio >= 256) {
          slow.push(
            `resolveAlertEventTerms on ${shape.name}: ratio ${resolveRatio.toFixed(0)}x at ${span}`,
          );
        }
      }
    }

    expect(slow).toEqual([]);
  }, 0);
});
