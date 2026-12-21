/**
 * Minimal ustar reader for the Signals bundle tests (`@aggregator-dpg/api`).
 * Reads regular-file entries only, which is all the bundle writes.
 */
import { gunzipSync } from 'node:zlib';

/** One entry read back from the archive. */
export interface TarEntry {
  path: string;
  mode: number;
  uid: number;
  gid: number;
  mtime: number;
  type: string;
  content: string;
}

const BLOCK = 512;

function field(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length).toString('utf8');
  const nul = raw.indexOf('\0');
  return nul === -1 ? raw : raw.slice(0, nul);
}

/**
 * Unpacks a gzipped tar into its entries, in archive order.
 *
 * @param gz - The `.tar.gz` bytes.
 * @returns The entries.
 */
export function readTarGz(gz: Buffer): TarEntry[] {
  const tar = gunzipSync(gz);
  const entries: TarEntry[] = [];
  let off = 0;
  while (off + BLOCK <= tar.length) {
    const header = tar.subarray(off, off + BLOCK);
    if (header.every((b) => b === 0)) break;
    const size = parseInt(field(header, 124, 12).trim(), 8);
    const prefix = field(header, 345, 155);
    const name = field(header, 0, 100);
    entries.push({
      path: prefix ? `${prefix}/${name}` : name,
      mode: parseInt(field(header, 100, 8).trim(), 8),
      uid: parseInt(field(header, 108, 8).trim(), 8),
      gid: parseInt(field(header, 116, 8).trim(), 8),
      mtime: parseInt(field(header, 136, 12).trim(), 8),
      type: field(header, 156, 1),
      content: tar.subarray(off + BLOCK, off + BLOCK + size).toString('utf8'),
    });
    off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}
