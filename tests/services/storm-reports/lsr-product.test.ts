/**
 * @fileoverview Tests for Local Storm Report parsing: real products from offices across the
 * country, then the entries people mistype.
 * @module tests/services/storm-reports/lsr-product
 */

import { describe, expect, it } from 'vitest';
import {
  type ProductReport,
  parseStormReportProduct,
} from '@/services/storm-reports/lsr-product.js';
import {
  afterMidnightProduct,
  anchorageProduct,
  correctedProduct,
  guamProduct,
  honoluluTypedProduct,
  injuryProduct,
  keyWestProduct,
  longCountyProduct,
  oceanNameProduct,
  pagoPagoProduct,
  sacramentoProduct,
  sanJuanProduct,
  staleHeaderProduct,
  traceProduct,
  unknownBasisProduct,
  zeroVisibilityProduct,
} from '../../fixtures/storm-report-products.js';
import { entryText, productText } from '../../fixtures/storm-report-upstream.js';

const parse = ({ productText: text }: { productText: string }) => parseStormReportProduct(text);

/** The one report of a product. */
function only(text: string): ProductReport {
  const { reports, unreadable } = parseStormReportProduct(text);
  expect(unreadable).toEqual([]);
  expect(reports).toHaveLength(1);
  return reports[0] as ProductReport;
}

describe('real products', () => {
  it('reads every field of a product, in product order', () => {
    expect(parse(sacramentoProduct)).toEqual({
      office: 'STO',
      correction: false,
      unreadable: [],
      reports: [
        {
          time: '2026-12-27T00:57:00Z',
          eventType: 'Flood',
          place: '2 S North Highlands',
          county: 'Sacramento',
          state: 'CA',
          latitude: 38.64,
          longitude: -121.39,
          magnitude: null,
          magnitudeBasis: null,
          magnitudeUnit: null,
          source: 'Law Enforcement',
          remarks:
            'CHP reported water had accumulated up to the fog line between Auburn Blvd Offramp and Business 80 Offramp on Eastbound I-80.',
        },
        {
          time: '2026-12-27T00:51:00Z',
          eventType: 'Flood',
          place: '4 S Lincoln',
          county: 'Placer',
          state: 'CA',
          latitude: 38.84,
          longitude: -121.31,
          magnitude: null,
          magnitudeBasis: null,
          magnitudeUnit: null,
          source: 'Law Enforcement',
          remarks:
            'CHP reported roadway flooding at the intersection of Industrial Avenue and Athens Avenue in Placer County.',
        },
      ],
    });
  });

  it('reads all twelve Key West reports, marine zones as the county', () => {
    const { office, reports, unreadable } = parse(keyWestProduct);
    expect({ office, unreadable }).toEqual({ office: 'KEY', unreadable: [] });
    expect(reports.map(({ county, state, time }) => `${time} ${county} ${state}`)).toEqual([
      '2026-12-25T02:59:00Z FLC087 FL',
      '2026-12-25T05:14:00Z FLC087 FL',
      '2026-12-25T03:09:00Z FLC087 FL',
      '2026-12-25T04:40:00Z GMZ032 GM',
      '2026-12-25T06:20:00Z GMZ043 GM',
      '2026-12-25T04:01:00Z GMZ033 GM',
      '2026-12-25T05:10:00Z GMZ044 GM',
      '2026-12-25T06:30:00Z GMZ052 GM',
      '2026-12-25T07:43:00Z GMZ042 GM',
      '2026-12-25T04:18:00Z GMZ032 GM',
      '2026-12-25T01:27:00Z GMZ035 GM',
      '2026-12-25T05:27:00Z GMZ054 GM',
    ]);
  });

  it.each([
    [
      'a trace',
      traceProduct,
      { magnitude: 'T', magnitudeBasis: 'measured', magnitudeUnit: 'inch' },
    ],
    [
      'an amount of unknown basis',
      unknownBasisProduct,
      { magnitude: '58', magnitudeBasis: 'unknown', magnitudeUnit: 'mph' },
    ],
    [
      'a real zero, at its precision',
      zeroVisibilityProduct,
      { magnitude: '0.00', magnitudeBasis: 'estimated', magnitudeUnit: 'mile' },
    ],
    ['no amount', sanJuanProduct, { magnitude: null, magnitudeBasis: null, magnitudeUnit: null }],
  ])('reads %s', (_, product, expected) => {
    expect(parse(product).reports[0]).toMatchObject(expected);
  });

  it.each([
    ['AST', sanJuanProduct, 'SJU', '2026-12-26T07:18:00Z', 18.42, -66.04],
    ['ChST', guamProduct, 'GUM', '2026-08-06T02:30:00Z', 13.46, 144.73],
    ['SST', pagoPagoProduct, 'PPG', '2026-12-09T11:40:00Z', -14.34, -170.74],
    ['AKDT', anchorageProduct, 'AFC', '2026-09-15T21:35:00Z', 59.93, -164.03],
    ['HST', honoluluTypedProduct, 'HFO', '2026-09-08T12:00:00Z', 20.85, -156.66],
    ['EST, the evening before', afterMidnightProduct, 'ALY', '2026-12-25T03:39:00Z', 42.78, -73.87],
    ['EST, two days before', injuryProduct, 'OKX', '2026-12-24T19:00:00Z', 40.71, -73.96],
  ])('places a report in %s', (_, product, office, time, latitude, longitude) => {
    const parsed = parse(product);
    expect(parsed.office).toBe(office);
    expect(parsed.reports[0]).toMatchObject({ time, latitude, longitude });
  });

  it('keeps the line after a casualty count, and joins wrapped ones', () => {
    expect(parse(injuryProduct).reports[0]?.remarks).toBe(
      '*** 1 INJ ***\nA woman sustained head injuries due to a large fallen tree at the intersection of Marcy Avenue and South 9th Street in Williamsburg. Time estimated.',
    );
  });

  it('joins lines an office wraps narrower than the rest', () => {
    expect(parse(guamProduct).reports[0]?.remarks).toBe(
      'Landslide reported at Nimitz Hill, photo submitted by the public shows debris covering one lane.',
    );
  });

  it('reads a county that fills its column, and keeps station details on their lines', () => {
    expect(parse(longCountyProduct).reports[1]).toMatchObject({
      county: 'City of Martinsvill',
      state: 'VA',
      source: 'Co-Op Observer',
      remarks: 'Observation Site ID: COOPMARV2\nData Provider: Synoptic (COOP)',
    });
  });

  it('reads a report with an ocean run into its source as having no county or state', () => {
    expect(
      parse(oceanNameProduct).reports.map(({ county, source, state }) => [county, state, source]),
    ).toEqual([
      ['Bergen', 'NJ', 'ASOS/AWOS'],
      [null, null, 'Mesonet'],
    ]);
  });

  it('reads a state typed off its column', () => {
    expect(
      parse(honoluluTypedProduct).reports.map(({ county, source, state }) => [
        county,
        state,
        source,
      ]),
    ).toEqual([
      ['MAUI', 'HI', 'MEDIA'],
      ['HAWAII', 'HI', 'SOCIAL MEDIA'],
    ]);
  });

  it('knows a correction by its title or its header, and times it by its zone alone', () => {
    expect(parse(correctedProduct).correction).toBe(true);
    // Sent 95 minutes after its header says.
    expect(parse(staleHeaderProduct)).toMatchObject({
      correction: true,
      reports: [{ time: '2026-12-24T20:08:00Z', magnitudeUnit: 'MPH', remarks: 'EGMONT KEY' }],
    });
    expect(parse(sacramentoProduct).correction).toBe(false);
  });
});

describe('amounts', () => {
  it.each([
    ['M10.2 inch', '10.2', 'measured', 'inch'],
    ['E0.3 INCH', '0.3', 'estimated', 'INCH'],
    ['ET inch', 'T', 'estimated', 'inch'],
    ['M.25 inch', '.25', 'measured', 'inch'],
    ['M-20 F', '-20', 'measured', 'F'],
    ['E80+ MPH', '80+', 'estimated', 'MPH'],
    ['1.75 INCH', '1.75', null, 'INCH'],
    ['M59', '59', 'measured', null],
    ['EF4', 'EF4', null, null],
    ['TREES', 'TREES', null, null],
    ['E', 'E', null, null],
  ])('reads %j', (magnitude, amount, basis, unit) => {
    expect(only(productText({ entries: [{ time: '0457 AM', magnitude }] }))).toMatchObject({
      magnitude: amount,
      magnitudeBasis: basis,
      magnitudeUnit: unit,
    });
  });
});

describe('remarks', () => {
  it('keeps paragraphs, and stops at the next entry and at the end mark', () => {
    const { reports } = parseStormReportProduct(
      productText({
        entries: [
          { time: '0457 AM', remarks: ['First paragraph.', '', 'Second one.'] },
          { time: '0451 AM' },
        ],
      }).replace('$$', 'Narrative summary of the storm.\n\n$$'),
    );
    expect(reports.map(({ remarks }) => remarks)).toEqual([
      'First paragraph.\n\nSecond one.',
      null,
    ]);
  });

  it('keeps a remark line typed at the margin', () => {
    const text = productText({ entries: [{ time: '0457 AM', remarks: ['Tree down.'] }] });
    expect(only(text.replace('            Tree down.', 'Tree down.')).remarks).toBe('Tree down.');
  });
});

describe('entries that cannot be placed', () => {
  const good = entryText({ time: '0457 AM' });

  it.each([
    [
      'no position',
      good.replace('39.30N 120.20W', ''),
      { time: '2026-12-27T12:57:00Z', position: undefined },
    ],
    [
      'a position off the globe',
      good.replace('39.30N', '99.30N'),
      { time: '2026-12-27T12:57:00Z', position: undefined },
    ],
    [
      'an impossible date',
      good.replace('12/27/2026', '12/32/2026'),
      { time: undefined, position: { latitude: 39.3, longitude: -120.2 } },
    ],
    [
      'a date with letters',
      good.replace('12/27/2026', '12/2A/2026'),
      { time: undefined, position: { latitude: 39.3, longitude: -120.2 } },
    ],
    [
      'an unreadable time over a date',
      good.replace('0457 AM', '04S7 AM'),
      { time: undefined, position: { latitude: 39.3, longitude: -120.2 } },
    ],
    [
      'no type',
      good.replace('Snow', '    '),
      { time: '2026-12-27T12:57:00Z', position: { latitude: 39.3, longitude: -120.2 } },
    ],
  ])('returns an entry with %s, with what it can read', (_, entry, expected) => {
    const parsed = parseStormReportProduct(
      productText({ entries: [entry, { time: '0451 AM', place: 'Tahoe City' }] }),
    );
    expect(parsed.unreadable).toHaveLength(1);
    expect(parsed.unreadable[0]).toMatchObject(expected);
    expect(parsed.unreadable[0]?.text).toContain('Truckee');
    // The entry after it is unharmed.
    expect(parsed.reports.map(({ place }) => place)).toEqual(['Tahoe City']);
  });

  it('returns a date with no line over it', () => {
    const parsed = parseStormReportProduct(
      productText({ entries: [entryText({ time: '0457 AM' }).split('\n').slice(1).join('\n')] }),
    );
    expect(parsed).toMatchObject({ reports: [], unreadable: [{ time: undefined }] });
  });

  it('counts every entry when the header has no zone it knows', () => {
    const parsed = parseStormReportProduct(
      productText({
        header: '512 AM XST Sun Dec 27 2026',
        entries: [{ time: '0457 AM' }, { time: '0451 AM' }],
      }),
    );
    expect(parsed.reports).toEqual([]);
    expect(parsed.unreadable).toHaveLength(2);
  });

  it.each([
    ['no entries', productText({ entries: [] })],
    ['no office line', productText({ entries: [good] }).replace('LSRSTO', '')],
    ['other text', 'THIS PRODUCT IS TEMPORARILY UNAVAILABLE'],
    ['nothing', ''],
  ])('counts a product with %s as one entry it could not read', (_, text) => {
    const { reports, unreadable } = parseStormReportProduct(text);
    expect(reports).toEqual([]);
    expect(unreadable).toHaveLength(1);
  });
});
