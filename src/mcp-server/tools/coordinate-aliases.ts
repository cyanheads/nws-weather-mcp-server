/**
 * @fileoverview The other names callers give `latitude` and `longitude`, accepted by every
 * tool that takes a coordinate pair.
 * @module mcp-server/tools/coordinate-aliases
 */

/** `inputAliases` entries for a tool whose input has `latitude` and `longitude`. */
export const COORDINATE_ALIASES = {
  lat: 'latitude',
  lng: 'longitude',
  lon: 'longitude',
  long: 'longitude',
} as const;
