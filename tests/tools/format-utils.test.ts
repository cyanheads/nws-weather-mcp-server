/**
 * @fileoverview Tests for shared formatting utilities.
 * @module tests/tools/format-utils
 */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { describe, expect, it } from 'vitest';
import {
  cToF,
  formatDistanceKm,
  formatElevation,
  formatGust,
  formatRawReport,
  formatTimestamp,
  formatWind,
  fToC,
  zoneCodeToTimeZone,
} from '@/mcp-server/tools/format-utils.js';

/**
 * Each expected span is what CommonMark reads back as the report: a code span closes
 * only on a backtick run of its opening length, keeps `*`, `<`, `|`, and `#` literal,
 * and drops one padding space from each side when both are present.
 */
describe('formatRawReport', () => {
  it.each([
    [
      'a METAR',
      'PHNL 111153Z 06013G24KT 10SM 25/17 A3012 RMK AO2 SLP199 T02500172',
      '`PHNL 111153Z 06013G24KT 10SM 25/17 A3012 RMK AO2 SLP199 T02500172`',
    ],
    ['HTML, emphasis, and a pipe', 'A <b>x</b> *x* a|b', '`A <b>x</b> *x* a|b`'],
    ['a backtick run, outgrown by the delimiter', 'A ``B`` C', '```A ``B`` C```'],
    ['a backtick at the edge, padded off the delimiter', '`x', '`` `x ``'],
    ['a space at both ends, padded so neither is stripped', ' x ', '`  x  `'],
    ['a line break before a heading, kept on one line', 'KSEA 1\n# x', '`KSEA 1 # x`'],
    ['every line-break form, each as one space', 'a\r\nb\rc\nd', '`a b c d`'],
    ['line breaks at both ends, padded once spaced', '\nx\n', '`  x  `'],
  ])('renders %s as one code span on one line', (_label, raw, span) => {
    expect(formatRawReport(raw)).toBe(span);
    expect(formatRawReport(raw)).not.toMatch(/[\r\n]/);
  });

  it('renders an empty report as nothing', () => {
    expect(formatRawReport('')).toBe('');
  });
});

describe('formatElevation', () => {
  it('renders whole meters with the feet of the shown value', () => {
    expect(formatElevation(3890)).toBe('3890 m (12762 ft)');
    // 1271.4 m shows as 1271 m, so the feet are 1271 m's (4170), not 1271.4 m's (4171)
    expect(formatElevation(1271.4)).toBe('1271 m (4170 ft)');
    expect(formatElevation(0)).toBe('0 m (0 ft)');
    expect(formatElevation(-28)).toBe('-28 m (-92 ft)');
  });
});

describe('formatDistanceKm', () => {
  it('renders the tenth-of-a-kilometer value with miles at one decimal', () => {
    expect(formatDistanceKm(19.9)).toBe('19.9 km (12.4 mi)');
    expect(formatDistanceKm(25.3)).toBe('25.3 km (15.7 mi)');
    expect(formatDistanceKm(0.4)).toBe('0.4 km (0.2 mi)');
    expect(formatDistanceKm(12)).toBe('12 km (7.5 mi)');
  });
});

describe('formatGust', () => {
  it('renders a gust in mph with its whole km/h', () => {
    expect(formatGust(41)).toBe('gusts 25 mph (41 km/h)');
    expect(formatGust(25.9)).toBe('gusts 16 mph (26 km/h)');
    expect(formatGust(0)).toBe('gusts 0 mph (0 km/h)');
  });

  it('is the gust segment formatWind renders for an observation', () => {
    expect(formatWind(24, 225, 41)).toBe('225° 15 mph (24 km/h), gusts 25 mph (41 km/h)');
    expect(formatWind(null, null, 44)).toBe('sustained not reported, gusts 27 mph (44 km/h)');
  });
});

describe('cToF / fToC', () => {
  it('converts Celsius to Fahrenheit', () => {
    expect(cToF(0)).toBe(32);
    expect(cToF(100)).toBe(212);
    expect(cToF(-40)).toBe(-40);
  });

  it('converts Fahrenheit to Celsius', () => {
    expect(fToC(32)).toBe(0);
    expect(fToC(212)).toBe(100);
    expect(fToC(-40)).toBe(-40);
  });
});

describe('formatTimestamp', () => {
  describe('with explicit IANA time zone', () => {
    it('renders a UTC instant in the requested zone with named abbreviation (DST)', () => {
      // 15:00 UTC on 2026-04-19 = 8:00 AM PDT (during DST)
      const out = formatTimestamp('2026-04-19T15:00:00Z', 'America/Los_Angeles');
      expect(out).toContain('8:00 AM');
      expect(out).toContain('PDT');
      expect(out).toContain('Apr 19');
    });

    it('renders standard time abbreviation outside DST', () => {
      // 20:00 UTC on 2026-01-15 = 12:00 PM PST (standard time)
      const out = formatTimestamp('2026-01-15T20:00:00Z', 'America/Los_Angeles');
      expect(out).toContain('12:00 PM');
      expect(out).toContain('PST');
      expect(out).toContain('Jan 15');
    });

    it('renders Eastern, Central, Mountain, Hawaii zones with the right abbreviations', () => {
      const summer = '2026-07-04T16:00:00Z'; // 16:00 UTC
      expect(formatTimestamp(summer, 'America/New_York')).toContain('EDT');
      expect(formatTimestamp(summer, 'America/Chicago')).toContain('CDT');
      expect(formatTimestamp(summer, 'America/Denver')).toContain('MDT');
      expect(formatTimestamp(summer, 'America/Phoenix')).toContain('MST'); // No DST
      expect(formatTimestamp(summer, 'Pacific/Honolulu')).toContain('HST'); // No DST
    });

    it('respects the offset baked into the ISO string when converting to the zone', () => {
      // 06:00 PDT (which is 13:00 UTC) — same instant rendered in the same zone should be 6:00 AM
      const out = formatTimestamp('2026-04-19T06:00:00-07:00', 'America/Los_Angeles');
      expect(out).toContain('6:00 AM');
      expect(out).toContain('PDT');
    });
  });

  describe('without time zone', () => {
    it('renders ISO with offset using the offset suffix', () => {
      const out = formatTimestamp('2026-04-19T15:00:00-04:00');
      expect(out).toContain('Apr 19');
      expect(out).toContain('3:00 PM');
      expect(out).toContain('UTC-04:00');
    });

    it('renders ISO with Z using UTC suffix', () => {
      const out = formatTimestamp('2026-04-19T15:00:00Z');
      expect(out).toContain('Apr 19');
      expect(out).toContain('3:00 PM');
      expect(out).toContain('UTC');
      // Should not produce a numeric offset since it's already UTC
      expect(out).not.toMatch(/UTC[+-]\d/);
    });

    it('renders ISO with positive offset', () => {
      const out = formatTimestamp('2026-04-19T15:00:00+02:00');
      expect(out).toContain('UTC+02:00');
    });

    it('renders the whole wall-clock line in the offset it was sent with', () => {
      // ICU joins the date and time with ", " on Node and " at " on Bun.
      expect(formatTimestamp('2026-04-19T15:00:00-04:00')).toMatch(
        /^Sun, Apr 19(,| at) 3:00 PM UTC-04:00 \(2026-04-19T15:00:00-04:00\)$/,
      );
      expect(formatTimestamp('2026-11-11T00:22:00-06:00')).toMatch(
        /^Wed, Nov 11(,| at) 12:22 AM UTC-06:00 \(2026-11-11T00:22:00-06:00\)$/,
      );
      expect(formatTimestamp('2026-12-31T23:59:59.5Z')).toMatch(
        /^Thu, Dec 31(,| at) 11:59 PM UTC \(2026-12-31T23:59:59\.5Z\)$/,
      );
      expect(formatTimestamp('2026-07-04T12:05:00+05:30')).toMatch(
        /^Sat, Jul 4(,| at) 12:05 PM UTC\+05:30 \(2026-07-04T12:05:00\+05:30\)$/,
      );
    });

    it('treats explicit undefined and null timeZone the same as omission', () => {
      const iso = '2026-04-19T15:00:00-07:00';
      const baseline = formatTimestamp(iso);
      expect(formatTimestamp(iso, undefined)).toBe(baseline);
      expect(formatTimestamp(iso, null)).toBe(baseline);
    });
  });

  describe('the exact value after the local time (issue #99)', () => {
    it.each([
      [
        'seconds and a zone that moves the day',
        '2026-12-15T01:53:32+00:00',
        'America/New_York',
        /^Mon, Dec 14(,| at) 8:53\sPM EST \(2026-12-15T01:53:32\+00:00\)$/,
      ],
      [
        'a year the local time leaves out',
        '2027-01-01T07:30:00Z',
        'America/Los_Angeles',
        /^Thu, Dec 31(,| at) 11:30\sPM PST \(2027-01-01T07:30:00Z\)$/,
      ],
      [
        'fractional seconds',
        '2026-04-19T15:00:00.123Z',
        'America/Denver',
        /^Sun, Apr 19(,| at) 9:00\sAM MDT \(2026-04-19T15:00:00\.123Z\)$/,
      ],
    ])('keeps %s', (_label, iso, timeZone, rendered) => {
      expect(formatTimestamp(iso, timeZone)).toMatch(rendered);
    });

    it('is plain text: a parseable value that holds markup comes back unescaped, for the call site to escape once', () => {
      // `Date` ignores parenthesized text, so a value that parses can still hold markup.
      const value = '2026-12-15 (x [a](b) <i>)';
      expect(formatTimestamp(value, 'America/New_York').endsWith(` (${value})`)).toBe(true);
      expect(formatTimestamp(value)).toBe(value);
    });

    it.each([
      ['America/New_York'],
      ['America/St_Johns'],
      ['Pacific/Guam'],
      ['Pacific/Pago_Pago'],
      [undefined],
    ])('reads the same after inline escaping in zone %s', (timeZone) => {
      const rendered = formatTimestamp('2026-12-15T01:53:32+00:00', timeZone);
      expect(rendered).toContain(' (2026-12-15T01:53:32+00:00)');
      expect(escapeMarkdownInline(rendered)).toBe(rendered);
    });
  });

  describe('error handling', () => {
    it('returns the original string for an unparseable timestamp', () => {
      expect(formatTimestamp('not-a-date')).toBe('not-a-date');
      expect(formatTimestamp('not-a-date', 'America/Los_Angeles')).toBe('not-a-date');
    });

    it('returns the original string for ISO formats the offset regex does not match', () => {
      // Date.parse handles this, but the offset-only formatter falls back to it
      const weird = '2026-04-19T15:00:00';
      expect(formatTimestamp(weird)).toBe(weird);
    });
  });
});

describe('zoneCodeToTimeZone', () => {
  it('maps zone codes (Z) to the state primary IANA zone', () => {
    expect(zoneCodeToTimeZone('WAZ558')).toBe('America/Los_Angeles');
    expect(zoneCodeToTimeZone('NYZ072')).toBe('America/New_York');
    expect(zoneCodeToTimeZone('OKZ033')).toBe('America/Chicago');
    expect(zoneCodeToTimeZone('COZ001')).toBe('America/Denver');
  });

  it('maps county codes (C) to the state primary IANA zone', () => {
    expect(zoneCodeToTimeZone('WAC033')).toBe('America/Los_Angeles');
    expect(zoneCodeToTimeZone('CAC037')).toBe('America/Los_Angeles');
    expect(zoneCodeToTimeZone('TXC201')).toBe('America/Chicago');
  });

  it('handles US territories', () => {
    expect(zoneCodeToTimeZone('PRZ001')).toBe('America/Puerto_Rico');
    expect(zoneCodeToTimeZone('VIZ001')).toBe('America/Puerto_Rico');
    expect(zoneCodeToTimeZone('HIZ001')).toBe('Pacific/Honolulu');
    expect(zoneCodeToTimeZone('AKZ021')).toBe('America/Anchorage');
    expect(zoneCodeToTimeZone('GUZ001')).toBe('Pacific/Guam');
  });

  it('is case insensitive', () => {
    expect(zoneCodeToTimeZone('waz558')).toBe('America/Los_Angeles');
    expect(zoneCodeToTimeZone('WaC033')).toBe('America/Los_Angeles');
  });

  it('returns undefined for null, undefined, or empty input', () => {
    expect(zoneCodeToTimeZone(undefined)).toBeUndefined();
    expect(zoneCodeToTimeZone(null)).toBeUndefined();
    expect(zoneCodeToTimeZone('')).toBeUndefined();
  });

  it('returns undefined for malformed codes', () => {
    expect(zoneCodeToTimeZone('XYZ')).toBeUndefined(); // too short / wrong middle
    expect(zoneCodeToTimeZone('WA558')).toBeUndefined(); // missing Z/C
    expect(zoneCodeToTimeZone('WAX558')).toBeUndefined(); // wrong middle char
    expect(zoneCodeToTimeZone('WAZ55')).toBeUndefined(); // too few digits
    expect(zoneCodeToTimeZone('WAZ5588')).toBeUndefined(); // too many digits
    expect(zoneCodeToTimeZone('1AZ558')).toBeUndefined(); // numeric prefix
  });

  it('returns undefined for an unknown US state prefix', () => {
    // ZZ is not a real US state prefix
    expect(zoneCodeToTimeZone('ZZZ001')).toBeUndefined();
  });

  it('produces zones that all resolve through Intl (no typos)', () => {
    // Round-trip every entry through Intl.DateTimeFormat to catch typos in the static map.
    const samplePrefixes = [
      'AL',
      'AK',
      'AZ',
      'AR',
      'CA',
      'CO',
      'CT',
      'DE',
      'DC',
      'FL',
      'GA',
      'HI',
      'ID',
      'IL',
      'IN',
      'IA',
      'KS',
      'KY',
      'LA',
      'ME',
      'MD',
      'MA',
      'MI',
      'MN',
      'MS',
      'MO',
      'MT',
      'NE',
      'NV',
      'NH',
      'NJ',
      'NM',
      'NY',
      'NC',
      'ND',
      'OH',
      'OK',
      'OR',
      'PA',
      'RI',
      'SC',
      'SD',
      'TN',
      'TX',
      'UT',
      'VT',
      'VA',
      'WA',
      'WV',
      'WI',
      'WY',
      'AS',
      'GU',
      'MP',
      'PR',
      'VI',
    ];
    for (const prefix of samplePrefixes) {
      const tz = zoneCodeToTimeZone(`${prefix}Z001`);
      expect(tz, `state ${prefix} should resolve`).toBeDefined();
      // If Intl rejects the zone, this throws — proves the IANA name is valid
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: tz })).not.toThrow();
    }
  });
});
