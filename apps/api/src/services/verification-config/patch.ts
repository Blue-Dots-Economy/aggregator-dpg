/**
 * Applies an update patch to a verification config, for both stores, in
 * `@aggregator-dpg/api`.
 */

import { isDeepStrictEqual } from 'node:util';
import type { UpdateVerificationConfigPatch, VerificationConfig } from './interface.js';

/** The fields of a config that an update can change. */
export type VerificationConfigContent = Pick<
  VerificationConfig,
  'name' | 'description' | 'attributes' | 'attributesHash' | 'settings'
>;

/**
 * Whether a patch sends `attributes` and `attributesHash` together or not at all.
 *
 * @param patch - The patch to check.
 */
export function patchIsValid(patch: UpdateVerificationConfigPatch): boolean {
  return (patch.attributes === undefined) === (patch.attributesHash === undefined);
}

/**
 * Works out the content of a config after a patch.
 *
 * Attribute order counts as content. The key order inside `settings` does not.
 *
 * @param current - The stored config.
 * @param patch - The fields to change; an absent field keeps its value.
 * @returns The content to store, and whether it differs from `current`.
 */
export function applyPatch(
  current: VerificationConfig,
  patch: UpdateVerificationConfigPatch,
): { changed: boolean; next: VerificationConfigContent } {
  const before: VerificationConfigContent = {
    name: current.name,
    description: current.description,
    attributes: current.attributes,
    attributesHash: current.attributesHash,
    settings: current.settings,
  };
  const next: VerificationConfigContent = {
    name: patch.name ?? before.name,
    description: patch.description === undefined ? before.description : patch.description,
    attributes: patch.attributes ?? before.attributes,
    attributesHash: patch.attributesHash ?? before.attributesHash,
    settings: patch.settings ?? before.settings,
  };
  return { changed: !isDeepStrictEqual(before, next), next };
}
