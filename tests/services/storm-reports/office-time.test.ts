/**
 * @fileoverview Tests for office-local product times: every zone name NWS writes, events on
 * the other side of a clock change, and times that don't exist.
 * @module tests/services/storm-reports/office-time
 */

import { describe, expect, it } from 'vitest';
import { officeClock, type WallClock } from '@/services/storm-reports/office-time.js';

/** `12/27/2026 0457 PM` as UTC, read on an office's clock. */
function utc(zone: string, office: string, date: string, time: string): string | undefined {
  const [month = 0, day = 0, year = 0] = date.split('/').map(Number);
  const wallClock: WallClock = {
    year,
    month,
    day,
    hour: Number(time.slice(0, 2)),
    minute: Number(time.slice(2, 4)),
    meridiem: time.endsWith('AM') ? 'AM' : 'PM',
  };
  const ms = officeClock(zone, office)?.(wallClock);
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

describe('officeClock', () => {
  it.each([
    ['EST', 'GSP', '12/27/2026', '2026-12-27T17:00:00.000Z'],
    ['CST', 'OUN', '12/27/2026', '2026-12-27T18:00:00.000Z'],
    ['MST', 'BOU', '12/27/2026', '2026-12-27T19:00:00.000Z'],
    ['PST', 'STO', '12/27/2026', '2026-12-27T20:00:00.000Z'],
    ['AKST', 'AFC', '12/27/2026', '2026-12-27T21:00:00.000Z'],
    ['EDT', 'GSP', '07/04/2026', '2026-07-04T16:00:00.000Z'],
    ['CDT', 'OUN', '07/04/2026', '2026-07-04T17:00:00.000Z'],
    ['MDT', 'BOU', '07/04/2026', '2026-07-04T18:00:00.000Z'],
    ['PDT', 'STO', '07/04/2026', '2026-07-04T19:00:00.000Z'],
    ['AKDT', 'AFC', '07/04/2026', '2026-07-04T20:00:00.000Z'],
    ['HST', 'HFO', '07/04/2026', '2026-07-04T22:00:00.000Z'],
    ['SST', 'PPG', '07/04/2026', '2026-07-04T23:00:00.000Z'],
    ['ChST', 'GUM', '07/04/2026', '2026-07-04T02:00:00.000Z'],
    ['CHST', 'GUM', '07/04/2026', '2026-07-04T02:00:00.000Z'],
    ['AST', 'SJU', '07/04/2026', '2026-07-04T16:00:00.000Z'],
    ['GMT', 'GUM', '07/04/2026', '2026-07-04T12:00:00.000Z'],
    ['UTC', 'GUM', '07/04/2026', '2026-07-04T12:00:00.000Z'],
  ])('reads noon in %s at %s', (zone, office, date, expected) => {
    expect(utc(zone, office, date, '1200 PM')).toBe(expected);
  });

  it.each([
    ['before daylight time ended', 'CST', 'OUN', '10/31/2026', '1130 PM', '2026-11-01T04:30:00Z'],
    ['the hour before it ended', 'CST', 'OUN', '11/01/2026', '1230 AM', '2026-11-01T05:30:00Z'],
    [
      'the repeated hour, header CST',
      'CST',
      'OUN',
      '11/01/2026',
      '0130 AM',
      '2026-11-01T07:30:00Z',
    ],
    [
      'the repeated hour, header CDT',
      'CDT',
      'OUN',
      '11/01/2026',
      '0130 AM',
      '2026-11-01T06:30:00Z',
    ],
    ['after it ended', 'CST', 'OUN', '11/01/2026', '0330 AM', '2026-11-01T09:30:00Z'],
    ['before daylight time began', 'EDT', 'OKX', '03/07/2026', '1000 PM', '2026-03-08T03:00:00Z'],
    ['after it began', 'EDT', 'OKX', '03/08/2026', '0300 AM', '2026-03-08T07:00:00Z'],
    ['Denver before the change', 'MST', 'BOU', '10/31/2026', '0400 PM', '2026-10-31T22:00:00Z'],
    ['Phoenix, which has none', 'MST', 'PSR', '10/31/2026', '0400 PM', '2026-10-31T23:00:00Z'],
    ['Flagstaff in summer', 'MST', 'FGZ', '07/04/2026', '0400 PM', '2026-07-04T23:00:00Z'],
  ])('reads an event across a clock change: %s', (_, zone, office, date, time, expected) => {
    expect(utc(zone, office, date, time)).toBe(new Date(expected).toISOString());
  });

  it('reads midnight as the start of its day', () => {
    expect(utc('EST', 'ALY', '12/25/2026', '1200 AM')).toBe('2026-12-25T05:00:00.000Z');
    expect(utc('EST', 'ALY', '12/25/2026', '1259 AM')).toBe('2026-12-25T05:59:00.000Z');
  });

  it.each([
    ['02/30/2026', '0100 PM'],
    ['13/01/2026', '0100 PM'],
    ['12/00/2026', '0100 PM'],
    ['12/27/2026', '1300 PM'],
    ['12/27/2026', '0160 PM'],
  ])('refuses a time that does not exist: %s %s', (date, time) => {
    expect(utc('PST', 'STO', date, time)).toBeUndefined();
  });

  it.each(['', 'XYZ', 'constructor'])('has no clock for the zone name %j', (zone) => {
    expect(officeClock(zone, 'STO')).toBeUndefined();
  });
});
