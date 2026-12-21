/**
 * Builds the org tree served to Signals' OPA as `data.org_tree`
 * (`@aggregator-dpg/api`, Signals OPA bundle).
 *
 * Each org carries its parent, its type and its ancestors nearest-first, so a
 * policy can ask "is X above Y" without walking the tree. Ids and types only:
 * no names or contact data.
 */
import type { OrgTreeNode } from '../organisation-store/index.js';
import { compareCodeUnits } from '@aggregator-dpg/rbac';

/** One org in `data.org_tree`. */
export interface OrgTreeEntry {
  parent: string | null;
  type: OrgTreeNode['orgType'];
  /** Ancestor ids, the parent first and the root last. */
  ancestors: string[];
}

/** `data.org_tree`: every org by id, keys in id order. */
export type OrgTree = Record<string, OrgTreeEntry>;

/**
 * Builds the tree document from the store's nodes.
 *
 * A parent missing from `nodes` ends the ancestor list after that parent; a
 * cycle ends it before the first repeated id.
 *
 * @param nodes - Every org, in any order.
 * @returns The tree, keyed in id order so its JSON is stable.
 */
export function buildOrgTree(nodes: readonly OrgTreeNode[]): OrgTree {
  const parentOf = new Map<string, string | null>();
  for (const n of nodes) parentOf.set(n.id, n.parentId);
  const sorted = [...nodes].sort((a, b) => compareCodeUnits(a.id, b.id));
  const tree: OrgTree = {};
  for (const n of sorted) {
    const ancestors: string[] = [];
    const seen = new Set<string>([n.id]);
    let cur = n.parentId;
    while (cur !== null && !seen.has(cur)) {
      ancestors.push(cur);
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    tree[n.id] = { parent: n.parentId, type: n.orgType, ancestors };
  }
  return tree;
}
