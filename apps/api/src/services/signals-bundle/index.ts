/**
 * The Signals OPA bundle, built from live state and cached briefly
 * (`@aggregator-dpg/api`).
 *
 * Signals' OPA sidecar polls `GET /v1/opa/bundles/signals.tar.gz` every few
 * minutes. Each build reads the API's role snapshot (the same catalogue the
 * API publishes to its own edge), the org tree from the database and the Rego
 * files from disk; the result is kept for `SIGNALS_BUNDLE_CACHE_MS`.
 */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  type BaseError,
  ConfigError,
  UpstreamError,
  errorMessage,
} from '@aggregator-dpg/shared-primitives/errors';
import { config } from '../../config.js';
import { logger } from '../../logger.js';
import { edgeCatalogue } from '../authz/edge-catalogue.js';
import { getRbacRuntime } from '../authz/runtime.js';
import { getOrganisationStore } from '../organisation-store/index.js';
import { buildOrgTree } from './org-tree.js';
import { buildSignalsBundle, type PolicyFile, type SignalsBundle } from './build.js';

export { SIGNALS_BUNDLE_ROOTS, type SignalsBundle } from './build.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Rego files shipped in the bundle, relative to the `policy/` directory. Tests are left out. */
const POLICY_PATHS: readonly string[] = ['rbac/rbac.rego', 'signals/decision.rego'];

/** `policy/` in the image (`/app/policy`), else the repository's. */
function policyDir(): string {
  const inImage = path.resolve(__dirname, '../../../policy');
  return existsSync(inImage) ? inImage : path.resolve(__dirname, '../../../../../policy');
}

let policies: Promise<Result<PolicyFile[], BaseError>> | null = null;

/** Reads the Rego files once per process; a failure is retried on the next call. */
function loadPolicies(): Promise<Result<PolicyFile[], BaseError>> {
  if (policies) return policies;
  const dir = policyDir();
  const loading = Promise.all(
    POLICY_PATHS.map(async (p) => ({
      path: p,
      content: await readFile(path.join(dir, p), 'utf8'),
    })),
  ).then(
    (files): Result<PolicyFile[], BaseError> => ok(files),
    (e: unknown): Result<PolicyFile[], BaseError> => {
      policies = null;
      return err(
        new ConfigError('Signals bundle policy files are missing', {
          code: 'POLICY_MISSING',
          cause: e,
          details: { dir, error: errorMessage(e) },
        }),
      );
    },
  );
  policies = loading;
  return loading;
}

let cached: { bundle: SignalsBundle; builtAt: number } | null = null;
let inFlight: Promise<Result<SignalsBundle, BaseError>> | null = null;

/** Builds a fresh bundle from the role snapshot, the org tree and the policy files. */
async function build(): Promise<Result<SignalsBundle, BaseError>> {
  const runtime = getRbacRuntime();
  if (!runtime) {
    return err(new ConfigError('RBAC is off, so there is no role catalogue', { code: 'RBAC_OFF' }));
  }
  const [files, nodes] = await Promise.all([loadPolicies(), getOrganisationStore().treeNodes()]);
  if (!files.success) return files;
  if (!nodes.ok) {
    return err(
      new UpstreamError('org tree read failed', {
        code: 'DB_UNAVAILABLE',
        details: { error: nodes.error.code },
      }),
    );
  }
  return ok(
    buildSignalsBundle({
      catalogue: edgeCatalogue(runtime.roles, runtime.catalogueRevision ?? '', runtime.mode),
      orgTree: buildOrgTree(nodes.value),
      policies: files.value,
    }),
  );
}

/**
 * Returns the current bundle, rebuilding it when the cached one is older than
 * `SIGNALS_BUNDLE_CACHE_MS`. Concurrent callers share one build. A failed
 * build is not cached. Never throws.
 *
 * @param now - The current time in milliseconds; injectable for tests.
 * @returns The bundle, or Err `RBAC_OFF`, `POLICY_MISSING`, `DB_UNAVAILABLE`
 *   or `BUNDLE_BUILD_FAILED`.
 */
export async function getSignalsBundle(
  now: number = Date.now(),
): Promise<Result<SignalsBundle, BaseError>> {
  if (cached && now - cached.builtAt < config.SIGNALS_BUNDLE_CACHE_MS) return ok(cached.bundle);
  if (inFlight) return inFlight;
  const start = Date.now();
  const running = build()
    .catch((e: unknown): Result<SignalsBundle, BaseError> =>
      err(
        new UpstreamError('Signals bundle build failed', {
          code: 'BUNDLE_BUILD_FAILED',
          cause: e,
          details: { error: errorMessage(e) },
        }),
      ),
    )
    .then((res) => {
      if (res.success) {
        cached = { bundle: res.value, builtAt: now };
        logger.info({
          operation: 'signalsBundle.build',
          status: 'success',
          revision: res.value.revision,
          bytes: res.value.bytes.length,
          latency_ms: Date.now() - start,
        });
      } else {
        logger.warn({
          operation: 'signalsBundle.build',
          status: 'failure',
          error: res.error.message,
          error_type: res.error.code,
          latency_ms: Date.now() - start,
        });
      }
      return res;
    })
    .finally(() => {
      inFlight = null;
    });
  inFlight = running;
  return running;
}

/** Test helper: drops the cached bundle and the loaded policy files. */
export function _resetSignalsBundleCache(): void {
  cached = null;
  inFlight = null;
  policies = null;
}
