import { describe, expect, it } from 'vitest';
import { buildOrgTree } from '../org-tree.js';

describe('buildOrgTree', () => {
  it('gives the root no parent and no ancestors', () => {
    expect(buildOrgTree([{ id: 'root', parentId: null, orgType: 'network_facilitator' }])).toEqual({
      root: { parent: null, type: 'network_facilitator', ancestors: [] },
    });
  });

  it('lists ancestors nearest first, up to the root', () => {
    const tree = buildOrgTree([
      { id: 'c', parentId: 'b', orgType: 'aggregator' },
      { id: 'root', parentId: null, orgType: 'network_facilitator' },
      { id: 'a', parentId: 'root', orgType: 'aggregator' },
      { id: 'b', parentId: 'a', orgType: 'aggregator' },
    ]);
    expect(tree).toEqual({
      a: { parent: 'root', type: 'aggregator', ancestors: ['root'] },
      b: { parent: 'a', type: 'aggregator', ancestors: ['a', 'root'] },
      c: { parent: 'b', type: 'aggregator', ancestors: ['b', 'a', 'root'] },
      root: { parent: null, type: 'network_facilitator', ancestors: [] },
    });
  });

  it('keys the tree in id order whatever the input order', () => {
    const tree = buildOrgTree([
      { id: 'z', parentId: 'root', orgType: 'aggregator' },
      { id: 'root', parentId: null, orgType: 'network_facilitator' },
      { id: 'm', parentId: 'root', orgType: 'aggregator' },
    ]);
    expect(Object.keys(tree)).toEqual(['m', 'root', 'z']);
  });

  it('stops at a parent that is not in the list', () => {
    const tree = buildOrgTree([{ id: 'a', parentId: 'gone', orgType: 'aggregator' }]);
    expect(tree['a']?.ancestors).toEqual(['gone']);
  });

  it('stops at a cycle instead of looping', () => {
    const tree = buildOrgTree([
      { id: 'a', parentId: 'b', orgType: 'aggregator' },
      { id: 'b', parentId: 'a', orgType: 'aggregator' },
    ]);
    expect(tree['a']?.ancestors).toEqual(['b']);
    expect(tree['b']?.ancestors).toEqual(['a']);
  });

  it('returns an empty tree for no orgs', () => {
    expect(buildOrgTree([])).toEqual({});
  });
});
