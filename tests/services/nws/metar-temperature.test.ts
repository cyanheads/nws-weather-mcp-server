/**
 * @fileoverview Tests for shared observation staleness threshold and linear-time raw METAR
 * temperature presence predicate (issue #123).
 * @module tests/services/nws/metar-temperature
 */

import { describe, expect, it } from 'vitest';
import { hasRawMetarTemperature, STALE_THRESHOLD_MS } from '@/services/nws/metar-temperature.js';

describe('STALE_THRESHOLD_MS', () => {
  it('is 2 hours in milliseconds', () => {
    expect(STALE_THRESHOLD_MS).toBe(2 * 60 * 60 * 1000);
  });
});

describe('hasRawMetarTemperature', () => {
  describe('body TT/DD temperature groups', () => {
    it.each([
      ['positive temp and dewpoint', 'PHNL 291253Z 05012G17KT 10SM 22/17 A3014'],
      ['negative temp and dewpoint', 'KORD 291251Z 35005KT 10SM M01/M02 A3011'],
      ['zero temp and negative dewpoint', 'KATL 291252Z 27007KT 8SM 00/M01 A2998'],
      ['missing dewpoint (bare slash)', 'KXYZ 291253Z AUTO 10SM 15/ A3010'],
      ['missing dewpoint (one slash)', 'KXYZ 291253Z AUTO 10SM 15// A3010'],
      ['missing dewpoint (two slashes)', 'KXYZ 291253Z AUTO 10SM M05/// A3010'],
      ['missing dewpoint (three slashes)', 'KXYZ 291253Z AUTO 10SM M05//// A3010'],
      ['standalone token at start and end of string', '22/17'],
      ['token surrounded by line breaks', 'KXYZ 291253Z AUTO\nM04/M04\r\nA3017'],
      ['no RMK section', 'TJBQ 291250Z 10008KT 10SM CLR 26/24 A3000'],
    ])('accepts %s: %s', (_label, raw) => {
      expect(hasRawMetarTemperature(raw)).toBe(true);
    });
  });

  describe('remarks T-group temperature tokens', () => {
    it.each([
      ['8-digit positive temp/dewpoint', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T02500172'],
      ['8-digit negative temp/dewpoint', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T11561178 $'],
      ['4-digit temp-only negative', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T1056'],
      ['4-digit temp-only positive', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T0250'],
      ['T-group immediately after RMK space', 'KXYZ 291253Z AUTO RMK T02500172'],
      ['T-group immediately after RMK newline', 'KXYZ 291253Z AUTO RMK\nT02500172'],
    ])('accepts %s: %s', (_label, raw) => {
      expect(hasRawMetarTemperature(raw)).toBe(true);
    });
  });

  describe('non-temperature tokens and adversarial false positives', () => {
    it.each([
      ['empty string', ''],
      ['whitespace only', '   \t\r\n  '],
      ['all-slashed temperature and dewpoint', 'KXYZ 291253Z AUTO 10SM //// A3000'],
      ['slashed temperature with dewpoint (2 slashes)', 'KXYZ 291253Z AUTO 10SM //12 A3000'],
      ['slashed temperature with dewpoint (3 slashes)', 'KXYZ 291253Z AUTO 10SM ///12 A3000'],
      [
        'visibility fraction 1/2SM',
        'KNKX 291320Z 21003KT 2 1/2SM RA FEW006 OVC021 A2986 RMK AO2 P0009 $',
      ],
      ['visibility fraction 10/16SM', 'KXYZ 291253Z AUTO 10/16SM A3000'],
      ['RVR R04L/2400FT', 'KXYZ 291253Z 04010KT R04L/2400FT A3000'],
      ['RVR R22/1800V3000FT', 'KXYZ 291253Z 22010KT R22/1800V3000FT A3000'],
      ['runway state / date-like token 24/190595', 'KXYZ 291253Z 24/190595 A3000'],
      ['runway state 24/CLRD//', 'KXYZ 291253Z 24/CLRD// A3000'],
      ['four slashes after separator', 'KXYZ 291253Z AUTO M05///// A3000'],
      ['three digits before slash', 'KXYZ 291253Z AUTO 123/45 A3000'],
      ['trailing junk after temp token', 'KXYZ 291253Z AUTO 22/17X A3000'],
      ['leading junk before temp token', 'KXYZ 291253Z AUTO X22/17 A3000'],
      [
        '6-hour max/min remarks without T-group',
        'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 10250 20172',
      ],
      ['24-hour max/min remark without T-group', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 402720211'],
      ['date/ratio 04/08 in remarks', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 04/08'],
      ['ratio 10/20 in remarks', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 10/20'],
      ['TT/DD placed after RMK newline', 'KXYZ 291253Z AUTO 10SM A3000 RMK\n22/17'],
      ['invalid T-group sign digit 2', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T20500172'],
      [
        'invalid dewpoint sign digit 2 in T-group',
        'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T02502172',
      ],
      ['truncated T-group', 'KXYZ 291253Z AUTO 10SM A3000 RMK AO2 T025'],
      ['T-group placed before RMK', 'KXYZ 291253Z AUTO T02500172 A3000'],
      ['RMK with no temperature groups', 'KSOA 291335Z AUTO 10SM A3027 RMK AO2'],
    ])('rejects %s: %s', (_label, raw) => {
      expect(hasRawMetarTemperature(raw)).toBe(false);
    });
  });

  describe('captured live NWS METAR corpus (2026-12-29)', () => {
    const liveCorpus: readonly [station: string, expected: boolean, raw: string][] = [
      // Undecoded temperature in NWS JSON, temperature present in raw METAR
      [
        'PHNL',
        true,
        'PHNL 291253Z 05012G17KT 10SM FEW025 SCT030 BKN040 22/17 A3014 RMK AO2 RAE35 SLP207 P0000 T02170172 $',
      ],
      [
        'TJSJ',
        true,
        'TJSJ 291256Z 10007KT 10SM FEW027 SCT032 SCT065 27/22 A3000 RMK AO2 SLP159 T02670222',
      ],
      [
        'TJSJ (duplicated body)',
        true,
        'TJSJ 291256Z 10007KT 10SM FEW027 SCT032 SCT065 27/22 A3000      TJSJ 291256Z 10007KT 10SM FEW027 SCT032 SCT065 27/22 A3000 RMK AO2 SLP159 T02670222',
      ],
      ['PGUM', true, 'PGUM 291254Z 09006KT 10SM FEW023 27/23 A3000 RMK AO2 SLP151 T02670233'],
      [
        'PHOG',
        true,
        'PHOG 291254Z AUTO 05007KT 10SM FEW022 OVC050 20/18 A3013 RMK AO2 RAE17 SLP208 P0000 T02000178 TSNO $',
      ],
      [
        'PHLI',
        true,
        'PHLI 291253Z AUTO 03017G24KT 10SM -RA BKN044 22/14 A3018 RMK AO2 SLP217 P0000 T02170144 $',
      ],
      ['PHKO', true, 'PHKO 291253Z AUTO 14008KT 10SM BKN049 22/15 A3007 RMK AO2 SLP184 T02170150'],
      ['TJBQ', true, 'TJBQ 291250Z 10008KT 10SM CLR 26/24 A3000'],
      ['TIST', true, 'TIST 291253Z 09010KT 10SM FEW060 28/21 A2999 RMK AO2 SLP155 T02780206 $'],
      [
        'KIMT',
        true,
        'KIMT 291338Z AUTO 00000KT 2SM BR OVC002 M04/M04 A3017 RMK AO2 I1000 T10391044',
      ],
      // Decoded temperature present in NWS JSON and raw METAR
      [
        'KORD',
        true,
        'KORD 291251Z 35005KT 10SM FEW020 OVC180 M01/M02 A3011 RMK AO2 SLP202 T10061022 $',
      ],
      [
        'KJFK',
        true,
        'KJFK 291251Z 29018G24KT 10SM FEW026 BKN036 BKN170 05/M01 A2968 RMK AO2 SLP051 T00501006',
      ],
      ['KMIA', true, 'KMIA 291253Z 34006KT 10SM OVC023 14/11 A3006 RMK AO2 SLP180 T01390106'],
      ['KATL', true, 'KATL 291252Z 27007KT 8SM FEW020 00/M01 A2998 RMK AO2 SLP159 T00001011 $'],
      ['PAMR', true, 'PAMR 291300Z 00000KT 10SM FEW001 OVC095 M16/M18 A2902 RMK AO2 T11561178 $'],
      // Temperature genuinely absent in both JSON and raw METAR
      ['KSOA', false, 'KSOA 291335Z AUTO 10SM A3027 RMK AO2'],
      ['KNKX (1)', false, 'KNKX 291328Z 17003KT 7SM -RA FEW007 OVC021 A2987 RMK AO2 P0009 $'],
      [
        'KNKX (2, visibility fraction)',
        false,
        'KNKX 291320Z 21003KT 2 1/2SM RA FEW006 FEW012 OVC021 A2986 RMK AO2 P0009 $',
      ],
      ['PFWS', false, 'PFWS 291312Z AUTO 35009KT 10SM BKN010 RMK AO2 CIG 008V011 FZRANO $'],
    ];

    it.each(liveCorpus)('%s -> %s', (_station, expected, raw) => {
      expect(hasRawMetarTemperature(raw)).toBe(expected);
    });
  });

  describe('linear-time scaling on adversarial input', () => {
    const cpuMs = () => {
      const { user, system } = process.threadCpuUsage();
      return (user + system) / 1000;
    };

    /** Least thread CPU per call (ms) over 3 runs of `calls` invocations. */
    const perCallMs = (text: string, expected: boolean, calls: number): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 3; run++) {
        const start = cpuMs();
        for (let i = 0; i < calls; i++) {
          if (hasRawMetarTemperature(text) !== expected) {
            throw new Error(`Unexpected predicate result on input of length ${text.length}`);
          }
        }
        best = Math.min(best, (cpuMs() - start) / calls);
      }
      return best;
    };

    const shapes: readonly {
      readonly build: (chars: number) => string;
      readonly expected: boolean;
      readonly name: string;
    }[] = [
      {
        name: 'repeated opener with no closer',
        expected: false,
        build: (chars) => 'M00/X '.repeat(Math.ceil(chars / 6)),
      },
      {
        name: 'long whitespace run before failed opener',
        expected: false,
        build: (chars) => `${' '.repeat(chars)}M00/X`,
      },
      {
        name: 'repeated RMK prefixes before bad T-group',
        expected: false,
        build: (chars) => `${' RMK '.repeat(Math.ceil(chars / 5))}T2050`,
      },
      {
        name: 'repeated remarks T-group prefix with trailing mismatch',
        expected: false,
        build: (chars) => `KXYZ RMK ${'T0123X '.repeat(Math.ceil(chars / 7))}`,
      },
      {
        name: 'repeated slashed opener runs',
        expected: false,
        build: (chars) => 'M05////X '.repeat(Math.ceil(chars / 9)),
      },
      {
        name: 'one long line ending in a break',
        expected: false,
        build: (chars) => `${'M00/X '.repeat(Math.ceil(chars / 6))}\ny`,
      },
      {
        name: 'breaks throughout',
        expected: false,
        build: (chars) => '  \r\n'.repeat(Math.ceil(chars / 4)),
      },
      {
        name: 'repeated RMK prefixes ending with valid T-group',
        expected: true,
        build: (chars) => `${' RMK '.repeat(Math.ceil(chars / 5))}T02500172`,
      },
    ];

    it('grows linearly across 5k to 320k characters (64x) on every adversarial shape', () => {
      const shortSize = 5_000;
      const maxSize = 320_000;
      const slow: string[] = [];

      for (const shape of shapes) {
        const shortText = shape.build(shortSize);
        // Warm the JIT on Node/Bun before measuring (>= 20 calls).
        for (let i = 0; i < 30; i++) {
          expect(hasRawMetarTemperature(shortText)).toBe(shape.expected);
        }

        let verdict = '';
        for (let size = shortSize * 2; size <= maxSize; size *= 2) {
          const longText = shape.build(size);
          expect(hasRawMetarTemperature(longText)).toBe(shape.expected);
          const longCall = perCallMs(longText, shape.expected, 1);
          if (longCall >= 50) {
            verdict = `${shape.name}: ${longCall.toFixed(2)} ms at ${size}`;
            break;
          }
          if (size < maxSize) continue;

          let bestRatio = Number.POSITIVE_INFINITY;
          for (let pair = 0; pair < 3; pair++) {
            // 10us floor prevents timer quantization on near-zero baselines from inflating ratio.
            const baseline = Math.max(perCallMs(shortText, shape.expected, 32), 0.01);
            const measured = perCallMs(longText, shape.expected, 1);
            bestRatio = Math.min(bestRatio, measured / baseline);
          }
          if (bestRatio >= 256) {
            verdict = `${shape.name}: ratio ${bestRatio.toFixed(1)} at ${maxSize}`;
          }
        }
        if (verdict) slow.push(verdict);
      }

      expect(slow).toEqual([]);
    }, 0);
  });
});
