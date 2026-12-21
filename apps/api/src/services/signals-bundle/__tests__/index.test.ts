import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getSignalsBundle, _resetSignalsBundleCache } from '../index.js';
import { _setRbacRuntime } from '../../authz/runtime.js';
import { testRbacRuntime, shippedRoleIndex } from '../../authz/testing.js';
import { edgeCatalogue } from '../../authz/edge-catalogue.js';
import {
  _setOrganisationStore,
  OrganisationStoreFake,
  buildOrganisation,
} from '../../organisation-store/index.js';
import type { OrgStoreResult, OrgTreeNode } from '../../organisation-store/index.js';
import { readTarGz } from './tar-reader.js';

const REPO_POLICY = new URL('../../../../../../policy/', import.meta.url);
const T0 = 1_000_000;

let store: OrganisationStoreFake;

function seedTree(): void {
  store.seedRoot(buildOrganisation({ id: 'root', parentId: null, depth: 0 }));
  store.seed([buildOrganisation({ id: 'org-a', parentId: 'root', depth: 1 })]);
}

beforeEach(async () => {
  _resetSignalsBundleCache();
  store = new OrganisationStoreFake();
  _setOrganisationStore(store);
  _setRbacRuntime({ ...(await testRbacRuntime('enforce')), catalogueRevision: 'rev-1' });
});

afterEach(() => {
  _setRbacRuntime(null);
  _setOrganisationStore(null);
  _resetSignalsBundleCache();
});

describe('getSignalsBundle', () => {
  it('ships rbac.rego and decision.rego exactly as they are on disk', async () => {
    seedTree();
    const res = await getSignalsBundle(T0);
    expect(res.success).toBe(true);
    if (!res.success) return;
    const entries = readTarGz(res.value.bytes);
    expect(entries.find((e) => e.path === 'rbac/rbac.rego')?.content).toBe(
      readFileSync(fileURLToPath(new URL('rbac/rbac.rego', REPO_POLICY)), 'utf8'),
    );
    expect(entries.find((e) => e.path === 'signals/decision.rego')?.content).toBe(
      readFileSync(fileURLToPath(new URL('signals/decision.rego', REPO_POLICY)), 'utf8'),
    );
    expect(entries.some((e) => e.path.endsWith('_test.rego'))).toBe(false);
  });

  it('carries the API edge catalogue and the org tree', async () => {
    seedTree();
    const res = await getSignalsBundle(T0);
    if (!res.success) throw res.error;
    const data: unknown = JSON.parse(
      readTarGz(res.value.bytes).find((e) => e.path === 'data.json')?.content ?? '',
    );
    expect(data).toEqual({
      catalogue: edgeCatalogue(await shippedRoleIndex(), 'rev-1', 'enforce'),
      org_tree: {
        'org-a': { parent: 'root', type: 'aggregator', ancestors: ['root'] },
        root: { parent: null, type: 'network_facilitator', ancestors: [] },
      },
    });
  });

  it('carries no names or contact data', async () => {
    seedTree();
    const res = await getSignalsBundle(T0);
    if (!res.success) throw res.error;
    const raw = readTarGz(res.value.bytes)
      .map((e) => e.content)
      .join('\n');
    const org = buildOrganisation();
    for (const v of [org.displayName, org.ownerEmail, org.slug]) expect(raw).not.toContain(v);
  });

  it('serves the cached bundle inside the cache window', async () => {
    seedTree();
    const a = await getSignalsBundle(T0);
    store.seed([buildOrganisation({ id: 'org-b', parentId: 'root', depth: 1 })]);
    const b = await getSignalsBundle(T0 + 1);
    if (!a.success || !b.success) throw new Error('build failed');
    expect(b.value.etag).toBe(a.value.etag);
  });

  it('gives a new ETag after the window when an org was added', async () => {
    seedTree();
    const a = await getSignalsBundle(T0);
    store.seed([buildOrganisation({ id: 'org-b', parentId: 'root', depth: 1 })]);
    const b = await getSignalsBundle(T0 + 60_000);
    if (!a.success || !b.success) throw new Error('build failed');
    expect(b.value.etag).not.toBe(a.value.etag);
  });

  it('gives a new ETag after the window when the role catalogue changed', async () => {
    seedTree();
    const a = await getSignalsBundle(T0);
    _setRbacRuntime({ ...(await testRbacRuntime('log')), catalogueRevision: 'rev-2' });
    const b = await getSignalsBundle(T0 + 60_000);
    if (!a.success || !b.success) throw new Error('build failed');
    expect(b.value.etag).not.toBe(a.value.etag);
  });

  it('keeps the same ETag when nothing changed', async () => {
    seedTree();
    const a = await getSignalsBundle(T0);
    const b = await getSignalsBundle(T0 + 60_000);
    if (!a.success || !b.success) throw new Error('build failed');
    expect(b.value.etag).toBe(a.value.etag);
  });

  it('fails with RBAC_OFF when RBAC is off', async () => {
    _setRbacRuntime(null);
    const res = await getSignalsBundle(T0);
    expect(res.success).toBe(false);
    if (res.success) return;
    expect(res.error.code).toBe('RBAC_OFF');
  });

  it('fails with DB_UNAVAILABLE when the org store fails, and caches nothing', async () => {
    class DownStore extends OrganisationStoreFake {
      override treeNodes(): Promise<OrgStoreResult<OrgTreeNode[]>> {
        return Promise.resolve({ ok: false, error: { code: 'DB_UNAVAILABLE', message: 'down' } });
      }
    }
    _setOrganisationStore(new DownStore());
    const res = await getSignalsBundle(T0);
    expect(res.success).toBe(false);
    if (res.success) return;
    expect(res.error.code).toBe('DB_UNAVAILABLE');

    _setOrganisationStore(store);
    seedTree();
    expect((await getSignalsBundle(T0 + 1)).success).toBe(true);
  });
});

describe('policy/signals/test_roles.json', () => {
  it('matches the built-in roles the API publishes', async () => {
    const fixture: unknown = JSON.parse(
      readFileSync(fileURLToPath(new URL('signals/test_roles.json', REPO_POLICY)), 'utf8'),
    );
    expect(fixture).toEqual({
      signals_test_roles: edgeCatalogue(await shippedRoleIndex(), 'x', 'enforce').roles,
    });
  });
});
