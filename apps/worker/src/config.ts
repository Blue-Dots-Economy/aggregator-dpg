/**
 * Runtime configuration for the worker app, parsed from env at startup.
 *
 * Holds only the variables the worker uses.
 */

import { parseJobTokenKey } from '@aggregator-dpg/queue/job-token';
import { credentialServiceConfigFields } from '@aggregator-dpg/profile-verification/config';
import { z } from 'zod';
import { storageConfigFields } from '@aggregator-dpg/object-storage/config';
import {
  assertSignalStackClientIdentity,
  assertTlsPosture,
  campaignExportConfigFields,
  phoneConfigFields,
  signalStackConfigFields,
} from '@aggregator-dpg/shared-primitives/config';

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /** Deployment environment; falls back to NODE_ENV when unset. */
  INSTANCE_ENV: z.enum(['development', 'staging', 'production']).optional(),
  /**
   * Read only so the startup guard can reject `0` in production. Node reads it
   * from process.env itself; do not derive TLS posture from this field elsewhere.
   * A plain string, since Node disables TLS checks only for the exact value `'0'`.
   */
  NODE_TLS_REJECT_UNAUTHORIZED: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * Postgres connection string. No default, since it holds credentials.
   * Startup fails when unset.
   */
  DATABASE_URL: z.string().min(1, 'DATABASE_URL must be set'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  /** Liveness endpoint port, see health.ts. */
  HEALTH_PORT: z.coerce.number().int().positive().default(8080),

  ...storageConfigFields,

  // ─── Schema loader ──────────────────────────────────────────────────────
  /** Absolute or relative path to `config/schemas/`. */
  SCHEMA_ROOT_DIR: z.string().default('./config/schemas'),

  // ─── File Processor limits ──────────────────────────────────────────────
  BULK_MAX_ROWS: z.coerce.number().int().positive().default(10000),
  BULK_MAX_ROW_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(64 * 1024),

  /**
   * TTL (seconds) for the per-upload Redis keys (`bu:{id}:*`), which hold PII.
   * Covers uploads that fail before the finaliser deletes the keys. Must exceed
   * the watchdog's 30 min stuck threshold. Default 24h.
   */
  BULK_UPLOAD_REDIS_TTL_SECONDS: z.coerce.number().int().positive().default(86_400),

  /** Tries per sign or attach step when verifying a bulk row. */
  BULK_VERIFY_ATTEMPTS: z.coerce.number().int().min(1).default(3),
  /** First wait before a retry of a bulk row's sign or attach step; it doubles per retry. */
  BULK_VERIFY_RETRY_BASE_MS: z.coerce.number().int().positive().default(1000),

  // ─── Worker role selection ──────────────────────────────────────────────
  /**
   * Comma-separated roles this process runs: `file`, `row`, `finalise`, `cron`,
   * `campaign`. Unset, empty or `all` runs every role.
   */
  WORKER_ROLES: z.string().optional(),

  // ─── Worker concurrency ─────────────────────────────────────────────────
  BULK_FILE_PROCESS_CONCURRENCY: z.coerce.number().int().positive().default(2),
  BULK_ROW_PROCESS_CONCURRENCY: z.coerce.number().int().positive().default(10),
  // How many different uploads can finalise in parallel. jobId dedup allows
  // one finaliser per upload.
  BULK_FINALISE_CONCURRENCY: z.coerce.number().int().positive().default(2),

  // ─── Link metrics aggregator ────────────────────────────────────────────
  /** Cron interval (ms) for the link-metrics rollup tick. Default 1 min. */
  LINK_METRICS_ROLLUP_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 1000),

  // ─── Watchdog cron ──────────────────────────────────────────────────────
  /** Cron interval (ms) for the stuck-job watchdog tick. Default 1 hour. */
  WATCHDOG_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 60 * 1000),

  // ─── SignalStack outward push ───────────────────────────────────────────
  // Shared with the api via @aggregator-dpg/shared-primitives/config.
  ...signalStackConfigFields,
  ...credentialServiceConfigFields,
  ...phoneConfigFields,
  /** Keycloak base URL, used only to get the Signals service token in bearer mode. */
  KEYCLOAK_URL: z.string().optional(),
  KEYCLOAK_REALM: z.string().optional(),

  // ─── Job tokens (aggregator-dpg#1278) ───────────────────────────────────
  /**
   * Same key as the api's. When set, a job whose submitter's offline token
   * was stored calls Signals as that coordinator; other jobs keep the
   * service token. Needs KEYCLOAK_URL, KEYCLOAK_REALM and JOB_TOKEN_CLIENT_SECRET.
   */
  JOB_TOKEN_KEY: z
    .string()
    .optional()
    .refine((v) => v === undefined || parseJobTokenKey(v).success, {
      message: 'JOB_TOKEN_KEY must be 32 bytes in base64',
    }),
  /** The client stored job tokens were issued to; refreshed as this client. */
  JOB_TOKEN_CLIENT_ID: z.string().min(1).default('aggregator-portal'),
  /** Secret of JOB_TOKEN_CLIENT_ID. */
  JOB_TOKEN_CLIENT_SECRET: z.string().optional(),
  /**
   * Same flag as the api's. True: a bulk file with no stored token fails
   * (`coordinator_token_missing`). False (rollout default): it runs on the
   * service token and a warning names the upload.
   */
  JOB_TOKEN_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // ─── Campaign PII export ────────────────────────────────────────────────
  /**
   * TTL (seconds) of the export download link. Default 1 day.
   * Keep in step with the storage lifecycle rule that deletes the file
   * (bluedots-automation `global.campaignExportExpiryDays`).
   */
  EXPORT_URL_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
  /** Campaign jobs run in parallel by this process, across all channels. Default 2. */
  CAMPAIGN_CONCURRENCY: z.coerce.number().int().positive().default(2),
  /** How many recipients a single email-channel campaign job sends in parallel. Default 5. */
  EMAIL_SEND_CONCURRENCY: z.coerce.number().int().positive().default(5),
  /** Items per Signals decrypt request. The heartbeat is bumped per chunk. */
  CAMPAIGN_DECRYPT_CHUNK: z.coerce.number().int().positive().default(500),
  // Shared with the api, which records the same field set in the audit row.
  ...campaignExportConfigFields,
  /**
   * Who receives the export link: `requester` (default, the job's `requested_by`)
   * or `network_admin` (`EXPORT_NETWORK_ADMIN_EMAIL`).
   */
  CAMPAIGN_EXPORT_RECIPIENT: z.enum(['requester', 'network_admin']).default('requester'),
  /** Recipient used when CAMPAIGN_EXPORT_RECIPIENT=network_admin. */
  EXPORT_NETWORK_ADMIN_EMAIL: z.string().optional(),
  /**
   * A campaign job whose `last_progress_at` is older than this (seconds) is
   * treated as stalled by the watchdog and failed. Default 900 (15 min).
   */
  CAMPAIGN_STALL_SECONDS: z.coerce.number().int().positive().default(900),

  // ─── Campaign voice channel ────────────────────────────────────────────
  /** Voice campaign provider (currently only `raya` is supported). */
  CAMPAIGN_VOICE_PROVIDER: z.enum(['raya']).default('raya'),
  /** Raya API base URL. */
  RAYA_BASE_URL: z.url().default('https://v1.getraya.app/api'),
  /** Raya API key. Checked when the voice provider is first used. */
  RAYA_API_KEY: z.string().min(1).optional(),
  /** HTTP timeout for Raya API calls (milliseconds). */
  RAYA_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  /** Rate-limit window for Raya outbound calls (seconds). */
  RAYA_EGRESS_WINDOW_SECONDS: z.coerce.number().int().positive().default(20),
  /** Max Raya calls allowed per window. */
  RAYA_EGRESS_MAX: z.coerce.number().int().positive().default(1),
});

export type Config = z.infer<typeof ConfigSchema>;

export const config: Config = ConfigSchema.parse(process.env);
assertJobTokenConfig(config);
assertTlsPosture(config);
assertSignalStackClientIdentity(config);

/**
 * With JOB_TOKEN_KEY set, the worker must be able to refresh a stored token.
 *
 * @throws {Error} When KEYCLOAK_URL, KEYCLOAK_REALM or JOB_TOKEN_CLIENT_SECRET is missing,
 *   or JOB_TOKEN_REQUIRED is set without JOB_TOKEN_KEY.
 */
export function assertJobTokenConfig(
  c: Pick<
    Config,
    | 'JOB_TOKEN_KEY'
    | 'KEYCLOAK_URL'
    | 'KEYCLOAK_REALM'
    | 'JOB_TOKEN_CLIENT_SECRET'
    | 'JOB_TOKEN_REQUIRED'
  >,
): void {
  if (!c.JOB_TOKEN_KEY) {
    if (c.JOB_TOKEN_REQUIRED) throw new Error('JOB_TOKEN_REQUIRED=true needs JOB_TOKEN_KEY');
    return;
  }
  const missing = (['KEYCLOAK_URL', 'KEYCLOAK_REALM', 'JOB_TOKEN_CLIENT_SECRET'] as const).filter(
    (k) => !c[k],
  );
  if (missing.length > 0) {
    throw new Error(`JOB_TOKEN_KEY is set but ${missing.join(', ')} is not`);
  }
}
