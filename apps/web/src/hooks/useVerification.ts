'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { verificationService, type VerifySaveInput } from '../services/verification.service';

/**
 * Reads one profile's verify screen while the popup is open.
 *
 * @param itemId - The profile, or `null` while no popup is open.
 */
export function useVerificationScreen(itemId: string | null) {
  return useQuery({
    queryKey: ['verification', 'screen', itemId],
    queryFn: () => verificationService.screen(itemId ?? ''),
    enabled: itemId !== null,
    staleTime: 0,
  });
}

/** Saves a profile's ticks and refreshes the participant list and its tab counts. */
export function useVerifyProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, ...input }: VerifySaveInput & { itemId: string }) =>
      verificationService.verify(itemId, input),
    onSettled: (_data, _error, { itemId }) => {
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      void qc.invalidateQueries({ queryKey: ['verification', 'screen', itemId] });
    },
  });
}
