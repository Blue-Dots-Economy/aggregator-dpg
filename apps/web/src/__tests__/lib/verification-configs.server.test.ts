// The server reads of the VC config pages: the configs, the providers and the editor's data.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { z } from 'zod';

const bodies = vi.hoisted(() => new Map<string, unknown>());
/** Paths whose read fails for a reason other than "not found". */
const failing = vi.hoisted(() => new Set<string>());

vi.mock('@/lib/console-actor', () => ({
  getConsoleActor: vi.fn(async () => ({ ok: true, me: { kind: 'admin', is_network_admin: true } })),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
// Parses the stubbed body with the schema the caller passes, as the real read does.
vi.mock('@/lib/console-api.server', () => ({
  consoleReadOptional: vi.fn(async (path: string, schema: z.ZodType) => {
    if (failing.has(path) || !bodies.has(path)) return null;
    const parsed = schema.safeParse(bodies.get(path));
    return parsed.success ? parsed.data : null;
  }),
  consoleReadOutcome: vi.fn(async (path: string, schema: z.ZodType) => {
    if (failing.has(path)) return { kind: 'failed' };
    if (!bodies.has(path)) return { kind: 'not_found' };
    const parsed = schema.safeParse(bodies.get(path));
    return parsed.success ? { kind: 'ok', data: parsed.data } : { kind: 'failed' };
  }),
}));

import { getConsoleActor } from '@/lib/console-actor';
import { consoleReadOptional, consoleReadOutcome } from '@/lib/console-api.server';
import {
  loadVcConfigEditor,
  readCredentialProviders,
  readProviderUses,
  readVcTabConfigs,
  readVerificationConfig,
  readVerificationConfigs,
} from '@/lib/verification-configs.server';

const ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a';
const OLD_ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3b';

const record = {
  config_id: ID,
  config_type: 'vc',
  profile_type: 'seeker',
  schema_version: 'profile_1.0',
  name: 'Seeker credential',
  description: 'Details in the credential.',
  attributes: [
    { key: 'name', required: true },
    { key: 'location', required: false },
  ],
  attributes_hash: '9f2c',
  settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' },
  status: 'active',
  unknown_keys: ['gone'],
  version: 3,
  created_at: '2026-12-30T09:00:00Z',
  updated_at: '2026-12-30T10:15:00Z',
  updated_by: 'u-1',
  retired_at: null,
};

const retired = {
  ...record,
  config_id: OLD_ID,
  name: 'Old',
  status: 'retired',
  retired_at: '2026-12-29T10:00:00Z',
};

const listPath = (status: string, schemaVersion = 'profile_1.0') =>
  `/v1/instance/verification/configs/list?config_type=vc&profile_type=seeker&schema_version=${schemaVersion}&status=${status}`;
const OTHER_VERSIONS_PATH =
  '/v1/instance/verification/configs/list?config_type=vc&profile_type=seeker&status=active';
const readPath = (id: string) => `/v1/instance/verification/configs/read/${id}`;

const profileTypes = {
  profile_types: [
    {
      domain: 'seeker',
      plural_label: 'Seekers',
      item_types: [
        {
          item_type: 'profile_1.0',
          default: true,
          sections: [{ title: 'Personal', attributes: [{ key: 'name' }, { key: 'location' }] }],
        },
        { item_type: 'profile_2.0', sections: [{ attributes: [{ key: 'name' }] }] },
      ],
    },
    { domain: 'provider', item_types: [{ item_type: 'job', sections: [] }] },
  ],
};

const scope = { profileType: 'seeker', schemaVersion: 'profile_1.0' };

const refused = [
  ['an org owner', { ok: true, me: { kind: 'admin', is_network_admin: false } }],
  ['a coordinator', { ok: true, me: { kind: 'coordinator', is_network_admin: false } }],
  ['a caller whose account could not be read', { ok: false, reason: 'unavailable' }],
] as const;

beforeEach(() => {
  bodies.clear();
  failing.clear();
  vi.mocked(consoleReadOptional).mockClear();
  vi.mocked(consoleReadOutcome).mockClear();
});

describe('readVerificationConfigs', () => {
  it('maps a full record', async () => {
    bodies.set(listPath('active'), { data: [record], next_cursor: null });
    expect(await readVerificationConfigs({ ...scope, status: 'active' })).toEqual([
      {
        id: ID,
        profileType: 'seeker',
        schemaVersion: 'profile_1.0',
        name: 'Seeker credential',
        description: 'Details in the credential.',
        attributes: [
          { key: 'name', required: true },
          { key: 'location', required: false },
        ],
        credentialProvider: 'ooru',
        credentialTemplate: 'seeker-v1',
        status: 'active',
        unknownKeys: ['gone'],
        version: 3,
        updatedAt: '2026-12-30T10:15:00Z',
        retiredAt: null,
      },
    ]);
  });

  it('accepts a record without its optional fields', async () => {
    bodies.set(listPath('active'), {
      data: [
        {
          config_id: ID,
          profile_type: 'seeker',
          schema_version: 'profile_1.0',
          name: 'Bare',
          attributes: [{ key: 'name', required: true }],
          status: 'active',
          version: 1,
        },
      ],
    });
    expect(await readVerificationConfigs({ ...scope, status: 'active' })).toEqual([
      expect.objectContaining({
        name: 'Bare',
        description: null,
        credentialProvider: null,
        credentialTemplate: null,
        unknownKeys: [],
        updatedAt: null,
        retiredAt: null,
      }),
    ]);
  });

  it('drops a malformed record and a malformed attribute, and keeps the rest', async () => {
    bodies.set(listPath('all'), {
      data: [
        { ...record, version: 'three' },
        { ...record, status: 'paused' },
        { name: 'no id' },
        'nope',
        { ...retired, attributes: [{ key: 'name', required: true }, { required: true }, 7] },
      ],
    });
    const configs = await readVerificationConfigs({ ...scope, status: 'all' });
    expect(configs).toHaveLength(1);
    expect(configs?.[0]).toMatchObject({
      id: OLD_ID,
      status: 'retired',
      attributes: [{ key: 'name', required: true }],
    });
  });

  it('gives an empty list for an empty page', async () => {
    bodies.set(listPath('retired'), { data: [], next_cursor: null });
    expect(await readVerificationConfigs({ ...scope, status: 'retired' })).toEqual([]);
  });

  it('gives null when the read failed or the body is not a page', async () => {
    expect(await readVerificationConfigs({ ...scope, status: 'active' })).toBeNull();
    bodies.set(listPath('active'), ['nope']);
    expect(await readVerificationConfigs({ ...scope, status: 'active' })).toBeNull();
  });

  it('encodes the scope in the query', async () => {
    await readVerificationConfigs({ profileType: 'a&b', schemaVersion: 'v 1', status: 'active' });
    expect(consoleReadOptional).toHaveBeenCalledWith(
      '/v1/instance/verification/configs/list?config_type=vc&profile_type=a%26b&schema_version=v+1&status=active',
      expect.anything(),
    );
  });
});

describe('readVerificationConfig', () => {
  it('reads one config', async () => {
    bodies.set(readPath(ID), record);
    expect(await readVerificationConfig(ID)).toMatchObject({
      kind: 'ok',
      data: { id: ID, version: 3 },
    });
  });

  it('says "not found" when the API has no such config', async () => {
    expect(await readVerificationConfig(ID)).toEqual({ kind: 'not_found' });
  });

  it('says "failed" when the read failed or the record is malformed', async () => {
    failing.add(readPath(ID));
    expect(await readVerificationConfig(ID)).toEqual({ kind: 'failed' });
    failing.clear();
    bodies.set(readPath(ID), { ...record, config_id: 7 });
    expect(await readVerificationConfig(ID)).toEqual({ kind: 'failed' });
  });

  it('says "not found" for an id that is not a UUID without calling the API', async () => {
    expect(await readVerificationConfig('../settings')).toEqual({ kind: 'not_found' });
    expect(consoleReadOutcome).not.toHaveBeenCalled();
  });
});

describe('readCredentialProviders', () => {
  it('reads the allowed provider keys', async () => {
    bodies.set('/v1/instance/settings', { verification: { credential_providers: ['ooru', 'x'] } });
    expect(await readCredentialProviders()).toEqual(['ooru', 'x']);
  });

  it('gives null when the read failed, so a failure is not taken for "no providers"', async () => {
    expect(await readCredentialProviders()).toBeNull();
    bodies.set('/v1/instance/settings', { verification: { credential_providers: ['ooru'] } });
    failing.add('/v1/instance/settings');
    expect(await readCredentialProviders()).toBeNull();
  });

  it('gives an empty list only for a present, empty list', async () => {
    bodies.set('/v1/instance/settings', { verification: { credential_providers: [] } });
    expect(await readCredentialProviders()).toEqual([]);
  });

  it.each([
    ['has no verification block', { onboarding: {} }],
    ['has no provider list', { verification: {} }],
    ['has a verification block that is not an object', { verification: 'on' }],
    ['has a list that is not an array', { verification: { credential_providers: 'ooru' } }],
    [
      'has a list with an entry that is not text',
      { verification: { credential_providers: ['ooru', 7] } },
    ],
    ['has a null list', { verification: { credential_providers: null } }],
  ])('gives null when the response %s', async (_name, body) => {
    bodies.set('/v1/instance/settings', body);
    expect(await readCredentialProviders()).toBeNull();
  });
});

describe('readProviderUses', () => {
  it('reads each provider with what it is enabled for', async () => {
    bodies.set('/v1/instance/settings', {
      verification: {
        credential_providers: ['ooru'],
        providers: [
          { key: 'ooru', uses: ['verification', 'vc'] },
          { key: 'snap-kyc', uses: ['verification'] },
        ],
      },
    });
    expect(await readProviderUses()).toEqual([
      { key: 'ooru', verification: true, vc: true },
      { key: 'snap-kyc', verification: true, vc: false },
    ]);
  });

  it('ignores a use it does not know', async () => {
    bodies.set('/v1/instance/settings', {
      verification: { providers: [{ key: 'ooru', uses: ['vc', 'later'] }] },
    });
    expect(await readProviderUses()).toEqual([{ key: 'ooru', verification: false, vc: true }]);
  });

  it('gives an empty list only for a present, empty list', async () => {
    bodies.set('/v1/instance/settings', { verification: { providers: [] } });
    expect(await readProviderUses()).toEqual([]);
  });

  it('gives null when the read failed', async () => {
    expect(await readProviderUses()).toBeNull();
    bodies.set('/v1/instance/settings', { verification: { providers: [] } });
    failing.add('/v1/instance/settings');
    expect(await readProviderUses()).toBeNull();
  });

  it.each([
    ['has no verification block', { onboarding: {} }],
    ['has no provider list', { verification: { credential_providers: ['ooru'] } }],
    ['has a list that is not an array', { verification: { providers: 'ooru' } }],
    ['has an entry without a key', { verification: { providers: [{ uses: ['vc'] }] } }],
    ['has an entry without uses', { verification: { providers: [{ key: 'ooru' }] } }],
  ])('gives null when the response %s', async (_name, body) => {
    bodies.set('/v1/instance/settings', body);
    expect(await readProviderUses()).toBeNull();
  });
});

describe('readVcTabConfigs', () => {
  it('gives the active config and the retired ones', async () => {
    bodies.set(listPath('active'), { data: [record] });
    bodies.set(listPath('retired'), { data: [retired] });
    const configs = await readVcTabConfigs(scope);
    expect(configs?.active?.id).toBe(ID);
    expect(configs?.retired.map((c) => c.id)).toEqual([OLD_ID]);
  });

  it('gives no active config when the scope has none', async () => {
    bodies.set(listPath('active'), { data: [] });
    expect(await readVcTabConfigs(scope)).toEqual({ active: null, retired: [], copySources: [] });
  });

  it('offers the active configs of the other schema versions while the scope has none', async () => {
    const other = { ...record, config_id: OLD_ID, schema_version: 'profile_2.0' };
    bodies.set(listPath('active'), { data: [] });
    bodies.set(OTHER_VERSIONS_PATH, {
      data: [other, { ...record, schema_version: 'profile_1.0' }],
    });
    const configs = await readVcTabConfigs(scope);
    expect(configs?.copySources.map((c) => [c.id, c.schemaVersion])).toEqual([
      [OLD_ID, 'profile_2.0'],
    ]);
  });

  it('offers nothing to copy when that read failed', async () => {
    bodies.set(listPath('active'), { data: [] });
    failing.add(OTHER_VERSIONS_PATH);
    expect(await readVcTabConfigs(scope)).toEqual({ active: null, retired: [], copySources: [] });
  });

  it('does not read the other schema versions while the scope has an active config', async () => {
    bodies.set(listPath('active'), { data: [record] });
    bodies.set(OTHER_VERSIONS_PATH, { data: [{ ...record, schema_version: 'profile_2.0' }] });
    expect((await readVcTabConfigs(scope))?.copySources).toEqual([]);
    expect(consoleReadOptional).not.toHaveBeenCalledWith(OTHER_VERSIONS_PATH, expect.anything());
  });

  it('gives null when the active read failed', async () => {
    bodies.set(listPath('retired'), { data: [retired] });
    expect(await readVcTabConfigs(scope)).toBeNull();
  });
});

describe('loadVcConfigEditor', () => {
  beforeEach(() => {
    bodies.set('/v1/instance/profile-types', profileTypes);
    bodies.set('/v1/instance/settings', { verification: { credential_providers: ['ooru'] } });
  });

  it('loads a new config for a known scope', async () => {
    const data = await loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0' });
    expect(data).toMatchObject({
      profileType: { domain: 'seeker', label: 'Seekers' },
      itemType: { itemType: 'profile_1.0' },
      mode: 'create',
      source: null,
      providers: ['ooru'],
    });
  });

  it('gives null providers when the settings read failed, and still loads the editor', async () => {
    failing.add('/v1/instance/settings');
    bodies.set(readPath(ID), record);
    const data = await loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0', config: ID });
    expect(data).toMatchObject({ mode: 'edit', source: { id: ID }, providers: null });
  });

  it('loads the config to edit', async () => {
    bodies.set(readPath(ID), record);
    const data = await loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0', config: ID });
    expect(data).toMatchObject({ mode: 'edit', source: { id: ID } });
  });

  it('loads the config to copy, also into another schema version', async () => {
    bodies.set(readPath(OLD_ID), retired);
    const data = await loadVcConfigEditor({ type: 'seeker', item: 'profile_2.0', copy: OLD_ID });
    expect(data).toMatchObject({
      mode: 'copy',
      source: { id: OLD_ID },
      itemType: { itemType: 'profile_2.0' },
    });
  });

  it('gives null when the profile types could not be read', async () => {
    bodies.delete('/v1/instance/profile-types');
    expect(await loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0' })).toBeNull();
  });

  it('gives null when the config could not be read for a reason other than "not found"', async () => {
    failing.add(readPath(ID));
    expect(
      await loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0', config: ID }),
    ).toBeNull();
    expect(await loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0', copy: ID })).toBeNull();
  });

  it('answers "not found" for an unknown scope even when the config read failed', async () => {
    failing.add(readPath(ID));
    await expect(
      loadVcConfigEditor({ type: 'nobody', item: 'profile_1.0', config: ID }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
  });

  const notFoundCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['no profile type', { item: 'profile_1.0' }],
    ['an unknown profile type', { type: 'nobody', item: 'profile_1.0' }],
    ['an unknown schema version', { type: 'seeker', item: 'profile_9.0' }],
    ['a repeated value', { type: ['seeker', 'provider'], item: 'profile_1.0' }],
    ['a config id that is not a UUID', { type: 'seeker', item: 'profile_1.0', config: 'x' }],
    ['a copy id that is not a UUID', { type: 'seeker', item: 'profile_1.0', copy: 'x' }],
    ['both a config and a copy', { type: 'seeker', item: 'profile_1.0', config: ID, copy: OLD_ID }],
    ['a config that does not exist', { type: 'seeker', item: 'profile_1.0', config: OLD_ID }],
  ];

  it.each(notFoundCases)('answers "not found" for %s', async (_name, query) => {
    bodies.set(readPath(ID), record);
    await expect(loadVcConfigEditor(query)).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('answers "not found" when the config to edit belongs to another scope or is retired', async () => {
    bodies.set(readPath(ID), record);
    bodies.set(readPath(OLD_ID), retired);
    await expect(
      loadVcConfigEditor({ type: 'seeker', item: 'profile_2.0', config: ID }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(
      loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0', config: OLD_ID }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('answers "not found" when the config to copy belongs to another profile type', async () => {
    bodies.set(readPath(ID), record);
    await expect(loadVcConfigEditor({ type: 'provider', item: 'job', copy: ID })).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
  });
});

describe('refusal', () => {
  it.each(refused)('answers "not found" for %s and reads nothing', async (_who, actor) => {
    const reads = [
      () => readVerificationConfigs({ ...scope, status: 'active' }),
      () => readVerificationConfig(ID),
      () => readCredentialProviders(),
      () => readProviderUses(),
      () => readVcTabConfigs(scope),
      () => loadVcConfigEditor({ type: 'seeker', item: 'profile_1.0', config: ID }),
    ];
    vi.mocked(getConsoleActor).mockResolvedValue(actor as never);
    try {
      for (const read of reads) {
        await expect(read()).rejects.toThrow('NEXT_NOT_FOUND');
      }
      expect(consoleReadOptional).not.toHaveBeenCalled();
      expect(consoleReadOutcome).not.toHaveBeenCalled();
    } finally {
      vi.mocked(getConsoleActor).mockResolvedValue({
        ok: true,
        me: { kind: 'admin', is_network_admin: true },
      } as never);
    }
  });
});
