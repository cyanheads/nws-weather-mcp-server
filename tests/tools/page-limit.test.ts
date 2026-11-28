/**
 * @fileoverview The page-size contract shared by the paged tools: the `limit`
 * input and its `NWS_CLAMP_LIMITS` switch, the clamp's log line and counter, the
 * invalid-cursor echo, each tool's advertised `limit` schema, and the
 * invalid-cursor recovery each paged tool renders.
 * @module tests/tools/page-limit
 */
import { z } from '@cyanheads/mcp-ts-core';
import {
  createMockContext,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { metrics } from '@opentelemetry/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidCursor } from '@/mcp-server/tools/page-limit.js';
import { type RecordedCount, recordCounters } from '../helpers/counter-recorder.js';

// A cursor these tools never minted fails before any NWS request.
vi.mock('@/services/nws/nws-service.js', () => ({
  getNwsService: () => {
    throw new Error('An invalid cursor must fail before any NWS request.');
  },
}));

const { getForecastTool } = await import('@/mcp-server/tools/definitions/get-forecast.tool.js');
const { getObservationHistoryTool } = await import(
  '@/mcp-server/tools/definitions/get-observation-history.tool.js'
);
const { searchAlertsTool } = await import('@/mcp-server/tools/definitions/search-alerts.tool.js');

describe('invalidCursor', () => {
  /** The `data.cursor` an invalid-cursor rejection carries. */
  const echoed = (cursor: string) =>
    (invalidCursor(cursor, 'Restart without cursor.').data as { cursor: string }).cursor;

  it('echoes a cursor of up to 50 characters whole', () => {
    const cursor = 'a'.repeat(50);
    expect(echoed(cursor)).toBe(cursor);
  });

  it('cuts a 51-character cursor to its first 50 characters and "..."', () => {
    expect(echoed(`${'a'.repeat(50)}b`)).toBe(`${'a'.repeat(50)}...`);
  });

  it('ends the cut a unit early rather than split a surrogate pair at the 50th unit', () => {
    // 49 ASCII units, then an astral character whose high half is unit 50.
    const result = echoed(`${'a'.repeat(49)}\u{1F327}tail`);
    expect(result).toBe(`${'a'.repeat(49)}...`);
    expect(result.isWellFormed()).toBe(true);
  });

  it('keeps an astral character that ends on unit 50 whole', () => {
    expect(echoed(`${'a'.repeat(48)}\u{1F327}tail`)).toBe(`${'a'.repeat(48)}\u{1F327}...`);
  });
});

/** The page-limit module over a fresh server config, read from `NWS_CLAMP_LIMITS` as given. */
async function freshPageLimit(clampLimits?: string) {
  vi.resetModules();
  if (clampLimits === undefined) delete process.env.NWS_CLAMP_LIMITS;
  else vi.stubEnv('NWS_CLAMP_LIMITS', clampLimits);
  return import('@/mcp-server/tools/page-limit.js');
}

/**
 * The `limit` property of an input object schema as the SDK emits it for
 * `tools/list`: the schema's own Standard JSON Schema conversion, input side.
 */
function listedLimit(input: { '~standard': unknown }) {
  const std = input['~standard'] as {
    jsonSchema: {
      input: (options: { target: string }) => { properties: Record<string, unknown> };
    };
  };
  return std.jsonSchema.input({ target: 'draft-2020-12' }).properties.limit;
}

describe('pageLimitInput', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const options = {
    cap: 500,
    defaultLimit: 10,
    subject: 'Things per page',
    guidance: 'Pass nextCursor as cursor for the rest.',
  };

  it.each([
    [
      'unset',
      undefined,
      Number.MAX_SAFE_INTEGER,
      'Things per page (default 10, at most 500). A larger limit is served at the cap and reported through requestedLimit and effectiveLimit. Pass nextCursor as cursor for the rest.',
    ],
    [
      'true',
      'true',
      Number.MAX_SAFE_INTEGER,
      'Things per page (default 10, at most 500). A larger limit is served at the cap and reported through requestedLimit and effectiveLimit. Pass nextCursor as cursor for the rest.',
    ],
    [
      'false',
      'false',
      500,
      'Things per page (default 10, at most 500). A larger limit is rejected. Pass nextCursor as cursor for the rest.',
    ],
  ])(
    'advertises NWS_CLAMP_LIMITS %s as maximum %s with its description',
    async (_label, env, maximum, description) => {
      const { pageLimitInput } = await freshPageLimit(env);

      expect(listedLimit(z.object({ limit: pageLimitInput(options) }))).toEqual({
        type: 'integer',
        minimum: 1,
        maximum,
        default: 10,
        description,
      });
    },
  );

  it.each([
    ['unset', undefined],
    ['true', 'true'],
  ])('with NWS_CLAMP_LIMITS %s, takes any safe integer past the cap', async (_label, env) => {
    const { pageLimitInput } = await freshPageLimit(env);
    const limit = pageLimitInput(options);

    expect(limit.parse(undefined)).toBe(10);
    expect(limit.parse(500)).toBe(500);
    expect(limit.parse(501)).toBe(501);
    expect(limit.parse(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('with NWS_CLAMP_LIMITS false, takes the cap and rejects one past it as too big', async () => {
    const { pageLimitInput } = await freshPageLimit('false');
    const limit = pageLimitInput(options);

    expect(limit.parse(undefined)).toBe(10);
    expect(limit.parse(500)).toBe(500);
    const result = limit.safeParse(501);
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ code: 'too_big', maximum: 500, origin: 'number' }),
    ]);
  });

  it.each([
    ['unset', undefined],
    ['false', 'false'],
  ])(
    'with NWS_CLAMP_LIMITS %s, rejects zero, fractions, and past the safe range',
    async (_l, env) => {
      const { pageLimitInput } = await freshPageLimit(env);
      const limit = pageLimitInput(options);

      for (const value of [0, -1, 2.5, 2 ** 53]) expect(limit.safeParse(value).success).toBe(false);
    },
  );

  it('reads the switch when the schema is converted and parsed, not when it is built', async () => {
    // Tool schemas are built at import; setup() parses the config afterwards.
    const { pageLimitInput } = await freshPageLimit(undefined);
    const limit = pageLimitInput(options);
    vi.stubEnv('NWS_CLAMP_LIMITS', 'false');

    expect(listedLimit(z.object({ limit }))).toMatchObject({ maximum: 500 });
    expect(limit.safeParse(501).success).toBe(false);
  });
});

describe('clampPageLimit', () => {
  /** Every value the fake meter provider recorded, by instrument. */
  let recorded: RecordedCount[];

  beforeEach(() => {
    recorded = recordCounters();
  });

  afterEach(() => {
    metrics.disable();
    vi.restoreAllMocks();
  });

  const infoLines = (ctx: ReturnType<typeof createMockContext>) =>
    (ctx.log as MockContextLogger).calls.filter((call) => call.level === 'info');

  it('returns a limit within the cap as given, with no disclosure, log line, or count', async () => {
    const { clampPageLimit } = await freshPageLimit();
    const { logger } = await import('@cyanheads/mcp-ts-core/utils');
    const serverInfo = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const ctx = createMockContext();

    expect(clampPageLimit(500, 500, 'nws_find_stations', ctx)).toEqual({ effectiveLimit: 500 });
    expect(infoLines(ctx)).toEqual([]);
    expect(serverInfo).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it('serves a larger limit as the cap with the enrichment pair and the notice sentence', async () => {
    const { clampPageLimit } = await freshPageLimit();

    expect(clampPageLimit(501, 500, 'nws_find_stations', createMockContext())).toEqual({
      effectiveLimit: 500,
      clamp: {
        fields: { requestedLimit: 501, effectiveLimit: 500 },
        notice: 'Requested limit 501 exceeds the per-page cap of 500; this page holds up to 500.',
      },
    });
  });

  it("logs a tool's first clamp once per process to the server log, and counts every clamp by tool name", async () => {
    const { clampPageLimit } = await freshPageLimit();
    const { logger } = await import('@cyanheads/mcp-ts-core/utils');
    const serverInfo = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const first = createMockContext();
    const second = createMockContext();
    const otherTool = createMockContext();

    clampPageLimit(501, 500, 'nws_find_stations', first);
    clampPageLimit(9000, 500, 'nws_find_stations', second);
    clampPageLimit(157, 156, 'nws_get_forecast', otherTool);

    // `ctx.log` mirrors to the calling client; the once-per-process line is the operator's.
    for (const ctx of [first, second, otherTool]) expect(infoLines(ctx)).toEqual([]);
    expect(serverInfo.mock.calls).toEqual([
      [
        "nws_find_stations served limit 501 as its per-page cap of 500. Only a tool's first clamp in this process is logged; nws.limit.clamped counts every clamp.",
        expect.objectContaining({
          extra: { toolName: 'nws_find_stations', requestedLimit: 501, effectiveLimit: 500 },
        }),
      ],
      [
        expect.stringMatching(/^nws_get_forecast served limit 157 as its per-page cap of 156\./),
        expect.objectContaining({
          extra: { toolName: 'nws_get_forecast', requestedLimit: 157, effectiveLimit: 156 },
        }),
      ],
    ]);
    expect(recorded).toEqual([
      { name: 'nws.limit.clamped', value: 1, attributes: { 'mcp.tool.name': 'nws_find_stations' } },
      { name: 'nws.limit.clamped', value: 1, attributes: { 'mcp.tool.name': 'nws_find_stations' } },
      { name: 'nws.limit.clamped', value: 1, attributes: { 'mcp.tool.name': 'nws_get_forecast' } },
    ]);
  });
});

describe('each paged tool’s limit schema in tools/list (issue #88)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const CLAMPED =
    'A larger limit is served at the cap and reported through requestedLimit and effectiveLimit.';
  const REJECTED = 'A larger limit is rejected.';

  /**
   * Each tool's `limit` as 0.12.1 advertised it, description aside (the forecast
   * had none and gains the same shape), with its cap and description pieces.
   */
  const rows = [
    {
      path: '@/mcp-server/tools/definitions/find-stations.tool.js',
      exportName: 'findStationsTool',
      baseline: { type: 'integer', minimum: 1, maximum: 9007199254740991, default: 10 },
      cap: 500,
      lead: 'Stations per page (default 10, at most 500).',
      tail: 'totalCount still reports every station near the point, so pass the returned nextCursor as cursor to reach the rest.',
    },
    {
      path: '@/mcp-server/tools/definitions/get-observation-history.tool.js',
      exportName: 'getObservationHistoryTool',
      baseline: { type: 'integer', minimum: 1, maximum: 9007199254740991, default: 24 },
      cap: 499,
      lead: 'Observations per page, newest first (default 24, at most 499).',
      tail: 'When older observations remain in the window, the response carries nextCursor; pass it back as cursor for them.',
    },
    {
      path: '@/mcp-server/tools/definitions/get-forecast.tool.js',
      exportName: 'getForecastTool',
      baseline: { type: 'integer', minimum: 1, maximum: 9007199254740991, default: 48 },
      cap: 156,
      lead: 'Forecast periods per page (default 48, at most 156).',
      tail: 'The default holds every 7-day period, or the first two days hourly; when periods remain, the response carries nextCursor; pass it back as cursor for them.',
    },
  ] as const;

  async function listedToolLimit(row: (typeof rows)[number], clampLimits?: string) {
    vi.resetModules();
    if (clampLimits === undefined) delete process.env.NWS_CLAMP_LIMITS;
    else vi.stubEnv('NWS_CLAMP_LIMITS', clampLimits);
    const module = (await import(row.path)) as Record<string, { input: { '~standard': unknown } }>;
    return listedLimit(module[row.exportName]!.input);
  }

  it.each(rows)('$exportName with NWS_CLAMP_LIMITS unset keeps the 0.12.1 shape', async (row) => {
    expect(await listedToolLimit(row)).toEqual({
      ...row.baseline,
      description: `${row.lead} ${CLAMPED} ${row.tail}`,
    });
  });

  it.each(rows)('$exportName with NWS_CLAMP_LIMITS=false advertises its cap', async (row) => {
    expect(await listedToolLimit(row, 'false')).toEqual({
      ...row.baseline,
      maximum: row.cap,
      description: `${row.lead} ${REJECTED} ${row.tail}`,
    });
  });
});

describe('invalid-cursor recovery on every paged tool', () => {
  /**
   * A token `decodeCursor` accepts (an integral window) carrying what the tool
   * never mints, so the rejection is the tool's own: `decodeCursor` refuses a
   * window that is not a safe integer with its own recovery first.
   */
  const token = (state: Record<string, unknown>) =>
    Buffer.from(JSON.stringify({ offset: 0, limit: 10, ...state })).toString('base64');

  it.each([
    [
      'nws_get_forecast',
      () =>
        runToolContract(getForecastTool, {
          latitude: 47.6,
          longitude: -122.3,
          cursor: token({ hourly: 'yes' }),
        }),
      'Omit cursor to start from the first period, or pass the nextCursor from the previous response unchanged.',
      'Recovery: Omit `cursor` to start from the first period, or pass the `nextCursor` from the previous response unchanged.',
    ],
    [
      'nws_search_alerts',
      () => runToolContract(searchAlertsTool, { cursor: token({ filters: 'region=PA' }) }),
      'Omit cursor and send the filters to start from the first page, or pass the nextCursor from the previous response unchanged.',
      'Recovery: Omit `cursor` and send the filters to start from the first page, or pass the `nextCursor` from the previous response unchanged.',
    ],
    [
      'nws_get_observation_history',
      () => runToolContract(getObservationHistoryTool, { station_id: 'KSEA', cursor: token({}) }),
      'Omit cursor to start from the latest observation, or pass the nextCursor from the previous response unchanged.',
      'Recovery: Omit `cursor` to start from the latest observation, or pass the `nextCursor` from the previous response unchanged.',
    ],
  ] as const)(
    '%s sends the hint as plain text and renders its parameter names as code spans',
    async (_tool, run, hint, recoveryLine) => {
      const result = await run();
      const text = result.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('\n');

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { code: -32602, data: { reason: 'invalid_cursor', recovery: { hint } } },
      });
      expect(text).toContain(recoveryLine);
      expect(text).not.toContain('\\`');
    },
  );
});
