import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement } from 'react';
import messages from '@/i18n/messages/en.json';

/** Renders inside the English messages. */
export function show(ui: ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

/** A fetch answer with a JSON body. */
export const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const PACK_A = 'https://b.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/';
export const PACK_B = 'https://b.example.org/schemas/blue_dot/jobs/job_seeker/1.0.0/';
export const OWN_A = 'https://a.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/';
export const OWN_B = 'https://a.example.org/schemas/blue_dot/jobs/job_seeker/1.0.0/';
