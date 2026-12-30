/**
 * Externalised email copy: loading, layering, and lookup.
 *
 * Frozen copy of `apps/api/src/services/email-templates/messages.ts`, used by
 * the `ns-catalogue` tool. It takes the layer paths as arguments and reports
 * problems to a callback instead of the API logger. Uses the same layering
 * model as Signals-DPG.
 *
 * Per-key precedence, lowest first:
 *
 *   1. `config/emails/messages.properties` — aggregator-level default, complete
 *   2. `config/<network>/emails/messages.properties`
 *   3. `config/<network>/<brand>/emails/messages.properties`
 *
 * Layers 2-3 are partial: a file lists only the keys it changes. Layer 1 must
 * be complete; {@link assertMessagesComplete} checks this.
 *
 * Lookup is synchronous. {@link loadEmailMessageOverrides} reads every layer
 * and replaces the active index.
 *
 * @module ns-catalogue/legacy
 */

import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseProperties } from './parse-properties.js';
import { EMAIL_CASE_IDS, caseKeys, caseTokenTypes, requiredMessageKeys } from './email-cases.js';
import { tokensUsed } from './substitute.js';

/** Receives a copy-layer problem the API would log. */
export type CopyWarning = (message: string) => void;

let messages: Map<string, string> | null = null;

/**
 * Reads and parses the bundled defaults.
 *
 * @param file - Absolute path to the default layer.
 * @param warn - Receives malformed-line reports.
 * @returns Parsed default entries.
 * @throws {Error} If the file is missing.
 */
function loadDefaults(file: string, warn: CopyWarning): Map<string, string> {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (cause) {
    throw new Error(`email copy defaults not found at ${file}`, { cause });
  }
  const parsed = parseProperties(text);
  if (parsed.malformedLines.length > 0) {
    warn(`${file}: malformed lines ${parsed.malformedLines.join(', ')}`);
  }
  return parsed.entries;
}

/**
 * Returns the active copy index.
 *
 * @returns Key → copy fragment.
 * @throws {Error} If no copy has been loaded.
 */
function index(): Map<string, string> {
  if (!messages) throw new Error('email copy is not loaded');
  return messages;
}

/**
 * Looks up one copy fragment.
 *
 * @param key - Fully-qualified key, e.g. `coordinator_invite.subject`.
 * @returns The fragment, or the key itself when absent.
 */
export function getMessage(key: string): string {
  return index().get(key) ?? key;
}

/**
 * Reads one override layer, distinguishing "absent" from "broken".
 *
 * A missing layer is silent. Any other read error (EACCES, EISDIR, …) is
 * reported as a misconfiguration.
 *
 * @param file - Absolute path to the layer.
 * @param warn - Receives the read error.
 * @returns File contents, or `null` when the layer is absent or skippable.
 */
async function readOverrideLayer(file: string, warn: CopyWarning): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (cause) {
    const code = cause instanceof Error && 'code' in cause ? String(cause.code) : undefined;
    if (code === 'ENOENT') return null; // absent layer — the common case
    warn(`${file}: unreadable (${code ?? 'UNKNOWN'})`);
    return null;
  }
}

/**
 * Merges the override layers over the defaults and makes the result active.
 *
 * A missing override file is skipped silently. A file that cannot be read or
 * parsed, and a key no case declares, are reported to `warn` and skipped.
 *
 * @param defaultsFile - Absolute path to the complete default layer.
 * @param overrideFiles - Absolute paths of the partial layers, lowest precedence first.
 * @param warn - Receives every problem the API would log.
 * @returns Number of keys overridden.
 * @throws {Error} If the default layer is missing.
 */
export async function loadEmailMessageOverrides(
  defaultsFile: string,
  overrideFiles: readonly string[],
  warn: CopyWarning,
): Promise<number> {
  const merged = new Map(loadDefaults(defaultsFile, warn));
  let overridden = 0;

  for (const file of overrideFiles) {
    const text = await readOverrideLayer(file, warn);
    if (text === null) continue;
    const parsed = parseProperties(text);
    if (parsed.malformedLines.length > 0) {
      warn(`${file}: malformed lines ${parsed.malformedLines.join(', ')}`);
    }
    for (const [key, value] of parsed.entries) {
      // An override key no case declares is likely a typo; warn about it.
      if (!merged.has(key)) {
        warn(`${file}: unknown key ${key}`);
        continue;
      }
      merged.set(key, value);
      overridden += 1;
    }
  }

  messages = merged;
  return overridden;
}

/**
 * Verifies every key the case registry declares is present.
 *
 * @throws {Error} If any declared key is missing from the active index.
 */
export function assertMessagesComplete(): void {
  const active = index();
  const missing = requiredMessageKeys().filter((k) => !active.has(k));
  if (missing.length > 0) {
    throw new Error(`email copy is missing ${missing.length} key(s): ${missing.join(', ')}`);
  }

  // Also check that override copy keeps every `{{token}}` the default uses.
  const undeclared: string[] = [];
  for (const caseId of EMAIL_CASE_IDS) {
    const declared = new Set(Object.keys(caseTokenTypes(caseId)));
    for (const key of caseKeys(caseId)) {
      for (const token of tokensUsed(active.get(`${caseId}.${key}`) ?? '')) {
        if (!declared.has(token)) undeclared.push(`${caseId}.${key}: {{${token}}}`);
      }
    }
  }
  if (undeclared.length > 0) {
    throw new Error(
      `email copy uses ${undeclared.length} undeclared token(s): ${undeclared.join(', ')}`,
    );
  }
}
