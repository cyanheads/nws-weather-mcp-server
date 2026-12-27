/**
 * @fileoverview Tests for the storm report type matcher: what callers type, NWS's own names
 * old and new, and the pairs that must stay apart.
 * @module tests/services/storm-reports/event-types
 */

import { describe, expect, it } from 'vitest';
import {
  countEventTypes,
  eventTypeTest,
  KNOWN_EVENT_TYPES,
  knownTypesMatching,
} from '@/services/storm-reports/event-types.js';

const SNOW = ['Snow', 'Snow Squall', 'Snow/Ice Dmg'];
const FLOOD = ['Coastal Flood', 'Flash Flood', 'Flood', 'Ice Jam Flooding', 'Lakeshore Flood'];
const THUNDERSTORM_WIND = ['Marine Tstm Wind', 'Tstm Wnd Dmg', 'Tstm Wnd Gst'];
const NON_THUNDERSTORM_WIND = ['Non-Tstm Wnd Dmg', 'Non-Tstm Wnd Gst'];
const WIND = [
  'High Sust Winds',
  'Marine Tstm Wind',
  'Non-Tstm Wnd Dmg',
  'Non-Tstm Wnd Gst',
  'Tstm Wnd Dmg',
  'Tstm Wnd Gst',
];

describe('knownTypesMatching', () => {
  it.each([
    ['snow', SNOW],
    ['Heavy Snow', SNOW],
    ['snowfall', SNOW],
    ['HAIL', ['Hail', 'Marine Hail']],
    ['flood', FLOOD],
    ['floods', FLOOD],
    ['flooding', FLOOD],
    ['FLASH-FLOODING', ['Flash Flood']],
    ['wind', WIND],
    ['high winds', WIND],
    ['wind damage', ['Non-Tstm Wnd Dmg', 'Tstm Wnd Dmg']],
    ['wind gusts', ['Non-Tstm Wnd Gst', 'Tstm Wnd Gst']],
    ['thunderstorm wind', THUNDERSTORM_WIND],
    ['tstm winds', THUNDERSTORM_WIND],
    ['TSTM WND GST', ['Tstm Wnd Gst']],
    ['non-thunderstorm wind', NON_THUNDERSTORM_WIND],
    ['non tstm wnd', NON_THUNDERSTORM_WIND],
    ['wind chill', ['Wind Chill']],
    ['heavy rainfall', ['Freezing Rain', 'Rain']],
    ['tornadoes', ['Tornado']],
    ['fog', ['Fog']],
    ['dense fog', ['Fog']],
    ['hurricane', ['Tropical Cyclone']],
    ['tropical storms', ['Tropical Cyclone']],
    ['EXCESSIVE HEAT', ['Extreme Heat']],
    ['EXTR WIND CHILL', ['Wind Chill']],
    ['volcanic ashfall', ['Volcanic Ash']],
    ['water spouts', ['Waterspout']],
    ['wild fire', ['Wildfire']],
    ['surf', ['High Surf', 'Misc Mrn/Srf Hzd']],
    ['ice storm', ['Ice Storm']],
    ['Lake Shore Flood', ['Lakeshore Flood']],
    ['freeze', ['Freeze']],
    ['high tides', ['High Astr Tides']],
    ['astronomical tide', ['High Astr Tides']],
  ])('%j selects %j', (term, expected) => {
    expect(knownTypesMatching(term)).toEqual(expected);
  });

  it.each(['', '  ', 'heavy', 'mudslide', 'power outage', 'snow, hail', '__proto__'])(
    '%j selects nothing',
    (term) => {
      expect(knownTypesMatching(term)).toEqual([]);
    },
  );

  it('selects every type by its own name', () => {
    expect(KNOWN_EVENT_TYPES.filter((type) => !knownTypesMatching(type).includes(type))).toEqual(
      [],
    );
  });
});

describe('eventTypeTest', () => {
  it('selects a type NWS does not list by a word of it', () => {
    expect(eventTypeTest('ice')('ICE SHOVE')).toBe(true);
    expect(eventTypeTest('rain')('HEAVY RAIN')).toBe(true);
    expect(eventTypeTest('snow')('ICE SHOVE')).toBe(false);
  });
});

describe('countEventTypes', () => {
  it('counts without case, in NWS spelling, most first and then by name', () => {
    expect(
      countEventTypes(['Rain', 'TSTM WND GST', 'Hail', 'Tstm Wnd Gst', 'ICE SHOVE', 'Ice Shove']),
    ).toEqual([
      { eventType: 'ICE SHOVE', count: 2 },
      { eventType: 'Tstm Wnd Gst', count: 2 },
      { eventType: 'Hail', count: 1 },
      { eventType: 'Rain', count: 1 },
    ]);
  });
});
