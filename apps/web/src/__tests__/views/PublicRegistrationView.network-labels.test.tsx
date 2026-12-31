/**
 * View test: <PublicRegistrationView /> shows network option labels in the
 * visitor's language while submitting the stored values (signals-dpg#809).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import messages from '@/i18n/messages/en.json';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

vi.mock('@/hooks/useAggregatorConfig', () => ({
  useAggregatorConfig: () => ({
    data: {
      brand: { short_name: 'Blue Dots', primary_color: '#2563EB' },
      domains: [{ id: 'seeker', label: 'Seeker' }],
    },
    isError: false,
  }),
  DEFAULT_AGGREGATOR_CONFIG: { brand: { short_name: 'Blue Dots' }, domains: [] },
}));

import { PublicRegistrationView } from '@/app/[org]/[slug]/PublicRegistrationView';

const SCHEMA = {
  type: 'object',
  required: ['name', 'phone'],
  properties: {
    name: { type: 'string', title: 'Name' },
    phone: { type: 'string', title: 'Mobile' },
    languages: {
      type: 'array',
      title: 'Languages',
      items: { type: 'string', enum: ['Hindi', 'Kannada'] },
    },
  },
};

function renderView(
  enumLabels?: Record<string, Record<string, string>>,
  uiSchema: Record<string, unknown> = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages as Record<string, unknown>}>
        <PublicRegistrationView
          org="acme"
          slug="winter25"
          domain="seeker"
          context={{ title: 'Winter Drive', org_name: 'Acme' }}
          schema={SCHEMA}
          uiSchema={uiSchema}
          enumLabels={enumLabels}
          identity={{ name: 'name', phone: 'phone' }}
          submissionShape="account_and_profile"
          publicHintI18nKey={null}
          consentContent={null}
        />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('<PublicRegistrationView /> network labels (signals-dpg#809)', () => {
  it('shows translated option labels and submits the stored value', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: 'INTERNAL', detail: 'x' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderView({ languages: { Hindi: 'हिंदी', Kannada: 'कन्नड़' } });

    fireEvent.click(document.getElementById('root_languages')!);
    expect(await screen.findByRole('button', { name: 'हिंदी' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'कन्नड़' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hindi' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'हिंदी' }));

    fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Asha' } });
    fireEvent.change(screen.getByLabelText(/Mobile/), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: messages.profile.public_reg.btn_submit }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const body = String(init.body);
    expect(body).toContain('"Hindi"');
    expect(body).not.toContain('हिंदी');
  });

  it("keeps the translated options when the deployment's UI file sets the field", async () => {
    renderView(
      { languages: { Hindi: 'हिंदी', Kannada: 'कन्नड़' } },
      { languages: { 'ui:widget': 'checkboxes', items: { 'ui:enumNames': ['Hindi', 'Kannada'] } } },
    );
    fireEvent.click(document.getElementById('root_languages')!);
    expect(await screen.findByRole('button', { name: 'हिंदी' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hindi' })).toBeNull();
  });

  it('shows the stored values when there are no translations', async () => {
    renderView();
    fireEvent.click(document.getElementById('root_languages')!);
    expect(await screen.findByRole('button', { name: 'Hindi' })).toBeInTheDocument();
  });
});
