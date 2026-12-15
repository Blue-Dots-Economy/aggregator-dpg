import { describe, it, expect, afterEach } from 'vitest';
import { campaignDumpServiceAccount } from '../config.js';

describe('campaignDumpServiceAccount', () => {
  const original = process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT;
  afterEach(() => {
    if (original === undefined) delete process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT;
    else process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT = original;
  });

  it('defaults to the campaign-manager service account', () => {
    delete process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT;
    expect(campaignDumpServiceAccount()).toBe('service-account-campaign-manager');
  });

  it('honours an explicit override', () => {
    process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT = 'service-account-other';
    expect(campaignDumpServiceAccount()).toBe('service-account-other');
  });

  it('falls back to the default on an empty value rather than disabling the gate', () => {
    process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT = '';
    expect(campaignDumpServiceAccount()).toBe('service-account-campaign-manager');
  });

  it('falls back to the default on a whitespace-only value', () => {
    process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT = '   ';
    expect(campaignDumpServiceAccount()).toBe('service-account-campaign-manager');
  });
});
