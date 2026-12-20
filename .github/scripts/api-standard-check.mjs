// Fails a PR on API-standard findings it adds (docs/standards/api-standard.md,
// "Checked in CI"). Usage: node api-standard-check.mjs <work-dir>, where <work-dir> is a
// directory under the system temp directory holding base-findings.json and head-findings.json.
// Inputs are `spectral lint -f json` outputs. Findings already on the base branch
// are reported as a count only: existing routes adopt the standard as they change.
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

const tempRoot = realpathSync(tmpdir()) + sep;
const workDir = realpathSync(process.argv[2] ?? '');
if (!workDir.startsWith(tempRoot)) {
  console.log('::error::api-standard: the work directory must be under the system temp directory.');
  process.exit(2);
}

const load = (name) => {
  const text = readFileSync(join(workDir, name), 'utf8').trim();
  return text ? JSON.parse(text) : [];
};
// Array indices shift when a parameter or response is added, so they are not part
// of the identity; the message keeps findings on different array entries apart.
const key = (f) =>
  [f.code, f.path.filter((p) => !/^\d+$/.test(String(p))).join('/'), f.message].join(' | ');
const errors = (list) => list.filter((f) => f.severity === 0);

const base = new Set(errors(load('base-findings.json')).map(key));
const head = errors(load('head-findings.json'));
const added = head.filter((f) => !base.has(key(f)));

console.log(`api-standard: ${head.length} finding(s) on this branch, ${added.length} new.`);
for (const f of added) {
  console.log(`::error title=${f.code}::${f.path.join('.')}: ${f.message}`);
}
process.exit(added.length > 0 ? 1 : 0);
