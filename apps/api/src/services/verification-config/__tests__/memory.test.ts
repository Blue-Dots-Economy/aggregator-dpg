/**
 * Unit tests for the in-memory verification config store, its test fake and
 * the store singleton (`@aggregator-dpg/api`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryVerificationConfigStore } from '../memory.js';
import { VerificationConfigStoreFake, buildVerificationConfig } from '../testing.js';
import { config } from '../../../config.js';
import {
  CachedVerificationConfigStore,
  MAX_VERIFICATION_CONFIG_PAGE_SIZE,
  PostgresVerificationConfigStore,
  _setVerificationConfigStore,
  getVerificationConfigStore,
} from '../index.js';
import { contractInput, verificationConfigStoreContract } from './contract.js';

const ADMIN = '00000000-0000-4000-8000-00000000ad01';

/** A uuid that ends in `n`, so ids sort in the order of `n`. */
const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

verificationConfigStoreContract('in-memory', async () => new InMemoryVerificationConfigStore());

describe('InMemoryVerificationConfigStore', () => {
  it('stamps writes with the clock it is given', async () => {
    let now = new Date('2026-05-01T10:00:00.000Z');
    const store = new InMemoryVerificationConfigStore(() => now);

    const created = await store.create(contractInput(), ADMIN);
    if (!created.ok) throw new Error(created.error.code);
    expect(created.value.createdAt).toEqual(new Date('2026-05-01T10:00:00.000Z'));

    now = new Date('2026-05-02T10:00:00.000Z');
    const retired = await store.retire(created.value.id, 1, ADMIN);
    expect(retired.ok && retired.value.retiredAt).toEqual(now);
    expect(retired.ok && retired.value.createdAt).toEqual(new Date('2026-05-01T10:00:00.000Z'));
  });

  it('does not share objects with the caller', async () => {
    const store = new InMemoryVerificationConfigStore();
    const input = contractInput();
    const created = await store.create(input, ADMIN);
    if (!created.ok) throw new Error(created.error.code);

    input.attributes.push({ key: 'added-after', required: false });
    created.value.attributes.push({ key: 'added-to-result', required: false });
    created.value.settings['extra'] = true;
    created.value.name = 'changed outside';

    const read = await store.read(created.value.id);
    expect(read.ok && read.value).toMatchObject({
      name: 'Seeker credential',
      attributes: [
        { key: 'name', required: true },
        { key: 'phone', required: false },
      ],
      settings: { credential_provider: 'ooru' },
    });
  });
});

describe('VerificationConfigStoreFake', () => {
  it('seeds rows as given, replaces a seeded id and resets', async () => {
    const fake = new VerificationConfigStoreFake();
    const retired = buildVerificationConfig({
      status: 'retired',
      version: 4,
      retiredAt: new Date('2026-02-01T00:00:00Z'),
      retiredBy: ADMIN,
    });
    fake.seed([retired]);
    expect(await fake.read(retired.id)).toEqual({ ok: true, value: retired });

    fake.seed([buildVerificationConfig({ name: 'Replaced' })]);
    const page = await fake.list({ status: 'all', limit: 10 });
    expect(page.ok && page.value.items.map((c) => c.name)).toEqual(['Replaced']);

    fake.reset();
    expect(await fake.read(retired.id)).toEqual({ ok: true, value: null });
  });

  it('applies the uniqueness rules to seeded rows', async () => {
    const fake = new VerificationConfigStoreFake();
    const seeded = buildVerificationConfig();
    fake.seed([seeded]);
    const r = await fake.create(
      contractInput({
        profileType: seeded.profileType,
        schemaVersion: seeded.schemaVersion,
      }),
      ADMIN,
    );
    expect(r.ok ? 'ok' : r.error.code).toBe('VERIFICATION_CONFIG_EXISTS');
  });

  it('orders configs created at the same instant by id, descending, across pages', async () => {
    const fake = new VerificationConfigStoreFake();
    const createdAt = new Date('2026-01-01T00:00:00Z');
    fake.seed(
      [2, 5, 1, 4, 3].map((n) =>
        buildVerificationConfig({
          id: idOf(n),
          createdAt,
          schemaVersion: `profile_${n}.0`,
          attributesHash: `hash-${n}`,
        }),
      ),
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await fake.list({ status: 'all', limit: 2, cursor });
      if (!page.ok) throw new Error(page.error.code);
      seen.push(...page.value.items.map((c) => c.id));
      cursor = page.value.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual([5, 4, 3, 2, 1].map(idOf));
  });

  it('returns at most the maximum page size', async () => {
    const fake = new VerificationConfigStoreFake();
    const total = MAX_VERIFICATION_CONFIG_PAGE_SIZE + 5;
    fake.seed(
      Array.from({ length: total }, (_, n) =>
        buildVerificationConfig({
          id: idOf(n),
          schemaVersion: `profile_${n}.0`,
          attributesHash: `hash-${n}`,
        }),
      ),
    );
    const page = await fake.list({ status: 'all', limit: total });
    expect(page.ok && page.value.items).toHaveLength(MAX_VERIFICATION_CONFIG_PAGE_SIZE);
    expect(page.ok && page.value.nextCursor).toEqual(expect.any(String));
  });
});

describe('buildVerificationConfig', () => {
  it('builds the same valid active config every time', () => {
    const a = buildVerificationConfig();
    expect(a).toEqual(buildVerificationConfig());
    expect(a).toMatchObject({
      configType: 'vc',
      status: 'active',
      version: 1,
      retiredAt: null,
      retiredBy: null,
    });
    expect(a.attributes.some((attr) => attr.required)).toBe(true);
    expect(a.updatedAt).toEqual(a.createdAt);
  });

  it('applies overrides', () => {
    expect(buildVerificationConfig({ name: 'Custom', description: null })).toMatchObject({
      name: 'Custom',
      description: null,
    });
  });
});

describe('getVerificationConfigStore', () => {
  afterEach(() => {
    _setVerificationConfigStore(null);
  });

  it('returns the store a test set', () => {
    const fake = new VerificationConfigStoreFake();
    _setVerificationConfigStore(fake);
    expect(getVerificationConfigStore()).toBe(fake);
  });

  it('returns one shared caching store by default', () => {
    const first = getVerificationConfigStore();
    expect(first).toBeInstanceOf(CachedVerificationConfigStore);
    expect(getVerificationConfigStore()).toBe(first);
  });

  it('returns the Postgres store itself when the cache time limit is 0', () => {
    const saved = config.VERIFICATION_CONFIG_CACHE_TTL_SECONDS;
    config.VERIFICATION_CONFIG_CACHE_TTL_SECONDS = 0;
    try {
      expect(getVerificationConfigStore()).toBeInstanceOf(PostgresVerificationConfigStore);
    } finally {
      config.VERIFICATION_CONFIG_CACHE_TTL_SECONDS = saved;
    }
  });
});
