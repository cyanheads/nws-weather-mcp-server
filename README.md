<div align="center">
  <h1>@cyanheads/nws-weather-mcp-server</h1>
  <p><b>Get US weather forecasts, active and recent alerts, current observations, river forecasts, and storm reports from the National Weather Service. STDIO or Streamable HTTP.</b>
  <div>12 Tools • 2 Resources</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.14.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/nws-weather-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/nws-weather-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/nws-weather-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/nws-weather-mcp-server/releases/latest/download/nws-weather-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22nws-weather-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fnws-weather-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://nws.caseyjhand.com/mcp](https://nws.caseyjhand.com/mcp)

</div>

---

## Overview

Real-time US weather from the National Weather Service: forecasts, active and recent alerts, current conditions, and forecaster discussions for any point in the 50 states and US territories, plus river levels and forecasts, storm reports, zone forecasts, national storm and rainfall outlooks, coastal and marine alerts, and a week of station history. No API key required.

### Tools

| Tool | Description |
|:----------|:------------|
| `nws_get_forecast` | 7-day or hourly forecast for coordinates. Resolves NWS grid internally; optional precipitation amounts, peak wind gusts, mean sky cover, and feels-like temperature. |
| `nws_search_alerts` | Active weather alerts, or the alert messages issued in a window within the last 7 days, filtered by one or more areas or zones, point, event, severity, urgency, certainty, message type, and status. |
| `nws_get_alert` | One alert message by ID, current or superseded (~7-day retention). |
| `nws_get_alert_counts` | Active alert counts nationwide, per state/territory or marine area, and per marine region. |
| `nws_get_observations` | Current conditions by coordinates (nearest station) or station ID. |
| `nws_get_observation_history` | A station's recent observations, newest first, paged back through the ~7 days NWS keeps. |
| `nws_find_stations` | Nearby observation stations sorted by distance with bearing. |
| `nws_get_river_forecast` | River levels, official river forecasts, and flood stages for the gauges near a point, or one gauge with what floods at each level and its forecast series. |
| `nws_search_storm_reports` | Preliminary storm reports around a point from the last 7 days: snowfall, rain, hail, and wind amounts, flooding, and damage. |
| `nws_list_alert_types` | All valid alert event type names for filter discovery. |
| `nws_get_office_discussion` | Latest narrative product from a Weather Forecast Office (AFD, HWO, ZFP, SPS, FWF), a marine forecast center (CWF, NSH, GLF, OFF), or a national center (severe storm, excessive rainfall, and tropical outlooks, and storm advisories: SWO, QPF, TWO, TCP, TCD); a product too large to inline comes back as a section outline. |
| `nws_get_zone_forecast` | Text forecast periods for an NWS forecast zone, checked against its source product's expiry. |

### Resources

| Resource | Description |
|:---------|:------------|
| `nws://alert-types` | Static list of all valid NWS alert event type names. |
| `skill://nws-weather-guide/SKILL.md` | Decision gates for combining forecasts, alerts, river gauges, storm reports, station trends, and forecaster discussions. |

Alert types are also reachable via `nws_list_alert_types`. The weather guide is available through the MCP Skills extension and in the plugin's `skills/` directory.

## Capability reference

### `nws_get_forecast` <sub>tool</sub>

- `latitude` + `longitude`; returns 14 named 12-hour periods (~7 days) by default, or with `hourly: true` one-hour periods with dewpoint and humidity (~156 over 7 days, paged by `limit`)
- `limit` (default 48, at most 156) sets the page size; a larger limit is served at the cap and reported through `requestedLimit`/`effectiveLimit`
- `nextCursor` carries its mode and page size, so an hourly walk continues hourly without resending `hourly: true`
- `include_gusts: true` adds each period's peak wind gust as `windGustKmh`, read from the NWS grid's `windGust` layer: the highest gust among the grid intervals overlapping the period, so a 12-hour period reports its peak, not the gust at every hour in it. `null` when no interval has a value; unavailable gusts are explained in `notice` and leave the forecast intact. Applies per call, including cursor pages, and shares one grid request with every other `include_*` flag
- `include_sky_cover: true` adds each period's duration-weighted mean sky cover as `skyCoverPct` (whole percent), read from the NWS grid's `skyCover` layer: weighted across overlapping non-null intervals, so a 12-hour period reports its mean, not the sky cover at every hour in it. `null` when no overlapping interval has a value; unavailable sky cover is explained in `notice` and leaves the forecast intact. Applies per call, including cursor pages, and shares one grid request with every other `include_*` flag
- `include_feels_like: true` adds each period's lowest and highest feels-like temperature (`feelsLikeLowC`, `feelsLikeHighC`: wind chill in cold, heat index in heat) and highest wet-bulb globe temperature (`wetBulbGlobeHighC`, heat stress in direct sun), read from the NWS grid's `apparentTemperature` and `wetBulbGlobeTemperature` layers, in °C to one decimal. An hourly period's low and high are equal. `null` when no interval with a value overlaps the period; a layer NWS has no values for is named in `notice`, its fields are left off, and the other's stay. Some offices publish no wet-bulb globe temperature. Applies per call, including cursor pages, and shares one grid request with every other `include_*` flag
- `location` names the nearest named place NWS gives for the point, with `distanceFromCityKm` and `bearingFromCity` from that place to the point, and `gridElevationM`, the elevation of the forecast grid cell the periods describe
- `include_amounts: true` adds every native `quantitativePrecipitation`, `snowfallAmount`, and `iceAccumulation` interval as `precipitationAmounts` (`layer`, `uom`, `values` with `validTime` and `value`), plus the separate `amountsUpdateTime`. Default false; resend it on any cursor page that needs amounts. Interval strings, units, zeroes, and nulls stay unchanged. Missing layers and unavailable amounts are explained in `notice`; present empty layers carry `values: []`. Absent units or update time are null. An unavailable amount feed leaves the main forecast available.
- Returns `updateTime`, when the grid's forecast data was last updated, beside `generatedAt`; a `notice` flags a grid not updated in more than 24 hours
- A period NWS sends without a wind or a temperature, as it does for hours after an office's gridded data ends, is returned with `windSpeed` or `temperature` `null`, and the text says "not reported"
- Returns the `forecastZone`, `county`, and `fireWeatherZone` zone codes for chaining into `nws_search_alerts`. The fire weather zone is numbered separately from the forecast zone, so the two can differ, and is `null` when NWS names none; its forecast is the zone's segment of the office's FWF (`nws_get_office_discussion` with `product_type: "FWF"`, `sections: [<fireWeatherZone>]`, and `location.office`), which some offices do not file
- Marine coordinates fail with `marine_forecast_unsupported`, whose recovery sends the marine zone to `nws_get_zone_forecast` for its text forecast of wind and seas (for a zone with no zone forecast, that error names the `nws_get_office_discussion` call that returns its marine product segment), and land points NWS serves no forecast grid for fail with `no_forecast_grid`

---

### `nws_search_alerts` <sub>tool</sub>

- At most one location filter (`area`, `areas`, `point`, `zone`, `zones`, `region_type`, or `region`), or none for a national search; `areas` and `zones` (`zones` at most 400 codes) search several in one NWS request, and an alert affecting several is returned and counted once. `zone` takes a county, forecast, or fire zone code: a county code finds alerts issued by county, forecast zone, and fire zone alike, a forecast zone code misses those issued by county (e.g., a Flood Warning), and a fire zone code that is not also a forecast zone code (e.g., `CAZ288`) finds fire weather alerts alone; `urgency` also takes `Unknown`; `event` matches case-insensitively and partially; `status` defaults to `Actual` (also `Exercise`, `System`, `Test`, `Draft`); `message_type` (`Alert`, `Update`, `Cancel`) filters active and windowed searches alike
- `start` and/or `end` (ISO 8601 date-times with seconds and an offset, read as in `nws_get_observation_history`; either alone, or equal to each other) switch to window mode: every alert message issued in the window, updates and cancellations included, newest first, for questions like whether a place was under a warning at a past time. Both ends are inclusive and bound when a message was sent, not when its hazard was in effect, so a warning issued before `start` is missed even while still in effect. NWS keeps messages for 7 days; a window reaching past that says so in `notice`. Malformed or calendar-invalid values, or `start` after `end`, fail with `invalid_time_window`
- NWS answers a zone code it has no zone for as it answers a quiet zone, with no alerts and no sign. A first page therefore looks up, in the NWS zone list, a `zone` that returned no alerts and each `zones` code that no returned alert names: `notice` names a code NWS has no current zone for, or one that could not be checked, and finding no alerts is then no all-clear for it. A search by land forecast or fire zone codes, with no county code of the same state, also says that alerts issued by county are not covered. Invalid codes are named in the error, before any request
- A windowed search reports `shown` without `totalCount`, since NWS gives no total; `event` still matches partially, and a term matching no event type returns no alerts with a `notice`
- `limit` (default 25, at most 499) sets the page size; a larger limit is served at the cap and reported through `requestedLimit`/`effectiveLimit`. An active search's `totalCount` still reports every distinct match, so a small limit gives a digest of a broad search
- `nextCursor` carries the query's filters, window, and page size, so pass it back as `cursor` on its own; filters sent with it are ignored. A windowed walk returns each message once, however many share an issuance time
- Each `affectedZones` entry carries its zone `type` (`forecast`/`county`/`fire`); `references` lists superseded messages newest first by `sent`; a `point` outside NWS coverage fails with `invalid_point`
- Each alert carries `office` (the issuing office code for `nws_get_office_discussion`, e.g. `RIW`), raw `vtec` strings, the `nwsHeadline`, `hazard` tags such as `maxHailSize` and `maxWindGust` verbatim, and `geometry` (GeoJSON `Polygon`/`MultiPolygon` footprint on storm-based warnings; `null` on zone-based alerts where `affectedZones` is the full footprint)

---

### `nws_get_alert` <sub>tool</sub>

- `alert_id`: an alert `id` from `nws_search_alerts`, or a `references[].identifier` from any alert; returns `{ alert }` in the same shape as `nws_search_alerts` (including storm-based polygon `geometry` when present), including superseded messages
- A malformed ID, an unknown one, and one past NWS's ~7-day retention all fail with `alert_not_found`

---

### `nws_get_alert_counts` <sub>tool</sub>

- No input; returns national `totalAlerts` (`landAlerts` + `marineAlerts`), plus `areas` counts keyed by state/territory or marine area code and `regions` counts keyed by marine region (`AL`, `AT`, `GL`, `GM`, `PA`, `PI`), each listing only codes with an active alert
- Counts cover every message status, Test and Exercise included, so `totalAlerts` can exceed a national `nws_search_alerts` `totalCount` (`status: Actual` by default); an alert counts once in each area its zones fall in, so `areas` can sum past `totalAlerts`

---

### `nws_get_observations` <sub>tool</sub>

- Look up by coordinates (resolves nearest station) or `station_id` directly; a 3-letter airport code that 404s (e.g. `SEA`) probes `K{id}` and suggests the confirmed ICAO station in `station_not_found` without silently substituting
- `barometricPressurePa` is the altimeter setting (METAR A group; other networks such as CWOP fill it with their own reading); `seaLevelPressurePa` is the sea-level pressure from an hourly METAR's `SLP` remark, `null` on 5-minute records and whenever NWS sends none. They differ by several hPa at high-elevation stations, and each renders on its own line (`Altimeter`, `Sea-Level Pressure`)
- Dual-unit display on every measurement (F/C, mph/km/h, inHg/hPa, mi/km, in/mm), temperatures to one decimal; 1-, 3-, and 6-hour precipitation amounts from hourly reports, with `0` a trace and `null` no amount reported; observations older than 2 hours carry a staleness notice, and a separate warning flags a station with most measurements unavailable
- `rawMessage` is the station's raw report exactly as NWS received it (a METAR on airport stations), `""` when NWS sends none, and can carry values NWS left undecoded; the limited-data warning points to it when it is present
- `stationElevationM` is the serving station's elevation, and `stationDistanceKm` its distance from the requested point (only when the station was resolved from coordinates), so a reading from a station far above or below the place of interest is not read as conditions there

---

### `nws_get_observation_history` <sub>tool</sub>

- `station_id` (from `nws_find_stations`); optional `start` (inclusive) and `end` (exclusive) as ISO 8601 date-times with seconds and an offset (lowercase `t`/`z` and an offset without its colon, `+0000`, also read); newest first, back through the ~7 days NWS keeps; a `start` before that returns what is left of the window, and `notice` says observations before the cutoff may be missing
- `limit` (default 24, at most 499) sets the page size; a larger limit is served at the cap and reported through `requestedLimit`/`effectiveLimit`
- Each observation carries the `nws_get_observations` measurement fields, altimeter (`barometricPressurePa`) and sea-level pressure (`seaLevelPressurePa`, hourly records only) included and rendered as separate table columns, `null` where the station reported nothing, plus the station's `rawMessage` (a `Raw Report` column); an unknown station fails with `station_not_found` (a 3-letter code that 404s probes `K{id}` to suggest the ICAO station without substituting), and a malformed window or a `start` not before `end` with `invalid_time_window`
- `nextCursor` appears only when older observations remain; there is no `totalCount`, since NWS reports none for a window

---

### `nws_find_stations` <sub>tool</sub>

- `latitude` + `longitude`; optional `limit` (default 10, at most 500) sets the page size; a larger limit is served at the cap and reported through `requestedLimit`/`effectiveLimit`, and `totalCount` still reports every station near the point
- Nearest first (stations missing coordinates sort last with `null` distance and bearing); each result carries the station ID for `nws_get_observations`, distance (km), bearing, zone codes, elevation, and time zone

---

### `nws_get_river_forecast` <sub>tool</sub>

- `latitude` + `longitude` with `radius_km` (default 50, at most 500) lists river gauges nearest first; `forecast_only` keeps those with a current NWS forecast; `limit` (default 10, at most 500) sets the page size. Or `gauge_id`: an NWS gauge ID (`MWEC1`) or a USGS site number (`11466800`)
- Each gauge carries its latest observation, the highest value in the official forecast with its time and issuance, the NWS flood category of both, and the level where each flood category starts. The highest value is not always a crest: `notice` says when a forecast is still rising at its last point, or has nothing higher than its next one
- `gauge_id` adds what floods at each level, the record crest, flood flows, NWS's notes, and every point of the forecast (hourly or 6-hourly, about 3 to 10 days)
- Values keep NWS's units (`ft`, `kcfs`, and `cfs` for flood flows), with the unit beside each; a flow gauge's impacts are flows
- A gauge with no forecast, or with no flood stages, is reported as unknown, never as no flooding. Fewer than one gauge in five has a current forecast. There are no gauges in Guam, the Northern Mariana Islands, or American Samoa
- NWS's river API allows 10 requests in 5 minutes for each client address, so every caller of one server shares them. Only `gauge_id` uses it (1 or 2 requests, kept for 5 minutes); past the limit it answers from the NWS map service without the added detail, and says when to ask again. A USGS number the map service can't look up fails as `rate_limited`

---

### `nws_search_storm_reports` <sub>tool</sub>

- `latitude` + `longitude`; optional `radius_km` (default 50, at most 500), `hours` back by event time (default 24, at most 168), and `event_types`, each a type or a word from one (`flood` keeps every flood type; `thunderstorm wind` leaves out the `Non-Tstm` types)
- Newest first, with UTC time, place, county or marine zone, position, distance and bearing, amount with its unit and whether it was measured or estimated, who reported it, remarks in full, and the office that filed it
- Reads the Local Storm Report (`LSR`) products of every forecast office in reach; a report a summary repeats is returned once, and two that differ in anything are both returned
- The `notice` says when a product or part of the list could not be read, so `totalCount` is not complete, and what an empty result does not show
- `limit` (default 25, at most 500) with a `cursor` that neither repeats nor skips a report when new ones are filed between pages; send it with the same coordinates
- A term that is no report type fails with `unknown_event_type` and lists the types; a circle no forecast office covers fails with `out_of_scope`

---

### `nws_list_alert_types` <sub>tool</sub>

- Returns the full set of event types the NWS API recognizes (e.g., "Tornado Warning", "Heat Advisory")
- Use to discover valid values for the `event` filter in `nws_search_alerts`

---

### `nws_get_office_discussion` <sub>tool</sub>

- `office`: usually the 3-letter WFO code (e.g., "SEW" for Seattle) returned as the `office` field by `nws_get_forecast`; `product_type`: `AFD` (default), `HWO`, `ZFP`, `SPS`, `FWF` (Fire Weather Planning Forecast), or a marine text forecast with one segment per marine zone: `CWF` (Coastal Waters), `NSH` (Nearshore, Great Lakes), `GLF` (Great Lakes Open Lakes), `OFF` (Offshore). Marine products are filed under their own location codes: lake codes (`LS`, `LM`, …) for GLF, marine center codes (e.g., `NT4`) for OFF, and some area codes (e.g., `PPG`) for CWF
- National centers' products are filed under codes of their own: `SWO` (severe storm outlook) under `DY1`, `DY2`, `DY3`, `D48`, and `MCD` (mesoscale discussions); `QPF` under `ERD` (excessive rainfall) and `HSD` (heavy snow and icing); `TWO` (tropical weather outlook) by basin (`AT`, `EP`, `CP`; `SAT` and `SEP` in Spanish); `TCP` and `TCD` (storm advisory and forecast discussion) under one code per active storm, e.g. `AT4`. A code with nothing on file fails with `no_products`, which names the codes that have one
- A `notice` flags a storm advisory or tropical outlook issued more than 12 hours ago and a severe storm or rainfall outlook issued more than 24 hours ago, since NWS keeps products about 7 days and an advisory can outlive its storm. A mesoscale discussion always says others may be in effect beside it
- Returns `productText` plus `issuanceTime`, `issuingOffice`, `productName`, `productCode`, `wmoCollectiveId`; `content[]` carries the product text in a `text` code block, so fixed-width tables keep their columns; an unknown office, or one with no current product of the requested type, fails with `no_products`
- A product too large to inline (most ZFPs and FWFs) returns an `outline` of its sections instead of `productText`; pass `sections` (AFD section names, or zone codes for every other type) to get the matching sections, and an unknown name fails with `unknown_section`; a marine zone's forecast is its segment of a CWF, NSH, GLF, or OFF
- The newest product on file can be past its expiry: when every zone segment the response carries has passed the expiry in its UGC line (only the selected segments with `sections`), a `notice` names that time and says the product is no longer in effect. An SPS usually is, and its notice points to `nws_search_alerts` with event "Special Weather Statement" for statements in effect now; AFD carries no expiry
- A fire weather zone gets its forecast from the FWF: `product_type: "FWF"`, `sections: [<zone code>]`, and as `office` the one that came with the code, the alert's `office` field for an alert zone typed `fire` or `location.office` from `nws_get_forecast` for its `fireWeatherZone`. A few zones are in a neighboring office's FWF, and the `unknown_section` error names that office and the call; some offices file no FWF
- A land zone's text forecast is usually its segment of the office's ZFP, which is not always filed under the office code: San Juan's is under `PR`, and some of Fairbanks's zones are under `WCZ` and `NSB`. For a land zone it serves no forecast for, `nws_get_zone_forecast` names the call

---

### `nws_get_zone_forecast` <sub>tool</sub>

- `zone_id`: forecast zone code (e.g., "WAZ315") — returned by `nws_get_forecast` (`forecastZone`), `nws_find_stations` (`forecastZone` column), and `nws_search_alerts` (the `code` of an `affectedZones` entry with `type: "forecast"`)
- Returns named periods (e.g., "Today", "Tonight", "Monday") with narrative text from local forecasters, and `updated`, the issuance time of the product it comes from; when NWS sends it 12 hours off (it reads a midnight-hour `12xx AM` header as noon; a noon-hour header it reads correctly), the value is corrected and `notice` names NWS's value, and a time later than the response that cannot be corrected is returned as sent with a `notice`
- County (`XXC###`) and unknown zone codes fail with `zone_not_found`, and so do most fire zone codes (an alert's, or `fireWeatherZone` from `nws_get_forecast`), whose forecast is their segment of the office FWF on `nws_get_office_discussion`; a fire code that is also a public zone code returns the public zone's forecast; marine zones NWS serves no zone forecast for fail with `marine_forecast_unsupported` (coastal zones starting AMZ, ANZ, GMZ, PHZ, or PZZ usually have one; for Great Lakes, most Alaska, Guam, American Samoa, and offshore zones the error names the `nws_get_office_discussion` call, with product type and location code, that returns the zone's segment of a CWF, NSH, GLF, or OFF), and land zones with none with `zone_forecast_unavailable`, whose error names the `nws_get_office_discussion` call for the zone's ZFP segment and a point inside the zone for `nws_get_forecast`
- Each forecast is checked against the newest ZFP (CWF for a coastal zone) on file for the zone's office: when that product has expired for the zone, `notice` names it and its expiry time, since the first periods may already have elapsed; when the check cannot answer, `notice` says why and the forecast is still returned

---

### `nws://alert-types` <sub>resource</sub>

- Static list of all valid NWS alert event type names, returned as `application/json`
- No parameters; advertises a 1-hour public MCP cache hint (fetches uncached server-side)

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

NWS-specific:

- Sends the required `User-Agent` header automatically (configurable via `NWS_USER_AGENT`) — NWS returns 403 without one
- Automatic coordinate-to-grid resolution via `/points`, cached in-process (1h TTL, 1,000-entry cap) alongside zone source-check records
- Per-attempt timeouts, retry/backoff for transient NWS API failures, and a shared 55s call deadline across chained multi-hop paths
- Zero-auth access — no API keys required
- Paged results — pass the returned `nextCursor` back as `cursor` for the next page (omitted on the last page)

Agent-friendly output:

- Provenance — responses echo office codes, time zones, and zone codes so agents can chain into `nws_get_office_discussion`, `nws_get_zone_forecast`, and `nws_search_alerts`
- Guidance over silence — empty, truncated, or cursor-past-end results carry a `notice` naming the cause and the next step
- Typed error reasons (`invalid_area_code`, `no_products`, `zone_not_found`, …) so callers branch on data, not string parsing
- Dual-unit measurements (F/C, mph/km/h, inHg/hPa, mi/km, in/mm), rounded to match the text output
- Times in `content[]` read as local time followed by the exact value NWS gave, e.g. `Mon, Dec 14, 8:53 PM EST (2026-12-15T01:53:32+00:00)`, so a text-only client has a value to pass back as `start` or `end`

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http nws-weather-mcp-server https://nws.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add nws-weather-mcp-server -- npx -y @cyanheads/nws-weather-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "nws-weather-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/nws-weather-mcp-server"]
    }
  }
}
```

`NWS_USER_AGENT` optionally sets the contact identifier sent to NWS. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `NWS_USER_AGENT` | User-Agent for NWS API requests. The API requires this header. | `(nws-weather-mcp-server, ...)` |
| `NWS_CLAMP_LIMITS` | Serve a `limit` past a tool's page cap as the cap and report it. `false` advertises each cap as the schema maximum and rejects a larger `limit`. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_HTTP_HOST` | Hostname for HTTP server. | `127.0.0.1` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateful`, `stateless`, or `auto`. | `stateless` |
| `MCP_LOG_LEVEL` | Log level: `debug`, `info`, `notice`, `warning`, `error`. | `info` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](.env.example) for the full list including auth, storage, and OpenTelemetry options.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Source development requires [Bun v1.5.0+](https://bun.sh/). The published executable also runs on [Node.js v24+](https://nodejs.org/).

```sh
git clone https://github.com/cyanheads/nws-weather-mcp-server.git
cd nws-weather-mcp-server && bun install
cp .env.example .env
```

- **Build and run the production version:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck     # Lints, formats, type-checks
  bun run test         # Runs test suite
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/nws-weather-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/nws-weather-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/nws-weather-mcp-server:latest"]`. To build locally, `docker build -t nws-weather-mcp-server .`; OpenTelemetry peers are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools, the alert-types resource, and published skills. |
| `skills/` | Published agent skills, also served over MCP. |
| `src/mcp-server/tools/definitions/` | Tool definitions (`*.tool.ts`). |
| `src/mcp-server/resources/definitions/` | Resource definitions (`*.resource.ts`). |
| `src/services/nws/` | NWS API client and response types. |
| `src/services/nwps/` | River gauges: map service searches, and single gauges from the National Water Prediction Service API. |
| `src/services/storm-reports/` | Storm report search: office lookup, `LSR` product reads and parsing, report types. |
| `src/config/` | Environment variable parsing and validation with Zod. |
| `tests/` | Unit and integration tests mirroring `src/`. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for domain-specific logging, `ctx.state` for storage
- Add new tools/resources to the barrel exports and the `createApp()` arrays in `src/index.ts`
- Wrap NWS API calls: validate raw JSON → normalize to domain types → return the output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
