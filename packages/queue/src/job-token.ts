/**
 * Job tokens: a coordinator's offline refresh token, stored encrypted with a
 * background job so the worker can call Signals as that coordinator
 * (aggregator-dpg#1278).
 *
 * The API stores the token when a coordinator submits a bulk upload or a
 * campaign; the worker reads it, refreshes it for each Signals call, and the
 * job's cleanup removes it. Values are sealed with AES-256-GCM under
 * `JOB_TOKEN_KEY`, which the API and the worker share.
 *
 * @module @aggregator-dpg/queue/job-token
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  ConfigError,
  UpstreamError,
  type BaseError,
} from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';

/**
 * Header on a job-submit request that carries the submitter's offline refresh
 * token. Sent server-to-server by the portal BFF; never by a browser.
 */
export const JOB_TOKEN_HEADER = 'x-job-refresh-token';

/** The `typ` Keycloak gives an offline refresh token. */
export const OFFLINE_TOKEN_TYPE = 'Offline';

/** A stored job token. */
export interface JobToken {
  /** The client the refresh token was issued to; the worker refreshes as this client. */
  clientId: string;
  /** Keycloak `sub` of the coordinator who submitted the job. */
  subject: string;
  refreshToken: string;
}

/** AES-256-GCM key length in bytes. */
const KEY_BYTES = 32;
/** GCM nonce length in bytes (the size GCM is specified for). */
const IV_BYTES = 12;
/** Prefix of a sealed value, so a later format can be told apart. */
const SEAL_VERSION = 'v1';

/**
 * Redis key of a bulk upload's job token. It sits under the upload's
 * `bu:{uploadId}:*` namespace, so `bulkRedisKeys` deletes it with the rest.
 */
export function bulkTokenKey(uploadId: string): string {
  return `bu:${uploadId}:token`;
}

/**
 * Parses `JOB_TOKEN_KEY` (32 random bytes, base64).
 *
 * @returns The key, or `JOB_TOKEN_KEY_INVALID` for any other length.
 */
export function parseJobTokenKey(base64: string): Result<Buffer, BaseError> {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== KEY_BYTES) {
    return err(
      new ConfigError(`JOB_TOKEN_KEY must be ${KEY_BYTES} bytes in base64, got ${key.length}`, {
        code: 'JOB_TOKEN_KEY_INVALID',
      }),
    );
  }
  return ok(key);
}

/**
 * Encrypts a job token as `v1.<iv>.<tag>.<ciphertext>` (base64url parts).
 *
 * @param slot - Where the value is stored (its Redis key), bound in as
 *   additional authenticated data: a value copied under another job's key
 *   does not open there.
 */
export function sealJobToken(token: JobToken, key: Buffer, slot: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(slot, 'utf8'));
  const body = Buffer.concat([cipher.update(JSON.stringify(token), 'utf8'), cipher.final()]);
  return [SEAL_VERSION, iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

/**
 * Decrypts a value from {@link sealJobToken}.
 *
 * @param slot - The key the value was read from; must match the sealing slot.
 * @returns The token, or `JOB_TOKEN_UNREADABLE` for a value that is malformed,
 *   tampered with, sealed under another key, or moved from another slot.
 */
export function openJobToken(
  sealed: string,
  key: Buffer,
  slot: string,
): Result<JobToken, BaseError> {
  const unreadable = (cause?: unknown) =>
    err(
      new UpstreamError('stored job token cannot be read', { code: 'JOB_TOKEN_UNREADABLE', cause }),
    );
  const [version, iv, tag, body, ...rest] = sealed.split('.');
  if (version !== SEAL_VERSION || !iv || !tag || !body || rest.length > 0) return unreadable();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    decipher.setAAD(Buffer.from(slot, 'utf8'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(body, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const parsed: unknown = JSON.parse(plain);
    if (!isJobToken(parsed)) return unreadable();
    return ok(parsed);
  } catch (e) {
    return unreadable(e);
  }
}

/** Type guard for a decrypted {@link JobToken}. */
function isJobToken(v: unknown): v is JobToken {
  return (
    typeof stringField(v, 'clientId') === 'string' &&
    typeof stringField(v, 'subject') === 'string' &&
    typeof stringField(v, 'refreshToken') === 'string'
  );
}

/** `v[name]` when `v` is an object and that field is a string, else `undefined`. */
function stringField(v: unknown, name: string): string | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const field: unknown = Reflect.get(v, name);
  return typeof field === 'string' ? field : undefined;
}

/** The claims of a refresh token the API checks before storing it. */
export interface RefreshTokenClaims {
  sub: string;
  azp: string;
  typ: string;
}

/**
 * Reads `sub`, `azp` and `typ` from a Keycloak refresh token **without
 * verifying it**. Only for a sanity check on a token that came from the
 * trusted BFF in the same request as a verified access token; Keycloak
 * verifies it on every refresh.
 *
 * @returns The claims, or `null` when the token is not a JWT carrying them.
 */
export function readRefreshTokenClaims(token: string): RefreshTokenClaims | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const sub = stringField(claims, 'sub');
    const azp = stringField(claims, 'azp');
    const typ = stringField(claims, 'typ');
    if (sub === undefined || azp === undefined || typ === undefined) return null;
    return { sub, azp, typ };
  } catch {
    // Not JSON: not a Keycloak refresh token. The caller treats null as unusable.
    return null;
  }
}

/** Stores job tokens. Every method returns a `Result`; none throws. */
export abstract class JobTokenStoreBase {
  /** Stores (or replaces) the token under `key` for `ttlSeconds`. */
  abstract put(key: string, token: JobToken, ttlSeconds: number): Promise<Result<void, BaseError>>;
  /**
   * Replaces the token under `key` only while the key still exists (a job that
   * ended keeps no token). Resolves `true` when it replaced one.
   */
  abstract replace(
    key: string,
    token: JobToken,
    ttlSeconds: number,
  ): Promise<Result<boolean, BaseError>>;
  /** Reads the token under `key`; `null` when there is none. */
  abstract get(key: string): Promise<Result<JobToken | null, BaseError>>;
  /** Removes the token under `key`; a missing key is not an error. */
  abstract delete(key: string): Promise<Result<void, BaseError>>;
}
