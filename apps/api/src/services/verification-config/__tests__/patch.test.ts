/**
 * Unit tests for applying an update patch to a verification config (`@aggregator-dpg/api`).
 */
import { describe, expect, it } from 'vitest';
import { applyPatch, patchIsValid } from '../patch.js';
import { buildVerificationConfig } from '../testing.js';

const current = buildVerificationConfig({
  name: 'Seeker credential',
  description: 'Details',
  attributes: [
    { key: 'name', required: true },
    { key: 'phone', required: false },
  ],
  attributesHash: 'hash-1',
  settings: { credential_provider: 'ooru', nested: { a: 1, b: 2 } },
});

describe('patchIsValid', () => {
  it('accepts attributes and hash together, or neither', () => {
    expect(patchIsValid({})).toBe(true);
    expect(patchIsValid({ name: 'x' })).toBe(true);
    expect(patchIsValid({ attributes: [], attributesHash: 'h' })).toBe(true);
  });

  it('rejects attributes without a hash and a hash without attributes', () => {
    expect(patchIsValid({ attributes: [] })).toBe(false);
    expect(patchIsValid({ attributesHash: 'h' })).toBe(false);
  });
});

describe('applyPatch', () => {
  it('reports no change for an empty patch', () => {
    const r = applyPatch(current, {});
    expect(r.changed).toBe(false);
    expect(r.next).toEqual({
      name: current.name,
      description: current.description,
      attributes: current.attributes,
      attributesHash: current.attributesHash,
      settings: current.settings,
    });
  });

  it('reports no change when every sent field equals the stored value', () => {
    const r = applyPatch(current, {
      name: 'Seeker credential',
      description: 'Details',
      attributes: [
        { key: 'name', required: true },
        { key: 'phone', required: false },
      ],
      attributesHash: 'hash-1',
      // Same content, different key order.
      settings: { nested: { b: 2, a: 1 }, credential_provider: 'ooru' },
    });
    expect(r.changed).toBe(false);
  });

  it('changes only the sent fields', () => {
    const r = applyPatch(current, { name: 'New name' });
    expect(r.changed).toBe(true);
    expect(r.next).toMatchObject({
      name: 'New name',
      description: 'Details',
      attributesHash: 'hash-1',
    });
  });

  it('clears the description with null and keeps it when absent', () => {
    expect(applyPatch(current, { description: null })).toMatchObject({
      changed: true,
      next: { description: null },
    });
    expect(applyPatch(current, { name: 'x' }).next.description).toBe('Details');
  });

  it('treats a new attribute order as a change even when the hash is the same', () => {
    const r = applyPatch(current, {
      attributes: [
        { key: 'phone', required: false },
        { key: 'name', required: true },
      ],
      attributesHash: 'hash-1',
    });
    expect(r.changed).toBe(true);
    expect(r.next.attributes.map((a) => a.key)).toEqual(['phone', 'name']);
  });

  it('replaces attributes, hash and settings', () => {
    const r = applyPatch(current, {
      attributes: [{ key: 'name', required: true }],
      attributesHash: 'hash-2',
      settings: {},
    });
    expect(r).toEqual({
      changed: true,
      next: {
        name: 'Seeker credential',
        description: 'Details',
        attributes: [{ key: 'name', required: true }],
        attributesHash: 'hash-2',
        settings: {},
      },
    });
  });
});
