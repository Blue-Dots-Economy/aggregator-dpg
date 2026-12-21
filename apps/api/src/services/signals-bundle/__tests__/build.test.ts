import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildSignalsBundle, SIGNALS_BUNDLE_ROOTS, type SignalsBundleInput } from '../build.js';
import { readTarGz } from './tar-reader.js';

function input(overrides: Partial<SignalsBundleInput> = {}): SignalsBundleInput {
  return {
    catalogue: {
      mode: 'enforce',
      revision: 'r1',
      roles: { coordinator: { permissions: ['profiles.view'] } },
    },
    orgTree: { root: { parent: null, type: 'network_facilitator', ancestors: [] } },
    policies: [
      { path: 'signals/decision.rego', content: 'package signals\n' },
      { path: 'rbac/rbac.rego', content: 'package rbac\n' },
    ],
    ...overrides,
  };
}

describe('buildSignalsBundle', () => {
  it('writes the manifest, the data and each policy, sorted by path', () => {
    const entries = readTarGz(buildSignalsBundle(input()).bytes);
    expect(entries.map((e) => e.path)).toEqual([
      '.manifest',
      'data.json',
      'rbac/rbac.rego',
      'signals/decision.rego',
    ]);
    expect(entries.find((e) => e.path === 'rbac/rbac.rego')?.content).toBe('package rbac\n');
  });

  it('writes regular files with fixed owner, mode and mtime', () => {
    for (const e of readTarGz(buildSignalsBundle(input()).bytes)) {
      expect(e).toMatchObject({ type: '0', mode: 0o644, uid: 0, gid: 0, mtime: 0 });
    }
  });

  it('declares only the roots the bundle owns, with a content revision', () => {
    const bundle = buildSignalsBundle(input());
    const manifest: unknown = JSON.parse(
      readTarGz(bundle.bytes).find((e) => e.path === '.manifest')?.content ?? '',
    );
    expect(manifest).toEqual({ revision: bundle.revision, roots: [...SIGNALS_BUNDLE_ROOTS] });
    expect(SIGNALS_BUNDLE_ROOTS).toEqual(['catalogue', 'org_tree', 'rbac', 'signals']);
    expect(bundle.revision).toMatch(/^[0-9a-f]{64}$/);
  });

  it('puts the catalogue and the org tree in data.json and nothing else', () => {
    const i = input();
    const data: unknown = JSON.parse(
      readTarGz(buildSignalsBundle(i).bytes).find((e) => e.path === 'data.json')?.content ?? '',
    );
    expect(data).toEqual({ catalogue: i.catalogue, org_tree: i.orgTree });
  });

  it('is byte-identical for the same content, so the ETag is stable', () => {
    const a = buildSignalsBundle(input());
    const b = buildSignalsBundle(input({ policies: [...input().policies].reverse() }));
    expect(b.bytes.equals(a.bytes)).toBe(true);
    expect(b.etag).toBe(a.etag);
  });

  it('uses a quoted sha256 of the bytes as the ETag', () => {
    const bundle = buildSignalsBundle(input());
    const hex = createHash('sha256').update(bundle.bytes).digest('hex');
    expect(bundle.etag).toBe(`"${hex}"`);
  });

  it('changes the ETag and revision when a role permission changes', () => {
    const a = buildSignalsBundle(input());
    const b = buildSignalsBundle(
      input({
        catalogue: {
          mode: 'enforce',
          revision: 'r1',
          roles: { coordinator: { permissions: ['profiles.export', 'profiles.view'] } },
        },
      }),
    );
    expect(b.etag).not.toBe(a.etag);
    expect(b.revision).not.toBe(a.revision);
  });

  it('changes the ETag when the org tree changes', () => {
    const a = buildSignalsBundle(input());
    const b = buildSignalsBundle(
      input({
        orgTree: {
          root: { parent: null, type: 'network_facilitator', ancestors: [] },
          a: { parent: 'root', type: 'aggregator', ancestors: ['root'] },
        },
      }),
    );
    expect(b.etag).not.toBe(a.etag);
  });

  it('writes a long policy path through the ustar prefix field', () => {
    const long = `${'d'.repeat(120)}/x.rego`;
    const entries = readTarGz(
      buildSignalsBundle(input({ policies: [{ path: long, content: 'package x\n' }] })).bytes,
    );
    expect(entries.map((e) => e.path)).toContain(long);
  });
});
