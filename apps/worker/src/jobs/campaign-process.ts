/**
 * `campaign-process` job processor in `@aggregator-dpg/worker`.
 *
 * Builds the real collaborators (job DB client, Signals, object storage, email sender,
 * voice provider) and calls `runCampaignJob`. Throws if Signals is not configured.
 * The email sender is the mailer or notification-service, as `EMAIL_TRANSPORT` picks.
 */
import type { CampaignProcessJob } from '@aggregator-dpg/queue';
import { getMailer } from '@aggregator-dpg/mailer';
import { getObjectStorage, type DownloadUrl, type ObjectRef } from '@aggregator-dpg/object-storage';
import { logger } from '../logger.js';
import { config } from '../config.js';
import { getSignalStackWriter } from '../services/signalstack.js';
import { getVoiceProvider } from '../services/voice-provider.js';
import { getCampaignAuditWriter } from '../services/campaign-audit.js';
import * as jobClient from '../services/campaign-job-client.js';
import { getNotifyChannel } from '../services/notify.js';
import { runCampaignJob, type EmailSender } from '../services/campaign-process/index.js';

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
  const ss = getSignalStackWriter();
  if (!ss) {
    log.error({ status: 'failure', step: 'config', reason: 'signalstack_not_configured' });
    throw new Error('signalstack client not configured');
  }

  const sender: EmailSender =
    config.EMAIL_TRANSPORT === 'ns'
      ? { notify: getNotifyChannel() }
      : { sendMail: (input) => getMailer().send(input) };

  await runCampaignJob(data.jobId, {
    client: jobClient,
    export: {
      fetchDecryptedProfiles: (q) => ss.fetchDecryptedProfiles(q),
      putObject: putExport,
      signDownloadUrl: signExportDownloadUrl,
      ...sender,
    },
    voice: {
      fetchDecryptedProfiles: (q) => ss.fetchDecryptedProfiles(q),
      // A getter, because getVoiceProvider() throws when RAYA_API_KEY is
      // unset. Export and email jobs never read it.
      get provider() {
        return getVoiceProvider();
      },
    },
    email: {
      fetchDecryptedProfiles: (q) => ss.fetchDecryptedProfiles(q),
      ...sender,
    },
    config: {
      decryptChunk: config.CAMPAIGN_DECRYPT_CHUNK,
      fieldSet: config.CAMPAIGN_EXPORT_FIELDS,
      recipientMode: config.CAMPAIGN_EXPORT_RECIPIENT,
      ...(config.SIGNALSTACK_ACTING_ORG_ID
        ? { networkSignalsOrgId: config.SIGNALSTACK_ACTING_ORG_ID }
        : {}),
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
