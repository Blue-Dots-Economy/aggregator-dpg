/**
 * Contract tests every verification config store must pass (`@aggregator-dpg/api`).
 *
 * The in-memory suite and the Postgres integration suite both run them, so
 * the two stores behave the same.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  CreateVerificationConfigInput,
  VerificationConfig,
  VerificationConfigFilter,
  VerificationConfigStoreBase,
  VerificationConfigStoreResult,
} from '../interface.js';

const ADMIN = '00000000-0000-4000-8000-00000000ad01';
const OTHER_ADMIN = '00000000-0000-4000-8000-00000000ad02';
/** A well-formed id that no config has. */
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';

/** Long enough for two writes to get different millisecond timestamps. */
const TICK_MS = 3;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, TICK_MS));

/**
 * Builds a create input whose hash is unique to its scope and attribute keys.
 *
 * @param overrides - Fields to replace.
 */
export function contractInput(
  overrides: Partial<CreateVerificationConfigInput> = {},
): CreateVerificationConfigInput {
  const profileType = overrides.profileType ?? 'seeker';
  const schemaVersion = overrides.schemaVersion ?? 'profile_1.0';
  const attributes = overrides.attributes ?? [
    { key: 'name', required: true },
    { key: 'phone', required: false },
  ];
  return {
    configType: 'vc',
    profileType,
    schemaVersion,
    name: 'Seeker credential',
    description: 'Details that go into the credential.',
    attributes,
    attributesHash: `hash:${profileType}:${schemaVersion}:${attributes.map((a) => a.key).join(',')}`,
    settings: { credential_provider: 'ooru' },
    ...overrides,
  };
}

function valueOf<T>(r: VerificationConfigStoreResult<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
  return r.value;
}

function codeOf(r: VerificationConfigStoreResult<unknown>): string {
  return r.ok ? 'ok' : r.error.code;
}

const filter = (overrides: Partial<VerificationConfigFilter> = {}): VerificationConfigFilter => ({
  status: 'all',
  limit: 50,
  ...overrides,
});

/**
 * Registers the contract tests for one store.
 *
 * @param name - Store name for the suite title.
 * @param makeStore - Returns an empty store; called before every test.
 */
export function verificationConfigStoreContract(
  name: string,
  makeStore: () => Promise<VerificationConfigStoreBase>,
): void {
  describe(`${name}: verification config store contract`, () => {
    let store: VerificationConfigStoreBase;

    beforeEach(async () => {
      store = await makeStore();
    });

    const create = async (
      overrides: Partial<CreateVerificationConfigInput> = {},
    ): Promise<VerificationConfig> => valueOf(await store.create(contractInput(overrides), ADMIN));

    describe('create', () => {
      it('stores an active config at version 1 with the audit fields set', async () => {
        const before = Date.now();
        const input = contractInput();
        const created = valueOf(await store.create(input, ADMIN));

        expect(created).toMatchObject({
          ...input,
          status: 'active',
          version: 1,
          createdBy: ADMIN,
          updatedBy: ADMIN,
          retiredAt: null,
          retiredBy: null,
        });
        expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(created.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
        expect(created.updatedAt.getTime()).toBe(created.createdAt.getTime());
        expect(valueOf(await store.read(created.id))).toEqual(created);
      });

      it('keeps the attribute order, a null description and empty settings', async () => {
        const created = await create({
          description: null,
          settings: {},
          attributes: [
            { key: 'phone', required: false },
            { key: 'name', required: true },
          ],
        });
        expect(created.description).toBeNull();
        expect(created.settings).toEqual({});
        expect(created.attributes).toEqual([
          { key: 'phone', required: false },
          { key: 'name', required: true },
        ]);
      });

      it('refuses a second active config of the same type and scope with EXISTS', async () => {
        await create();
        const second = await store.create(
          contractInput({ attributes: [{ key: 'email', required: true }] }),
          ADMIN,
        );
        expect(codeOf(second)).toBe('VERIFICATION_CONFIG_EXISTS');
      });

      it('refuses the hash of an active config in another scope with DUPLICATE', async () => {
        await create({ attributesHash: 'same-hash' });
        const second = await store.create(
          contractInput({ profileType: 'provider', attributesHash: 'same-hash' }),
          ADMIN,
        );
        expect(codeOf(second)).toBe('VERIFICATION_CONFIG_DUPLICATE');
      });

      it('reports EXISTS when both the scope and the hash are taken', async () => {
        await create();
        expect(codeOf(await store.create(contractInput(), ADMIN))).toBe(
          'VERIFICATION_CONFIG_EXISTS',
        );
      });

      it('allows the same profile type with another schema version', async () => {
        await create();
        const second = await store.create(contractInput({ schemaVersion: 'profile_2.0' }), ADMIN);
        expect(second.ok).toBe(true);
      });

      it('creates one config when two creates for a scope run together', async () => {
        const results = await Promise.all([
          store.create(contractInput(), ADMIN),
          store.create(contractInput(), OTHER_ADMIN),
        ]);
        expect(results.map(codeOf).sort()).toEqual(['VERIFICATION_CONFIG_EXISTS', 'ok']);
      });
    });

    describe('readFresh', () => {
      it('returns the config as stored, active or retired', async () => {
        const created = await create();
        expect(valueOf(await store.readFresh(created.id))).toEqual(created);
        valueOf(await store.retire(created.id, 1, ADMIN));
        expect(valueOf(await store.readFresh(created.id))).toMatchObject({
          status: 'retired',
          version: 2,
        });
      });

      it('returns null for an id no config has, and for text that is not an id', async () => {
        expect(await store.readFresh(MISSING_ID)).toEqual({ ok: true, value: null });
        expect(await store.readFresh('not-a-uuid')).toEqual({ ok: true, value: null });
        expect(await store.readFresh('')).toEqual({ ok: true, value: null });
      });
    });

    describe('read', () => {
      it('returns null for an id no config has', async () => {
        expect(await store.read(MISSING_ID)).toEqual({ ok: true, value: null });
      });

      it('returns null for an id that is not a uuid', async () => {
        expect(await store.read('not-a-uuid')).toEqual({ ok: true, value: null });
        expect(await store.read('')).toEqual({ ok: true, value: null });
      });

      it('returns a retired config', async () => {
        const created = await create();
        await store.retire(created.id, 1, ADMIN);
        expect(valueOf(await store.read(created.id))?.status).toBe('retired');
      });
    });

    describe('update', () => {
      it('changes the sent fields, raises the version and records the editor', async () => {
        const created = await create();
        await tick();
        const updated = valueOf(
          await store.update(
            created.id,
            {
              name: 'Renamed',
              attributes: [{ key: 'name', required: true }],
              attributesHash: 'hash-after',
              settings: { credential_template: 't1' },
            },
            1,
            OTHER_ADMIN,
          ),
        );
        expect(updated).toMatchObject({
          id: created.id,
          name: 'Renamed',
          description: created.description,
          attributes: [{ key: 'name', required: true }],
          attributesHash: 'hash-after',
          settings: { credential_template: 't1' },
          status: 'active',
          version: 2,
          createdBy: ADMIN,
          updatedBy: OTHER_ADMIN,
        });
        expect(updated.createdAt.getTime()).toBe(created.createdAt.getTime());
        expect(updated.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
        expect(valueOf(await store.read(created.id))).toEqual(updated);
      });

      it('clears the description with null', async () => {
        const created = await create();
        const updated = valueOf(await store.update(created.id, { description: null }, 1, ADMIN));
        expect(updated.description).toBeNull();
        expect(updated.version).toBe(2);
      });

      it('returns the config unchanged for a patch that changes nothing', async () => {
        const created = await create();
        await tick();
        for (const patch of [
          {},
          {
            name: created.name,
            description: created.description,
            attributes: created.attributes,
            attributesHash: created.attributesHash,
            settings: created.settings,
          },
        ]) {
          expect(valueOf(await store.update(created.id, patch, 1, OTHER_ADMIN))).toEqual(created);
        }
        expect(valueOf(await store.read(created.id))).toEqual(created);
      });

      it('refuses a stale version with VERSION_MISMATCH and writes nothing', async () => {
        const created = await create();
        valueOf(await store.update(created.id, { name: 'First' }, 1, ADMIN));
        const stale = await store.update(created.id, { name: 'Second' }, 1, ADMIN);
        expect(codeOf(stale)).toBe('VERSION_MISMATCH');
        expect(valueOf(await store.read(created.id))).toMatchObject({ name: 'First', version: 2 });
      });

      it('checks the version before it treats a patch as a no-op', async () => {
        const created = await create();
        expect(codeOf(await store.update(created.id, {}, 7, ADMIN))).toBe('VERSION_MISMATCH');
      });

      it('applies one of two updates that expect the same version', async () => {
        const created = await create();
        const results = await Promise.all([
          store.update(created.id, { name: 'A' }, 1, ADMIN),
          store.update(created.id, { name: 'B' }, 1, ADMIN),
        ]);
        expect(results.map(codeOf).sort()).toEqual(['VERSION_MISMATCH', 'ok']);
        expect(valueOf(await store.read(created.id))?.version).toBe(2);
      });

      it('refuses a retired config with VERIFICATION_CONFIG_RETIRED', async () => {
        const created = await create();
        const retired = valueOf(await store.retire(created.id, 1, ADMIN));
        const r = await store.update(created.id, { name: 'x' }, retired.version, ADMIN);
        expect(codeOf(r)).toBe('VERIFICATION_CONFIG_RETIRED');
        expect(valueOf(await store.read(created.id))).toEqual(retired);
      });

      it('answers NOT_FOUND for an unknown id and for an id that is not a uuid', async () => {
        expect(codeOf(await store.update(MISSING_ID, { name: 'x' }, 1, ADMIN))).toBe(
          'VERIFICATION_CONFIG_NOT_FOUND',
        );
        expect(codeOf(await store.update('nope', { name: 'x' }, 1, ADMIN))).toBe(
          'VERIFICATION_CONFIG_NOT_FOUND',
        );
      });

      it('refuses the hash of another active config with DUPLICATE', async () => {
        const first = await create();
        const second = await create({ profileType: 'provider' });
        const r = await store.update(
          second.id,
          { attributes: first.attributes, attributesHash: first.attributesHash },
          1,
          ADMIN,
        );
        expect(codeOf(r)).toBe('VERIFICATION_CONFIG_DUPLICATE');
        expect(valueOf(await store.read(second.id))).toEqual(second);
      });

      it('refuses attributes without a hash, and a hash without attributes', async () => {
        const created = await create();
        expect(
          codeOf(
            await store.update(
              created.id,
              { attributes: [{ key: 'a', required: true }] },
              1,
              ADMIN,
            ),
          ),
        ).toBe('INVALID_PATCH');
        expect(codeOf(await store.update(created.id, { attributesHash: 'h' }, 1, ADMIN))).toBe(
          'INVALID_PATCH',
        );
        expect(valueOf(await store.read(created.id))).toEqual(created);
      });
    });

    describe('retire', () => {
      it('marks the config retired, raises the version and records who and when', async () => {
        const created = await create();
        await tick();
        const retired = valueOf(await store.retire(created.id, 1, OTHER_ADMIN));
        expect(retired).toMatchObject({
          id: created.id,
          status: 'retired',
          version: 2,
          retiredBy: OTHER_ADMIN,
          updatedBy: OTHER_ADMIN,
          createdBy: ADMIN,
          name: created.name,
          attributes: created.attributes,
          attributesHash: created.attributesHash,
        });
        expect(retired.retiredAt?.getTime()).toBeGreaterThan(created.createdAt.getTime());
        expect(retired.updatedAt.getTime()).toBe(retired.retiredAt?.getTime());
        expect(valueOf(await store.read(created.id))).toEqual(retired);
      });

      it('returns an already retired config unchanged, whatever version is expected', async () => {
        const created = await create();
        const retired = valueOf(await store.retire(created.id, 1, ADMIN));
        await tick();
        for (const expected of [1, 2, 99]) {
          expect(valueOf(await store.retire(created.id, expected, OTHER_ADMIN))).toEqual(retired);
        }
      });

      it('refuses a stale version with VERSION_MISMATCH and leaves the config active', async () => {
        const created = await create();
        valueOf(await store.update(created.id, { name: 'Renamed' }, 1, ADMIN));
        expect(codeOf(await store.retire(created.id, 1, ADMIN))).toBe('VERSION_MISMATCH');
        expect(valueOf(await store.read(created.id))?.status).toBe('active');
      });

      it('answers NOT_FOUND for an unknown id and for an id that is not a uuid', async () => {
        expect(codeOf(await store.retire(MISSING_ID, 1, ADMIN))).toBe(
          'VERIFICATION_CONFIG_NOT_FOUND',
        );
        expect(codeOf(await store.retire('nope', 1, ADMIN))).toBe('VERIFICATION_CONFIG_NOT_FOUND');
      });

      it('frees the scope and the hash for a new config', async () => {
        const first = await create();
        valueOf(await store.retire(first.id, 1, ADMIN));
        const second = valueOf(await store.create(contractInput(), ADMIN));
        expect(second.id).not.toBe(first.id);
        expect(second).toMatchObject({
          status: 'active',
          version: 1,
          attributesHash: first.attributesHash,
        });
        expect(valueOf(await store.read(first.id))?.status).toBe('retired');
      });
    });

    describe('findActive', () => {
      it('returns the active config of the scope', async () => {
        const created = await create();
        await create({ profileType: 'provider' });
        expect(valueOf(await store.findActive('vc', 'seeker', 'profile_1.0'))).toEqual(created);
      });

      it('returns null when the scope has no config', async () => {
        await create();
        expect(await store.findActive('vc', 'seeker', 'profile_2.0')).toEqual({
          ok: true,
          value: null,
        });
        expect(await store.findActive('vc', '', '')).toEqual({ ok: true, value: null });
      });

      it('does not return a retired config, and returns its replacement', async () => {
        const first = await create();
        await store.retire(first.id, 1, ADMIN);
        expect(valueOf(await store.findActive('vc', 'seeker', 'profile_1.0'))).toBeNull();
        const second = await create();
        expect(valueOf(await store.findActive('vc', 'seeker', 'profile_1.0'))?.id).toBe(second.id);
      });
    });

    describe('list', () => {
      /** Creates four configs, oldest first; the first is then retired. */
      async function seedFour(): Promise<Record<'s1r' | 's2' | 'p1' | 's1', VerificationConfig>> {
        const s1Old = await create();
        const s1r = valueOf(await store.retire(s1Old.id, 1, ADMIN));
        await tick();
        const s2 = await create({ schemaVersion: 'profile_2.0' });
        await tick();
        const p1 = await create({ profileType: 'provider' });
        await tick();
        const s1 = await create({ name: 'Replacement' });
        return { s1r, s2, p1, s1 };
      }

      const idsOf = async (f: VerificationConfigFilter): Promise<string[]> =>
        valueOf(await store.list(f)).items.map((c) => c.id);

      it('returns an empty page from an empty store', async () => {
        expect(await store.list(filter())).toEqual({
          ok: true,
          value: { items: [], nextCursor: null },
        });
      });

      it('returns every config, newest first, for status all', async () => {
        const c = await seedFour();
        const page = valueOf(await store.list(filter()));
        expect(page.items).toEqual([c.s1, c.p1, c.s2, c.s1r]);
        expect(page.nextCursor).toBeNull();
      });

      it('filters by status', async () => {
        const c = await seedFour();
        expect(await idsOf(filter({ status: 'active' }))).toEqual([c.s1.id, c.p1.id, c.s2.id]);
        expect(await idsOf(filter({ status: 'retired' }))).toEqual([c.s1r.id]);
      });

      it('filters by profile type', async () => {
        const c = await seedFour();
        expect(await idsOf(filter({ profileType: 'provider' }))).toEqual([c.p1.id]);
        expect(await idsOf(filter({ profileType: 'seeker' }))).toEqual([
          c.s1.id,
          c.s2.id,
          c.s1r.id,
        ]);
      });

      it('filters by schema version', async () => {
        const c = await seedFour();
        expect(await idsOf(filter({ schemaVersion: 'profile_2.0' }))).toEqual([c.s2.id]);
      });

      it('filters by config type', async () => {
        const c = await seedFour();
        expect(await idsOf(filter({ configType: 'vc' }))).toEqual([
          c.s1.id,
          c.p1.id,
          c.s2.id,
          c.s1r.id,
        ]);
      });

      it('combines the filters', async () => {
        const c = await seedFour();
        expect(
          await idsOf(
            filter({
              configType: 'vc',
              profileType: 'seeker',
              schemaVersion: 'profile_1.0',
              status: 'active',
            }),
          ),
        ).toEqual([c.s1.id]);
        expect(
          await idsOf(
            filter({ profileType: 'seeker', schemaVersion: 'profile_1.0', status: 'retired' }),
          ),
        ).toEqual([c.s1r.id]);
        expect(
          await idsOf(filter({ profileType: 'provider', schemaVersion: 'profile_2.0' })),
        ).toEqual([]);
      });

      it('pages through every config once with the cursor', async () => {
        const c = await seedFour();
        const first = valueOf(await store.list(filter({ limit: 2 })));
        expect(first.items.map((x) => x.id)).toEqual([c.s1.id, c.p1.id]);
        expect(first.nextCursor).toEqual(expect.any(String));

        const second = valueOf(
          await store.list(filter({ limit: 2, cursor: first.nextCursor ?? undefined })),
        );
        expect(second.items.map((x) => x.id)).toEqual([c.s2.id, c.s1r.id]);
        expect(second.nextCursor).toBeNull();
      });

      it('keeps the filter while paging', async () => {
        const c = await seedFour();
        const first = valueOf(await store.list(filter({ status: 'active', limit: 1 })));
        const second = valueOf(
          await store.list(
            filter({ status: 'active', limit: 1, cursor: first.nextCursor ?? undefined }),
          ),
        );
        const third = valueOf(
          await store.list(
            filter({ status: 'active', limit: 1, cursor: second.nextCursor ?? undefined }),
          ),
        );
        expect([first, second, third].flatMap((p) => p.items.map((x) => x.id))).toEqual([
          c.s1.id,
          c.p1.id,
          c.s2.id,
        ]);
        expect(third.nextCursor).toBeNull();
      });

      it('has no next cursor when the page holds exactly the last configs', async () => {
        await seedFour();
        expect(valueOf(await store.list(filter({ limit: 4 }))).nextCursor).toBeNull();
      });

      it('refuses a cursor it did not issue with INVALID_CURSOR', async () => {
        await seedFour();
        expect(codeOf(await store.list(filter({ cursor: 'not-a-cursor' })))).toBe('INVALID_CURSOR');
      });

      it('uses the default page size for a limit that is not a positive integer', async () => {
        const c = await seedFour();
        expect(await idsOf(filter({ limit: 0 }))).toHaveLength(Object.keys(c).length);
        expect(await idsOf(filter({ limit: -5 }))).toHaveLength(Object.keys(c).length);
      });
    });
  });
}
