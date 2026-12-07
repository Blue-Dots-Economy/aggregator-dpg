/**
 * Redis cache of resolved Mappls refs for the anonymous `/api/geo/place`
 * route, so a repeated pick costs no provider call and no budget. Part of
 * `apps/web`; server-only.
 *
 * @module apps/web/lib/geo/geo-place-cache.server
 */
import { z } from 'zod';
import type { LatLng } from './types';

/** The Redis commands the cache uses (an ioredis client satisfies it). */
export interface PlaceCacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
}

/** A cache hit: the point, or `null` for a ref Mappls does not know. */
export type CachedPlace = { point: LatLng | null };

/** How long each kind of entry lives, in seconds; 0 skips storing it. */
export interface PlaceCacheTtls {
  placeCacheTtlSec: number;
  placeNegativeTtlSec: number;
}

const NOT_FOUND = 'none';

const CachedPointSchema = z.object({ lat: z.number(), lng: z.number() });

/** The Redis key for a Mappls ref. */
function placeKey(ref: string): string {
  return `geo:place-ref:v1:mappls:${ref}`;
}

/**
 * Looks up a ref's cached outcome.
 *
 * @param store - The Redis client.
 * @param ref - The Mappls eLoc.
 * @returns The cached outcome, or undefined on a miss or an unreadable entry.
 * @throws When Redis fails; the caller decides how to degrade.
 */
export async function readCachedPlace(
  store: PlaceCacheStore,
  ref: string,
): Promise<CachedPlace | undefined> {
  const raw = await store.get(placeKey(ref));
  if (raw === null) return undefined;
  if (raw === NOT_FOUND) return { point: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const point = CachedPointSchema.safeParse(parsed);
  return point.success ? { point: point.data } : undefined;
}

/**
 * Stores a definitive outcome: a point with the long TTL, not-found with the short one.
 *
 * @param store - The Redis client.
 * @param ref - The Mappls eLoc.
 * @param point - The resolved point, or null when Mappls does not know the ref.
 * @param ttls - Entry lifetimes; a 0 lifetime stores nothing.
 * @throws When Redis fails; the caller decides how to degrade.
 */
export async function cachePlace(
  store: PlaceCacheStore,
  ref: string,
  point: LatLng | null,
  ttls: Readonly<PlaceCacheTtls>,
): Promise<void> {
  const ttl = point ? ttls.placeCacheTtlSec : ttls.placeNegativeTtlSec;
  if (ttl <= 0) return;
  const value = point ? JSON.stringify({ lat: point.lat, lng: point.lng }) : NOT_FOUND;
  await store.set(placeKey(ref), value, 'EX', ttl);
}
