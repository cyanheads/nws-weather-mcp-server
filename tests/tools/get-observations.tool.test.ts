/**
 * @fileoverview Tests for nws_get_observations tool.
 * @module tests/tools/get-observations
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NwsService, ObservationResult } from '@/services/nws/nws-service.js';
import { observationResponse, stationInfoResponse } from '../fixtures/nws-responses.js';

const mockGetObservation = vi.fn<NwsService['getObservation']>();

vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => ({ getObservation: mockGetObservation }),
}));

const { getObservationsTool } = await import(
  '@/mcp-server/tools/definitions/get-observations.tool.js'
);

// Fixture carries the raw long-float shape NWS actually returns (e.g.
// relativeHumidity 66.720955975373, barometricPressure 101693.25) so handler
// tests can assert the rounding that keeps structuredContent in parity with format().
const observationResult: ObservationResult = {
  alaskaFallback: false,
  observation: {
    stationId: 'KSEA',
    stationName: 'Seattle-Tacoma International Airport',
    timestamp: '2026-04-03T11:53:00+00:00',
    timeZone: 'America/Los_Angeles',
    textDescription: 'Mostly Cloudy',
    temperature: { value: 12.4, unitCode: 'wmoUnit:degC' },
    dewpoint: { value: 8.347, unitCode: 'wmoUnit:degC' },
    windSpeed: { value: 14.832, unitCode: 'wmoUnit:km_h-1' },
    windDirection: { value: 199.6, unitCode: 'wmoUnit:degree_(angle)' },
    windGust: { value: null, unitCode: 'wmoUnit:km_h-1' },
    barometricPressure: { value: 101693.25, unitCode: 'wmoUnit:Pa' },
    seaLevelPressure: { value: 101740, unitCode: 'wmoUnit:Pa' },
    visibility: { value: 16093.44, unitCode: 'wmoUnit:m' },
    relativeHumidity: { value: 66.720955975373, unitCode: 'wmoUnit:percent' },
    heatIndex: { value: null, unitCode: 'wmoUnit:degC' },
    windChill: { value: null, unitCode: 'wmoUnit:degC' },
    precipitationLastHour: { value: null, unitCode: 'wmoUnit:mm' },
    precipitationLast3Hours: { value: null, unitCode: 'wmoUnit:mm' },
    precipitationLast6Hours: { value: null, unitCode: 'wmoUnit:mm' },
    cloudLayers: [{ base: { value: 1524.123, unitCode: 'wmoUnit:m' }, amount: 'BKN' }],
    elevation: { value: 131, unitCode: 'wmoUnit:m' },
    // Empty, as from a station that files no raw report, so the limited-data pins
    // below read the notice that names no report.
    rawMessage: '',
  },
};

describe('nws_get_observations', () => {
  it.each([3, 4, 6])(
    'preserves zero measurements and the %i-missing completeness boundary',
    async (missing) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-03T12:00:00Z'));
      try {
        const observation = { ...observationResult.observation };
        const slots = [
          ['temperature'],
          ['dewpoint'],
          ['windSpeed'],
          // The altimeter setting and sea-level pressure share the pressure slot.
          ['barometricPressure', 'seaLevelPressure'],
          ['visibility'],
          ['relativeHumidity'],
        ] as const;
        slots.forEach((slot, index) => {
          for (const key of slot) {
            observation[key] = { ...observation[key], value: index < missing ? null : 0 };
          }
        });
        mockGetObservation.mockResolvedValueOnce({ alaskaFallback: false, observation });
        const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });
        const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
        expect(result.structuredContent).toMatchObject({
          temperatureC: null,
          relativeHumidityPct: missing === 6 ? null : 0,
        });
        expect(text.includes('Limited data')).toBe(missing >= 4);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([false, true])(
    'enriches sparse observations once on both surfaces (stale: %s)',
    async (stale) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-03T12:00:00Z'));
      try {
        const observation = {
          ...observationResult.observation,
          timestamp: stale ? '2026-04-03T09:00:00Z' : '2026-04-03T11:30:00Z',
        };
        // Four slots missing; the pressure slot is empty only with both pressures null.
        for (const key of [
          'dewpoint',
          'windSpeed',
          'barometricPressure',
          'seaLevelPressure',
          'visibility',
        ] as const)
          observation[key] = { ...observation[key], value: null };
        mockGetObservation.mockResolvedValueOnce({ alaskaFallback: false, observation });
        const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });
        expect(result.structuredContent).toMatchObject({
          notice: expect.stringContaining('Limited data'),
        });
        const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
        expect(text.match(/Limited data/g)).toHaveLength(1);
        expect(text.includes('3h old')).toBe(stale);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ['sea-level pressure alone', null, 102230, false],
    ['the altimeter setting alone', 102030, null, false],
    ['neither pressure', null, null, true],
  ] as const)(
    'counts the pressure slot as reported with %s, three other slots missing (issue #80)',
    async (_label, altimeter, seaLevel, limited) => {
      // KDEN 2026-11-11T11:53Z, raw `… A3028 RMK AO2 SLP223 …`: NWS dropped the
      // altimeter and decoded the SLP remark. Dewpoint, wind, and visibility are
      // nulled, so the pressure slot decides the 4-of-6 threshold.
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-03T12:00:00Z'));
      try {
        const pa = (value: number | null) => ({ value, unitCode: 'wmoUnit:Pa' });
        const observation = {
          ...observationResult.observation,
          barometricPressure: pa(altimeter),
          seaLevelPressure: pa(seaLevel),
        };
        for (const key of ['dewpoint', 'windSpeed', 'visibility'] as const)
          observation[key] = { ...observation[key], value: null };
        mockGetObservation.mockResolvedValueOnce({ alaskaFallback: false, observation });
        const result = await runToolContract(getObservationsTool, { station_id: 'KDEN' });
        const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
        expect((result.structuredContent as { notice?: string }).notice).toBe(
          limited
            ? 'Limited data — most measurements unavailable from this station. Try a different station using nws_find_stations.'
            : undefined,
        );
        expect(text.includes('Limited data')).toBe(limited);
        expect(result.structuredContent).toMatchObject({
          barometricPressurePa: altimeter,
          seaLevelPressurePa: seaLevel,
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('returns the altimeter setting and sea-level pressure separately on both surfaces (issue #80)', async () => {
    // KLXV 2026-11-11T11:53Z (3,027 m), raw `… A3053 RMK AO2 SLP289 …`: 5.0 hPa apart.
    // KDEN 2026-11-11T11:53Z, raw `… A3028 RMK AO2 SLP223 …`: altimeter dropped by NWS.
    // KLXV 2026-11-11T13:10Z, a 5-minute record: the altimeter's exact conversion, no SLP.
    // Then a record carrying neither.
    const pa = (value: number | null) => ({ value, unitCode: 'wmoUnit:Pa' });
    const withPressure = (altimeter: number | null, seaLevel: number | null) => ({
      alaskaFallback: false,
      observation: {
        ...observationResult.observation,
        barometricPressure: pa(altimeter),
        seaLevelPressure: pa(seaLevel),
      },
    });
    mockGetObservation
      .mockResolvedValueOnce(withPressure(103390, 102890))
      .mockResolvedValueOnce(withPressure(null, 102230))
      .mockResolvedValueOnce(withPressure(103386.45, null))
      .mockResolvedValueOnce(withPressure(null, null));

    /** Every pressure line of a result's content[], old label included, each whole. */
    const pressureLines = (result: Awaited<ReturnType<typeof runToolContract>>) =>
      result.content
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n')
        .split('\n')
        .filter((line) => /^\*\*(Altimeter|Sea-Level Pressure|Pressure):\*\*/.test(line));

    const both = await runToolContract(getObservationsTool, { station_id: 'KLXV' });
    expect(both.structuredContent).toMatchObject({
      barometricPressurePa: 103390,
      seaLevelPressurePa: 102890,
    });
    expect(pressureLines(both)).toEqual([
      '**Altimeter:** 30.53 inHg (1034 hPa, 103390 Pa)',
      '**Sea-Level Pressure:** 1028.9 hPa (30.38 inHg, 102890 Pa)',
    ]);

    const seaLevelOnly = await runToolContract(getObservationsTool, { station_id: 'KDEN' });
    expect(seaLevelOnly.structuredContent).toMatchObject({
      barometricPressurePa: null,
      seaLevelPressurePa: 102230,
    });
    expect(pressureLines(seaLevelOnly)).toEqual([
      '**Sea-Level Pressure:** 1022.3 hPa (30.19 inHg, 102230 Pa)',
    ]);

    const fiveMinute = await runToolContract(getObservationsTool, { station_id: 'KLXV' });
    expect(fiveMinute.structuredContent).toMatchObject({
      barometricPressurePa: 103386,
      seaLevelPressurePa: null,
    });
    expect(pressureLines(fiveMinute)).toEqual(['**Altimeter:** 30.53 inHg (1034 hPa, 103386 Pa)']);

    const neither = await runToolContract(getObservationsTool, { station_id: 'KDEN' });
    expect(neither.structuredContent).toMatchObject({
      barometricPressurePa: null,
      seaLevelPressurePa: null,
    });
    expect(pressureLines(neither)).toEqual([]);
  });

  beforeEach(() => {
    mockGetObservation.mockReset();
  });

  it('accepts station_id input', () => {
    const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
    expect(input.station_id).toBe('KSEA');
  });

  it('accepts coordinate input', () => {
    const input = getObservationsTool.input.parse({ latitude: 47.6, longitude: -122.3 });
    expect(input.latitude).toBe(47.6);
    expect(input.longitude).toBe(-122.3);
  });

  it('returns observation data by station ID', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
    const result = await getObservationsTool.handler(input, ctx);

    expect(result.stationId).toBe('KSEA');
    expect(result.timeZone).toBe('America/Los_Angeles');
    expect(result.textDescription).toBe('Mostly Cloudy');
    expect(result.windGustKmh).toBeNull();
    expect(result.cloudLayers).toHaveLength(1);
    expect(result.cloudLayers[0]!.amount).toBe('BKN');
  });

  it('rounds raw upstream float fields in structuredContent to match format()', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
    const result = await getObservationsTool.handler(input, ctx);

    // Raw upstream floats round to the precision format() renders — temperatures to
    // one decimal, everything else to an integer — so the structured channel and the
    // markdown channel never disagree.
    expect(result.temperatureC).toBe(12.4); // 12.4
    expect(result.dewpointC).toBe(8.3); // 8.347
    expect(result.windSpeedKmh).toBe(15); // 14.832
    expect(result.windDirectionDeg).toBe(200); // 199.6
    expect(result.barometricPressurePa).toBe(101693); // 101693.25
    expect(result.seaLevelPressurePa).toBe(101740); // whole tens of Pa upstream
    expect(result.visibilityM).toBe(16093); // 16093.44
    expect(result.relativeHumidityPct).toBe(67); // 66.720955975373
    expect(result.cloudLayers[0]!.baseM).toBe(1524); // 1524.123
  });

  it('keeps METAR tenths on both surfaces and derives °F from the one-decimal value (issue #64)', async () => {
    // KPDX 2026-10-23T06:53Z: raw `08/03 … T00830033`, NWS-computed wind chill float.
    mockGetObservation.mockResolvedValueOnce({
      alaskaFallback: false,
      observation: {
        ...observationResult.observation,
        temperature: { value: 8.3, unitCode: 'wmoUnit:degC' },
        dewpoint: { value: 3.3, unitCode: 'wmoUnit:degC' },
        heatIndex: { value: 24.151, unitCode: 'wmoUnit:degC' },
        windChill: { value: 7.710126527509445, unitCode: 'wmoUnit:degC' },
      },
    });

    const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      temperatureC: 8.3,
      dewpointC: 3.3,
      heatIndexC: 24.2,
      windChillC: 7.7,
    });
    const lines = result.content
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n')
      .split('\n');
    expect(lines).toEqual(
      expect.arrayContaining([
        '**Temperature:** 47°F (8.3°C)',
        '**Dewpoint:** 38°F (3.3°C)',
        // °F is the conversion of the shown 24.2°C (75.56 → 76), not of the raw 24.151.
        '**Heat Index:** 76°F (24.2°C)',
        '**Wind Chill:** 46°F (7.7°C)',
      ]),
    );
  });

  it('returns precipitation amounts in mm on both surfaces, a 0 as a trace (issue #65)', async () => {
    // KSLC 2026-10-23T02:54Z (`P0013 60024`), then KSEA 2026-10-23T04:53Z (`P0000`).
    const mm = (value: number | null) => ({ value, unitCode: 'wmoUnit:mm' });
    mockGetObservation
      .mockResolvedValueOnce({
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          precipitationLastHour: mm(3.3),
          precipitationLast3Hours: mm(6.1),
          precipitationLast6Hours: mm(null),
        },
      })
      .mockResolvedValueOnce({
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          precipitationLastHour: mm(0),
          precipitationLast3Hours: mm(null),
          precipitationLast6Hours: mm(null),
        },
      });

    /** The Precipitation lines of a result's content[], each whole. */
    const precipitationLines = (result: Awaited<ReturnType<typeof runToolContract>>) =>
      result.content
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n')
        .split('\n')
        .filter((line) => line.startsWith('**Precipitation:**'));

    const rain = await runToolContract(getObservationsTool, { station_id: 'KSLC' });
    expect(rain.structuredContent).toMatchObject({
      precipitationLastHourMm: 3.3,
      precipitationLast3HoursMm: 6.1,
      precipitationLast6HoursMm: null,
    });
    expect(precipitationLines(rain)).toEqual([
      '**Precipitation:** 1 h: 0.13 in (3.3 mm), 3 h: 0.24 in (6.1 mm)',
    ]);

    const trace = await runToolContract(getObservationsTool, { station_id: 'KSEA' });
    expect(trace.structuredContent).toMatchObject({
      precipitationLastHourMm: 0,
      precipitationLast3HoursMm: null,
      precipitationLast6HoursMm: null,
    });
    expect(precipitationLines(trace)).toEqual(['**Precipitation:** 1 h: Trace']);
  });

  it('returns null precipitation and no Precipitation line when no amount was reported', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });

    expect(result.structuredContent).toMatchObject({
      precipitationLastHourMm: null,
      precipitationLast3HoursMm: null,
      precipitationLast6HoursMm: null,
    });
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(text).not.toContain('Precipitation');
  });

  it('preserves null measurements through rounding (does not coerce to 0)', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
    const result = await getObservationsTool.handler(input, ctx);

    expect(result.windGustKmh).toBeNull();
    expect(result.heatIndexC).toBeNull();
    expect(result.windChillC).toBeNull();
  });

  it('trims station_id before calling the service', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ station_id: ' KSEA ' });
    await getObservationsTool.handler(input, ctx);

    expect(mockGetObservation).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'KSEA' }),
      ctx,
    );
  });

  it('returns observation data by coordinates', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ latitude: 47.6, longitude: -122.3 });
    const result = await getObservationsTool.handler(input, ctx);

    expect(result.stationId).toBe('KSEA');
    expect(mockGetObservation).toHaveBeenCalledWith(
      expect.objectContaining({ latitude: 47.6, longitude: -122.3 }),
      ctx,
    );
  });

  it('treats a blank station_id as unset, resolving the nearest station from coordinates (issue #46)', async () => {
    // Form clients send the blank field alongside the coordinates they filled.
    // The response names the station it served, so the resolution stays visible.
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const result = await runToolContract(getObservationsTool, {
      station_id: '   ',
      latitude: 47.6062,
      longitude: -122.3321,
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ stationId: 'KSEA', station: 'KSEA' });
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    expect(text).toContain('**Station:** `KSEA`');
    expect(mockGetObservation).toHaveBeenCalledWith(
      { latitude: 47.6062, longitude: -122.3321, stationId: undefined },
      expect.anything(),
    );
  });

  it('throws when neither station_id nor coordinates provided', async () => {
    const result = await runToolContract(getObservationsTool, {});

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'missing_input',
          recovery: { hint: expect.stringContaining('station_id or both latitude and longitude') },
        },
      },
    });
  });

  it.each(['', '   '])(
    'raises missing_input for a blank station_id %j with no coordinates',
    async (stationId) => {
      // The blank is unset, so the call carries neither input.
      const result = await runToolContract(getObservationsTool, { station_id: stationId });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'missing_input',
            recovery: {
              hint: expect.stringContaining('station_id or both latitude and longitude'),
            },
          },
        },
      });
      expect(mockGetObservation).not.toHaveBeenCalled();
    },
  );

  it('resolves the nearest station when station_id is genuinely omitted', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ latitude: 47.6062, longitude: -122.3321 });
    const result = await getObservationsTool.handler(input, ctx);

    expect(result.stationId).toBe('KSEA');
    expect(mockGetObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        stationId: undefined,
        latitude: 47.6062,
        longitude: -122.3321,
      }),
      ctx,
    );
  });

  it('salvages a whitespace-padded station_id instead of rejecting it as blank', async () => {
    mockGetObservation.mockResolvedValueOnce(observationResult);

    const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
    const input = getObservationsTool.input.parse({ station_id: '  KSEA  ' });
    const result = await getObservationsTool.handler(input, ctx);

    expect(result.stationId).toBe('KSEA');
    expect(mockGetObservation).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'KSEA' }),
      ctx,
    );
  });

  it('throws when only latitude provided', async () => {
    const result = await runToolContract(getObservationsTool, { latitude: 47.6 });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'missing_input',
          recovery: { hint: expect.stringContaining('station_id or both latitude and longitude') },
        },
      },
    });
  });

  /** Every line of a result's content[], each whole. */
  const linesOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    result.content
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n')
      .split('\n');

  describe('raw report (issue #83)', () => {
    // PHNL 2026-11-28T00:53Z: NWS decoded the visibility and clouds and left the
    // temperature, dewpoint, wind, altimeter, sea-level pressure, and humidity null.
    const PHNL_RAW =
      'PHNL 280053Z 03011G20KT 10SM FEW025 SCT045 BKN060 24/13 A3003 RMK AO2 SLP169 T02440128';
    const LIMITED =
      'Limited data — most measurements unavailable from this station. Try a different station using nws_find_stations.';
    const LIMITED_WITH_RAW =
      'Limited data — most measurements unavailable from this station. Its raw report (rawMessage) is included and may carry values NWS did not decode; otherwise try a different station using nws_find_stations.';

    /** The base observation with `missing` of the six notice slots null. */
    function sparse(missing: number, rawMessage: string, timestamp = '2026-04-03T11:53:00+00:00') {
      const observation = { ...observationResult.observation, rawMessage, timestamp };
      const slots = [
        ['temperature'],
        ['dewpoint'],
        ['windSpeed'],
        ['barometricPressure', 'seaLevelPressure'],
        ['relativeHumidity'],
        ['visibility'],
      ] as const;
      slots.slice(0, missing).forEach((slot) => {
        for (const key of slot) observation[key] = { ...observation[key], value: null };
      });
      return { alaskaFallback: false, observation };
    }

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-03T12:00:00Z'));
      return () => vi.useRealTimers();
    });

    it('returns the report verbatim on structuredContent and as a code span in content[]', async () => {
      mockGetObservation.mockResolvedValueOnce(sparse(5, PHNL_RAW));

      const result = await runToolContract(getObservationsTool, { station_id: 'PHNL' });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ rawMessage: PHNL_RAW, temperatureC: null });
      expect(linesOf(result)).toContain(`**Raw report:** \`${PHNL_RAW}\``);
    });

    it('returns an empty report as "" and renders no Raw report line', async () => {
      mockGetObservation.mockResolvedValueOnce(observationResult);

      const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });

      expect(result.structuredContent).toMatchObject({ rawMessage: '' });
      expect(linesOf(result).some((line) => line.includes('Raw report'))).toBe(false);
    });

    it.each([
      ['fires with a report', 4, PHNL_RAW, LIMITED_WITH_RAW],
      ['fires without a report', 4, '', LIMITED],
      ['fires at six missing with a report', 6, PHNL_RAW, LIMITED_WITH_RAW],
      ['stays silent at three missing with a report', 3, PHNL_RAW, undefined],
    ] as const)(
      'names the report in the limited-data notice only when it %s',
      async (_label, missing, raw, notice) => {
        mockGetObservation.mockResolvedValueOnce(sparse(missing, raw));

        const result = await runToolContract(getObservationsTool, { station_id: 'PHNL' });

        expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
        const text = linesOf(result).join('\n');
        expect(text.match(/Limited data/g)?.length ?? 0).toBe(notice ? 1 : 0);
        expect(text.includes('Its raw report (rawMessage)')).toBe(notice === LIMITED_WITH_RAW);
      },
    );

    it.each([
      ['the raw-report notice', PHNL_RAW, LIMITED_WITH_RAW],
      ['the limited-data notice', '', LIMITED],
    ] as const)(
      'joins a staleness notice and %s into one, naming nws_find_stations once',
      async (_label, raw, limited) => {
        mockGetObservation.mockResolvedValueOnce(sparse(5, raw, '2026-04-03T09:00:00Z'));

        const result = await runToolContract(getObservationsTool, { station_id: 'PHNL' });

        const notice = (result.structuredContent as { notice?: string }).notice;
        expect(notice).toBe(
          `Observation is 3h old — data may not reflect current conditions. ${limited}`,
        );
        expect(notice?.match(/nws_find_stations/g)).toHaveLength(1);
      },
    );

    it('answers a rawMessage NWS sends as a number with "" and no Raw report line, through the real service', async () => {
      const real = await vi.importActual<typeof import('@/services/nws/nws-service.js')>(
        '@/services/nws/nws-service.js',
      );
      real.initNwsService();
      mockGetObservation.mockImplementationOnce((params, ctx) =>
        real.getNwsService().getObservation(params, ctx),
      );
      const api = 'https://api.weather.gov/stations/KSEA';
      const http = createFetchMock([
        { match: api, respond: () => Response.json(stationInfoResponse) },
        {
          match: `${api}/observations/latest`,
          respond: () =>
            Response.json({ properties: { ...observationResponse.properties, rawMessage: 42 } }),
        },
      ]);
      http.install();

      try {
        const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({ stationId: 'KSEA', rawMessage: '' });
        expect(linesOf(result).some((line) => line.includes('Raw report'))).toBe(false);
      } finally {
        http.restore();
      }
    });
  });

  describe('station elevation and distance (issue #87)', () => {
    it('returns both when the station was resolved from coordinates', async () => {
      // BUSW1 Burnt Mountain, nearest to the Mount Rainier summit (46.8529, -121.7604).
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          stationId: 'BUSW1',
          elevation: { value: 1270.6, unitCode: 'wmoUnit:m' },
        },
        stationDistanceKm: 25.3,
      });

      const result = await runToolContract(getObservationsTool, {
        latitude: 46.8529,
        longitude: -121.7604,
      });

      expect(result.structuredContent).toMatchObject({
        stationId: 'BUSW1',
        stationElevationM: 1271,
        stationDistanceKm: 25.3,
      });
      expect(linesOf(result)).toEqual(
        expect.arrayContaining([
          '**Station Elevation:** 1271 m (4170 ft)',
          '**Station Distance:** 25.3 km (15.7 mi) from the requested point',
        ]),
      );
    });

    it('renders a distance of 0 rather than dropping it', async () => {
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: false,
        observation: observationResult.observation,
        stationDistanceKm: 0,
      });

      const result = await runToolContract(getObservationsTool, {
        latitude: 47.4444,
        longitude: -122.3088,
      });

      expect(result.structuredContent).toMatchObject({ stationDistanceKm: 0 });
      expect(linesOf(result)).toContain(
        '**Station Distance:** 0 km (0 mi) from the requested point',
      );
    });

    it('returns the elevation and no distance key for a station_id', async () => {
      // PHNL's observation record states 5 m.
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          stationId: 'PHNL',
          elevation: { value: 5, unitCode: 'wmoUnit:m' },
        },
      });

      const result = await runToolContract(getObservationsTool, { station_id: 'PHNL' });

      expect(result.structuredContent).toMatchObject({ stationElevationM: 5 });
      expect(result.structuredContent).not.toHaveProperty('stationDistanceKm');
      const lines = linesOf(result);
      expect(lines).toContain('**Station Elevation:** 5 m (16 ft)');
      expect(lines.some((line) => line.includes('Station Distance'))).toBe(false);
    });

    it('renders a station elevation that rounds to 0 m on both surfaces', async () => {
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          elevation: { value: 0.3, unitCode: 'wmoUnit:m' },
        },
      });

      const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });

      expect(result.structuredContent).toMatchObject({ stationElevationM: 0 });
      expect(linesOf(result)).toContain('**Station Elevation:** 0 m (0 ft)');
    });

    it('returns a null elevation and no Station Elevation line when NWS sends none', async () => {
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          elevation: { value: null, unitCode: '' },
        },
      });

      const result = await runToolContract(getObservationsTool, { station_id: 'KSEA' });

      expect(result.structuredContent).toMatchObject({ stationElevationM: null });
      expect(linesOf(result).some((line) => line.includes('Station Elevation'))).toBe(false);
    });
  });

  describe('enrichment', () => {
    it('populates station and observedAt on success', async () => {
      mockGetObservation.mockResolvedValueOnce(observationResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
      const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
      await getObservationsTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment).toMatchObject({
        station: 'KSEA',
        observedAt: '2026-04-03T11:53:00+00:00',
      });
      // No staleness notice — fixture timestamp is recent relative to no real clock
      // (the test doesn't control wall-clock, so we only assert notice is absent
      // when the timestamp is exactly as returned by the mock)
    });

    it('adds a staleness notice when observation is more than 2 hours old', async () => {
      // Set the timestamp to 3 hours ago
      const staleTimestamp = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
      const staleResult: ObservationResult = {
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          timestamp: staleTimestamp,
        },
      };
      mockGetObservation.mockResolvedValueOnce(staleResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
      const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
      await getObservationsTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment).toHaveProperty('notice');
      expect(typeof enrichment.notice).toBe('string');
      expect(enrichment.notice as string).toContain('old');
    });

    it('does not add a staleness notice for fresh observations', async () => {
      // Set the timestamp to 30 minutes ago
      const freshTimestamp = new Date(Date.now() - 30 * 60 * 1000).toISOString();
      const freshResult: ObservationResult = {
        alaskaFallback: false,
        observation: {
          ...observationResult.observation,
          timestamp: freshTimestamp,
        },
      };
      mockGetObservation.mockResolvedValueOnce(freshResult);

      const ctx = createMockContext({ tenantId: 'test', errors: getObservationsTool.errors });
      const input = getObservationsTool.input.parse({ station_id: 'KSEA' });
      await getObservationsTool.handler(input, ctx);

      const enrichment = getEnrichment(ctx);
      expect(enrichment).not.toHaveProperty('notice');
    });
  });

  describe('fallback and 2-hour history notices (issues #120, #123)', () => {
    const ALASKA_NOTICE =
      'NWS listed no observation stations for this Alaska grid cell; resolved from Alaska airport stations by distance.';

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-04-03T12:00:00Z'));
      return () => vi.useRealTimers();
    });

    it('discloses Alaska fallback notice on both surfaces when alaskaFallback is true', async () => {
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: true,
        observation: { ...observationResult.observation, stationId: 'PAMR' },
        stationDistanceKm: 2.7,
      });

      const result = await runToolContract(getObservationsTool, {
        latitude: 61.2181,
        longitude: -149.9003,
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        stationId: 'PAMR',
        stationDistanceKm: 2.7,
        notice: ALASKA_NOTICE,
      });
      expect(linesOf(result).join('\n')).toContain(ALASKA_NOTICE);
    });

    it('formats a single passed-over station with distance, 0 km, or omitted null distance', async () => {
      mockGetObservation
        .mockResolvedValueOnce({
          alaskaFallback: false,
          observation: observationResult.observation,
          stationDistanceKm: 18.1,
          passedOver: [{ stationId: 'KFNB', distanceKm: 4.2, reason: 'stale', ageHours: 151.2 }],
        })
        .mockResolvedValueOnce({
          alaskaFallback: false,
          observation: observationResult.observation,
          stationDistanceKm: 9.4,
          passedOver: [{ stationId: 'KZER', distanceKm: 0, reason: 'no_observations' }],
        })
        .mockResolvedValueOnce({
          alaskaFallback: false,
          observation: observationResult.observation,
          stationDistanceKm: 12.1,
          passedOver: [{ stationId: 'KNOG', distanceKm: null, reason: 'unreadable_timestamp' }],
        });

      const withDist = await runToolContract(getObservationsTool, {
        latitude: 40.08,
        longitude: -95.59,
      });
      expect((withDist.structuredContent as { notice?: string }).notice).toBe(
        'Passed over nearer station KFNB (4.2 km, 151.2h old).',
      );

      const withZero = await runToolContract(getObservationsTool, {
        latitude: 40.08,
        longitude: -95.59,
      });
      expect((withZero.structuredContent as { notice?: string }).notice).toBe(
        'Passed over nearer station KZER (0 km, no recent observations).',
      );

      const withoutDist = await runToolContract(getObservationsTool, {
        latitude: 40.08,
        longitude: -95.59,
      });
      const nullDistNotice = (withoutDist.structuredContent as { notice?: string }).notice;
      expect(nullDistNotice).toBe('Passed over nearer station KNOG (unreadable timestamp).');
      expect(nullDistNotice).not.toContain('null');
    });

    it('composes all notices in deterministic order: Alaska -> passed-over -> earlier report -> stale -> limited', async () => {
      const sparseStaleObs = {
        ...observationResult.observation,
        stationId: 'PANC',
        timestamp: '2026-04-03T09:00:00Z',
        rawMessage: 'PANC 030900Z 00000KT 10SM M15/M18 A2902 RMK AO2',
        temperature: { value: null, unitCode: 'wmoUnit:degC' },
        dewpoint: { value: null, unitCode: 'wmoUnit:degC' },
        windSpeed: { value: null, unitCode: 'wmoUnit:km_h-1' },
        barometricPressure: { value: null, unitCode: 'wmoUnit:Pa' },
        seaLevelPressure: { value: null, unitCode: 'wmoUnit:Pa' },
        relativeHumidity: { value: null, unitCode: 'wmoUnit:percent' },
      };
      mockGetObservation.mockResolvedValueOnce({
        alaskaFallback: true,
        observation: sparseStaleObs,
        stationDistanceKm: 7.1,
        passedOver: [
          { stationId: 'PFWS', distanceKm: 2.1, reason: 'no_temperature' },
          { stationId: 'PAMR', distanceKm: 2.7, reason: 'unreadable' },
          { stationId: 'PAEN', distanceKm: null, reason: 'no_observations' },
        ],
        earlierReport: {
          latestTimestamp: '2026-04-03T11:30:00Z',
          selectedTimestamp: '2026-04-03T09:00:00Z',
        },
      });

      const result = await runToolContract(getObservationsTool, {
        latitude: 61.2181,
        longitude: -149.9003,
      });

      const expected = [
        ALASKA_NOTICE,
        'Passed over nearer stations PFWS (2.1 km, no temperature in the last 2 hours); PAMR (2.7 km, observation could not be read); PAEN (no recent observations).',
        'Using earlier report from 2026-04-03T09:00:00Z because the latest observation (2026-04-03T11:30:00Z) reported no temperature.',
        'Observation is 3h old — data may not reflect current conditions.',
        'Limited data — most measurements unavailable from this station. Its raw report (rawMessage) is included and may carry values NWS did not decode; otherwise try a different station using nws_find_stations.',
      ].join(' ');

      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
      expect(linesOf(result).join('\n')).toContain(expected);
    });

    it('describes Alaska fallback, passed-over stations, and 2-hour history in enrichment.notice', () => {
      const description = getObservationsTool.enrichment?.notice.description ?? '';
      expect(description).toMatch(/Alaska/i);
      expect(description).toMatch(/passed over/i);
      expect(description).toMatch(/2 hours/i);
    });
  });

  describe('format', () => {
    it('renders observation with unit conversions', () => {
      const output = {
        stationId: 'KSEA',
        stationName: 'Seattle-Tacoma International Airport',
        timestamp: '2026-04-03T11:53:00+00:00',
        timeZone: 'America/Los_Angeles',
        textDescription: 'Mostly Cloudy',
        temperatureC: 14.4,
        dewpointC: 8.3,
        windSpeedKmh: 18.5,
        windDirectionDeg: 200,
        windGustKmh: null,
        barometricPressurePa: 101325,
        seaLevelPressurePa: 101320,
        visibilityM: 16093,
        relativeHumidityPct: 65.2,
        heatIndexC: null,
        windChillC: null,
        precipitationLastHourMm: null,
        precipitationLast3HoursMm: null,
        precipitationLast6HoursMm: null,
        cloudLayers: [{ amount: 'BKN', baseM: 1524 }],
        stationElevationM: null,
        rawMessage: '',
      };

      const blocks = getObservationsTool.format!(output);
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).toContain('KSEA');
      expect(text).toContain('Mostly Cloudy');
      // Should show both F and C, at the one-decimal Celsius precision it was given
      expect(text).toContain('**Temperature:** 58°F (14.4°C)');
      expect(text).toContain('**Dewpoint:** 47°F (8.3°C)');
      // Should show wind
      expect(text).toContain('mph');
      // Altimeter setting and sea-level pressure, each in both units with the raw Pa
      expect(text).toContain('**Altimeter:** 29.92 inHg (1013 hPa, 101325 Pa)');
      expect(text).toContain('**Sea-Level Pressure:** 1013.2 hPa (29.92 inHg, 101320 Pa)');
      // Should show clouds
      expect(text).toContain('BKN');
    });

    it('omits the bold conditions segment (no ****) when textDescription is empty', () => {
      const output = {
        stationId: 'KSEA',
        stationName: 'Seattle-Tacoma International Airport',
        timestamp: '2026-04-03T11:53:00+00:00',
        timeZone: 'America/Los_Angeles',
        textDescription: '',
        temperatureC: 12,
        dewpointC: 8,
        windSpeedKmh: 15,
        windDirectionDeg: 200,
        windGustKmh: null,
        barometricPressurePa: 101693,
        seaLevelPressurePa: null,
        visibilityM: 16093,
        relativeHumidityPct: 67,
        heatIndexC: null,
        windChillC: null,
        precipitationLastHourMm: null,
        precipitationLast3HoursMm: null,
        precipitationLast6HoursMm: null,
        cloudLayers: [],
        stationElevationM: null,
        rawMessage: '',
      };

      const blocks = getObservationsTool.format!(output);
      const text = (blocks[0] as { type: 'text'; text: string }).text;

      expect(text).not.toContain('****');
      // The observed-time line still renders, just without a leading bold blank.
      expect(text).toContain('Observed:');
      expect(text).not.toMatch(/\*\*\s*\*\*/);
    });

    it('handles null values gracefully', () => {
      const output = {
        stationId: 'KSEA',
        stationName: 'KSEA',
        timestamp: '2026-04-03T06:00:00-10:00',
        timeZone: 'Pacific/Honolulu',
        textDescription: 'Clear',
        temperatureC: null,
        dewpointC: null,
        windSpeedKmh: null,
        windDirectionDeg: null,
        windGustKmh: null,
        barometricPressurePa: null,
        seaLevelPressurePa: null,
        visibilityM: null,
        relativeHumidityPct: null,
        heatIndexC: null,
        windChillC: null,
        precipitationLastHourMm: null,
        precipitationLast3HoursMm: null,
        precipitationLast6HoursMm: null,
        cloudLayers: [],
        stationElevationM: null,
        rawMessage: '',
      };

      const blocks = getObservationsTool.format!(output);
      const text = (blocks[0] as { type: 'text'; text: string }).text;
      expect(text).toContain('KSEA');
      expect(text).toContain('Clear');
      expect(text).not.toMatch(/Altimeter|Pressure/);
      expect(text).toContain('6:00 AM HST');
      expect(text).toContain('Not available');
    });
  });

  describe('K-prefixed ICAO hint through real NwsService (issue #94)', () => {
    const API = 'https://api.weather.gov';
    const KSEA_HINT =
      'Retry with station_id "KSEA", or use nws_find_stations to discover valid station IDs near a coordinate.';
    const DEFAULT_HINT = getObservationsTool.errors?.find(
      (e) => e.reason === 'station_not_found',
    )?.recovery;

    async function wireRealService() {
      const real = await vi.importActual<typeof import('@/services/nws/nws-service.js')>(
        '@/services/nws/nws-service.js',
      );
      real.initNwsService();
      mockGetObservation.mockImplementationOnce((params, ctx) =>
        real.getNwsService().getObservation(params, ctx),
      );
    }

    it.each(['SEA', 'sea', ' sea '])(
      'surfaces KSEA suggestion and recovery hint on both surfaces for station_id %j',
      async (stationId) => {
        await wireRealService();
        const http = createFetchMock([
          { match: `${API}/stations/SEA`, respond: () => Response.json({}, { status: 404 }) },
          {
            match: `${API}/stations/SEA/observations/latest`,
            respond: () => Response.json({}, { status: 404 }),
          },
          { match: `${API}/stations/KSEA`, respond: () => Response.json(stationInfoResponse) },
        ]);
        http.install();

        try {
          const result = await runToolContract(getObservationsTool, { station_id: stationId });
          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({
            error: {
              code: JsonRpcErrorCode.NotFound,
              message:
                "Station 'SEA' not found. Did you mean KSEA (Seattle, Seattle-Tacoma International Airport)?",
              data: {
                stationId: 'SEA',
                reason: 'station_not_found',
                recovery: { hint: KSEA_HINT },
              },
            },
          });
          const text = linesOf(result).join('\n');
          expect(text).toContain(
            "Station 'SEA' not found. Did you mean KSEA (Seattle, Seattle-Tacoma International Airport)?",
          );
          expect(text).toContain(`Recovery: ${KSEA_HINT}`);
        } finally {
          http.restore();
        }
      },
    );

    it('keeps default contract recovery on both surfaces when K{id} does not exist (ANC -> KANC)', async () => {
      await wireRealService();
      const http = createFetchMock([
        { match: `${API}/stations/ANC`, respond: () => Response.json({}, { status: 404 }) },
        {
          match: `${API}/stations/ANC/observations/latest`,
          respond: () => Response.json({}, { status: 404 }),
        },
        { match: `${API}/stations/KANC`, respond: () => Response.json({}, { status: 404 }) },
      ]);
      http.install();

      try {
        const result = await runToolContract(getObservationsTool, { station_id: 'ANC' });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.NotFound,
            message: "Station 'ANC' not found.",
            data: {
              stationId: 'ANC',
              reason: 'station_not_found',
              recovery: { hint: DEFAULT_HINT },
            },
          },
        });
        const text = linesOf(result).join('\n');
        expect(text).toContain("Station 'ANC' not found.");
        expect(text).toContain(`Recovery: ${DEFAULT_HINT}`);
        expect(text).not.toContain('Did you mean');
      } finally {
        http.restore();
      }
    });

    it('omits empty parentheses when K{id} properties.name is blank', async () => {
      await wireRealService();
      const http = createFetchMock([
        { match: `${API}/stations/SEA`, respond: () => Response.json({}, { status: 404 }) },
        {
          match: `${API}/stations/SEA/observations/latest`,
          respond: () => Response.json({}, { status: 404 }),
        },
        {
          match: `${API}/stations/KSEA`,
          respond: () => Response.json({ properties: { stationIdentifier: 'KSEA', name: '  ' } }),
        },
      ]);
      http.install();

      try {
        const result = await runToolContract(getObservationsTool, { station_id: 'SEA' });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.NotFound,
            message: "Station 'SEA' not found. Did you mean KSEA?",
            data: { reason: 'station_not_found', recovery: { hint: KSEA_HINT } },
          },
        });
        const text = linesOf(result).join('\n');
        expect(text).toContain("Station 'SEA' not found. Did you mean KSEA?");
        expect(text).not.toContain('()');
      } finally {
        http.restore();
      }
    });

    it.each(['KZZQ', '123', 'S43'])(
      'never probes K{id} for non-3-letter station_id %j',
      async (stationId) => {
        await wireRealService();
        const http = createFetchMock([
          {
            match: `${API}/stations/${stationId}`,
            respond: () => Response.json({}, { status: 404 }),
          },
          {
            match: `${API}/stations/${stationId}/observations/latest`,
            respond: () => Response.json({}, { status: 404 }),
          },
        ]);
        http.install();

        try {
          const result = await runToolContract(getObservationsTool, { station_id: stationId });
          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({
            error: {
              code: JsonRpcErrorCode.NotFound,
              data: { reason: 'station_not_found', recovery: { hint: DEFAULT_HINT } },
            },
          });
          expect(http.calls).toHaveLength(2);
        } finally {
          http.restore();
        }
      },
    );

    it('skips K{id} probe on primary 5xx and degrades on transient probe 5xx', async () => {
      await wireRealService();
      const primaryFail = createFetchMock([
        { match: `${API}/stations/SEA`, respond: () => Response.json({}, { status: 503 }) },
        {
          match: `${API}/stations/SEA/observations/latest`,
          respond: () => Response.json(observationResponse),
        },
      ]);
      primaryFail.install();
      try {
        const result = await runToolContract(getObservationsTool, { station_id: 'SEA' });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.ServiceUnavailable },
        });
        expect(primaryFail.calls.some((c) => c.request.url.endsWith('/stations/KSEA'))).toBe(false);
      } finally {
        primaryFail.restore();
      }

      await wireRealService();
      const probeFail = createFetchMock([
        { match: `${API}/stations/SEA`, respond: () => Response.json({}, { status: 404 }) },
        {
          match: `${API}/stations/SEA/observations/latest`,
          respond: () => Response.json({}, { status: 404 }),
        },
        { match: `${API}/stations/KSEA`, respond: () => Response.json({}, { status: 500 }) },
      ]);
      probeFail.install();
      try {
        const result = await runToolContract(getObservationsTool, { station_id: 'SEA' });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.NotFound,
            message: "Station 'SEA' not found.",
            data: { reason: 'station_not_found', recovery: { hint: DEFAULT_HINT } },
          },
        });
      } finally {
        probeFail.restore();
      }
    });

    it('propagates RequestCancelled when caller aborts during K{id} probe', async () => {
      await wireRealService();
      const controller = new AbortController();
      const http = createFetchMock([
        { match: `${API}/stations/SEA`, respond: () => Response.json({}, { status: 404 }) },
        {
          match: `${API}/stations/SEA/observations/latest`,
          respond: () => Response.json({}, { status: 404 }),
        },
        {
          match: `${API}/stations/KSEA`,
          respond: (request: Request) =>
            new Promise<Response>((_resolve, reject) => {
              request.signal.addEventListener('abort', () => {
                reject(request.signal.reason ?? new DOMException('Aborted', 'AbortError'));
              });
              controller.abort(new DOMException('Caller disconnected', 'AbortError'));
            }),
        },
      ]);
      http.install();

      try {
        const result = await runToolContract(
          getObservationsTool,
          { station_id: 'SEA' },
          { context: { signal: controller.signal } },
        );
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.RequestCancelled },
        });
      } finally {
        http.restore();
      }
    });
  });
});
