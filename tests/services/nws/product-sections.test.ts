/**
 * @fileoverview Tests for the narrative-product partition parser: AFD section headers
 * (wrapped and qualified), UGC segments (ranges, multi-prefix and wrapped lines), lossless
 * partition over real NWS products, and linear scaling on adversarial shapes.
 * @module tests/services/nws/product-sections
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  latestUgcExpiry,
  type ProductPart,
  partitionProduct,
  partMatches,
  ugcExpiryTime,
} from '@/services/nws/product-sections.js';

interface ProductFixture {
  productCode: string;
  productText: string;
}

const loadProduct = (name: string): ProductFixture =>
  JSON.parse(
    readFileSync(new URL(`../../fixtures/products/${name}.json`, import.meta.url), 'utf8'),
  ) as ProductFixture;

const partitionFixture = (name: string) => {
  const product = loadProduct(name);
  return partitionProduct(product.productText, product.productCode);
};

const namesOf = (parts: readonly ProductPart[]) => parts.map((part) => part.name);
const nonBlankLines = (text: string) => text.split('\n').filter((line) => line.trim() !== '');

describe('partitionProduct — AFD sections', () => {
  it('names each section from the text before its first "..."', () => {
    const { parts } = partitionFixture('box-afd');
    expect(namesOf(parts)).toEqual([
      'WHAT HAS CHANGED',
      'KEY MESSAGES',
      'DISCUSSION',
      'AVIATION',
      'MARINE',
      'BOX WATCHES/WARNINGS/ADVISORIES',
    ]);
  });

  it('strips a trailing /…/ qualifier from the section name', () => {
    const { parts } = partitionFixture('box-afd');
    const aviation = parts.find((part) => part.name === 'AVIATION');
    expect(aviation?.text.split('\n')[0]).toBe('.AVIATION /12Z FRIDAY THROUGH TUESDAY/...');
  });

  it('strips trailing ", Issued …" and (…) qualifiers', () => {
    expect(namesOf(partitionFixture('slc-afd').parts)).toEqual([
      'KEY MESSAGES',
      'DISCUSSION',
      'AVIATION',
      'FIRE WEATHER',
      'SLC WATCHES/WARNINGS/ADVISORIES',
    ]);
    expect(namesOf(partitionFixture('lox-afd').parts)).toEqual([
      'SYNOPSIS',
      'SHORT TERM',
      'LONG TERM',
      'AVIATION',
      'MARINE',
      'LOX WATCHES/WARNINGS/ADVISORIES',
    ]);
  });

  it('joins a header that wraps onto the next line', () => {
    const { parts } = partitionFixture('afc-afd');
    expect(namesOf(parts)).toEqual([
      'SHORT TERM FORECAST SOUTHCENTRAL ALASKA',
      'SHORT TERM FORECAST SOUTHWEST ALASKA/BERING SEA/ALEUTIANS',
      'LONG TERM FORECAST',
      'AVIATION',
    ]);
    // The wrapped header's second line stays inside its own section.
    expect(parts[1]?.text.split('\n').slice(0, 2)).toEqual([
      '.SHORT TERM FORECAST SOUTHWEST ALASKA/BERING SEA/ALEUTIANS (Days ',
      '1 through 3)...',
    ]);
  });

  it('ends a section at the next header even with no && between them', () => {
    const { parts } = partitionFixture('lox-afd');
    const shortTerm = parts.find((part) => part.name === 'SHORT TERM');
    expect(shortTerm?.text.startsWith('.SHORT TERM (TDY-SUN)...')).toBe(true);
    expect(shortTerm?.text).not.toContain('.LONG TERM');
  });

  it('keeps the product preamble as header and everything from $$ as trailer', () => {
    const { header, parts, trailer } = partitionFixture('box-afd');
    expect(header).toBe(
      '\n000\nFXUS61 KBOX 161159\nAFDBOX\n\nArea Forecast Discussion\nNational Weather Service Boston/Norton MA\n759 AM EDT Fri Oct 16 2026',
    );
    expect(trailer).toBe('$$\n\nDISCUSSION...Hrencecin\nAVIATION...Frank\nMARINE...Hrencecin\n');
    expect(parts.at(-1)?.text).not.toContain('$$');
  });

  it('returns a text with no section header as header only', () => {
    const text = 'FXUS66 KSEW 160935\nAFDSEW\n\nNo sections here.\n$$';
    expect(partitionProduct(text, 'AFD')).toEqual({ header: text, parts: [], trailer: '' });
  });
});

describe('partitionProduct — UGC segments', () => {
  it('splits a ZFP into $$-terminated segments with zone names and area labels', () => {
    const { header, parts } = partitionFixture('sew-zfp');
    expect(parts).toHaveLength(34);
    const seattle = parts.find((part) => part.name === 'WAZ315');
    expect(seattle?.label).toBe('City of Seattle');
    expect(seattle?.text.split('\n')[0]).toBe('WAZ315-162300-');
    expect(seattle?.text.trimEnd().endsWith('$$')).toBe(true);
    expect(seattle?.text.match(/^\$\$/gm)).toHaveLength(1);
    expect(header).toBe(
      '\n000\nFPUS56 KSEW 160937\nZFPSEW\n\nZone Forecast Product for Western Washington\nNational Weather Service Seattle WA\n236 AM PDT Fri Oct 16 2026\n\nSpot temperatures and probabilities of measurable precipitation\nare for today, tonight, and Saturday.',
    );
  });

  it('keys a UGC range on every zone it covers', () => {
    const { parts } = partitionFixture('key-zfp');
    expect(namesOf(parts)).toEqual(['FLZ076>078']);
    const [segment] = parts as [ProductPart];
    expect(['FLZ076', 'FLZ077', 'flz078'].map((code) => partMatches(segment, code))).toEqual([
      true,
      true,
      true,
    ]);
    expect(partMatches(segment, 'FLZ075')).toBe(false);
    expect(partMatches(segment, 'FLZ079')).toBe(false);
    expect(partMatches(segment, 'FLC077')).toBe(false);
  });

  it('carries each prefix across a multi-prefix UGC line', () => {
    const { parts } = partitionFixture('otx-zfp');
    const first = parts[0] as ProductPart;
    expect(first.name).toBe('IDZ001, WAZ037');
    expect(partMatches(first, 'WAZ037')).toBe(true);
    expect(partMatches(first, 'IDZ001')).toBe(true);
    expect(partMatches(first, 'IDZ037')).toBe(false);
    // The name as listed selects the segment too.
    expect(partMatches(first, 'IDZ001, WAZ037')).toBe(true);
    expect(parts.filter((part) => partMatches(part, 'WAZ037'))).toHaveLength(1);
  });

  it('reads a UGC line that wraps onto a second line', () => {
    const { parts } = partitionFixture('lot-hwo');
    expect(parts).toHaveLength(2);
    const land = parts[0] as ProductPart;
    expect(land.name).toBe(
      'ILZ003>006, ILZ008, ILZ010>013, ILZ019>021, ILZ023, ILZ032, ILZ033, ILZ039, ILZ103>108, INZ001, INZ002, INZ010, INZ011, INZ019',
    );
    // INZ019 sits on the wrapped second line of the UGC line.
    expect(partMatches(land, 'INZ019')).toBe(true);
    expect(partMatches(land, 'ILZ104')).toBe(true);
    expect(land.label).toBe('Winnebago-Boone-McHenry-Lake IL-Ogle-Lee-De Kalb-Kane-DuPage');
    expect(land.text).toContain('.DAY ONE...');
  });

  it('does not treat a UGC-shaped run with no expiry token as a segment', () => {
    const text = 'HEADER\n\nWAZ315-\nWAZ316-\nnot a ugc line\n$$\n';
    expect(partitionProduct(text, 'ZFP').parts).toEqual([]);
  });

  it('runs a final segment with no $$ to the end of the product', () => {
    const text = 'HEADER\n\nWAZ315-162300-\nCity of Seattle-\nBody text.';
    const { parts, trailer } = partitionProduct(text, 'ZFP');
    expect(parts).toHaveLength(1);
    expect(parts[0]?.text).toBe('WAZ315-162300-\nCity of Seattle-\nBody text.');
    expect(trailer).toBe('');
  });
});

describe('partitionProduct — FWF zone segments (issue #67)', () => {
  it('splits an FWF into one segment per fire weather zone line, the discussion in the header', () => {
    const { header, parts, trailer } = partitionFixture('riw-fwf');
    expect(parts).toHaveLength(19);
    expect(header.split('\n').slice(0, 10)).toEqual([
      '',
      '000',
      'FNUS55 KRIW 230731',
      'FWFRIW',
      '',
      'Fire Weather Planning Forecast for Western and Central Wyoming',
      'National Weather Service Riverton WY',
      '131 AM MDT Fri Oct 23 2026',
      '',
      '.DISCUSSION...',
    ]);
    expect(header).toContain('***RED FLAG WARNING FOR ZONE 281 ON FRIDAY FROM 12 PM TO 8 PM***');
    expect(header).not.toMatch(/^WYZ\d{3}-/m);

    const redFlag = parts.filter((part) => partMatches(part, 'WYZ281'));
    expect(redFlag).toHaveLength(1);
    expect(redFlag[0]).toMatchObject({ name: 'WYZ281', label: 'Johnson County/Casper BLM' });
    expect(redFlag[0]?.text.split('\n')[0]).toBe('WYZ281-240945-');
    expect(redFlag[0]?.text.endsWith('\n$$')).toBe(true);
    expect(redFlag[0]?.text.match(/^\$\$/gm)).toHaveLength(1);
    expect(trailer).toBe('');
  });

  it('keys an FWF range segment on every zone it covers', () => {
    const { parts } = partitionFixture('bis-fwf');
    expect(parts).toHaveLength(14);
    const range = parts.filter((part) => partMatches(part, 'NDZ012'));
    expect(range.map((part) => part.name)).toEqual(['NDZ003>005, NDZ011>013']);
    expect(range[0]?.label).toBe('Renville-Bottineau-Rolette-Ward-McHenry-Pierce');
    for (const code of ['NDZ003', 'NDZ004', 'NDZ005', 'NDZ011', 'NDZ013']) {
      expect(partMatches(range[0] as ProductPart, code), code).toBe(true);
    }
    for (const code of ['NDZ006', 'NDZ010', 'NDZ014']) {
      expect(partMatches(range[0] as ProductPart, code), code).toBe(false);
    }
    // NDZ010 sits in its own two-zone segment.
    expect(parts.filter((part) => partMatches(part, 'NDZ010')).map((part) => part.name)).toEqual([
      'NDZ009, NDZ010',
    ]);
  });
});

describe('partitionProduct — marine zone segments (issue #86)', () => {
  const MARINE_FIXTURES = [
    'alu-cwf',
    'gum-cwf',
    'ppg-cwf',
    'lot-nsh',
    'ls-glf',
    'nt4-off',
    'nt5-off',
  ] as const;
  /** Every issuance-time line of a fixture: the header's, repeated after each segment's area lines. */
  const issuanceLines = (name: string) =>
    new Set(
      loadProduct(name)
        .productText.split('\n')
        .filter((line) => /^\d{3,4} [AP]M /.test(line))
        .map((line) => line.trim()),
    );

  it.each([
    ['alu-cwf', 37],
    ['gum-cwf', 2],
    ['ppg-cwf', 2],
    ['lot-nsh', 2],
    ['ls-glf', 7],
    ['nt4-off', 12],
    ['nt5-off', 27],
  ])('splits %s into %i zone segments', (name, count) => {
    expect(partitionFixture(name).parts).toHaveLength(count);
  });

  it('omits the label of a synopsis segment, whose next line is its issuance time', () => {
    const synopsis = partitionFixture('alu-cwf').parts[0] as ProductPart;
    expect(synopsis.name).toBe('PKZ199');
    expect(synopsis.text.split('\n').slice(0, 2)).toEqual([
      'PKZ199-281445-',
      '435 PM AKST Fri Nov 27 2026',
    ]);
    expect(synopsis).not.toHaveProperty('label');
    for (const [name, zone] of [
      ['gum-cwf', 'PMZ150'],
      ['ppg-cwf', 'PSZ100'],
    ] as const) {
      const part = partitionFixture(name).parts.find((entry) => entry.name === zone);
      expect(part, zone).toBeDefined();
      expect(part, zone).not.toHaveProperty('label');
    }
  });

  it('keeps the area-name label of every other marine segment', () => {
    const alu = partitionFixture('alu-cwf').parts;
    expect(alu.find((part) => part.name === 'PKZ750')?.label).toBe(
      'Sitkinak to Castle Cape out to 15 NM',
    );
    // A synopsis with an area-name line keeps it.
    expect(partitionFixture('nt4-off').parts[0]).toMatchObject({
      name: 'GMZ001',
      label: 'Synopsis for the Gulf of America',
    });
    expect(partitionFixture('lot-nsh').parts[0]).toMatchObject({
      name: 'LMZ740>743',
      label: 'Winthrop Harbor to Wilmette Harbor IL',
    });
    // No label left on any marine segment is an issuance-time line.
    for (const name of MARINE_FIXTURES) {
      const times = issuanceLines(name);
      for (const part of partitionFixture(name).parts) {
        expect(times.has(part.label ?? ''), `${name} ${part.name}`).toBe(false);
      }
    }
  });

  it('keeps an area-name label on every ZFP, HWO, SPS, and FWF segment', () => {
    for (const name of [
      'akq-zfp',
      'key-zfp',
      'otx-zfp',
      'sew-zfp',
      'lot-hwo',
      'oun-sps',
      'dvn-sps',
      'bis-fwf',
      'riw-fwf',
      'twc-fwf',
    ]) {
      const parts = partitionFixture(name).parts;
      expect(parts.length, name).toBeGreaterThan(0);
      for (const part of parts) expect(part.label, `${name} ${part.name}`).toMatch(/\S/);
    }
  });

  it.each([
    ['lot-nsh', 'LMZ742', 'LMZ740>743'],
    ['ls-glf', 'LSZ162', 'LSZ162'],
    ['alu-cwf', 'PKZ750', 'PKZ750'],
    ['gum-cwf', 'PMZ153', 'PMZ151>154'],
    ['ppg-cwf', 'PSZ157', 'PSZ152, PSZ154>159'],
    ['nt4-off', 'GMZ040', 'GMZ040'],
  ])('%s: %s selects the segment %s', (name, zone, segment) => {
    const matched = partitionFixture(name).parts.filter((part) => partMatches(part, zone));
    expect(matched.map((part) => part.name)).toEqual([segment]);
  });

  it.each(MARINE_FIXTURES)(
    '%s: header, parts, and trailer hold every non-blank line in order',
    (name) => {
      const product = loadProduct(name);
      const { header, parts, trailer } = partitionProduct(product.productText, product.productCode);
      expect([
        ...nonBlankLines(header),
        ...parts.flatMap((part) => nonBlankLines(part.text)),
        ...nonBlankLines(trailer),
      ]).toEqual(nonBlankLines(product.productText));
    },
  );
});

describe('partitionProduct — UGC expiry tokens (issue #79)', () => {
  it('carries each segment’s expiry token, as issued', () => {
    expect(partitionFixture('oun-sps').parts).toEqual([
      expect.objectContaining({ name: 'OKZ025', label: 'Oklahoma OK', expiry: '060000' }),
    ]);
    expect(partitionFixture('dvn-sps').parts).toEqual([
      expect.objectContaining({ name: 'IAZ051>054, IAZ063>066, IAZ068, ILZ015', expiry: '111415' }),
    ]);
    const sew = partitionFixture('sew-zfp').parts;
    expect(sew).toHaveLength(34);
    expect(new Set(sew.map((part) => part.expiry))).toEqual(new Set(['162300']));
  });

  it('reads the token from the wrapped second line of a UGC line', () => {
    const [land] = partitionFixture('lot-hwo').parts as [ProductPart];
    expect(land.text.split('\n').slice(0, 2)).toEqual([
      'ILZ003>006-008-010>013-019>021-023-032-033-039-103>108-INZ001-002-',
      '010-011-019-170800-',
    ]);
    expect(land.expiry).toBe('170800');
  });

  it('gives AFD sections no expiry', () => {
    const { parts } = partitionFixture('box-afd');
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.every((part) => part.expiry === undefined)).toBe(true);
  });
});

describe('ugcExpiryTime (issue #79)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    // The same day or a later one is in the issuance month.
    ['060000', '2026-11-05T23:28:00+00:00', '2026-11-06T00:00:00.000Z'],
    ['111415', '2026-11-11T13:37:00+00:00', '2026-11-11T14:15:00.000Z'],
    ['302359', '2026-11-30T00:00:00+00:00', '2026-11-30T23:59:00.000Z'],
    // An earlier time on the issuance day stays in that month: already expired.
    ['111200', '2026-11-11T13:37:00+00:00', '2026-11-11T12:00:00.000Z'],
    // An earlier day is in the next month, and December rolls to January.
    ['010400', '2026-11-30T22:00:00+00:00', '2026-12-01T04:00:00.000Z'],
    ['010400', '2026-12-31T22:00:00+00:00', '2027-01-01T04:00:00.000Z'],
    // The issuance day is its UTC day: 20:00 EST on Nov 30 is Dec 1 in UTC.
    ['010400', '2026-11-30T20:00:00-05:00', '2026-12-01T04:00:00.000Z'],
  ])('resolves %s issued %s to %s', (token, issuanceTime, expected) => {
    expect(new Date(ugcExpiryTime(token, issuanceTime) as number).toISOString()).toBe(expected);
  });

  it.each([
    ['000400', '2026-11-11T13:37:00+00:00'],
    ['322400', '2026-11-11T13:37:00+00:00'],
    ['112400', '2026-11-11T13:37:00+00:00'],
    ['111260', '2026-11-11T13:37:00+00:00'],
    ['111200', 'not a time'],
  ])('returns undefined for token %s issued %s', (token, issuanceTime) => {
    expect(ugcExpiryTime(token, issuanceTime)).toBeUndefined();
  });

  it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
    'resolves the same instant with the host clock in %s',
    (zone) => {
      vi.stubEnv('TZ', zone);
      // The switch took effect: the host's local date of 22:00Z Nov 30 differs by zone.
      expect(new Date('2026-11-30T22:00:00Z').getDate()).toBe(
        zone === 'Pacific/Kiritimati' ? 1 : 30,
      );
      expect(
        new Date(ugcExpiryTime('010400', '2026-11-30T22:00:00+00:00') as number).toISOString(),
      ).toBe('2026-12-01T04:00:00.000Z');
    },
  );
});

describe('latestUgcExpiry (issue #84)', () => {
  const segment = (expiry: string | undefined): ProductPart => ({
    name: 'WAZ001',
    text: 'WAZ001-',
    zones: [{ prefix: 'WAZ', from: 1, to: 1 }],
    ...(expiry === undefined ? {} : { expiry }),
  });
  const iso = (ms: number | undefined) =>
    ms === undefined ? undefined : new Date(ms).toISOString();

  it.each([
    // The latest token wins, in any order, resolved against the issuance time.
    [['280000'], '2026-11-27T21:02:00+00:00', '2026-11-28T00:00:00.000Z'],
    [['271400', '280000', '272300'], '2026-11-27T21:02:00+00:00', '2026-11-28T00:00:00.000Z'],
    // A token for an earlier day resolves into the next month, past a same-month one.
    [['302300', '010400'], '2026-11-30T22:00:00+00:00', '2026-12-01T04:00:00.000Z'],
    // An unresolvable token or a part with none is skipped, not counted as the latest.
    [['112400', '111200', undefined], '2026-11-11T09:00:00+00:00', '2026-11-11T12:00:00.000Z'],
  ])('resolves the latest of %j issued %s to %s', (tokens, issuanceTime, expected) => {
    expect(iso(latestUgcExpiry(tokens.map(segment), issuanceTime))).toBe(expected);
  });

  it.each([
    ['no parts', [] as ProductPart[], '2026-11-27T21:02:00+00:00'],
    ['parts with no token', [segment(undefined), segment(undefined)], '2026-11-27T21:02:00+00:00'],
    [
      'only unresolvable tokens',
      [segment('002400'), segment('321200')],
      '2026-11-27T21:02:00+00:00',
    ],
    ['an unreadable issuance time', [segment('280000')], 'not a time'],
  ])('is undefined for %s', (_, parts, issuanceTime) => {
    expect(latestUgcExpiry(parts, issuanceTime)).toBeUndefined();
  });

  it('gives an AFD no expiry', () => {
    const product = loadProduct('box-afd');
    const { parts } = partitionProduct(product.productText, product.productCode);
    expect(latestUgcExpiry(parts, '2026-10-16T09:00:00+00:00')).toBeUndefined();
  });

  it.each([
    ['sto-zfp', 'CAZ121', '2026-11-28T00:00:00.000Z'],
    ['sew-cwf', 'PZZ135', '2026-11-28T11:30:00.000Z'],
  ])('resolves %s segment %s to %s', (name, zone, expected) => {
    const product = loadProduct(name) as ProductFixture & { issuanceTime: string };
    const zoneParts = partitionProduct(product.productText, product.productCode).parts.filter(
      (part) => partMatches(part, zone),
    );
    expect(zoneParts).toHaveLength(1);
    expect(iso(latestUgcExpiry(zoneParts, product.issuanceTime))).toBe(expected);
  });
});

describe('partMatches — AFD names', () => {
  it('matches section names case- and spacing-insensitively', () => {
    const { parts } = partitionFixture('box-afd');
    const keyMessages = parts.find((part) => part.name === 'KEY MESSAGES') as ProductPart;
    expect(partMatches(keyMessages, 'key messages')).toBe(true);
    expect(partMatches(keyMessages, '  Key   Messages ')).toBe(true);
    expect(partMatches(keyMessages, 'KEY')).toBe(false);
  });
});

describe('partitionProduct — lossless over real products', () => {
  it.each([
    'afc-afd',
    'akq-zfp',
    'bis-fwf',
    'box-afd',
    'dvn-sps',
    'key-zfp',
    'lot-hwo',
    'lox-afd',
    'otx-zfp',
    'oun-sps',
    'riw-fwf',
    'sew-zfp',
    'slc-afd',
    'twc-fwf',
  ])('%s: header, parts, and trailer hold every non-blank line in order', (name) => {
    const product = loadProduct(name);
    const { header, parts, trailer } = partitionProduct(product.productText, product.productCode);
    expect(parts.length).toBeGreaterThan(0);
    expect([
      ...nonBlankLines(header),
      ...parts.flatMap((part) => nonBlankLines(part.text)),
      ...nonBlankLines(trailer),
    ]).toEqual(nonBlankLines(product.productText));
  });
});

describe('partitionProduct — scaling', () => {
  /** Minimum thread CPU time (µs) of `fn` over a few runs. */
  const cpuMicros = (fn: () => void): number => {
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 3; run++) {
      const start = process.threadCpuUsage();
      fn();
      const used = process.threadCpuUsage(start);
      best = Math.min(best, used.user + used.system);
    }
    return best;
  };

  /** Each shape is sized to `chars` characters; the span runs 5k → 320k (64×). */
  const shapes: Record<string, (chars: number) => [string, string]> = {
    // One long UGC-shaped line: a zone token then a digit run with no expiry.
    'long digit run on a UGC line': (chars) => [`H\nWAZ001-${'1'.repeat(chars)}\n$$`, 'ZFP'],
    // Many UGC-shaped lines with no expiry token: each could start a segment.
    'UGC lines with no expiry': (chars) => ['WAZ001-\n'.repeat(Math.ceil(chars / 8)), 'ZFP'],
    // Many segments, each a UGC line, a label, and a $$ terminator.
    'many short segments': (chars) => [
      'WAZ001-162300-\nA-\n$$\n'.repeat(Math.ceil(chars / 21)),
      'ZFP',
    ],
    // Many AFD headers with no "..." whose next line has none either.
    'AFD headers with no dots': (chars) => ['.A\n'.repeat(Math.ceil(chars / 3)), 'AFD'],
    // One AFD header full of qualifier openers with no closer.
    'AFD header of repeated openers': (chars) => [
      `.A ${'(/, '.repeat(Math.ceil(chars / 4))}...`,
      'AFD',
    ],
  };

  it.each(Object.entries(shapes))('%s grows linearly from 5k to 320k characters', (_, build) => {
    const small = build(5_000);
    const time = ([text, code]: [string, string]) => cpuMicros(() => partitionProduct(text, code));
    // Warm the JIT before timing.
    time(small);
    const smallMicros = Math.max(time(small), 50);
    // Double up to 320k, failing at the first size past the absolute bound, so a
    // super-linear regression fails in seconds instead of running out the full span.
    let largeMicros = 0;
    for (let chars = 10_000; chars <= 320_000; chars *= 2) {
      largeMicros = time(build(chars));
      expect(largeMicros, `${chars} characters`).toBeLessThan(500_000);
    }
    expect(largeMicros / smallMicros).toBeLessThan(256);
  });
});
