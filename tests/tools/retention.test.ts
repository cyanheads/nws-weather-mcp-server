/**
 * @fileoverview Tests for the retention check the alert and observation windows
 * share (issue #101): which starts owe the sentence, and what it says.
 * @module tests/tools/retention
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkRetention } from '@/mcp-server/tools/retention.js';

describe('checkRetention', () => {
  const READINGS = { kept: 'readings', lost: 'readings taken' };
  const CUTOFF = '2026-11-04T12:00:00Z';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-11T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['a second before the cutoff', '2026-11-04T11:59:59Z'],
    ['weeks before it', '2026-10-01T00:00:00Z'],
    ['before it in an offset that reads later by wall clock', '2026-11-04T16:00:00+05:00'],
  ])('owes the sentence on a start %s', (_label, start) => {
    expect(checkRetention(start, READINGS)).toEqual({
      cutoff: CUTOFF,
      notice: `This window starts before ${CUTOFF}, about as far back as NWS keeps readings (7 days), so readings taken before then may be missing from it.`,
    });
  });

  it.each([
    ['no start', undefined],
    ['a start at the cutoff', CUTOFF],
    ['a start two days back', '2026-11-09T12:00:00Z'],
    ['a start after the cutoff that reads earlier by wall clock', '2026-11-04T08:00:00-05:00'],
  ])('names the cutoff and owes nothing on %s', (_label, start) => {
    expect(checkRetention(start, READINGS)).toEqual({ cutoff: CUTOFF });
  });

  it('rounds the cutoff up to the second it names, so the check and the sentence agree', () => {
    vi.setSystemTime(new Date('2026-11-11T12:00:00.250Z'));

    expect(checkRetention('2026-11-04T12:00:01Z', READINGS)).toEqual({
      cutoff: '2026-11-04T12:00:01Z',
    });
    expect(checkRetention(CUTOFF, READINGS).notice).toContain('before 2026-11-04T12:00:01Z');
  });
});
