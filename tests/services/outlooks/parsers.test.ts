/**
 * @fileoverview Tests for national outlook timestamp/date parsers and all 10 MapServer hit
 * parsers over raw live upstream fixtures and edge cases (dummy polygons, overlaps, WSSI
 * layer 1 end_time, Fire layer-order flip, SPC CIG1–CIG3 & Days 5–8 null times, CPC dates).
 * @module tests/services/outlooks/parsers
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeRequestedOutlooks } from '@/services/outlooks/catalog.js';
import {
  parseCpcDate,
  parseCpcExtendedHits,
  parseCpcMonthlyHits,
  parseCpcSeasonalHits,
  parseExcessiveRainHits,
  parseFireHits,
  parseSevereHits,
  parseSpcTimestamp,
  parseWinterHits,
  parseWpcSqlTimestamp,
  parseWssiTimestamp,
} from '@/services/outlooks/parsers.js';
import type { IdentifyHit } from '@/services/upstream/map-service.js';

function loadHits(name: string): IdentifyHit[] {
  const raw = JSON.parse(
    readFileSync(new URL(`../../fixtures/outlooks/${name}`, import.meta.url), 'utf8'),
  ) as { results: IdentifyHit[] };
  return raw.results;
}

describe('normalizeRequestedOutlooks', () => {
  it('defaults omitted or empty arrays to all categories except monthly and seasonal', () => {
    expect(normalizeRequestedOutlooks()).toEqual([
      'severe',
      'excessive_rain',
      'winter',
      'fire',
      'extended',
    ]);
    expect(normalizeRequestedOutlooks([])).toEqual([
      'severe',
      'excessive_rain',
      'winter',
      'fire',
      'extended',
    ]);
  });

  it('deduplicates and sorts categories into canonical order', () => {
    expect(normalizeRequestedOutlooks(['seasonal', 'fire', 'severe', 'fire', 'monthly'])).toEqual([
      'severe',
      'fire',
      'monthly',
      'seasonal',
    ]);
  });
});

describe('timestamp and date parsers', () => {
  it('parses SPC compact YYYYMMDDHHMM UTC instants strictly', () => {
    expect(parseSpcTimestamp('202612291300')).toBe('2026-12-29T13:00:00Z');
    expect(parseSpcTimestamp('202701010000')).toBe('2027-01-01T00:00:00Z');
    expect(parseSpcTimestamp('202602301200')).toBeNull(); // Feb 30 invalid
    expect(parseSpcTimestamp('')).toBeNull();
    expect(parseSpcTimestamp(null)).toBeNull();
  });

  it('parses WPC SQL YYYY-MM-DD HH:MM:SS UTC instants strictly', () => {
    expect(parseWpcSqlTimestamp('2026-12-29 08:21:00')).toBe('2026-12-29T08:21:00Z');
    expect(parseWpcSqlTimestamp('2026-13-01 12:00:00')).toBeNull();
    expect(parseWpcSqlTimestamp(undefined)).toBeNull();
  });

  it('parses WSSI HHZ YYYY/MM/DD UTC instants strictly', () => {
    expect(parseWssiTimestamp('12Z 2026/12/29')).toBe('2026-12-29T12:00:00Z');
    expect(parseWssiTimestamp('06Z 2027/01/01')).toBe('2027-01-01T06:00:00Z');
    expect(parseWssiTimestamp('25Z 2026/12/29')).toBeNull();
    expect(parseWssiTimestamp(null)).toBeNull();
  });

  it('formats CPC UTC midnight epoch ms as unshifted YYYY-MM-DD calendar dates', () => {
    expect(parseCpcDate(1798416000000)).toBe('2026-12-28');
    expect(parseCpcDate(1798934400000)).toBe('2027-01-03');
    expect(parseCpcDate(1799280000000)).toBe('2027-01-07');
    expect(parseCpcDate(1797465600000)).toBe('2026-12-17');
    expect(parseCpcDate(null)).toBeNull();
    expect(parseCpcDate(Number.NaN)).toBeNull();
  });
});

describe('parseSevereHits (SPC_wx_outlks)', () => {
  it('parses Monterey Day 1 TSTM from raw capture', () => {
    const parsed = parseSevereHits(loadHits('monterey-spc-wx.json'));
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods).toHaveLength(8);
    expect(parsed.periods[0]).toEqual({
      period: 'Day 1',
      category: 'TSTM',
      categoryLabel: 'General Thunderstorms Risk',
      hazards: [],
      validStart: '2026-12-29T13:00:00Z',
      validEnd: '2026-12-30T12:00:00Z',
      issuedAt: '2026-12-29T12:51:00Z',
    });
    expect(parsed.periods[1]?.category).toBeNull();
  });

  it('parses active Day 2 MRGL with tornado and wind probabilities from raw capture', () => {
    const parsed = parseSevereHits(loadHits('active-spc-day2-mrgl.json'));
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods[1]).toEqual({
      period: 'Day 2',
      category: 'MRGL',
      categoryLabel: 'Marginal Risk',
      hazards: [
        {
          hazard: 'tornado',
          probabilityPercent: 2,
          conditionalIntensity: null,
          label: '2% Tornado Risk',
        },
        {
          hazard: 'wind',
          probabilityPercent: 5,
          conditionalIntensity: null,
          label: '5% Wind Risk',
        },
      ],
      validStart: '2026-12-30T12:00:00Z',
      validEnd: '2026-12-31T12:00:00Z',
      issuedAt: '2026-12-29T05:36:00Z',
    });
  });

  it('parses active Day 3 MRGL + severe prob from raw capture', () => {
    const parsed = parseSevereHits(loadHits('active-spc-day3-mrgl.json'));
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods[2]).toEqual({
      period: 'Day 3',
      category: 'MRGL',
      categoryLabel: 'Marginal Risk',
      hazards: [
        {
          hazard: 'severe',
          probabilityPercent: 5,
          conditionalIntensity: null,
          label: '5% Any Severe Risk',
        },
      ],
      validStart: '2026-12-31T12:00:00Z',
      validEnd: '2027-01-01T12:00:00Z',
      issuedAt: '2026-12-29T08:22:00Z',
    });
  });

  it('merges CIG1–CIG3 with probabilities, keeps highest overlapping polygon, ignores dn <= 0 dummies, and leaves Days 5–8 times null', () => {
    const hits: IdentifyHit[] = [
      // Overlapping Day 1 categorical: TSTM (dn=2) and ENH (dn=5) → ENH wins
      {
        layerId: 1,
        layerName: 'Day 1 Categorical Outlook',
        attributes: {
          dn: 2,
          valid: '202612291300',
          expire: '202612301200',
          issue: '202612291251',
          label: 'TSTM',
          label2: 'General Thunderstorms Risk',
        },
      },
      {
        layerId: 1,
        layerName: 'Day 1 Categorical Outlook',
        attributes: {
          dn: 5,
          valid: '202612291300',
          expire: '202612301200',
          issue: '202612291251',
          label: 'ENH',
          label2: 'Enhanced Risk',
        },
      },
      // Overlapping Tornado CI (CIG1 + CIG2) + Tornado Prob (10%)
      {
        layerId: 2,
        layerName: 'Day 1 Tornado Conditional Intensity',
        attributes: { dn: 1, label: 'CIG1', label2: 'Conditional Intensity Group 1' },
      },
      {
        layerId: 2,
        layerName: 'Day 1 Tornado Conditional Intensity',
        attributes: { dn: 2, label: 'CIG2', label2: 'Conditional Intensity Group 2' },
      },
      {
        layerId: 3,
        layerName: 'Day 1 Probabilistic Tornado Outlook',
        attributes: { dn: 10, label: '0.10', label2: '10% Tornado Risk' },
      },
      // Day 3 Severe CIG3 without separate prob hit
      {
        layerId: 18,
        layerName: 'Day 3 Severe Conditional Intensity',
        attributes: {
          dn: 3,
          valid: '202612311200',
          expire: '202701011200',
          issue: '202612290822',
          label: 'CIG3',
          label2: 'Conditional Intensity Group 3',
        },
      },
      // Day 4 Atlantic dummy (dn=0) → ignored
      {
        layerId: 21,
        layerName: 'Day 4 Probabilistic Outlook',
        attributes: { dn: 0, valid: null, expire: null, issue: null, label: null, label2: null },
      },
      // Day 5 real prob hit (no time/label columns on L22)
      {
        layerId: 22,
        layerName: 'Day 5 Probabilistic Outlook',
        attributes: { dn: 15 },
      },
      // Day 6 dummy (dn=0) → ignored
      {
        layerId: 23,
        layerName: 'Day 6 Probabilistic Outlook',
        attributes: { dn: 0 },
      },
    ];

    const parsed = parseSevereHits(hits);
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods[0]?.category).toBe('ENH');
    expect(parsed.periods[0]?.categoryLabel).toBe('Enhanced Risk');
    expect(parsed.periods[0]?.hazards).toEqual([
      {
        hazard: 'tornado',
        probabilityPercent: 10,
        conditionalIntensity: 'CIG2',
        label: '10% Tornado Risk',
      },
    ]);
    expect(parsed.periods[2]?.hazards).toEqual([
      {
        hazard: 'severe',
        probabilityPercent: null,
        conditionalIntensity: 'CIG3',
        label: 'Conditional Intensity Group 3',
      },
    ]);
    expect(parsed.periods[3]?.hazards).toEqual([]);
    expect(parsed.periods[4]).toEqual({
      period: 'Day 5',
      category: null,
      categoryLabel: null,
      hazards: [
        {
          hazard: 'severe',
          probabilityPercent: 15,
          conditionalIntensity: null,
          label: '15% Severe Risk',
        },
      ],
      validStart: null,
      validEnd: null,
      issuedAt: null,
    });
    expect(parsed.periods[5]?.hazards).toEqual([]);
  });

  it('reports zero real hits when only dn <= 0 dummy polygons arrive', () => {
    const parsed = parseSevereHits([
      { layerId: 21, layerName: 'Day 4 Probabilistic Outlook', attributes: { dn: 0 } },
      { layerId: 22, layerName: 'Day 5 Probabilistic Outlook', attributes: { dn: 0 } },
    ]);
    expect(parsed.hasRealHits).toBe(false);
  });
});

describe('parseExcessiveRainHits (wpc_precip_hazards)', () => {
  it('parses Monterey Days 1–4 ERO from raw capture and keeps highest dn on overlap', () => {
    const raw = loadHits('monterey-wpc-ero.json');
    const withOverlap: IdentifyHit[] = [
      ...raw,
      {
        layerId: 0,
        layerName: 'Excessive Rainfall Day 1',
        attributes: {
          dn: 1,
          outlook: 'Marginal (At Least 5%)',
          start_time: '2026-12-29 12:00:00',
          end_time: '2026-12-30 12:00:00',
          issue_time: '2026-12-29 08:21:00',
        },
      },
    ];
    const parsed = parseExcessiveRainHits(withOverlap);
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods).toHaveLength(5);
    expect(parsed.periods[0]).toEqual({
      period: 'Day 1',
      risk: 'Moderate (At Least 40%)',
      validStart: '2026-12-29T12:00:00Z',
      validEnd: '2026-12-30T12:00:00Z',
      issuedAt: '2026-12-29T08:21:00Z',
    });
    expect(parsed.periods[1]?.risk).toBe('Slight (At Least 15%)');
    expect(parsed.periods[2]?.risk).toBe('Slight (At Least 15%)');
    expect(parsed.periods[3]?.risk).toBe('Slight (At Least 15%)');
    expect(parsed.periods[4]?.risk).toBeNull();
  });
});

describe('parseWinterHits (wpc_wssi)', () => {
  it('parses Truckee Overall Days 1–3 + Days 1–3 combined, layer 1 end_time, and mixed-cycle components', () => {
    const parsed = parseWinterHits(loadHits('truckee-wpc-wssi.json'));
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods).toHaveLength(4);
    expect(parsed.periods[0]).toEqual({
      period: 'Day 1',
      overallImpact: 'MODERATE',
      components: [
        { component: 'snow_amount', impact: 'MODERATE', issuedAt: '2026-12-29T12:00:00Z' },
        { component: 'snow_load', impact: 'MODERATE', issuedAt: '2026-12-29T12:00:00Z' },
        { component: 'blowing_snow', impact: 'MODERATE', issuedAt: '2026-12-29T12:00:00Z' },
      ],
      validStart: '2026-12-29T12:00:00Z',
      validEnd: '2026-12-30T12:00:00Z',
      issuedAt: '2026-12-29T12:00:00Z',
    });
    // Day 2: Overall is MAJOR issued 10Z while Snow Amount is EXTREME issued 12Z
    expect(parsed.periods[1]).toEqual({
      period: 'Day 2',
      overallImpact: 'MAJOR',
      components: [
        { component: 'snow_amount', impact: 'EXTREME', issuedAt: '2026-12-29T12:00:00Z' },
        { component: 'snow_load', impact: 'MODERATE', issuedAt: '2026-12-29T12:00:00Z' },
        { component: 'blowing_snow', impact: 'MAJOR', issuedAt: '2026-12-29T12:00:00Z' },
      ],
      validStart: '2026-12-30T06:00:00Z',
      validEnd: '2026-12-31T06:00:00Z',
      issuedAt: '2026-12-29T10:00:00Z',
    });
    expect(parsed.periods[2]?.overallImpact).toBe('MAJOR');
    expect(parsed.periods[3]).toEqual({
      period: 'Days 1-3',
      overallImpact: 'EXTREME',
      components: [
        { component: 'snow_amount', impact: 'EXTREME', issuedAt: '2026-12-29T12:00:00Z' },
        { component: 'snow_load', impact: 'MODERATE', issuedAt: '2026-12-29T12:00:00Z' },
        { component: 'blowing_snow', impact: 'MAJOR', issuedAt: '2026-12-29T12:00:00Z' },
      ],
      validStart: '2026-12-29T12:00:00Z',
      validEnd: '2027-01-01T12:00:00Z',
      issuedAt: '2026-12-29T12:00:00Z',
    });
  });

  it('picks highest WSSI impact rank when overlapping polygons hit the same layer', () => {
    const parsed = parseWinterHits([
      {
        layerId: 1,
        layerName: 'Overall_Impact_Day_1',
        attributes: {
          impact: 'MINOR',
          start_time: '12Z 2026/12/29',
          end_time: '12Z 2026/12/30',
          issue_time: '12Z 2026/12/29',
        },
      },
      {
        layerId: 1,
        layerName: 'Overall_Impact_Day_1',
        attributes: {
          impact: 'MAJOR',
          start_time: '12Z 2026/12/29',
          end_time: '12Z 2026/12/30',
          issue_time: '12Z 2026/12/29',
        },
      },
    ]);
    expect(parsed.periods[0]?.overallImpact).toBe('MAJOR');
  });
});

describe('parseFireHits (SPC_firewx)', () => {
  it('ignores all 12 dn=0 Kansas dummy polygons from raw capture', () => {
    const parsed = parseFireHits(loadHits('kansas-dummy-spc-firewx.json'));
    expect(parsed.hasRealHits).toBe(false);
    expect(parsed.periods).toHaveLength(8);
    expect(
      parsed.periods.every((p) => p.windRhRisk === null && p.dryThunderstormRisk === null),
    ).toBe(true);
  });

  it('maps Days 1–2 dn values with null issuedAt and handles the Day 3–8 layer-order flip', () => {
    const hits: IdentifyHit[] = [
      // Day 1: L1=Wind/RH (overlap 5 & 8 → Critical), L2=DryT (5 → Iso DryT)
      {
        layerId: 1,
        layerName: 'Day 1 Outlook',
        attributes: { dn: 5, valid: '202612291200', expire: '202612301200' },
      },
      {
        layerId: 1,
        layerName: 'Day 1 Outlook',
        attributes: { dn: 8, valid: '202612291200', expire: '202612301200' },
      },
      {
        layerId: 2,
        layerName: 'Day 1 Outlook Dry Thunderstorm',
        attributes: { dn: 5, valid: '202612291200', expire: '202612301200' },
      },
      // Day 2: L4=Wind/RH (10 → Extreme), L5=DryT (8 → Scattered DryT)
      {
        layerId: 4,
        layerName: 'Day 2 Outlook',
        attributes: { dn: 10, valid: '202612301200', expire: '202612311200' },
      },
      {
        layerId: 5,
        layerName: 'Day 2 Outlook Dry Thunderstorm',
        attributes: { dn: 8, valid: '202612301200', expire: '202612311200' },
      },
      // Day 3 FLIPPED: L7=DryT (0.10), L8=Wind/RH (0.40)
      {
        layerId: 7,
        layerName: 'Day 3 Dry Thunderstorm',
        attributes: {
          dn: 10,
          valid: '202612311200',
          expire: '202701011200',
          issue: '202612292042',
          label: '0.10',
          label2: ' ',
        },
      },
      {
        layerId: 8,
        layerName: 'Day 3 Winds and Low Humidity',
        attributes: {
          dn: 40,
          valid: '202612311200',
          expire: '202701011200',
          issue: '202612292042',
          label: '0.40',
          label2: 'Critical Fire Weather Area (40%)',
        },
      },
      // Day 4 dummy on L10 → ignored
      {
        layerId: 10,
        layerName: 'Day 4 Dry Thunderstorm',
        attributes: {
          dn: 0,
          valid: '202701011200',
          expire: '202701021200',
          issue: '202612292042',
          label: 'Probability Too Low',
          label2: ' ',
        },
      },
    ];

    const parsed = parseFireHits(hits);
    expect(parsed.hasRealHits).toBe(true);
    expect(parsed.periods[0]).toEqual({
      period: 'Day 1',
      windRhRisk: 'Critical',
      dryThunderstormRisk: 'Iso DryT',
      validStart: '2026-12-29T12:00:00Z',
      validEnd: '2026-12-30T12:00:00Z',
      issuedAt: null,
    });
    expect(parsed.periods[1]).toEqual({
      period: 'Day 2',
      windRhRisk: 'Extreme',
      dryThunderstormRisk: 'Scattered DryT',
      validStart: '2026-12-30T12:00:00Z',
      validEnd: '2026-12-31T12:00:00Z',
      issuedAt: null,
    });
    expect(parsed.periods[2]).toEqual({
      period: 'Day 3',
      windRhRisk: 'Critical Fire Weather Area (40%)',
      dryThunderstormRisk: '10%',
      validStart: '2026-12-31T12:00:00Z',
      validEnd: '2027-01-01T12:00:00Z',
      issuedAt: '2026-12-29T20:42:00Z',
    });
    expect(parsed.periods[3]?.dryThunderstormRisk).toBeNull();
    expect(parsed.periods[3]?.windRhRisk).toBeNull();
  });
});

describe('CPC parsers (extended, monthly, seasonal)', () => {
  it('parses Seattle 6–10 and 8–14 day outlooks with unshifted YYYY-MM-DD dates', () => {
    const p610 = parseCpcExtendedHits('6-10 Day', loadHits('seattle-cpc-6-10.json'));
    const p814 = parseCpcExtendedHits('8-14 Day', loadHits('seattle-cpc-8-14.json'));
    expect(p610).toEqual({
      period: '6-10 Day',
      startDate: '2027-01-03',
      endDate: '2027-01-07',
      issuedDate: '2026-12-28',
      temperature: { category: 'Above', probabilityPercent: 50 },
      precipitation: { category: 'Above', probabilityPercent: 40 },
    });
    expect(p814).toEqual({
      period: '8-14 Day',
      startDate: '2027-01-05',
      endDate: '2027-01-11',
      issuedDate: '2026-12-28',
      temperature: { category: 'Above', probabilityPercent: 50 },
      precipitation: { category: 'Above', probabilityPercent: 40 },
    });
  });

  it('parses Alaska and Hawaii 6–10 day and empty San Juan', () => {
    expect(parseCpcExtendedHits('6-10 Day', loadHits('anchorage-cpc-6-10.json'))).toEqual({
      period: '6-10 Day',
      startDate: '2027-01-03',
      endDate: '2027-01-07',
      issuedDate: '2026-12-28',
      temperature: { category: 'Normal', probabilityPercent: 36 },
      precipitation: { category: 'Above', probabilityPercent: 33 },
    });
    expect(parseCpcExtendedHits('6-10 Day', loadHits('honolulu-cpc-6-10.json'))).toEqual({
      period: '6-10 Day',
      startDate: '2027-01-03',
      endDate: '2027-01-07',
      issuedDate: '2026-12-28',
      temperature: { category: 'Below', probabilityPercent: 33 },
      precipitation: { category: 'Below', probabilityPercent: 40 },
    });
    expect(parseCpcExtendedHits('6-10 Day', loadHits('sanjuan-cpc-6-10.json'))).toBeNull();
  });

  it('parses monthly temp + precip captures including EC and Hawaii Below 70%', () => {
    expect(
      parseCpcMonthlyHits(
        loadHits('seattle-cpc-monthly-temp.json'),
        loadHits('seattle-cpc-monthly-precip.json'),
      ),
    ).toEqual({
      validSeason: 'Jan 2027',
      issuedDate: '2026-12-17',
      temperature: { category: 'Above', probabilityPercent: 50 },
      precipitation: { category: 'EC', probabilityPercent: 33 },
    });
    expect(parseCpcMonthlyHits([], loadHits('honolulu-cpc-monthly-precip.json'))).toEqual({
      validSeason: 'Jan 2027',
      issuedDate: '2026-12-17',
      temperature: null,
      precipitation: { category: 'Below', probabilityPercent: 70 },
    });
  });

  it('parses all 13 seasonal leads preserving year-spanning valid_seas labels', () => {
    const leads = parseCpcSeasonalHits(
      loadHits('seattle-cpc-seasonal-temp.json'),
      loadHits('seattle-cpc-seasonal-precip.json'),
    );
    expect(leads).toHaveLength(13);
    expect(leads[0]).toEqual({
      lead: 1,
      validSeason: 'JFM 2027',
      issuedDate: '2026-12-17',
      temperature: { category: 'Above', probabilityPercent: 50 },
      precipitation: { category: 'EC', probabilityPercent: 33 },
    });
    expect(leads[10]).toEqual({
      lead: 11,
      validSeason: 'NDJ 2027-2028',
      issuedDate: '2026-12-17',
      temperature: { category: 'Above', probabilityPercent: 33 },
      precipitation: { category: 'EC', probabilityPercent: 33 },
    });
    expect(leads[11]).toEqual({
      lead: 12,
      validSeason: 'DJF 2027-2028',
      issuedDate: '2026-12-17',
      temperature: { category: 'EC', probabilityPercent: 33 },
      precipitation: { category: 'EC', probabilityPercent: 33 },
    });
    expect(leads[12]?.validSeason).toBe('JFM 2028');
  });
});
