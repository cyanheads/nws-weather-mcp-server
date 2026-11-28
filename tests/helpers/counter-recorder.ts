/**
 * @fileoverview Records what the code under test adds to OpenTelemetry counters.
 * @module tests/helpers/counter-recorder
 */

import { type Attributes, createNoopMeter, type MeterProvider, metrics } from '@opentelemetry/api';

/** One `add()` call on a counter. */
export interface RecordedCount {
  attributes: Attributes | undefined;
  name: string;
  value: number;
}

/**
 * Installs a global meter provider whose counters push every `add()` into the returned
 * array. `metrics.disable()` in teardown removes it.
 */
export function recordCounters(): RecordedCount[] {
  const recorded: RecordedCount[] = [];
  const meter = createNoopMeter();
  meter.createCounter = (name) => ({
    add: (value, attributes) => {
      recorded.push({ name, value, attributes });
    },
  });
  const provider: MeterProvider = { getMeter: () => meter };
  metrics.setGlobalMeterProvider(provider);
  return recorded;
}
