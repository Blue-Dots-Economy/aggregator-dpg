/**
 * `campaign-process` job processor in `@aggregator-dpg/worker`.
 *
 * Builds the real collaborators (job DB client, Signals, object storage, mailer, voice
 * provider) and calls `runCampaignJob`. Throws if Signals is not configured.
 */
import type { CampaignProcessJob } from '@aggregator-dpg/queue';
import { getMailer } from '@aggregator-dpg/mailer';
import { getObjectStorage, type DownloadUrl, type ObjectRef } from '@aggregator-dpg/object-storage';
import { logger } from '../logger.js';
import { config } from '../config.js';
import { campaignTokenKey } from '@aggregator-dpg/queue/job-token';
import type { SignalStackWriterBase } from '@aggregator-dpg/signalstack-writer/interface';
import { getSignalStackWriter } from '../services/signalstack.js';
import { forgetJobToken, getJobWriter } from '../services/job-writer.js';
import { getVoiceProvider } from '../services/voice-provider.js';
import { getCampaignAuditWriter } from '../services/campaign-audit.js';
import * as jobClient from '../services/campaign-job-client.js';
import { runCampaignJob } from '../services/campaign-process/index.js';

/** Where this run sits in BullMQ's retry sequence. */
export interface CampaignAttempt {
  /** 1-based attempt number for this run. */
  attempt: number;
  /** Total attempts BullMQ will make before giving up. */
  maxAttempts: number;
}

function exportRef(key: string): ObjectRef {
  return { area: 'exports', key };
}

async function putExport(key: string, body: Buffer, contentType: string): Promise<void> {
  const put = await getObjectStorage().put({ ref: exportRef(key), body, contentType });
  if (!put.success) throw put.error;
}

async function signExportDownloadUrl(key: string): Promise<DownloadUrl> {
  const signed = await getObjectStorage().createDownloadUrl({
    ref: exportRef(key),
    expiresInSeconds: config.EXPORT_URL_TTL_SECONDS,
    filename: 'participant-export.csv',
    contentType: 'text/csv',
  });
  if (!signed.success) throw signed.error;
  return signed.value;
}

/**
 * Default retry position: a single, final attempt.
 */
const SINGLE_ATTEMPT: CampaignAttempt = { attempt: 1, maxAttempts: 1 };

/**
 * Runs one campaign-process job.
 *
 * @param data - The enqueued payload — just the `campaign_job.id`.
 * @param attempt - Retry position, so the last attempt can mark the job failed.
 */
export async function processCampaignJob(
  data: CampaignProcessJob,
  attempt: CampaignAttempt = SINGLE_ATTEMPT,
): Promise<void> {
  const log = logger.child({ operation: 'campaign.process', job_id: data.jobId });
  if (!getSignalStackWriter()) {
    log.error({ status: 'failure', step: 'config', reason: 'signalstack_not_configured' });
    throw new Error('signalstack client not configured');
  }

  // The submitting coordinator's token when the api stored it, else the
  // service token. Resolved inside the run, so a refused token fails the job
  // through the normal failure path, with its reason.
  const tokenKey = campaignTokenKey(data.jobId);
  const fetchDecryptedProfiles: SignalStackWriterBase['fetchDecryptedProfiles'] = async (q) => {
    const resolved = await getJobWriter(tokenKey);
    if (!resolved.success) return resolved;
    if (!resolved.value) throw new Error('signalstack client not configured');
    return resolved.value.writer.fetchDecryptedProfiles(q);
  };

  try {
    await run(data.jobId, attempt, log, fetchDecryptedProfiles);
  } catch (e) {
    // Before the last attempt the retry still needs the token.
    if (attempt.attempt >= attempt.maxAttempts) await dropToken(tokenKey, log);
    throw e;
  }
  await dropToken(tokenKey, log);
}

/** Removes a finished job's token; a failure is logged, the token's TTL ends it anyway. */
async function dropToken(tokenKey: string, log: typeof logger): Promise<void> {
  const dropped = await forgetJobToken(tokenKey);
  if (!dropped.success) {
    log.warn({ status: 'failure', sub: 'jobToken.delete', code: dropped.error.code });
  }
}

/** Builds the real collaborators and runs the job. */
async function run(
  jobId: string,
  attempt: CampaignAttempt,
  log: typeof logger,
  fetchDecryptedProfiles: SignalStackWriterBase['fetchDecryptedProfiles'],
): Promise<void> {
  await runCampaignJob(jobId, {
    client: jobClient,
    export: {
      fetchDecryptedProfiles,
      putObject: putExport,
      signDownloadUrl: signExportDownloadUrl,
      sendMail: (input) => getMailer().send(input),
    },
    voice: {
      fetchDecryptedProfiles,
      // A getter, because getVoiceProvider() throws when RAYA_API_KEY is
      // unset. Export and email jobs never read it.
      get provider() {
        return getVoiceProvider();
      },
    },
    email: {
      fetchDecryptedProfiles,
      sendMail: (input) => getMailer().send(input),
    },
    config: {
      decryptChunk: config.CAMPAIGN_DECRYPT_CHUNK,
      fieldSet: config.CAMPAIGN_EXPORT_FIELDS,
      recipientMode: config.CAMPAIGN_EXPORT_RECIPIENT,
      emailSendConcurrency: config.EMAIL_SEND_CONCURRENCY,
      ...(config.EXPORT_NETWORK_ADMIN_EMAIL
        ? { networkAdminEmail: config.EXPORT_NETWORK_ADMIN_EMAIL }
        : {}),
    },
    log,
    attempt,
    audit: getCampaignAuditWriter(),
  });
}
