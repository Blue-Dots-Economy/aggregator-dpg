import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('@/lib/features.server', () => ({ exchangeEnabled: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

import {
  canOperateExchange,
  mayOperateExchange,
  requireExchangeOperator,
} from '@/lib/exchange-access.server';
import { getConsoleActor } from '@/lib/console-actor';
import { exchangeEnabled } from '@/lib/features.server';

const actor = (capabilities: string[] | null | undefined, isNetworkAdmin = false) =>
  ({ ok: true, me: { capabilities, is_network_admin: isNetworkAdmin } }) as unknown as Awaited<
    ReturnType<typeof getConsoleActor>
  >;

describe('exchange access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
  });

  it('allows the capability with the feature on', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
    await expect(mayOperateExchange()).resolves.toBe(true);
    await expect(requireExchangeOperator()).resolves.toBeUndefined();
  });

  it('with access control off (capabilities null), allows only the network admin, as the API does', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(null, true));
    await expect(mayOperateExchange()).resolves.toBe(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(null, false));
    await expect(mayOperateExchange()).resolves.toBe(false);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(undefined, false));
    await expect(mayOperateExchange()).resolves.toBe(false);
  });

  it('canOperateExchange reads the same rule from read/me', () => {
    expect(
      canOperateExchange({ capabilities: ['exchange.operate'], is_network_admin: false }),
    ).toBe(true);
    expect(
      canOperateExchange({ capabilities: ['network.administer'], is_network_admin: true }),
    ).toBe(false);
    expect(canOperateExchange({ capabilities: null, is_network_admin: true })).toBe(true);
    expect(canOperateExchange({ capabilities: null, is_network_admin: false })).toBe(false);
  });

  it('refuses another capability', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['network.administer']));
    await expect(mayOperateExchange()).resolves.toBe(false);
    await expect(requireExchangeOperator()).rejects.toThrow('NOT_FOUND');
  });

  it('refuses with the feature off, without reading the actor', async () => {
    vi.mocked(exchangeEnabled).mockResolvedValue(false);
    await expect(mayOperateExchange()).resolves.toBe(false);
    expect(getConsoleActor).not.toHaveBeenCalled();
  });

  it('refuses when the actor cannot be read', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: false, reason: 'unavailable' });
    await expect(mayOperateExchange()).resolves.toBe(false);
  });
});
