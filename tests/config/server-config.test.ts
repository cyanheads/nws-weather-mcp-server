/**
 * @fileoverview Tests for server config parsing.
 * @module tests/config/server-config
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

describe('server-config', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('returns default user agent when env var is not set', async () => {
    delete process.env.NWS_USER_AGENT;
    const { getServerConfig } = await import('@/config/server-config.js');
    const config = getServerConfig();
    expect(config.userAgent).toContain('nws-weather-mcp-server');
  });

  it('uses NWS_USER_AGENT from env', async () => {
    process.env.NWS_USER_AGENT = '(my-app, me@example.com)';
    const { getServerConfig } = await import('@/config/server-config.js');
    const config = getServerConfig();
    expect(config.userAgent).toBe('(my-app, me@example.com)');
    delete process.env.NWS_USER_AGENT;
  });

  it('caches config on second call', async () => {
    delete process.env.NWS_USER_AGENT;
    const { getServerConfig } = await import('@/config/server-config.js');
    const first = getServerConfig();
    const second = getServerConfig();
    expect(first).toBe(second);
  });

  it.each(['', `\${NWS_USER_AGENT}`, `\${user_config.nws_user_agent}`])(
    'uses the default User-Agent when the host supplies %j',
    async (value) => {
      vi.stubEnv('NWS_USER_AGENT', value);
      const { getServerConfig } = await import('@/config/server-config.js');
      expect(getServerConfig().userAgent).toBe(
        '(nws-weather-mcp-server, github.com/cyanheads/nws-weather-mcp-server)',
      );
    },
  );

  it('preserves a placeholder embedded in a real User-Agent value', async () => {
    const value = `(weather-\${region}, contact@example.com)`;
    vi.stubEnv('NWS_USER_AGENT', value);
    const { getServerConfig } = await import('@/config/server-config.js');
    expect(getServerConfig().userAgent).toBe(value);
  });

  describe('NWS_CLAMP_LIMITS', () => {
    it('clamps limits when the variable is not set', async () => {
      delete process.env.NWS_CLAMP_LIMITS;
      const { getServerConfig } = await import('@/config/server-config.js');
      expect(getServerConfig().clampLimits).toBe(true);
    });

    it.each(['', `\${NWS_CLAMP_LIMITS}`, `\${user_config.nws_clamp_limits}`])(
      'clamps limits when the host supplies %j',
      async (value) => {
        vi.stubEnv('NWS_CLAMP_LIMITS', value);
        const { getServerConfig } = await import('@/config/server-config.js');
        expect(getServerConfig().clampLimits).toBe(true);
      },
    );

    it.each([
      ['false', false],
      ['0', false],
      ['off', false],
      ['FALSE', false],
      ['true', true],
      ['1', true],
      ['yes', true],
    ])('reads %j as %s', async (value, expected) => {
      vi.stubEnv('NWS_CLAMP_LIMITS', value);
      const { getServerConfig } = await import('@/config/server-config.js');
      expect(getServerConfig().clampLimits).toBe(expected);
    });

    it('fails with a ConfigurationError naming the variable for a value that is not a boolean', async () => {
      vi.stubEnv('NWS_CLAMP_LIMITS', 'maybe');
      const { getServerConfig } = await import('@/config/server-config.js');
      expect(() => getServerConfig()).toThrow(
        expect.objectContaining({
          code: -32008,
          message: expect.stringContaining('NWS_CLAMP_LIMITS'),
        }),
      );
    });
  });
});
