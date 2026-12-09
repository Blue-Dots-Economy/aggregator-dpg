/**
 * Component test: <HomeOrgSetupForm /> — the network admin's "Set up my team".
 *
 * RJSF and the consent gate are shimmed, as in OrgRegisterForm.test.tsx, so
 * these tests exercise the form's own wiring: the profile types it requires,
 * the body it posts and where it goes next.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import messages from '@/i18n/messages/en.json';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));

vi.mock('@/components/forms/RjsfThemed', () => ({
  RjsfThemedForm: ({
    onSubmit,
    children,
  }: {
    onSubmit: (e: { formData: Record<string, unknown> }) => void;
    children?: ReactNode;
  }) => (
    <form
      data-testid="rjsf-shim"
      onSubmit={(ev) => {
        ev.preventDefault();
        onSubmit({
          formData: {
            display_name: 'Network Team',
            owner: { name: 'Nia', email: 'na@net.org', phone: '+919000000177' },
          },
        });
      }}
    >
      {children}
    </form>
  ),
}));

let accept: (() => void) | undefined;
vi.mock('@/components/consent/ConsentGate', () => ({
  ConsentGate: (props: { open: boolean; onAccept: () => void }) => {
    accept = props.onAccept;
    return props.open ? <div role="dialog" aria-label="consent-gate-shim" /> : null;
  },
}));

import { HomeOrgSetupForm } from '@/components/console/HomeOrgSetupForm';

const consent = {
  terms: { version: 1, title: 'Terms', content: 'Terms body' },
  privacy: { version: 1, title: 'Privacy', content: 'Privacy body' },
};
const domains = [
  { id: 'seeker', label: 'Seekers' },
  { id: 'provider', label: 'Providers' },
];

function renderForm() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <HomeOrgSetupForm
        schema={{ type: 'object', properties: {} } as never}
        uiSchema={{}}
        ownerEmail="na@net.org"
        ownerPhone={null}
        domains={domains}
        orgConsent={consent}
        teamConsent={consent}
      />
    </NextIntlClientProvider>,
  );
}

describe('<HomeOrgSetupForm />', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    vi.clearAllMocks();
    accept = undefined;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('asks for a profile type before opening the consent gate', () => {
    renderForm();
    fireEvent.submit(screen.getByTestId('rjsf-shim'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Profile types you onboard is required/)).toBeTruthy();
  });

  it('posts the org, both consents and the profile types, then opens My Team', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ org_id: 'o-1', coordinator_id: 'c-1' }, { status: 201 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    renderForm();
    fireEvent.click(screen.getByLabelText('Providers'));
    fireEvent.click(screen.getByLabelText('Seekers'));
    fireEvent.submit(screen.getByTestId('rjsf-shim'));
    await screen.findByRole('dialog');
    await act(async () => {
      accept?.();
    });

    await waitFor(() => expect(push).toHaveBeenCalledWith('/console/coordinators'));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/console/org/home/setup');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      display_name: 'Network Team',
      serves: ['seeker', 'provider'],
      consent: { value: true },
      team_consent: { value: true },
    });
  });

  it('opens My Team when the team was set up meanwhile, with no error', async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json(
        { error: { code: 'HOME_ORG_EXISTS', title: 'Team already set up', status: 409 } },
        { status: 409 },
      ),
    ) as unknown as typeof fetch;
    renderForm();
    fireEvent.click(screen.getByLabelText('Seekers'));
    fireEvent.submit(screen.getByTestId('rjsf-shim'));
    await screen.findByRole('dialog');
    await act(async () => {
      accept?.();
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/console/coordinators'));
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByText(/already set up/)).toBeNull();
  });

  it('shows any other refusal and stays on the form', async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json(
        { error: { code: 'ORG_NAME_TAKEN', title: 'Name taken', detail: 'Pick another name.' } },
        { status: 409 },
      ),
    ) as unknown as typeof fetch;
    renderForm();
    fireEvent.click(screen.getByLabelText('Seekers'));
    fireEvent.submit(screen.getByTestId('rjsf-shim'));
    await screen.findByRole('dialog');
    await act(async () => {
      accept?.();
    });
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(push).not.toHaveBeenCalled();
  });
});
