import type { JSX } from 'react';
import {
  loadBulkAttestation,
  loadBulkVerificationStatement,
} from '../../../../lib/bulk-attestation.server';
import { BulkUploadsClient } from '../_components/BulkUploadsClient';

/**
 * Bulk-uploads page (Server Component).
 *
 * Loads the operator attestation and verification statements on the server and passes them to the client body.
 */
export default async function BulkUploadsPage(): Promise<JSX.Element> {
  const [attestation, verificationStatement] = await Promise.all([
    loadBulkAttestation(),
    loadBulkVerificationStatement(),
  ]);
  return (
    <BulkUploadsClient attestation={attestation} verificationStatement={verificationStatement} />
  );
}
