/**
 * @fileoverview Office-local times in NWS text products as UTC instants. A product states
 * one zone, in its header; the times under it carry none.
 * @module services/storm-reports/office-time
 */

const MINUTE_MS = 60_000;

/** An instant as a compact ISO 8601 UTC date-time. */
export const isoUtc = (epochMs: number) => new Date(epochMs).toISOString().replace('.000Z', 'Z');

/** What a zone name in a product header means. */
interface OfficeZone {
  /** IANA zone whose clock changes the name takes part in; absent for one with none. */
  readonly clock?: string;
  readonly offsetMinutes: number;
}

/**
 * Every zone name NWS offices write, uppercased (Guam's is printed `ChST`). `HST`, `SST`,
 * `CHST`, and `AST` (San Juan) have no daylight time.
 */
const OFFICE_ZONES: ReadonlyMap<string, OfficeZone> = new Map([
  ['EST', { offsetMinutes: -300, clock: 'America/New_York' }],
  ['EDT', { offsetMinutes: -240, clock: 'America/New_York' }],
  ['CST', { offsetMinutes: -360, clock: 'America/Chicago' }],
  ['CDT', { offsetMinutes: -300, clock: 'America/Chicago' }],
  ['MST', { offsetMinutes: -420, clock: 'America/Denver' }],
  ['MDT', { offsetMinutes: -360, clock: 'America/Denver' }],
  ['PST', { offsetMinutes: -480, clock: 'America/Los_Angeles' }],
  ['PDT', { offsetMinutes: -420, clock: 'America/Los_Angeles' }],
  ['AKST', { offsetMinutes: -540, clock: 'America/Anchorage' }],
  ['AKDT', { offsetMinutes: -480, clock: 'America/Anchorage' }],
  ['HST', { offsetMinutes: -600 }],
  ['SST', { offsetMinutes: -660 }],
  ['CHST', { offsetMinutes: 600 }],
  ['AST', { offsetMinutes: -240 }],
  ['UTC', { offsetMinutes: 0 }],
  ['GMT', { offsetMinutes: 0 }],
]);

/** Offices that write MST all year: Arizona has no daylight time. */
const YEAR_ROUND_MST_OFFICES: ReadonlySet<string> = new Set(['FGZ', 'PSR', 'TWC']);

const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** The UTC offset of an IANA zone at an instant, in minutes. */
function offsetAt(timeZone: string, epochMs: number): number {
  let format = clockFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
    clockFormats.set(timeZone, format);
  }
  const name = format.formatToParts(epochMs).find(({ type }) => type === 'timeZoneName')?.value;
  const [, sign, hours, minutes] = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name ?? '') ?? [];
  const magnitude = Number(hours ?? 0) * 60 + Number(minutes ?? 0);
  return sign === '-' ? -magnitude : magnitude;
}

/** Reads the wall-clock times of one product. */
export type OfficeClock = (wallClock: WallClock) => number | undefined;

/** A date and 12-hour time as a product prints them. */
export interface WallClock {
  readonly day: number;
  /** 0 to 12; 12 AM is midnight. */
  readonly hour: number;
  readonly meridiem: 'AM' | 'PM';
  readonly minute: number;
  readonly month: number;
  readonly year: number;
}

/** A wall clock as if it were UTC, or undefined when no such date or time exists. */
function wallClockMs({ day, hour, meridiem, minute, month, year }: WallClock): number | undefined {
  if (hour > 12 || minute > 59) return;
  const ms = Date.UTC(year, month - 1, day, (hour % 12) + (meridiem === 'PM' ? 12 : 0), minute);
  // `Date.UTC` rolls Feb 30 into March.
  const date = new Date(ms);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? ms : undefined;
}

/**
 * The clock of a product whose header states `zoneName`, or undefined for a name no office
 * writes. It returns the UTC epoch milliseconds of a wall-clock time.
 *
 * The name leads, not the header's own time against when NWS received the product: a
 * correction can keep the header time of the product it replaces, hours stale.
 *
 * An event before a clock change and reported after it was written down on the office's
 * earlier clock, so a time the header's offset puts on the other side of a change takes the
 * offset in force then.
 */
export function officeClock(zoneName: string, office: string): OfficeClock | undefined {
  const zone = OFFICE_ZONES.get(zoneName.toUpperCase());
  if (!zone) return;
  const { offsetMinutes } = zone;
  const changing = YEAR_ROUND_MST_OFFICES.has(office) ? undefined : zone.clock;
  return (wallClock) => {
    const wallMs = wallClockMs(wallClock);
    if (wallMs === undefined) return;
    const atHeaderOffset = wallMs - offsetMinutes * MINUTE_MS;
    if (changing === undefined) return atHeaderOffset;
    return wallMs - offsetAt(changing, atHeaderOffset) * MINUTE_MS;
  };
}
