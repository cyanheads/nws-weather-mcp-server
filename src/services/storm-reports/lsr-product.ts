/**
 * @fileoverview Parses the text of an NWS Local Storm Report product (`LSR`) into its
 * reports. The layout is in NWS Instruction 10-517, section 5: two fixed-column lines per
 * report, then its remarks indented under them.
 * @module services/storm-reports/lsr-product
 */

import { isoUtc, type OfficeClock, officeClock } from './office-time.js';

/** How an amount came to be known, from the letter in front of it. */
export type MagnitudeBasis = 'estimated' | 'measured' | 'unknown';

/** One report as its product states it. Text is NWS's own, cut where NWS cuts it. */
export interface ProductReport {
  /** County or parish name or code, or the marine zone code. */
  readonly county: string | null;
  readonly eventType: string;
  readonly latitude: number;
  readonly longitude: number;
  /** The amount at the precision given; `T` is a trace. Null when none was given. */
  readonly magnitude: string | null;
  readonly magnitudeBasis: MagnitudeBasis | null;
  readonly magnitudeUnit: string | null;
  readonly place: string | null;
  /** Wrapped lines joined; line and paragraph breaks NWS made on purpose are kept. */
  readonly remarks: string | null;
  /** Who reported it. */
  readonly source: string | null;
  readonly state: string | null;
  /** When the event happened, ISO 8601 UTC. */
  readonly time: string;
}

/**
 * An entry that can't be placed: its time, position, or type is missing or unreadable.
 * Carries what could be read, so a search can tell whether it might belong to it.
 */
export interface UnreadableEntry {
  readonly position?: { readonly latitude: number; readonly longitude: number } | undefined;
  /** The entry's two lines, spacing collapsed: a repeat in a summary product is the same entry. */
  readonly text: string;
  readonly time?: string | undefined;
}

/** One `LSR` product. */
export interface StormReportProduct {
  /** Whether NWS marked the product as a correction, in its title or its header. */
  readonly correction: boolean;
  /** Forecast office code, as product searches take it. */
  readonly office: string;
  readonly reports: readonly ProductReport[];
  readonly unreadable: readonly UnreadableEntry[];
}

/** First column of each field: the time line, then the detail line under it. */
const COLUMNS = {
  time: { eventType: 12, place: 29 },
  detail: { magnitude: 12, county: 29, source: 53 },
} as const;
/**
 * The county and state columns: 19 characters, which a long county name fills
 * (`City of MartinsvillVA`), then the code. In a line typed by hand the code can sit a
 * column or two off.
 */
const COUNTY_AND_STATE = [/^(.{19})([A-Z]{2})$/, /^(.*?) +([A-Z]{2})$/] as const;

const AWIPS_ID = /^LSR([A-Z0-9]{3})\b/;
/** `NWUS52 KTBW 242157 CCB`: the last group marks the second correction. */
const CORRECTED_HEADER = /^[A-Z]{4}\d{2} [A-Z]{4} \d{6} CC[A-Z]\b/;
const CORRECTED_TITLE = /^PRELIMINARY LOCAL STORM REPORT.*CORRECTED/i;
/** `512 PM PST Sat Dec 26 2026`: when the office wrote the product, and the zone of its times. */
const ISSUED_LINE = /^\d{3,4} [AP]M ([A-Za-z]{3,4}) [A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{4}/;
const EVENT_TIME = /^(\d{1,2})(\d{2}) ?([AP]M)(?= {2}|$)/;
const EVENT_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?= |$)/;
/** Nothing follows the position, so it is read from the end of the line. */
const POSITION = /(\d{1,2}\.\d{1,4})([NS]) {1,8}(\d{1,3}\.\d{1,4})([EW])$/;
const MAGNITUDE_BASIS: ReadonlyMap<string, MagnitudeBasis> = new Map([
  ['M', 'measured'],
  ['E', 'estimated'],
  ['U', 'unknown'],
]);
/** `M10.2 inch`, `E58 MPH`, `MT inch`, `M-20 F`: letter, amount, unit. A letter alone is optional. */
const MAGNITUDE = /^([MEU])?([-+<>]?(?:\d{1,6}(?:\.\d{0,4})?|\.\d{1,4})\+?|T)(?: +(\S.*))?$/;

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
const orNull = (text: string) => text.trim() || null;

/**
 * An amount field. One outside the usual shape, such as the tornado rating `EF4`, is
 * returned whole rather than split on a guess.
 */
function readMagnitude(
  field: string,
): Pick<ProductReport, 'magnitude' | 'magnitudeBasis' | 'magnitudeUnit'> {
  const text = collapse(field);
  const match = MAGNITUDE.exec(text);
  if (!match) return { magnitude: text || null, magnitudeBasis: null, magnitudeUnit: null };
  const [, letter = '', amount = '', unit] = match;
  return {
    magnitude: amount,
    magnitudeBasis: MAGNITUDE_BASIS.get(letter) ?? null,
    magnitudeUnit: unit ?? null,
  };
}

/** The position that ends a time line, and the column it starts at. */
function readPosition(line: string) {
  const match = POSITION.exec(line);
  if (!match) return;
  const latitude = Number(match[1]) * (match[2] === 'S' ? -1 : 1);
  const longitude = Number(match[3]) * (match[4] === 'W' ? -1 : 1);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return;
  return { column: match.index, latitude, longitude };
}

/** The UTC epoch milliseconds an entry's two lines state, or undefined when they don't. */
function readTime(timeLine: string, detailLine: string, clock: OfficeClock | undefined) {
  const time = EVENT_TIME.exec(timeLine);
  const date = EVENT_DATE.exec(detailLine);
  if (!time || !date || !clock) return;
  return clock({
    year: Number(date[3]),
    month: Number(date[1]),
    day: Number(date[2]),
    hour: Number(time[1]),
    minute: Number(time[2]),
    meridiem: time[3] === 'AM' ? 'AM' : 'PM',
  });
}

/**
 * The county and state fields. NWS writes some marine reports with neither and an ocean's
 * name run into the source (`AtlanMesonet`), which is no state code.
 */
function readCountyAndState(field: string): Pick<ProductReport, 'county' | 'state'> {
  const text = field.trimEnd();
  for (const pattern of COUNTY_AND_STATE) {
    const match = pattern.exec(text);
    if (match) return { county: orNull(collapse(match[1] ?? '')), state: match[2] ?? null };
  }
  return { county: orNull(collapse(text.slice(0, 19))), state: null };
}

/**
 * The narrowest width NWS wraps remarks at; most offices use 57. A line that ends with room
 * left for the next word was ended on purpose.
 */
const NARROWEST_WRAP = 44;

/**
 * Remarks with NWS's wrapping undone. The breaks it made on purpose stay: after a casualty
 * line (`*** 1 INJ ***`), between station details, and between paragraphs.
 */
function joinRemarks(lines: readonly string[]): string | null {
  let remarks = '';
  let previous = '';
  for (const line of lines) {
    const text = line.trim();
    if (text && previous) {
      const [firstWord = ''] = text.split(' ', 1);
      const wrapped = previous.length + 1 + firstWord.length > NARROWEST_WRAP;
      remarks += `${wrapped ? ' ' : '\n'}${text}`;
    } else if (text) {
      remarks += remarks ? `\n\n${text}` : text;
    }
    previous = text;
  }
  return remarks || null;
}

/** One entry's lines, still text. */
interface EntryLines {
  readonly detail: string;
  readonly remarks: string[];
  readonly time: string;
}

/**
 * Split a product's lines into entries. An entry opens on an unindented line that holds a
 * time, or that has a date under it, so one with a mistyped time or date is still an entry.
 * `&&` and `$$` end the last one; the text after them is a summary or a signature.
 */
function splitEntries(lines: readonly string[]): EntryLines[] {
  const entries: EntryLines[] = [];
  let open: EntryLines | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const next = lines[i + 1] ?? '';
    if (line.startsWith('&&') || line.startsWith('$$')) {
      open = undefined;
    } else if (EVENT_DATE.test(line)) {
      // A date with no line over it to belong to.
      open = { time: '', detail: line, remarks: [] };
      entries.push(open);
    } else if (/^\S/.test(line) && (EVENT_TIME.test(line) || EVENT_DATE.test(next))) {
      const hasDetail = /^\S/.test(next);
      open = { time: line, detail: hasDetail ? next : '', remarks: [] };
      entries.push(open);
      if (hasDetail) i++;
    } else {
      open?.remarks.push(line);
    }
  }
  return entries;
}

function readEntry(
  { detail, remarks, time: timeLine }: EntryLines,
  clock: OfficeClock | undefined,
): { readonly report: ProductReport } | { readonly unreadable: UnreadableEntry } {
  const position = readPosition(timeLine);
  const epochMs = readTime(timeLine, detail, clock);
  const time = epochMs === undefined ? undefined : isoUtc(epochMs);
  const eventType = collapse(timeLine.slice(COLUMNS.time.eventType, COLUMNS.time.place));
  if (!position || time === undefined || !eventType) {
    return {
      unreadable: {
        text: collapse(`${timeLine} ${detail}`),
        time,
        position: position && { latitude: position.latitude, longitude: position.longitude },
      },
    };
  }

  const { county, magnitude, source } = COLUMNS.detail;
  return {
    report: {
      time,
      eventType,
      place: orNull(collapse(timeLine.slice(COLUMNS.time.place, position.column))),
      ...readCountyAndState(detail.slice(county, source)),
      latitude: position.latitude,
      longitude: position.longitude,
      ...readMagnitude(detail.slice(magnitude, county)),
      source: orNull(collapse(detail.slice(source))),
      remarks: joinRemarks(remarks),
    },
  };
}

/**
 * Parse one product's text. A product that names no office, or in which no entry is found,
 * counts as one unreadable entry, so text this can't follow never reads as a product with
 * nothing to report.
 */
export function parseStormReportProduct(text: string): StormReportProduct {
  const lines = text.split('\n').map((line) => line.trimEnd());
  const issuedLine = lines.findIndex((line) => ISSUED_LINE.test(line));
  const zoneName = ISSUED_LINE.exec(lines[issuedLine] ?? '')?.[1] ?? '';
  const header = lines.slice(0, issuedLine + 1);
  const office = header.map((line) => AWIPS_ID.exec(line)?.[1]).find(Boolean) ?? '';
  const correction = header.some(
    (line) => CORRECTED_HEADER.test(line) || CORRECTED_TITLE.test(line),
  );
  const clock = officeClock(zoneName, office);

  const reports: ProductReport[] = [];
  const unreadable: UnreadableEntry[] = [];
  for (const entry of splitEntries(lines.slice(issuedLine + 1))) {
    const read = readEntry(entry, clock);
    if ('report' in read) reports.push(read.report);
    else unreadable.push(read.unreadable);
  }
  if (!office || (reports.length === 0 && unreadable.length === 0)) {
    return { office, correction, reports: [], unreadable: [{ text: collapse(text) }] };
  }
  return { office, correction, reports, unreadable };
}
