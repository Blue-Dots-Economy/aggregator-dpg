/**
 * Test fake and builder for the verification config store, in `@aggregator-dpg/api`.
 *
 * Other modules import the fake from here, not the in-memory store.
 */

import { InMemoryVerificationConfigStore } from './memory.js';
import type { VerificationConfig } from './interface.js';

/** In-memory store with seeding, for tests of code that uses the store. */
export class VerificationConfigStoreFake extends InMemoryVerificationConfigStore {
  /**
   * Stores configs exactly as given, without the checks `create()` makes.
   *
   * A config with an id that is already stored replaces it. The caller keeps
   * seeded rows consistent with each other.
   *
   * @param configs - Configs to store before the test runs.
   */
  seed(configs: VerificationConfig[]): void {
    for (const config of configs) this.byId.set(config.id, structuredClone(config));
  }

  /** Removes every config. Call between tests that share a fake. */
  reset(): void {
    this.byId.clear();
  }
}

/**
 * Builds a valid active `vc` config for the `seeker` profile type.
 *
 * @param overrides - Fields to replace; the defaults are the same on every call.
 * @returns A fully populated config.
 */
export function buildVerificationConfig(
  overrides: Partial<VerificationConfig> = {},
): VerificationConfig {
  const createdAt = overrides.createdAt ?? new Date('2026-01-01T00:00:00Z');
  return {
    id: '00000000-0000-4000-8000-0000000000c1',
    configType: 'vc',
    profileType: 'seeker',
    schemaVersion: 'profile_1.0',
    name: 'Seeker credential',
    description: 'Details that go into the seeker credential.',
    attributes: [
      { key: 'name', required: true },
      { key: 'phone', required: true },
      { key: 'location', required: false },
    ],
    attributesHash: 'a'.repeat(64),
    settings: {},
    status: 'active',
    version: 1,
    createdAt,
    updatedAt: createdAt,
    createdBy: '00000000-0000-4000-8000-0000000000ad',
    updatedBy: '00000000-0000-4000-8000-0000000000ad',
    retiredAt: null,
    retiredBy: null,
    ...overrides,
  };
}
