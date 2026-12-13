/**
 * @fileoverview Turns `AbortSignal.timeout` into fake-timer signals for deadline tests.
 * @module tests/helpers/fake-timeout-signals
 */

import { vi } from 'vitest';

/**
 * Makes every `AbortSignal.timeout(ms)` return a signal that aborts with a `TimeoutError`
 * once `ms` (or `mapDelay(ms)` when supplied) passes on the clock, so `vi.useFakeTimers()`
 * drives every attempt and deadline. `vi.restoreAllMocks()` undoes it.
 */
export function fakeTimeoutSignals(mapDelay?: (ms: number) => number): void {
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(
      () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      mapDelay ? mapDelay(ms) : ms,
    );
    return controller.signal;
  });
}
