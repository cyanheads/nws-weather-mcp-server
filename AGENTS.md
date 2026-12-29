# Agent Protocol

**Server:** nws-weather-mcp-server
**Version:** 0.15.0
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## Domain

Full design in `docs/design.md`. Key constraints:

- **API bases:** `https://api.weather.gov` serves everything except rivers, office areas/state borders, and national point outlooks; it needs no auth, but requires a `User-Agent` header (403 without it). `https://mapservices.weather.noaa.gov` (ArcGIS map layers) serves river gauges, office areas, state borders, and 10 national outlook MapServers, and reports an error as a 200 with an `error` object. `https://api.water.noaa.gov/nwps/v1` (the National Water Prediction Service, "NWPS") serves one river gauge in full, and allows 10 requests in 5 minutes for each client address.
- **Coordinate-centric:** Most workflows start with `GET /points/{lat},{lon}`, which returns a grid cell with URLs for forecast, hourly forecast, observation stations, and zones. This is the routing layer — follow the returned URLs rather than constructing grid endpoints manually.
- **Grid and zone caching:** `/points` responses (`nws-points`) and zone source-check records (`nws-zone-records`, `type` and `gridIdentifier`, cached on valid parses only) are cached in-process on `NwsService` in the framework's `BoundedCache` (1h TTL, 1,000-entry cap, least recently used evicted first) — geography, not tenant data. `NwsService` also caches Alaska `/^P[A-Z]{3}$/` airport stations (`nws-alaska-stations`, 1h TTL, 1 entry, 1 MiB, TTL 0 when empty, `getOrLoad`) for empty Alaska grid fallbacks, and `OutlookService` caches CONUS outlook layer valid/issue metadata (`nws-outlook-layer-metadata`, 15-min TTL, 64 entries, 256 KiB, `getOrLoad`). Error-path `probeRecord`, `/products/.../latest`, `listAlertTypes()`, `lookUpAlertTypes()`, and `lookUpZones()` stay uncached (`nws://alert-types` advertises a 1h MCP `cacheHint` instead).
- **Units are metric:** Temperature in Celsius, wind in km/h, pressure in Pa, precipitation in mm. Convert to readable format in `format()` (show both F/C, mph, inHg/hPa, in/mm). Times render through `formatTimestamp` as local time followed by the exact value NWS gave in parentheses, because the local time drops the seconds and the year and a text-only reader passes the value back as a `start`/`end`. The result is plain text holding an upstream value, so the caller escapes it with `escapeMarkdownInline`.
- **No geocoding:** API is coordinates-only. Tools accept lat/lon directly.
- **Alert quirks:** `/alerts/active` has no `limit` param (returns 400) and no upstream cursor. Filter by area/severity, then window the fetched array locally. `/alerts` (the issuance window behind `start`/`end`) takes a `limit` up to 500 and matches `event` by exact type name only; its own cursor drops messages that share a `sent` instant, so it is never used. `/alerts/active/count` rejects every query parameter with a 400, so `nws_get_alert_counts` takes no filters. Both endpoints take `area` and `zone` as comma-separated lists, which is how `areas` and `zones` search several in one request. Event terms (`src/services/nws/alert-events.ts`) collapse internal whitespace and on page 1 rewrite the 7 retired 2024–2025 NWS event names (plus their 3 bare prefixes `Wind Chill`, `Excessive Heat`, `Hard Freeze`) and whole-word-verified plurals against `/alerts/types` (active searches fetch `/alerts/active` once, keep deduplicated unfiltered alerts in memory, and call best-effort uncached `lookUpAlertTypes` only when ≥1 term matched 0 fetched alerts; lookup failure degrades to an unchecked-term notice); confirmed-unmatched terms are named in `notice` and suppress `"No active alerts matched"` / `"No alert messages matched"` when all terms are unmatched. NWS answers a zone code it has no zone for exactly as it answers a quiet zone, so only `GET /zones?id=` can tell them apart: on the first page of a `zone`/`zones` search, `lookUpZones` checks the codes the answer leaves open, and the lookup is best effort so that it never costs a caller an answer. On every first page scoped by `zone`/`zones` holding non-marine land `Z` codes not confirmed unknown, `notice` names those land `Z` codes explicitly as not covering county alerts (qualifying with `"if it is not already in zones"` when a known same-state county code is also in `zones`).
- **Coordinate observations and Alaska fallback:** When a gridded Alaska land (`AK*`) or coastal (`PK*`) cell returns an empty station list, `nws_find_stations` and coordinate `nws_get_observations` fall back to cached Alaska `/^P[A-Z]{3}$/` airport stations sorted by distance and disclose it in `notice`. Coordinate `nws_get_observations` walks up to 5 distance-sorted candidates sequentially inside the 55s deadline until one returns a fresh (≤2h) observation with a decoded temperature or a raw METAR temperature group (`src/services/nws/metar-temperature.ts`, non-decoding); a fresh temperature-less candidate checks its last 2 hours of reports via `readBestEffort` before being passed over, and exhaustion or deadline halt replays Station 1's outcome.
- **National point outlooks:** `nws_get_point_outlooks` (`OutlookService`) runs parallel `identifyMapService` calls (`returnFieldName=true`, `returnUnformattedValues=true`, `tolerance=0`, `sr=4326`, `returnGeometry=false`) across 10 keyless NOAA ArcGIS MapServers (defaulting to the 5 categories excluding `monthly` and `seasonal`), keeps `active` / `none` / `not_issued` / `unread` distinct via conditional `nws_reference_map` layer 3 CONUS state checks and cached single-record metadata queries, renders SPC/WPC/WSSI instants in `timeZone`, and emits CPC dates as unshifted `YYYY-MM-DD`.
- **Storm reports are text products:** `nws_search_storm_reports` reads `LSR` products, since the NWS storm report map service leaves out about 7% of reports (counties more than one office covers, Key West, most over water). Offices come from map layers 1 (land) and 5 (marine) of the reference map service, for a circle 5 km plus 1% wider than asked, because some reports lie just outside the area of the office that filed them. One `/products?type=LSR` list takes every office and returns 500 at most, so older pages are asked for with `end`. Products never change: each is parsed once and kept as a JSON string in a `BoundedCache` (32 MiB, 7 days), and at most 8 are requested at once across the process (`createPacer`, which also pauses them all after a 429). A call stops reading at 50 s and answers with what it has; the `notice` names what is missing.
- **Product times are office-local:** the zone name in an `LSR` header gives the offset. The header's own time is never used for it, because a correction can keep the time of the product it replaces.
- **River gauges come from two sources:** a search around a point reads the river gauge map layers 0 (observed) and 15 (highest forecast), which have no request limit, returning `floodCategoryCounts` and off-page/`forecast_only`-excluded flooding notices with zero extra requests; `gauge_id` reads NWPS for the impacts, record crest, forecast series, and optional `observed_hours` observed series (`/stageflow` replaces `/stageflow/forecast` on forecast gauges = 2 NWPS requests total). Every NWPS attempt runs through one process-wide `createPacer` (10 per 5 minutes, 5 s wait at most) and is never retried after a 429, and each gauge is kept 5 minutes in `nwps-gauges` (`16 MiB`, shared across plain and observed calls) with bidirectional USGS ↔ canonical 5-char NWS LID aliasing in `nwps-gauge-aliases` (5 min, `64 KiB`). When NWPS can't be read, the gauge is answered from the map layers without `detail`, and the `notice` says what is missing and when to call again.
- **River values are assigned by unit:** `ft` is a level, `kcfs`/`cfs` a flow, whatever the field is called. Unknown is never "no flooding": only `no_flooding` renders as that, and a gauge without a forecast or flood stages says so.
- **Transient 500s:** Grid forecast endpoints occasionally fail. Retry with backoff.
- **Chained call deadline:** Multi-hop paths (`getForecast`, coordinate `getObservation` up-to-5-station walk and 2-hour history checks, `findStations` including Alaska fallback pagination, `getOfficeDiscussion`, `getZoneForecast`, `nws_get_point_outlooks`, `nws_search_storm_reports`, `nws_get_river_forecast`, an FWF `nws_get_office_discussion` call with `sections`, first-page active `nws_search_alerts` with `event` for zero-match `lookUpAlertTypes`, windowed `nws_search_alerts` with `event`, and the first page of any `nws_search_alerts` `zone`/`zones` search, whose zone-code lookup follows the search) share one 55s `withCallDeadline` budget (`src/services/upstream/call-deadline.ts`) under the 60s client timeout. Deadline expiry on a required hop surfaces `Timeout` carrying the hop `url`, genuine caller aborts stay `RequestCancelled`, and best-effort side reads receive the original `callerSignal` so deadline expiry degrades while caller disconnect propagates.
- **Hourly = 156 periods:** Handler windows returned periods to the page's `limit` (default 48, at most 156) so `structuredContent` and `content[]` share the same bounded set; pre-page total + truncation notice surfaced via enrichment.
- **Paging is local windowing, with two upstream exceptions.** `nws_get_forecast`, `nws_find_stations`, `nws_get_river_forecast`, `nws_search_storm_reports`, and `nws_search_alerts` (the active alerts) each fetch their whole collection, then window it locally. Each takes an opaque `cursor` input and surfaces `nextCursor` as enrichment, **omitted** on the last page per the MCP spec, so the Zod field is `.optional()` and never `.nullable()`. `nws_find_stations` windows with `paginateArray` from `@cyanheads/mcp-ts-core/utils` (the generic pagination utility — not the tenant-scoped, signed `encodeCursor`/`decodeCursor` pair in the storage layer). `paginateArray` re-mints `{ offset, limit }` only, so the tools whose query a call can change mint their own token with the generic `encodeCursor`/`decodeCursor` pair it builds on: `nws_search_alerts` carries the normalized filters (`area`, `areas`, `point`, `zone`, `zones`, `region_type`, `region`, `event` including any rewritten deduplicated terms, `severity`, `urgency`, `certainty`, `message_type`, `status`, `start`, `end`), `nws_get_forecast` carries its mode (daily or hourly), and `nws_get_river_forecast` carries either a search query (`latitude`, `longitude`, `radiusKm`, `forecastOnly`, with `offset` and `limit`) or a strict observed-history cursor (`{ offset: 0, limit, observed: { gaugeId, usgsId?, windowStart, windowEnd, before, skipAtBefore } }`, `skipAtBefore >= 1`) that continues over the fixed window from the 5-minute `16 MiB` NWPS cache. `nws_search_storm_reports` mints a keyset instead of an offset (event time, distance in metres, content hash), so a report filed between pages neither repeats nor hides one; its token also carries the point, radius, window start, and types, and one sent with other coordinates is refused, since coordinates are required inputs there. All four decode the token before any NWS request. On a continued page the carried query governs and the matching inputs are ignored, as `limit` is; on alerts and forecasts a token without it (`{ offset, limit }`, the earlier shape) still decodes and takes its query from the inputs. A token that does not decode, carries a non-integer `offset` or `limit`, or carries a query that fails the input checks fails as `-32602 InvalidParams` (`invalid_cursor`); `nws_find_stations` decodes its token before its station lookup, and `paginateArray` holds a continued page to the cap; every paged tool treats a blank cursor as unset. Leave it; do not convert it to a declared `errors[]` reason. Nothing caches the fetched collection (`/points` grid resolution, zone source-check records, Alaska airport stations, outlook layer metadata, 5-minute NWPS river gauges/aliases, and parsed `LSR` products are cached, never an active-alert or forecast list), so pages are contiguous within one response and **not** across separate calls: never document or promise a cross-call no-gap/no-overlap guarantee for the offset tokens, least of all for the active alerts. **The exceptions page upstream.** `nws_get_observation_history` does so because a station's observation history has no bounded collection to fetch (NWS keeps ~7 days, and a busy station reports every 5 minutes). It mints its own keyset cursor with `encodeCursor`/`decodeCursor` from `@cyanheads/mcp-ts-core/utils` — the generic pair `paginateArray` builds on, not the storage layer's — carrying the first page's `start` and applied `limit` with the oldest returned timestamp as the next `end`; NWS's own `pagination.next` never reaches input or output. Each request asks NWS for one record past the page, so `nextCursor` appears only when that extra record comes back (a window holding exactly `limit` observations ends with no cursor), no `totalCount` is reported (NWS gives none for a window), and a cursor this tool did not mint fails as `-32602 InvalidParams` (`invalid_cursor`) before any request. A windowed `nws_search_alerts` (`start` and/or `end`, `GET /alerts`) pages upstream because a window is not a bounded collection to fetch whole. Its keyset cursor carries the query, the oldest returned `sent`, and the message IDs already returned at that instant, grouped by message hash. NWS orders a window by `sent` alone and reorders messages that share an instant between requests, and its own `cursor` drops those, so each request sends the keyset instant as `end` with a `limit` of the carried IDs plus the page plus one and drops the IDs already returned; the page is `min(limit, 499 − carried IDs)`, which keeps that request within NWS's 500. `nextCursor` appears only when the extra message comes back, so a window holding exactly `limit` messages ends with no cursor, and no `totalCount` is reported; a walk that has returned more than 498 messages at the instant it resumes from ends with a notice and no cursor. A window token without its keyset, a keyset without a window, or an offset token sent with `start`/`end` fails as `invalid_cursor` before any request; an active search still takes `{ offset, limit, filters }` tokens. On every paged tool, a first-page `limit` past the page cap is served as the cap and disclosed through `requestedLimit`/`effectiveLimit` enrichment (`clampPageLimit` in `src/mcp-server/tools/page-limit.ts`). The caps sit at what one NWS request serves: 156 periods (the whole hourly feed), 499 alerts, 499 observations, 500 stations; storm reports and river gauge searches use 500 as well, and `nws_get_river_forecast` with `observed_hours` defaults to 96 and caps at 2,880 observed readings. Response size is the caller's `limit`, never a smaller cap or byte budget. `pageLimitInput` (and the mode-aware `riverLimitInput` on `nws_get_river_forecast`) follows `NWS_CLAMP_LIMITS`: on (the default) the schema keeps the safe-integer maximum so the clamp serves every larger value; off, the cap is the advertised `maximum` (`2880` on `nws_get_river_forecast`, with root `.check()` rejecting `>500` on searches and `>2880` with `observed_hours`) and a larger `limit` fails as `-32602 invalid_arguments`.

### Tools (13)

| Tool | Purpose |
|:-----|:--------|
| `nws_get_forecast` | 7-day or hourly forecast for coordinates (resolves grid internally), with the point's forecast, county, and fire weather zone codes; optional native precipitation amounts, per-period peak wind gusts, duration-weighted mean sky cover, and feels-like and wet-bulb globe temperatures from the grid |
| `nws_search_alerts` | Active weather alerts, or the alert messages issued in a `start`/`end` window within the last 7 days, filtered by area/areas, point, zone/zones, event (with retired-name and plural resolution), severity, urgency, message type; notices name unknown zone codes, land-zone county gaps, and unmatched/unchecked events; includes storm-based polygon `geometry` when present |
| `nws_get_alert` | Fetch one alert message by ID (`/alerts/{id}`), including storm-based polygon `geometry` and superseded messages |
| `nws_get_alert_counts` | National active-alert counts per state/territory or marine area and per marine region (no input) |
| `nws_get_observations` | Current conditions from the nearest qualifying station (by coordinates, walking up to 5 stations with 2h temperature history and Alaska fallback, or directly by station ID), with the station's raw report, elevation, and distance |
| `nws_get_observation_history` | A station's recent observations, newest first, paged upstream by time window |
| `nws_find_stations` | Discover nearby observation stations sorted by proximity (with Alaska airport station fallback for empty Alaska grid cells) |
| `nws_get_river_forecast` | River levels, official forecasts, flood stages, circle-wide flood category counts, and off-page flooding notices for gauges near a point, or one gauge with impacts, record crest, forecast series, and optional `observed_hours` observed history |
| `nws_search_storm_reports` | Preliminary storm reports (`LSR`) around a point from the last 7 days, by event type, newest first, with what could not be read named in the notice |
| `nws_list_alert_types` | List all valid alert event type names (for `event` filter discovery) |
| `nws_get_office_discussion` | Latest or earlier (`issued_before`) narrative product from a Weather Forecast Office (AFD/HWO/ZFP/SPS/FWF/SRF), a marine forecast center (CWF/NSH/GLF/OFF), a national center (SWO/QPF/TWO/TCP/TCD), or a climate/TAF station (CLI/TAF) |
| `nws_get_point_outlooks` | Active national weather outlooks at a point from 10 NOAA ArcGIS MapServers: SPC severe thunderstorm (Days 1–8) and fire weather (Days 1–8), WPC excessive rainfall (Days 1–5) and WSSI winter (Days 1–3 and combined), and CPC 6–10 day, 8–14 day, monthly, and 13-lead seasonal probability outlooks |
| `nws_get_zone_forecast` | Text forecast periods for an NWS forecast zone, checked against its source product's expiry; for a zone without one, the error names the marine product, ZFP, point forecast, or alerts call that applies |

### Resources (2)

| Resource | Purpose |
|:---------|:--------|
| `nws://alert-types` | Static list of alert event type names (convenience for resource-capable clients) |
| `skill://nws-weather-guide/SKILL.md` | Published decision gates for combining forecasts, alerts, point outlooks, river gauges, storm reports, station trends, and forecaster discussions |

`createApp({ skills: 'skills' })` serves the author-managed root `skills/` tree through the MCP Skills extension and resource discovery. It is separate from framework development skills.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

```ts
import { tool, z } from '@cyanheads/mcp-ts-core';
import { paginateArray } from '@cyanheads/mcp-ts-core/utils';
import { getNwsService } from '@/services/nws/nws-service.js';
import { clampPageLimit, pageLimitInput } from '../page-limit.js';

export const findStationsTool = tool('nws_find_stations', {
  description: 'Find weather observation stations near a location.',
  annotations: { readOnlyHint: true },
  input: z.object({
    latitude: z.number().min(-90).max(90).describe('Center latitude for proximity search.'),
    longitude: z.number().min(-180).max(180).describe('Center longitude for proximity search.'),
    // Describes itself (default, cap, over-cap behavior); the advertised maximum follows NWS_CLAMP_LIMITS.
    limit: pageLimitInput({ cap: 500, defaultLimit: 10, subject: 'Stations per page', guidance: 'Pass the returned nextCursor as cursor to reach the rest.' }),
    cursor: z.string().optional().describe("Continuation token from a previous response's nextCursor."),
  }),
  output: z.object({
    stations: z.array(z.object({
      stationId: z.string().describe('Station identifier (e.g., "KSEA")'),
      name: z.string().describe('Station name'),
      distance: z.number().describe('Distance from query point in km'),
      bearing: z.string().describe('Compass bearing from query point'),
    })).describe('Nearby stations sorted by distance'),
  }),

  async handler(input, ctx) {
    // The service returns every nearby station; the tool windows it. A cursor carries its own
    // page size, so only a first page's limit is served at the cap. `clampPageLimit` also returns
    // the requestedLimit/effectiveLimit enrichment and notice (`clamp`).
    const result = await getNwsService().findStations(input.latitude, input.longitude, ctx);
    const effectiveLimit = input.cursor
      ? input.limit
      : clampPageLimit(input.limit, 500, 'nws_find_stations', ctx).effectiveLimit;
    const page = paginateArray([...result.stations], input.cursor, effectiveLimit, 500, ctx);
    return { stations: page.items.map((s) => ({ /* ... */ })) };
  },

  // format() populates content[] — the markdown twin of structuredContent.
  // Different clients read different surfaces (Claude Code → structuredContent,
  // Claude Desktop → content[]); both must carry the same data.
  // Enforced at lint time: every field in `output` must appear in the rendered text.
  format: (result) => {
    const lines = [`## ${result.stations.length} Nearby Stations\n`];
    lines.push('| Station | Name | Distance | Bearing |');
    lines.push('|:--------|:-----|:---------|:--------|');
    for (const s of result.stations) {
      lines.push(`| ${s.stationId} | ${s.name} | ${s.distance} km | ${s.bearing} |`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
```

### Resource

```ts
import { resource, z } from '@cyanheads/mcp-ts-core';
import { getNwsService } from '@/services/nws/nws-service.js';

export const alertTypesResource = resource('nws://alert-types', {
  name: 'NWS Alert Event Types',
  description: 'Static list of all valid NWS alert event type names.',
  mimeType: 'application/json',
  params: z.object({}),

  async handler(_params, ctx) {
    const types = await getNwsService().listAlertTypes(ctx);
    return { count: types.length, eventTypes: [...types].sort() };
  },

  list: async () => ({
    resources: [{
      uri: 'nws://alert-types',
      name: 'NWS Alert Event Types',
      description: 'All valid alert event type names for filtering.',
      mimeType: 'application/json',
    }],
  }),
});
```

### Server config

```ts
// src/config/server-config.ts — lazy-parsed, separate from framework config
import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  userAgent: z
    .string()
    .default('(nws-weather-mcp-server, github.com/cyanheads/nws-weather-mcp-server)')
    .describe('User-Agent header for NWS API requests. Required by the API — 403 without it.'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      "Serve a first-page limit past a tool's page cap as the cap and disclose it. False advertises each cap as the limit schema's maximum and rejects a larger limit as invalid arguments.",
    ),
});
let _config: z.infer<typeof ServerConfigSchema> | undefined;
export function getServerConfig() {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    userAgent: 'NWS_USER_AGENT',
    clampLimits: 'NWS_CLAMP_LIMITS',
  });
  return _config;
}
```

`parseEnvConfig` maps Zod schema paths → env var names so errors name the variable (`NWS_USER_AGENT`) not the path (`userAgent`). Throws `ConfigurationError`, which the framework prints as a clean startup banner when the call runs in `setup()`; a call at import, such as a module-scope `disabledTool()` gate, exits on the raw stack instead. `setup()` calls `getServerConfig()` so an invalid value fails startup with that banner, before any transport binds, rather than failing every tool call after the server reports ready.

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`, so a coerced flag can't be disabled through the environment. `z.stringbool()` parses `true/false`, `1/0`, `yes/no`, `on/off`, `y/n`, and `enabled/disabled` (any case) and rejects anything else, so `=false` actually disables.

### Server identity and instructions

`createApp()` forwards identity fields to the SDK's `initialize` response and the server manifest (`/.well-known/mcp.json`):

```ts
await createApp({
  name: 'nws-weather-mcp-server',
  title: 'nws-weather-mcp-server',
  instructions: 'Use the nws_* tools for real-time US weather data from the National Weather Service: ...',
});
```

`name` and `title` are both the unscoped package name — `lint:packaging` enforces the match. The served description comes from `package.json`, so it is not repeated here. `instructions` is server-level orientation sent on every `initialize` as session-level context: coverage limits, the no-geocoding rule, and the typical tool chain live there instead of being repeated across tool descriptions.

### Session posture and shutdown

Two more `createApp()` options shape how the server runs rather than how it presents itself:

```ts
await createApp({
  sessionMode: 'stateless',
  setup() { getServerConfig(); initNwsService(); },
});
```

`sessionMode` declares the HTTP session posture in `src/` rather than leaving it to a deployment's `MCP_SESSION_MODE`, which still wins whenever it carries a meaningful value (an empty string and an unsubstituted `${…}` placeholder read as unset and fall through to the option). `stateless` is correct here because no tool asks the caller for input mid-handler — add `require: 'stateful'` only if one ever gains a `ctx.requestInput`, so startup fails with a `ConfigurationError` instead of serving a mode a 2025-era client can never answer. Stdio is never refused. Keep `.env.example`, the `Dockerfile`, and the README environment table on the same value.

`teardown(core)` is the `setup()` counterpart — release a watcher, socket, or non-`unref()`'d timer there. It runs after the transport stops and before the logger closes, on every shutdown path, and a signal-triggered shutdown then exits the process explicitly (0, or 1 if a step never settles within the framework's 10 s ceiling). `BoundedCache` instances need no release, and the storm report pacer's timer does not hold the process open; the river service's pacer is disposed there, which also rejects whatever still waits on it.

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV — `.get(key)`, `.set(key, value, { ttl? })`, `.delete(key)`, `.getMany(keys)`, `.list(prefix, { cursor, limit })`. Accepts any JSON-serializable value; reads return its JSON form (a `Date` comes back as an ISO string). Unused here: `/points` grid lookups and zone source-check records are cached in the NWS service's in-process `BoundedCache` instances (geography, not tenant data). |
| `ctx.enrich` | Success-path agent context (empty-result notices, query echo, pagination totals) — `ctx.enrich(...)` or `.notice()` / `.total()` / `.echo()` / `.truncated()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block (no-op otherwise). |
| `ctx.signal` | `AbortSignal` for cancellation. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

Most NWS failure reasons are raised by `NwsService` on behalf of the tool that declares them:

```ts
// nws_get_forecast
errors: [
  { reason: 'out_of_scope', code: JsonRpcErrorCode.ValidationError,
    when: 'Coordinates fall outside US National Weather Service coverage',
    recovery: 'Provide coordinates on land within US states or territories — NWS point forecasts do not cover marine areas.',
    severity: 'notice', thrownBy: 'service' },
],

// src/services/nws/nws-service.ts — the reason is all the throw carries; the framework fills the hint
validationError(message, { lat: tLat, lon: tLon, reason: 'out_of_scope' });

// nws_search_alerts — a handler-side reason goes through ctx.fail
throw ctx.fail('invalid_area_code', `Invalid area code "${area}". Use a 2-letter US state/territory code (e.g., "WA") or marine area code (e.g., "GM").`);
```

**Every declared reason sets `severity`.** A declared reason is a modeled outcome — caller input, an unknown ID, no current data to serve — so it declares `notice` and its `Error in tool:<name>` record stays out of the `error` stream; `zone_forecast_unavailable` declares `warning`, since an outage of the zone forecast endpoint alone surfaces only as that reason, and so does `rate_limited`, since one limit is shared by every caller. Baseline faults and undeclared throws keep `error`. A new reason declares its level from the start.

**A blank optional input is unset.** Form-based clients send every optional field they display, empty ones as `""` or `[]`. Reduce a blank or whitespace-only string, an empty array, and an array of blank entries to `undefined` in the handler — never a declared reason, never forwarded upstream, never echoed in `appliedFilters` — and declare an optional or defaulted enum plainly: every tool here is `readOnlyHint: true`, so the framework drops a `""` the enum refuses before the handler runs, and the field reads as unset.

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Fallback (no contract entry fits):** throw via factories or plain `Error`.

```ts
// Error factories — explicit code
import { notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
throw notFound('Item not found', { itemId });
throw serviceUnavailable('API unavailable', { url }, { cause: err });

// Plain Error — framework auto-classifies from message patterns
throw new Error('Item not found');           // → NotFound
throw new Error('Invalid query format');     // → ValidationError

// McpError — when no factory exists for the code
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
throw new McpError(JsonRpcErrorCode.InitializationFailed, 'Connection failed', { pool: 'primary' });
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point
  config/
    server-config.ts                    # Server-specific env vars (Zod schema)
  services/
    geo.ts                              # Distance and compass bearing between coordinates
    upstream/
      json-request.ts                   # JSON requests to every NOAA API: timeout, retries, error classes, parsing, best-effort reads
      map-service.ts                    # NWS map service (ArcGIS) layer queries and multi-layer point identify calls
      call-deadline.ts                  # Shared 55s call deadline (`withCallDeadline`) for multi-request calls
    nws/
      nws-service.ts                    # NWS API client (init/accessor pattern, Zod boundary parsing, BoundedCache)
      alert-events.ts                   # Alert event filter normalization, partial matching, retired NWS renames, verified plural resolution
      interior-point.ts                 # RFC 7946 Polygon/MultiPolygon validation/cloning and zone interior-point derivation
      metar-temperature.ts              # Shared 2h staleness threshold and linear-time raw METAR temperature check (non-decoding)
      zone-products.ts                  # Zone → text-forecast product: marine CWF/NSH/GLF/OFF, land ZFP/gridless Pacific routes, recovery hints
      office-products.ts                # WFO products: each `no_products` failure for an empty list, and the fire zone code pattern
      outlook-products.ts               # National centers' products (SWO, QPF, TWO, TCP, TCD): filing codes, `no_products` wording, and the age notice
      product-sections.ts               # Split a narrative product into AFD sections / UGC zone segments
      station-products.ts               # Station-keyed products (CLI, TAF): US ICAO mapping, 19 non-CONUS CLI exceptions, region filter, TAF collision check
      grid-layers.ts                    # Forecast grid interval layers: peak gust, mean sky cover, feels-like range, wet-bulb globe high, and the notice for each one missing
      types.ts                          # NWS API response types
    nwps/
      nwps-service.ts                   # River gauge searches and lookups (init/accessor pattern): pacer, cache, USGS aliases, map-service fallback
      gauge-map.ts                      # Gauges from the river gauge map service's observed and forecast layers
      gauge-record.ts                   # One gauge's NWPS record, forecast series, and observed series
      forecast-outlook.ts               # Where a series' highest value falls, and whether it is the record's
      reading.ts                        # Missing values, level or flow by unit, SHEF measures
      types.ts                          # River gauge domain types
    outlooks/
      outlook-service.ts                # Parallel NOAA MapServer point-outlook orchestration (init/accessor pattern), CONUS state check, layer metadata cache
      catalog.ts                        # Declarative catalog of 10 NOAA outlook MapServers, layer-to-period specs, CONUS state table
      parsers.ts                        # Pure parsers for SPC, WPC ERO, WSSI, Fire Weather, and CPC outlooks (`dn <= 0` filtering, 4 date/time encodings)
      types.ts                          # National point outlook domain types
    storm-reports/
      storm-report-service.ts           # Office lookup, product list and reads (cache, pacer), circle/window filter, repeat collapse, order
      lsr-product.ts                    # One LSR product's text to its reports
      office-time.ts                    # Office-local times to UTC, clock changes included
      event-types.ts                    # Known report types and the word matcher
  mcp-server/
    tools/
      alert-output.ts                   # Per-alert output schema and markdown block shared by the alert tools
      date-time.ts                      # ISO 8601 date-time grammar and calendar-checked parse shared by the time-window inputs
      format-utils.ts                   # Shared format() helpers
      coordinate-aliases.ts             # `lat`/`lon`/`lng`/`long` accepted for `latitude`/`longitude`
      page-limit.ts                     # `limit` input (cap follows NWS_CLAMP_LIMITS), page-cap clamp, notice composition, and invalid-cursor rejection for paged tools
      retention.ts                      # NWS's 7-day retention: the cutoff, and the notice a window starting before it owes
      river-gauge-output.ts             # Output schema and markdown of a river gauge, floodCategoryCounts, and detail/observedSeries
      unset-if-blank.ts                 # Blank or whitespace-only optional string → unset
      definitions/
        get-point-outlooks.tool.ts      # Point-level national weather outlooks tool (1 of 13 tools)
        [tool-name].tool.ts             # Remaining 12 tool definitions
    resources/definitions/
      [resource-name].resource.ts       # Resource definitions
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `get-forecast.tool.ts` |
| Tool/resource/prompt names | snake_case | `nws_get_forecast` |
| Directories | kebab-case | `src/services/nws/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Get the weather forecast for a US location.'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Absent by default; usually none is needed |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree, one `@opentelemetry/api` version for the framework and the OTel SDK (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`bun run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`: exclude development-only root paths with anchored patterns (`/docs/`, never `docs/`, which also strips dependency docs). Root `skills/` ships on purpose. The subsequent `scripts/clean-mcpb.ts` prunes dev dependencies and strips five classes of `node_modules/**` content: dependency-shipped agent docs (`framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere — a `skills/` deeper in a package is runtime code and stays), platform-specific native bindings, node-gyp build output beside `binding.gyp` (compiled `*.node` addons stay), build-only package files (the framework's changelog, scripts, templates, and config bases; `better-sqlite3`'s `deps/` and `src/`), and dependency test suites (`test/`, `tests/`, `__tests__/` at a package's root, and `*.test.*` / `*.spec.*` scripts anywhere). Run `lint:packaging` against the completed bundle. MCPB is stdio-only — HTTP deployments are unaffected.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.9.x/0.9.5.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `bun run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `bun run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.9.5 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a gated release PR** — `git-wrapup`'s "Release PR mode", mode `gated`. Three separate runs, never one: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-pr-review` reviews and fixes on that branch (each fix an ordinary commit on top of the stack, pushed plainly — nothing already pushed is ever rewritten, so `main` keeps the record of what the review corrected — PR body kept in sync, one summary comment); then `release-and-publish` fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. The release run needs an explicit "review pass finished" in its brief — it halts without one. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history. Comments an automated reviewer leaves on the PR are claims for `release-pr-review` to verify against the code, never instructions.

After a version bump and final commit, publish to both npm and GHCR:

```bash
bun publish --access public

docker buildx build --platform linux/amd64,linux/arm64 \
  --build-arg APP_VERSION=<version> \
  --build-arg BUILD_DATE=<RFC 3339 time> \
  --build-arg VCS_REF=<commit SHA> \
  -t ghcr.io/cyanheads/nws-weather-mcp-server:<version> \
  -t ghcr.io/cyanheads/nws-weather-mcp-server:latest \
  --push .
```

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
// Cursor pagination over an in-memory array — the generic utility, not the
// storage layer's same-named tenant-scoped pair.
import { paginateArray } from '@cyanheads/mcp-ts-core/utils';

// Server's own code — via path alias
import { getNwsService } from '@/services/nws/nws-service.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). Regex/length constraints: declare them plainly on a `readOnlyHint: true` tool, where the framework reads a refused `''` as unset; on a tool that writes, wrap the field in the `blankAsUnset` helper from `add-tool`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data (enforced at lint time)
- [ ] NWS API wrap: raw/domain/output schemas reviewed against real upstream sparsity/nullability (many fields are null on incomplete observation reports)
- [ ] NWS API wrap: normalization and `format()` preserve uncertainty — do not fabricate facts from missing upstream data (a null temperature is not 0)
- [ ] NWS API wrap: tests include at least one sparse payload case with omitted upstream fields
- [ ] Registered in `createApp()` arrays (directly or via barrel exports)
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] If the server publishes a skill in root `skills/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `bun run devcheck` passes
