/**
 * Assembles the OPA bundle Signals' OPA sidecar polls (`@aggregator-dpg/api`).
 *
 * The bundle holds the access policy (`rbac`), the Signals entry policy
 * (`signals.decision`), the role catalogue (`data.catalogue`, the document the
 * API publishes to its own edge) and the org tree (`data.org_tree`).
 */
import { createHash } from 'node:crypto';
import type { EdgeCatalogue } from '../authz/edge-catalogue.js';
import type { OrgTree } from './org-tree.js';
import { tarGz, type TarFile } from './tar.js';
import { compareCodeUnits } from '@aggregator-dpg/rbac';

/** The data and package roots this bundle owns; OPA refuses writes under them from elsewhere. */
export const SIGNALS_BUNDLE_ROOTS: readonly string[] = ['catalogue', 'org_tree', 'rbac', 'signals'];

/** A Rego file to ship, at its path inside the bundle. */
export interface PolicyFile {
  path: string;
  content: string;
}

/** What goes into the bundle. */
export interface SignalsBundleInput {
  catalogue: EdgeCatalogue;
  orgTree: OrgTree;
  policies: readonly PolicyFile[];
}

/** A built bundle. */
export interface SignalsBundle {
  bytes: Buffer;
  /** Quoted sha256 of `bytes`, for the `ETag` header. */
  etag: string;
  /** sha256 of the content, written to the manifest. */
  revision: string;
}

/**
 * Builds the bundle. The same input gives the same bytes.
 *
 * @param input - Catalogue, org tree and policy files.
 * @returns The bundle bytes, ETag and revision.
 * @throws {ValidationError} If a policy path does not fit a tar header.
 */
export function buildSignalsBundle(input: SignalsBundleInput): SignalsBundle {
  const content: TarFile[] = [
    {
      path: 'data.json',
      content: Buffer.from(JSON.stringify({ catalogue: input.catalogue, org_tree: input.orgTree })),
    },
    ...input.policies.map((p) => ({ path: p.path, content: Buffer.from(p.content) })),
  ].sort((a, b) => compareCodeUnits(a.path, b.path));

  const hash = createHash('sha256');
  for (const f of content) hash.update(f.path).update('\0').update(f.content).update('\0');
  const revision = hash.digest('hex');

  const manifest = Buffer.from(JSON.stringify({ revision, roots: SIGNALS_BUNDLE_ROOTS }));
  const bytes = tarGz([{ path: '.manifest', content: manifest }, ...content]);
  const etag = `"${createHash('sha256').update(bytes).digest('hex')}"`;
  return { bytes, etag, revision };
}
