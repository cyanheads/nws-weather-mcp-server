/**
 * @fileoverview Server-specific configuration for nws-weather-mcp-server.
 * @module config/server-config
 */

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

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let _config: ServerConfig | undefined;

export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    userAgent: 'NWS_USER_AGENT',
    clampLimits: 'NWS_CLAMP_LIMITS',
  });
  return _config;
}
