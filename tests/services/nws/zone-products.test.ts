/**
 * @fileoverview Tests for the product route tables: where NWS files the text forecast of
 * a zone it serves no zone forecast for. The marine table (issue #86) is checked row by
 * row and against the zone segments of captured CWF, NSH, GLF, and OFF products; the
 * land table (issue #100) row by row.
 * @module tests/services/nws/zone-products
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { partitionProduct } from '@/services/nws/product-sections.js';
import {
  gridlessLandForecastHint,
  hasLandForecastGrid,
  isMarineProductType,
  landForecastHint,
  landProductLocations,
  MARINE_FILING_LOCATIONS,
  MARINE_PRODUCT_TYPES,
  type MarineProductRoute,
  type MarineProductType,
  type MarineZone,
  marineForecastHint,
  marineProductRoutes,
  sectionsArgument,
} from '@/services/nws/zone-products.js';

const offshore = (zoneId: string): MarineZone => ({ kind: 'offshore', zoneId });
const coastal = (zoneId: string, gridIdentifier: string): MarineZone => ({
  kind: 'coastal',
  zoneId,
  gridIdentifier,
});
const off = (...locations: string[]): MarineProductRoute => ({ productType: 'OFF', locations });

describe('marineProductRoutes', () => {
  it.each([
    ['GMZ040', [off('NT4')]],
    ['AMZ075', [off('NT3', 'NT5')]],
    ['ANZ800', [off('NT1', 'NT2')]],
    ['PZZ800', [off('PZ5', 'PZ6')]],
    ['PMZ011', [off('PZ7', 'PZ8')]],
    ['PHZ180', [off('HFO')]],
    ['PKZ411', [off('AER', 'ALU', 'AFG', 'AJK')]],
    // A prefix with no offshore row routes nowhere.
    ['LMZ740', []],
    ['XXZ001', []],
  ])('routes offshore zone %s by its prefix', (zoneId, routes) => {
    expect(marineProductRoutes(offshore(zoneId))).toEqual(routes);
  });

  it.each([
    ['LMZ740', 'LOT', 'LM'],
    ['LMZ874', 'MKX', 'LM'],
    ['LSZ162', 'MQT', 'LS'],
    ['LCZ460', 'DTX', 'SC'],
    ['LEZ061', 'CLE', 'LE'],
    ['LHZ361', 'DTX', 'LH'],
    ['LOZ042', 'BUF', 'LO'],
  ])(
    'routes Great Lakes zone %s to the NSH of grid %s or the GLF of lake %s',
    (zoneId, grid, lake) => {
      expect(marineProductRoutes(coastal(zoneId, grid))).toEqual([
        { productType: 'NSH', locations: [grid] },
        { productType: 'GLF', locations: [lake] },
      ]);
    },
  );

  it('routes a St. Lawrence zone to the SL GLF alone', () => {
    expect(marineProductRoutes(coastal('SLZ022', 'BUF'))).toEqual([
      { productType: 'GLF', locations: ['SL'] },
    ]);
  });

  it.each([
    ['PKZ750', 'ALU', ['ALU']],
    ['PKZ125', 'AER', ['AER']],
    ['PMZ151', 'GUM', ['GUM']],
    ['PZZ135', 'SEW', ['SEW']],
    ['AMZ710', 'SJU', ['SJU']],
    // Records whose grid is not a CWF location.
    ['PSZ154', 'STU', ['PPG']],
    ['PMZ173', 'PQE', ['PQ1']],
    ['PMZ161', 'PQW', ['PQ2']],
    ['PKZ801', 'AFG', ['WCZ', 'NSB']],
    ['PKZ011', 'AJK', ['AJK', 'YAK', 'AEG']],
  ])('routes coastal zone %s with grid %s to the CWF of %j', (zoneId, grid, locations) => {
    expect(marineProductRoutes(coastal(zoneId, grid))).toEqual([{ productType: 'CWF', locations }]);
  });
});

describe('marineProductRoutes over captured marine products', () => {
  const loadProduct = (name: string) =>
    JSON.parse(
      readFileSync(new URL(`../../fixtures/products/${name}.json`, import.meta.url), 'utf8'),
    ) as { productCode: string; productText: string };

  /** Each fixture, the zone record its zones carry (one grid per product), and where it is filed. */
  it.each([
    ['alu-cwf', 'coastal', 'ALU', 'CWF', 'ALU'],
    ['gum-cwf', 'coastal', 'GUM', 'CWF', 'GUM'],
    ['ppg-cwf', 'coastal', 'STU', 'CWF', 'PPG'],
    ['lot-nsh', 'coastal', 'LOT', 'NSH', 'LOT'],
    // Open-lake records name an office grid, not the lake; the GLF routes by prefix.
    ['ls-glf', 'coastal', 'MQT', 'GLF', 'LS'],
    ['nt4-off', 'offshore', '', 'OFF', 'NT4'],
    ['nt5-off', 'offshore', '', 'OFF', 'NT5'],
  ] as const)(
    '%s: every zone its segments carry routes to the product it is in',
    (name, kind, grid, productType, location) => {
      const product = loadProduct(name);
      const zones = partitionProduct(product.productText, product.productCode).parts.flatMap(
        (part) =>
          part.zones.flatMap((run) =>
            Array.from(
              { length: run.to - run.from + 1 },
              (_, n) => `${run.prefix}${String(run.from + n).padStart(3, '0')}`,
            ),
          ),
      );
      expect(zones.length).toBeGreaterThan(0);
      for (const zoneId of zones) {
        const zone = kind === 'offshore' ? offshore(zoneId) : coastal(zoneId, grid);
        const routes = marineProductRoutes(zone);
        expect(
          routes.some(
            (route) => route.productType === productType && route.locations.includes(location),
          ),
          `${zoneId} → ${JSON.stringify(routes)}`,
        ).toBe(true);
      }
    },
  );
});

describe('marineForecastHint', () => {
  it('names the one call for a single candidate', () => {
    expect(marineForecastHint('GMZ040', marineProductRoutes(offshore('GMZ040')))).toBe(
      'Call nws_get_office_discussion with sections ["GMZ040"] and office "NT4" with product_type "OFF". For marine hazards, use nws_search_alerts with this zone code.',
    );
  });

  it('names each candidate location of one product, to try in turn', () => {
    expect(marineForecastHint('PKZ411', marineProductRoutes(offshore('PKZ411')))).toBe(
      'Call nws_get_office_discussion with sections ["PKZ411"] and office "AER", "ALU", "AFG", or "AJK" with product_type "OFF", trying each in turn: a product that does not carry the zone fails as unknown_section. For marine hazards, use nws_search_alerts with this zone code.',
    );
  });

  it('names each candidate product, to try in turn', () => {
    expect(marineForecastHint('LMZ740', marineProductRoutes(coastal('LMZ740', 'LOT')))).toBe(
      'Call nws_get_office_discussion with sections ["LMZ740"] and office "LOT" with product_type "NSH" or office "LM" with product_type "GLF", trying each in turn: a product that does not carry the zone fails as unknown_section. For marine hazards, use nws_search_alerts with this zone code.',
    );
  });

  it('quotes the sections argument it names exactly as the caller sends it back', () => {
    expect(sectionsArgument('PSZ154')).toBe('["PSZ154"]');
    expect(marineForecastHint('PSZ154', marineProductRoutes(coastal('PSZ154', 'STU')))).toContain(
      `sections ${sectionsArgument('PSZ154')} and office "PPG"`,
    );
  });
});

describe('landProductLocations', () => {
  it.each([
    // Grids whose own code is not where the zone's ZFP is.
    ['SJU', undefined, ['PR']],
    ['AFG', undefined, ['WCZ', 'NSB', 'AFG']],
    // Offices that file no ZFP.
    ['PQE', undefined, []],
    ['PQW', undefined, []],
    // Guam ZFP carries GUZ001 and MPZ001-MPZ003 only; MPZ004-MPZ007 are excluded.
    ['GUM', 'GUZ001', ['GUM']],
    ['GUM', 'MPZ001', ['GUM']],
    ['GUM', 'MPZ003', ['GUM']],
    ['GUM', 'MPZ004', []],
    ['GUM', 'MPZ005', []],
    ['GUM', 'MPZ006', []],
    ['GUM', 'MPZ007', []],
    // Every other grid is its own location.
    ['SEW', undefined, ['SEW']],
    ['AER', undefined, ['AER']],
    ['ALU', undefined, ['ALU']],
    ['GUM', undefined, ['GUM']],
    ['PPG', 'ASZ001', ['PPG']],
  ])('files the ZFP of grid %s (zone %s) under %j', (grid, zoneId, locations) => {
    expect(landProductLocations(grid, zoneId)).toEqual(locations);
  });
});

describe('hasLandForecastGrid', () => {
  it.each([
    ['ASZ001', 'PPG', false],
    ['ASZ002', 'PPG', false],
    ['ASZ003', 'PPG', false],
    ['ASZ004', 'PPG', false],
    ['ASZ001', undefined, false],
    ['MHZ002', 'PQE', false],
    ['FMZ001', 'PQE', false],
    ['FMZ021', 'PQW', false],
    ['PWZ001', 'PQW', false],
    ['MPZ005', 'GUM', false],
    ['MPZ006', 'GUM', false],
    ['MPZ007', 'GUM', false],
    ['MPZ004', 'GUM', true],
    ['MPZ003', 'GUM', true],
    ['GUZ001', 'GUM', true],
    ['PRZ001', 'SJU', true],
    ['WAZ315', 'SEW', true],
  ])('%s (grid %s) → %s', (zoneId, grid, expected) => {
    expect(hasLandForecastGrid(zoneId, grid)).toBe(expected);
  });
});

describe('gridlessLandForecastHint', () => {
  it.each(['ASZ001', 'ASZ002', 'ASZ003', 'ASZ004'])(
    'names PPG ZFP then nws_search_alerts for %s',
    (zoneId) => {
      expect(gridlessLandForecastHint(zoneId)).toBe(
        `Call nws_get_office_discussion with sections ["${zoneId}"] and office "PPG" with product_type "ZFP". For active hazards at this location, use nws_search_alerts with zone "${zoneId}".`,
      );
    },
  );

  it.each(['MPZ005', 'MPZ006', 'MPZ007', 'FMZ033', ''])('returns undefined for %s', (zoneId) => {
    expect(gridlessLandForecastHint(zoneId)).toBeUndefined();
  });
});

describe('landForecastHint', () => {
  const point = { latitude: 18.4, longitude: -66.05 };
  const ZFP =
    'Call nws_get_office_discussion with sections ["PRZ001"] and office "PR" with product_type "ZFP". The zone\'s text forecast is usually a segment of its office\'s Zone Forecast Product.';

  it('names the ZFP call, then the point', () => {
    expect(landForecastHint('PRZ001', 'SJU', point)).toBe(
      `${ZFP} Or call nws_get_forecast with latitude 18.4 and longitude -66.05, a point inside PRZ001, for its point forecast, which NWS usually serves.`,
    );
  });

  it('names the ZFP call alone with no point', () => {
    expect(landForecastHint('PRZ001', 'SJU', undefined)).toBe(ZFP);
  });

  it('names the point alone when grid is undefined, and nothing without a point', () => {
    expect(landForecastHint('PRZ001', undefined, point)).toBe(
      'Call nws_get_forecast with latitude 18.4 and longitude -66.05, a point inside PRZ001, for its point forecast, which NWS usually serves.',
    );
    expect(landForecastHint('PRZ001', undefined, undefined)).toBeUndefined();
  });

  it('names PPG ZFP then alerts for ASZ001–ASZ004, omitting point forecast even if point passed', () => {
    const expected =
      'Call nws_get_office_discussion with sections ["ASZ001"] and office "PPG" with product_type "ZFP". The zone\'s text forecast is usually a segment of its office\'s Zone Forecast Product. For active hazards, use nws_search_alerts with zone "ASZ001".';
    expect(landForecastHint('ASZ001', 'PPG', point)).toBe(expected);
    expect(landForecastHint('ASZ001', 'PPG', undefined)).toBe(expected);
  });

  it.each([
    ['MHZ002', 'PQE'],
    ['FMZ021', 'PQW'],
    ['PWZ001', 'PQW'],
    ['MPZ005', 'GUM'],
    ['MPZ006', 'GUM'],
    ['MPZ007', 'GUM'],
  ])(
    'names alerts alone for gridless no-ZFP zone %s (%s), with or without a point',
    (zone, grid) => {
      const expected = `Use nws_search_alerts with zone "${zone}" for active hazards in this zone.`;
      expect(landForecastHint(zone, grid, point)).toBe(expected);
      expect(landForecastHint(zone, grid, undefined)).toBe(expected);
    },
  );

  it('names point forecast alone for MPZ004 (gridded, omitted from GUM ZFP), with or without geometry', () => {
    expect(landForecastHint('MPZ004', 'GUM', { latitude: 16.3504, longitude: 145.6788 })).toBe(
      'Call nws_get_forecast with latitude 16.3504 and longitude 145.6788, a point inside MPZ004, for its point forecast, which NWS usually serves.',
    );
    expect(landForecastHint('MPZ004', 'GUM', undefined)).toBe(
      'Call nws_get_forecast with coordinates inside MPZ004 for its point forecast, which NWS usually serves.',
    );
  });

  it('names each of several locations, to try in turn', () => {
    expect(landForecastHint('AKZ829', 'AFG', undefined)).toContain(
      'sections ["AKZ829"] and office "WCZ", "NSB", or "AFG" with product_type "ZFP", trying each in turn: a product that does not carry the zone fails as unknown_section.',
    );
  });
});

describe('MARINE_FILING_LOCATIONS', () => {
  /** Every three-letter code: each zone prefix and record grid the route table could key on. */
  const CODES = Array.from({ length: 26 ** 3 }, (_, n) =>
    String.fromCharCode(65 + Math.floor(n / 676), 65 + (Math.floor(n / 26) % 26), 65 + (n % 26)),
  );

  /**
   * Every location the route table itself names, by product type, read off
   * `marineProductRoutes` for every prefix (offshore, Great Lakes, St. Lawrence) and every
   * coastal grid it remaps. A route naming only the record's own grid names none.
   */
  const routed = new Map(MARINE_PRODUCT_TYPES.map((type) => [type, new Set<string>()]));
  const collect = (routes: readonly MarineProductRoute[], ownGrid: string) => {
    if (routes.every((route) => route.locations.every((location) => location === ownGrid))) return;
    for (const route of routes) {
      for (const location of route.locations) {
        if (location !== '') routed.get(route.productType)!.add(location);
      }
    }
  };
  for (const code of CODES) {
    collect(marineProductRoutes(offshore(`${code}001`)), '');
    collect(marineProductRoutes(coastal(`${code}001`, '')), '');
    collect(marineProductRoutes(coastal('PZZ001', code)), code);
  }

  /**
   * Locations a coastal record's own grid supplies, so no table row names them: the
   * Great Lakes offices that file an NSH, and the Alaska and Pacific area codes that are
   * their own CWF location.
   */
  const ownGridLocations: Partial<Record<MarineProductType, readonly string[]>> = {
    CWF: ['AER', 'ALU', 'GUM'],
    NSH: ['APX', 'BUF', 'CLE', 'DLH', 'DTX', 'GRB', 'GRR', 'IWX', 'LOT', 'MKX', 'MQT'],
  };

  it('reads the locations issue #86 routes zones to off the route table', () => {
    expect([...routed.get('OFF')!]).toEqual(expect.arrayContaining(['NT4', 'NT3', 'NT5']));
    expect([...routed.get('GLF')!]).toEqual(expect.arrayContaining(['LM', 'SL']));
    expect([...routed.get('CWF')!]).toEqual(expect.arrayContaining(['PPG', 'PQ1']));
    expect(routed.get('NSH')!.size).toBe(0);
  });

  it.each(MARINE_PRODUCT_TYPES)(
    'names every %s location the route table can send a zone to',
    (type) => {
      const locations = [...routed.get(type)!, ...(ownGridLocations[type] ?? [])];
      expect(locations.length).toBeGreaterThan(0);
      for (const location of locations) {
        expect(MARINE_FILING_LOCATIONS[type], location).toContain(`"${location}"`);
      }
    },
  );

  it('says an NSH can be suspended while nearshore waters are frozen', () => {
    expect(MARINE_FILING_LOCATIONS.NSH).toContain(
      'An office can suspend its NSH while nearshore waters are frozen.',
    );
  });
});

describe('isMarineProductType', () => {
  it.each([
    ['CWF', true],
    ['NSH', true],
    ['GLF', true],
    ['OFF', true],
    ['AFD', false],
    ['ZFP', false],
    ['FWF', false],
    ['off', false],
  ])('%s → %s', (type, expected) => {
    expect(isMarineProductType(type)).toBe(expected);
  });
});
