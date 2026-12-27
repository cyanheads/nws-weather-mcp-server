/**
 * @fileoverview NWS storm report types, and the matcher that selects them by a word a
 * caller would use.
 * @module services/storm-reports/event-types
 */

/**
 * The types NWS's reporting software offers, as it spells them, with the four it doesn't that
 * NWS Instruction 10-517 defines (`Freeze`, `High Astr Tides`, `Ice Storm`, `Lakeshore
 * Flood`). An office can still type another, so this list checks a caller's term and never
 * a report.
 */
export const KNOWN_EVENT_TYPES = [
  'Avalanche',
  'Blizzard',
  'Blowing Dust',
  'Coastal Flood',
  'Debris Flow',
  'Downburst',
  'Drought',
  'Dust Storm',
  'Extreme Cold',
  'Extreme Heat',
  'Flash Flood',
  'Flood',
  'Fog',
  'Freeze',
  'Freezing Rain',
  'Funnel Cloud',
  'Hail',
  'High Astr Tides',
  'High Surf',
  'High Sust Winds',
  'Ice Jam',
  'Ice Jam Flooding',
  'Ice Storm',
  'Lakeshore Flood',
  'Landslide',
  'Landspout',
  'Lightning',
  'Marine Hail',
  'Marine Tstm Wind',
  'Misc Mrn/Srf Hzd',
  'Non-Tstm Wnd Dmg',
  'Non-Tstm Wnd Gst',
  'Rain',
  'Rip Currents',
  'Seiche',
  'Sleet',
  'Sneaker Wave',
  'Snow',
  'Snow Squall',
  'Snow/Ice Dmg',
  'Storm Surge',
  'Tornado',
  'Tropical Cyclone',
  'Tstm Wnd Dmg',
  'Tstm Wnd Gst',
  'Tsunami',
  'Vog',
  'Volcanic Ash',
  'Waterspout',
  'Wildfire',
  'Wind Chill',
] as const;

const ABBREVIATIONS: ReadonlyMap<string, string> = new Map([
  ['astr', 'astronomical'],
  ['dmg', 'damage'],
  ['gst', 'gust'],
  ['hzd', 'hazard'],
  ['misc', 'miscellaneous'],
  ['mrn', 'marine'],
  ['srf', 'surf'],
  ['sust', 'sustained'],
  ['tstm', 'thunderstorm'],
  ['wnd', 'wind'],
]);

/** Degree words that older NWS type names carry (`HEAVY SNOW`, `DENSE FOG`) and new ones dropped. */
const DEGREE_WORDS: ReadonlySet<string> = new Set([
  'dense',
  'excessive',
  'extr',
  'extreme',
  'heavy',
  'high',
]);

/** Plural, `-ing`, and `-fall` endings: `floods` and `flooding` are `flood`, `snowfall` is `snow`. */
const stem = (word: string) => word.replace(/(?:(?<=o)es|s|ing|fall)$/, '');

/**
 * The words that identify a type. `non thunderstorm` and `wind chill` are one word each, so
 * `thunderstorm` leaves out `Non-Tstm Wnd Gst` and `wind` leaves out `Wind Chill`.
 */
function identifyingWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => stem(ABBREVIATIONS.get(word) ?? word))
    .join(' ')
    .replace(/\bnon thunderstorm\b/g, 'nonthunderstorm')
    .replace(/\bwind chill\b/g, 'windchill')
    .split(' ')
    .filter((word) => word && !DEGREE_WORDS.has(word));
}

/** A caller's term as the words of a type. NWS files hurricanes and tropical storms as one type. */
function termWords(term: string): readonly string[] {
  const words = identifyingWords(term);
  return ['hurricane', 'tropical storm'].includes(words.join(' '))
    ? ['tropical', 'cyclone']
    : words;
}

/** Whether a report type is one a term selects. */
export type EventTypeTest = (eventType: string) => boolean;

/**
 * The types `term` selects: every type that holds all of its words, in any case and with or
 * without NWS's abbreviations, or that spells the same without its spaces (`water spout`).
 */
export function eventTypeTest(term: string): EventTypeTest {
  const wanted = termWords(term);
  return (eventType) => {
    if (wanted.length === 0) return false;
    const held = identifyingWords(eventType);
    return wanted.every((word) => held.includes(word)) || wanted.join('') === held.join('');
  };
}

/** The known types a term selects; empty for a term that is no storm report type. */
export function knownTypesMatching(term: string): string[] {
  return KNOWN_EVENT_TYPES.filter(eventTypeTest(term));
}

const KNOWN_SPELLINGS: ReadonlyMap<string, string> = new Map(
  KNOWN_EVENT_TYPES.map((type) => [type.toLowerCase(), type]),
);

/** How many reports there are of one type. */
export interface EventTypeCount {
  readonly count: number;
  readonly eventType: string;
}

/**
 * Reports counted by type, most first, then by name. Some offices write in capitals
 * (`TSTM WND GST`), so types are told apart without case.
 */
export function countEventTypes(eventTypes: Iterable<string>): EventTypeCount[] {
  const counts = new Map<string, { count: number; eventType: string }>();
  for (const eventType of eventTypes) {
    const key = eventType.toLowerCase();
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { eventType: KNOWN_SPELLINGS.get(key) ?? eventType, count: 1 });
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || a.eventType.localeCompare(b.eventType),
  );
}
