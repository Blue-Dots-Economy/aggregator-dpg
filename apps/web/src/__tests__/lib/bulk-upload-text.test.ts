import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import { BULK_UPLOAD_FAILURE_REASONS } from '@aggregator-dpg/shared-primitives/bulk-reasons';
import { bulkReasonText } from '@/lib/bulk-upload-text';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import kn from '@/i18n/messages/kn.json';

const LOCALES = { en, hi, kn };
const EN_SENTENCES: Record<string, string> = en.onboarding.csv.recent.reason;

/** The `header_mismatch` sentences picked by the detail after the code. */
const HEADER_DETAIL_KEYS = ['header_missing', 'header_unknown'];

describe.each(Object.entries(LOCALES))('bulk-upload failure reasons (%s)', (locale, messages) => {
  const sentences: Record<string, string> = messages.onboarding.csv.recent.reason;

  it.each([...BULK_UPLOAD_FAILURE_REASONS, ...HEADER_DETAIL_KEYS])(
    'has a sentence for %s',
    (code) => {
      expect(sentences[code]?.trim()).toBeTruthy();
      if (locale !== 'en') {
        expect(sentences[code]).not.toBe(EN_SENTENCES[code]);
      }
    },
  );

  it('shows the sentence, not the code', () => {
    const t = createTranslator({ locale, messages, namespace: 'onboarding.csv.recent' });
    expect(bulkReasonText('coordinator_access_ended', t)).toBe(sentences.coordinator_access_ended);
  });
});
