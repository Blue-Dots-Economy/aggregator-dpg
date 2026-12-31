// Retiring a VC config: the confirmation dialog, the request and its failures.

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '@/i18n/messages/en.json';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { VcConfigRetire } from '@/components/console/settings/VcConfigRetire';

const ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a';
const copy = messages.console.settings.vc_config;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function renderIt() {
  render(
    <StrictMode>
      <NextIntlClientProvider locale="en" messages={messages}>
        <VcConfigRetire configId={ID} version={3} profileTypeLabel="Seekers" />
      </NextIntlClientProvider>
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button', { name: copy.retire }));
}

const confirm = () =>
  within(screen.getByRole('dialog')).getByRole('button', { name: copy.retire_dialog.confirm });

describe('<VcConfigRetire />', () => {
  const original = global.fetch;
  beforeAll(() => {
    // jsdom has no <dialog> showModal/close.
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
  });
  afterEach(() => {
    global.fetch = original;
    vi.clearAllMocks();
  });

  it('names the profile type and says credentials stop', () => {
    global.fetch = vi.fn();
    renderIt();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAccessibleName('Retire VC Config for Seekers?');
    expect(within(dialog).getByText(/Credentials stop for Seekers until/)).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('sends nothing on Cancel and closes', async () => {
    global.fetch = vi.fn();
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: copy.retire_dialog.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(global.fetch).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('closes on Escape without sending', async () => {
    global.fetch = vi.fn();
    renderIt();
    fireEvent(screen.getByRole('dialog'), new Event('cancel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('retires with If-Match on confirm, then closes and refreshes', async () => {
    global.fetch = vi.fn(async () => json({ config_id: ID, status: 'retired' }));
    renderIt();
    fireEvent.click(confirm());
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(global.fetch).toHaveBeenCalledWith(
      `/api/console/instance/verification/configs/retire/${ID}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"3"' },
        credentials: 'same-origin',
        body: '{}',
      },
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('disables the buttons while the request runs', async () => {
    let finish: (res: Response) => void = () => undefined;
    global.fetch = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)));
    renderIt();
    fireEvent.click(confirm());
    await waitFor(() => expect(confirm()).toBeDisabled());
    finish(json({ config_id: ID }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('says the config changed elsewhere on a 412 and offers a reload', async () => {
    global.fetch = vi.fn(async () => json({ code: 'precondition_failed' }, 412));
    renderIt();
    fireEvent.click(confirm());
    expect(await screen.findByText(copy.errors.conflict)).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole('dialog')).queryByRole('button', {
        name: copy.retire_dialog.confirm,
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: copy.reload }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the error and stays open when the request fails', async () => {
    global.fetch = vi.fn(async () => json({ error: { code: 'INTERNAL' } }, 500));
    renderIt();
    fireEvent.click(confirm());
    expect(await screen.findByText(messages.console.errors.server)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes when the reply could not be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    global.fetch = vi.fn(async () => new Response('<html>', { status: 200 }));
    renderIt();
    fireEvent.click(confirm());
    expect(await screen.findByText(messages.console.errors.response_shape)).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });
});
