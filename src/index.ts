#!/usr/bin/env node
/**
 * @fileoverview nws-weather-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { getServerConfig } from '@/config/server-config.js';
import { alertTypesResource } from '@/mcp-server/resources/definitions/index.js';
import {
  findStationsTool,
  getAlertCountsTool,
  getAlertTool,
  getForecastTool,
  getObservationHistoryTool,
  getObservationsTool,
  getOfficeDiscussionTool,
  getPointOutlooksTool,
  getRiverForecastTool,
  getZoneForecastTool,
  listAlertTypesTool,
  searchAlertsTool,
  searchStormReportsTool,
} from '@/mcp-server/tools/definitions/index.js';
import { getNwpsService, initNwpsService } from '@/services/nwps/nwps-service.js';
import { initNwsService } from '@/services/nws/nws-service.js';
import { initOutlookService } from '@/services/outlooks/outlook-service.js';
import { initStormReportService } from '@/services/storm-reports/storm-report-service.js';

await createApp({
  name: 'nws-weather-mcp-server',
  title: 'nws-weather-mcp-server',
  tools: [
    getForecastTool,
    searchAlertsTool,
    getAlertTool,
    getAlertCountsTool,
    searchStormReportsTool,
    getObservationsTool,
    getObservationHistoryTool,
    findStationsTool,
    getRiverForecastTool,
    listAlertTypesTool,
    getOfficeDiscussionTool,
    getPointOutlooksTool,
    getZoneForecastTool,
  ],
  resources: [alertTypesResource],
  skills: 'skills',
  // No tool gates on `ctx.requestInput`, so nothing here needs a session to
  // round-trip through. Declared in source rather than left to the schema
  // default (`auto`, which resolves to stateful); `MCP_SESSION_MODE` still
  // wins when it carries a value, and `.env.example`, the Dockerfile, and the
  // README environment table all name the same value.
  sessionMode: 'stateless',
  instructions:
    "Use the nws_* tools for real-time US weather data from the National Weather Service: forecasts, active alerts and the alert messages issued in the last 7 days, single alert messages by ID, and national alert counts, current observations and up to 7 days of a station's observation history, station discovery, river levels and official river forecasts, preliminary storm reports from the last 7 days, point-level national weather outlooks, forecast office discussions, national severe storm, rainfall, and tropical outlooks and storm advisories, and zone-level text forecasts. Coverage is the 50 states, US territories, and adjacent marine areas. Point forecasts are land-only. Coastal marine zones starting AMZ, ANZ, GMZ, PHZ, or PZZ usually have a zone text forecast; for Great Lakes, most Alaska, Guam, American Samoa, and offshore zones, the text forecast is usually a zone segment of a marine product (CWF, NSH, GLF, or OFF) from nws_get_office_discussion, which nws_get_zone_forecast's error names, as it does the ZFP call for a land zone with none. Marine areas also get alerts, plus stations and observations near the coast. The API does not geocode, so resolve place names to latitude/longitude before calling. For what a storm did (snowfall, hail, wind, flooding, damage), call nws_search_storm_reports with a point and radius; its office field goes to nws_get_office_discussion. For rivers, nws_get_river_forecast takes a point for the gauges nearby or a gauge_id for one gauge; a gauge with no forecast or no flood stages is not an all-clear. For whether a specific point falls inside national severe thunderstorm, excessive rainfall, winter storm severity (WSSI), fire weather, or CPC 6–10 day, 8–14 day, monthly, and seasonal outlook areas, call nws_get_point_outlooks with latitude and longitude; pair with nws_get_office_discussion (SWO, QPF) for the full forecaster narratives. Typical chain: nws_get_forecast → office code for nws_get_office_discussion (AFD for forecaster reasoning) and forecastZone for nws_get_zone_forecast (zone text periods), fireWeatherZone for product_type FWF, usually the same office's (the error names the office otherwise), with sections [zone code]. For severe weather in the days ahead call nws_get_office_discussion with product_type SWO and office DY1, DY2, DY3, or D48; for flash flood risk QPF and ERD; for tropical systems TWO and AT, then TCP with AT for the codes of active storms. From an nws_search_alerts alert: office goes to nws_get_office_discussion; forecast-typed affectedZones go to nws_get_zone_forecast, fire-typed ones to nws_get_office_discussion with that office, product_type FWF, and sections [zone code]; id or references[].identifier goes to nws_get_alert (one message, including superseded ones).",
  // Public catalog — serve the full landing page inventory regardless of auth mode.
  landing: { requireAuth: false },
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  // The tool and resource inventory is fixed at process start — nothing
  // registers or retires a definition at runtime — so a 2026-07-28 client may
  // hold the discovery results for an hour. Live weather is served by
  // tools/call, which is not a cacheable operation.
  cacheHints: {
    'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' },
    'resources/list': { ttlMs: 3_600_000, cacheScope: 'public' },
    'server/discover': { ttlMs: 3_600_000, cacheScope: 'public' },
  },
  setup() {
    getServerConfig();
    initNwsService();
    initNwpsService();
    initOutlookService();
    initStormReportService();
  },
  // Rejects calls still waiting for a turn at the river API.
  teardown() {
    getNwpsService().dispose();
  },
});
