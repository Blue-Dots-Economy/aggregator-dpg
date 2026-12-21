/**
 * Deterministic `.tar.gz` writer for the Signals OPA bundle
 * (`@aggregator-dpg/api`).
 *
 * Writes ustar regular files with a fixed mode, owner and mtime, sorted by
 * path, so the same files always give the same bytes and the bundle's ETag
 * changes only when its content does.
 */
import { gzipSync } from 'node:zlib';
import { ValidationError } from '@aggregator-dpg/shared-primitives/errors';
import { compareCodeUnits } from '@aggregator-dpg/rbac';

/** One file to archive. */
export interface TarFile {
  /** Path inside the archive, `/`-separated, no leading slash. */
  path: string;
  content: Buffer;
}

/** Tar block size, fixed by the format. */
const BLOCK = 512;
/** Longest name the ustar `name` field holds. */
const NAME_MAX = 100;
/** Longest directory part the ustar `prefix` field holds. */
const PREFIX_MAX = 155;
/** Owner read-write, everyone else read. */
const FILE_MODE = 0o644;
/** Fixed gzip level: the output bytes depend on it. */
const GZIP_LEVEL = 9;

/** Writes `value` as zero-padded octal followed by NUL into `size` bytes. */
function octal(header: Buffer, offset: number, size: number, value: number): void {
  header.write(value.toString(8).padStart(size - 1, '0') + '\0', offset, size, 'ascii');
}

/** Splits a path into the ustar `prefix` and `name` fields. */
function splitPath(path: string): { prefix: string; name: string } {
  if (Buffer.byteLength(path) <= NAME_MAX) return { prefix: '', name: path };
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(prefix) <= PREFIX_MAX && Buffer.byteLength(name) <= NAME_MAX) {
      return { prefix, name };
    }
  }
  throw new ValidationError(`tar path too long: ${path}`);
}

/** Builds the 512-byte ustar header of one regular file. */
function header(file: TarFile): Buffer {
  const h = Buffer.alloc(BLOCK);
  const { prefix, name } = splitPath(file.path);
  h.write(name, 0, NAME_MAX, 'utf8');
  octal(h, 100, 8, FILE_MODE);
  octal(h, 108, 8, 0);
  octal(h, 116, 8, 0);
  octal(h, 124, 12, file.content.length);
  octal(h, 136, 12, 0);
  h.fill(' ', 148, 156);
  h.write('0', 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write(prefix, 345, PREFIX_MAX, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}

/**
 * Archives the files into a gzipped tar, sorted by path.
 *
 * @param files - The files; their order does not matter.
 * @returns The `.tar.gz` bytes.
 * @throws {ValidationError} If a path does not fit the ustar fields.
 */
export function tarGz(files: readonly TarFile[]): Buffer {
  const sorted = [...files].sort((a, b) => compareCodeUnits(a.path, b.path));
  const parts: Buffer[] = [];
  for (const f of sorted) {
    parts.push(header(f), f.content);
    const pad = (BLOCK - (f.content.length % BLOCK)) % BLOCK;
    if (pad > 0) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts), { level: GZIP_LEVEL });
}
