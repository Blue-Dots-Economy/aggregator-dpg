/**
 * Unit tests for AggregatorConsentConfigSchema, parseAggregatorConsentConfig,
 * and loadConsentConfig.
 *
 * Uses real temp directories (node:fs + node:os) to exercise the filesystem
 * loader without touching the repository's actual config tree.
 *
 * @module @aggregator-dpg/config-loader/__tests__/consent
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ConfigError } from '@aggregator-dpg/shared-primitives/errors';
import { parseAggregatorConsentConfig, type AggregatorConsentConfig } from '../consent.schema.js';
import { loadConsentConfig, loadConsentTranslation } from '../fs/consent-loader.js';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function makeDocVersion(version = 1) {
  return {
    version,
    title: 'Terms of Service',
    content: `## Terms v${version}`,
    effective_from: '2026-07-01',
  };
}

function makeAudience(termVersion = 1, privacyVersion = 1) {
  return {
    documents: {
      terms: {
        current_version: termVersion,
        versions: [makeDocVersion(termVersion)],
      },
      privacy: {
        current_version: privacyVersion,
        versions: [
          {
            version: privacyVersion,
            title: 'Privacy Policy',
            content: `## Privacy v${privacyVersion}`,
            effective_from: '2026-07-01',
          },
        ],
      },
    },
  };
}

function makeValidConfig(): AggregatorConsentConfig {
  return {
    audiences: {
      org: makeAudience(),
      aggregator: makeAudience(),
    },
  };
}

// ---------------------------------------------------------------------------
// Temp-dir utilities for loadConsentConfig tests
// ---------------------------------------------------------------------------

/**
 * Writes a default-valid consent.json into `<repoRoot>/config/<...prefix>/schemas/aggregator/`.
 * Pass no prefixes for the default fallback, or one or more path segments for
 * a network/brand-scoped file.
 */
function writeConsentFile(repoRoot: string, ...prefix: string[]) {
  const dir = join(repoRoot, 'config', ...prefix, 'schemas', 'aggregator');
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, 'consent.json');
  writeFileSync(filePath, JSON.stringify(makeValidConfig()), 'utf8');
  return filePath;
}

/**
 * Writes the supplied consent content into `<repoRoot>/config/<...prefix>/schemas/aggregator/consent.json`.
 */
function writeConsentFileContent(
  repoRoot: string,
  content: AggregatorConsentConfig,
  ...prefix: string[]
) {
  const dir = join(repoRoot, 'config', ...prefix, 'schemas', 'aggregator');
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, 'consent.json');
  writeFileSync(filePath, JSON.stringify(content), 'utf8');
  return filePath;
}

// ---------------------------------------------------------------------------
// Tests: parseAggregatorConsentConfig
// ---------------------------------------------------------------------------

describe('parseAggregatorConsentConfig', () => {
  it('accepts a valid config', () => {
    const config = parseAggregatorConsentConfig(makeValidConfig());
    expect(config.audiences.org.documents.terms.current_version).toBe(1);
    expect(config.audiences.aggregator.documents.privacy.current_version).toBe(1);
  });

  it('throws ConfigError when current_version is not in versions', () => {
    const raw = makeValidConfig();
    raw.audiences.org.documents.terms.current_version = 99;
    expect(() => parseAggregatorConsentConfig(raw)).toThrowError(ConfigError);
    expect(() => parseAggregatorConsentConfig(raw)).toThrowError(/current_version 99/);
  });

  it('throws ConfigError when version integers are duplicated', () => {
    const raw = makeValidConfig();
    raw.audiences.org.documents.terms.versions = [
      makeDocVersion(1),
      makeDocVersion(1), // duplicate
    ];
    expect(() => parseAggregatorConsentConfig(raw)).toThrowError(ConfigError);
    expect(() => parseAggregatorConsentConfig(raw)).toThrowError(/Duplicate version/);
  });

  it('throws ConfigError when the aggregator audience is missing', () => {
    const raw = {
      audiences: {
        org: makeAudience(),
        // aggregator omitted intentionally
      },
    };
    expect(() => parseAggregatorConsentConfig(raw)).toThrowError(ConfigError);
  });

  it('throws ConfigError when a privacy document is missing', () => {
    const raw = makeValidConfig();
    // Remove privacy from org audience
    const orgDocs = raw.audiences.org.documents as Partial<typeof raw.audiences.org.documents>;
    delete orgDocs.privacy;
    expect(() => parseAggregatorConsentConfig(raw)).toThrowError(ConfigError);
  });
});

// ---------------------------------------------------------------------------
// Tests: loadConsentConfig
// ---------------------------------------------------------------------------

describe('loadConsentConfig', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `consent-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    // Create the default fallback so repo-root discovery succeeds
    writeConsentFile(tmpDir);
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('loads and validates the network-specific consent file', async () => {
    writeConsentFile(tmpDir, 'blue_dot');
    const config = await loadConsentConfig('blue_dot', undefined, tmpDir);
    expect(config.audiences.org.documents.terms.current_version).toBe(1);
    expect(config.audiences.aggregator.documents.privacy.current_version).toBe(1);
  });

  it('renders the __SUPPORT_EMAIL__ placeholder to CONSENT_SUPPORT_EMAIL', async () => {
    const withPlaceholder = makeValidConfig();
    withPlaceholder.audiences.org.documents.terms.versions[0].content =
      'Grievances: __SUPPORT_EMAIL__';
    writeConsentFileContent(tmpDir, withPlaceholder, 'blue_dot');

    const prev = process.env.CONSENT_SUPPORT_EMAIL;
    process.env.CONSENT_SUPPORT_EMAIL = 'ops@example.test';
    try {
      const config = await loadConsentConfig('blue_dot', undefined, tmpDir);
      const content = config.audiences.org.documents.terms.versions[0].content;
      expect(content).toContain('ops@example.test');
      expect(content).not.toContain('__SUPPORT_EMAIL__');
    } finally {
      if (prev === undefined) delete process.env.CONSENT_SUPPORT_EMAIL;
      else process.env.CONSENT_SUPPORT_EMAIL = prev;
    }
  });

  it('defaults the support email to hello@bluedotseconomy.org when unset', async () => {
    const withPlaceholder = makeValidConfig();
    withPlaceholder.audiences.org.documents.terms.versions[0].content =
      'Grievances: __SUPPORT_EMAIL__';
    writeConsentFileContent(tmpDir, withPlaceholder, 'blue_dot');

    const prev = process.env.CONSENT_SUPPORT_EMAIL;
    delete process.env.CONSENT_SUPPORT_EMAIL;
    try {
      const config = await loadConsentConfig('blue_dot', undefined, tmpDir);
      expect(config.audiences.org.documents.terms.versions[0].content).toContain(
        'hello@bluedotseconomy.org',
      );
    } finally {
      if (prev !== undefined) process.env.CONSENT_SUPPORT_EMAIL = prev;
    }
  });

  it('falls back to the default consent file when network file is absent', async () => {
    // No network-specific file written; only default exists from beforeEach
    const config = await loadConsentConfig('nonexistent_network', undefined, tmpDir);
    expect(config.audiences.org.documents.terms.current_version).toBe(1);
  });

  it('merges brand override on top of the network consent', async () => {
    // Write network file with version 1
    writeConsentFile(tmpDir, 'orange_dot');

    // Write brand file with a different content for org.terms
    const brandConfig = makeValidConfig();
    brandConfig.audiences.org.documents.terms.versions[0].content = '## OneTAC Terms v1';
    writeConsentFileContent(tmpDir, brandConfig, 'orange_dot', 'onetac');

    const config = await loadConsentConfig('orange_dot', 'onetac', tmpDir);
    // Brand org terms content should win
    expect(config.audiences.org.documents.terms.versions[0].content).toBe('## OneTAC Terms v1');
    // Coordinator docs unchanged — came from network file
    expect(config.audiences.aggregator.documents.terms.versions[0].content).toBe(`## Terms v1`);
  });

  it.each([
    ['null', 'null'],
    ['an array', '[]'],
    ['a string', '"terms"'],
  ])('throws CONSENT_CONFIG_INVALID when the brand file is %s', async (_label, body) => {
    writeConsentFile(tmpDir, 'orange_dot');
    const brandPath = writeConsentFileContent(tmpDir, makeValidConfig(), 'orange_dot', 'onetac');
    writeFileSync(brandPath, body, 'utf8');

    const loading = loadConsentConfig('orange_dot', 'onetac', tmpDir);
    await expect(loading).rejects.toThrowError(ConfigError);
    await expect(loading).rejects.toMatchObject({ code: 'CONSENT_CONFIG_INVALID' });
  });

  it('throws ConfigError when no consent file is found at all', async () => {
    // Remove the default file written in beforeEach
    rmSync(join(tmpDir, 'config'), { recursive: true, force: true });

    await expect(loadConsentConfig('missing_network', undefined, tmpDir)).rejects.toThrowError(
      ConfigError,
    );
  });

  it('merges a partial brand override (single audience only) onto the full network config', async () => {
    // Network file has both audiences with version 1 content
    writeConsentFile(tmpDir, 'blue_dot');

    // Brand file supplies ONLY the aggregator audience — org audience is absent.
    // This must merge cleanly rather than throwing a validation error on the
    // brand file itself (FIX-3: brand files are partial overrides, not full configs).
    const partialBrandContent = {
      audiences: {
        aggregator: {
          documents: {
            terms: {
              current_version: 1,
              versions: [
                {
                  version: 1,
                  title: 'UPSDM Terms of Service',
                  content: '## UPSDM-specific terms v1',
                  effective_from: '2026-07-01',
                },
              ],
            },
            privacy: {
              current_version: 1,
              versions: [
                {
                  version: 1,
                  title: 'UPSDM Privacy Policy',
                  content: '## UPSDM-specific privacy v1',
                  effective_from: '2026-07-01',
                },
              ],
            },
          },
        },
      },
    };

    const dir = join(tmpDir, 'config', 'blue_dot', 'upsdm', 'schemas', 'aggregator');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'consent.json'), JSON.stringify(partialBrandContent), 'utf8');

    const config = await loadConsentConfig('blue_dot', 'upsdm', tmpDir);

    // Brand aggregator content overrides the network
    expect(config.audiences.aggregator.documents.terms.title).toBeUndefined(); // title is on versions
    expect(config.audiences.aggregator.documents.terms.versions[0]?.title).toBe(
      'UPSDM Terms of Service',
    );
    expect(config.audiences.aggregator.documents.terms.versions[0]?.content).toBe(
      '## UPSDM-specific terms v1',
    );

    // Org audience came from the network file and is untouched
    expect(config.audiences.org.documents.terms.current_version).toBe(1);
    expect(config.audiences.org.documents.terms.versions[0]?.content).toBe('## Terms v1');
  });

  it('throws ConfigError when the consent file contains malformed JSON', async () => {
    const dir = join(tmpDir, 'config', 'blue_dot', 'schemas', 'aggregator');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'consent.json'), '{ this is not valid JSON', 'utf8');

    await expect(loadConsentConfig('blue_dot', undefined, tmpDir)).rejects.toMatchObject({
      code: 'CONSENT_CONFIG_READ_ERROR',
    });
  });
});

// ---------------------------------------------------------------------------
// Tests: findRepoRoot (exercised indirectly via loadConsentConfig without a
// configRoot argument — it falls back to discovering the root from cwd()).
// ---------------------------------------------------------------------------

describe('loadConsentConfig — repo-root discovery from process.cwd()', () => {
  let originalCwd: string;
  let tmpDir: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmpDir = join(tmpdir(), `consent-cwd-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('discovers the repo root from process.cwd() when configRoot is omitted', async () => {
    // process.cwd() itself is one of the searched candidates.
    writeConsentFile(tmpDir);
    process.chdir(tmpDir);

    const config = await loadConsentConfig('some_network');
    expect(config.audiences.org.documents.terms.current_version).toBe(1);
  });

  it('throws ConfigError when no config/schemas/aggregator/ is found within two parent levels', async () => {
    // Use a fully isolated temp tree with no config/ directory anywhere nearby.
    const isolatedRoot = mkdtempSync(join(tmpdir(), 'consent-isolated-'));
    const deepDir = join(isolatedRoot, 'a', 'b');
    mkdirSync(deepDir, { recursive: true });
    process.chdir(deepDir);

    try {
      await expect(loadConsentConfig('some_network')).rejects.toMatchObject({
        code: 'CONSENT_CONFIG_ROOT_NOT_FOUND',
      });
    } finally {
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Tests: loadConsentTranslation (signals-dpg#1277)
// ---------------------------------------------------------------------------

/** Writes `locales/consent.<locale>.json` beside a consent.json. */
function writeTranslation(repoRoot: string, locale: string, content: unknown, ...prefix: string[]) {
  const dir = join(repoRoot, 'config', ...prefix, 'schemas', 'aggregator', 'locales');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `consent.${locale}.json`), JSON.stringify(content), 'utf8');
}

const terms = (title: string, content = 'x') => ({
  audiences: { org: { documents: { terms: { '1': { title, content } } } } },
});

describe('loadConsentTranslation', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'consent-locale-'));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.CONSENT_SUPPORT_EMAIL;
  });

  it('reads the file beside the network consent.json and fills in the support email', async () => {
    writeConsentFile(tmpDir, 'blue_dot');
    writeTranslation(tmpDir, 'hi', terms('शर्तें', 'लिखें __SUPPORT_EMAIL__'), 'blue_dot');
    process.env.CONSENT_SUPPORT_EMAIL = 'help@example.org';
    expect(await loadConsentTranslation('blue_dot', 'hi', undefined, tmpDir)).toEqual(
      terms('शर्तें', 'लिखें help@example.org'),
    );
  });

  it('uses the default folder when the network has no consent.json', async () => {
    writeConsentFile(tmpDir);
    writeTranslation(tmpDir, 'hi', terms('डिफ़ॉल्ट'));
    writeTranslation(tmpDir, 'hi', terms('अनदेखा'), 'blue_dot');
    expect(await loadConsentTranslation('blue_dot', 'hi', undefined, tmpDir)).toEqual(
      terms('डिफ़ॉल्ट'),
    );
  });

  it("merges the brand's file over the network's", async () => {
    writeConsentFile(tmpDir, 'blue_dot');
    writeTranslation(
      tmpDir,
      'kn',
      {
        audiences: {
          org: { documents: { terms: { '1': { title: 'ನೆಟ್‌ವರ್ಕ್', content: 'a' } } } },
          aggregator: { documents: { privacy: { '1': { title: 'ಗೌಪ್ಯತೆ', content: 'b' } } } },
        },
      },
      'blue_dot',
    );
    writeTranslation(tmpDir, 'kn', terms('ಬ್ರ್ಯಾಂಡ್', 'c'), 'blue_dot', 'ka-dhwd');
    expect(await loadConsentTranslation('blue_dot', 'kn', 'ka-dhwd', tmpDir)).toEqual({
      audiences: {
        org: { documents: { terms: { '1': { title: 'ಬ್ರ್ಯಾಂಡ್', content: 'c' } } } },
        aggregator: { documents: { privacy: { '1': { title: 'ಗೌಪ್ಯತೆ', content: 'b' } } } },
      },
    });
  });

  it("skips the network's translation of a document the brand defines itself", async () => {
    writeConsentFile(tmpDir, 'blue_dot');
    const brandDir = join(tmpDir, 'config', 'blue_dot', 'ka-dhwd', 'schemas', 'aggregator');
    mkdirSync(brandDir, { recursive: true });
    writeFileSync(
      join(brandDir, 'consent.json'),
      JSON.stringify({
        audiences: { org: { documents: { terms: makeAudience().documents.terms } } },
      }),
      'utf8',
    );
    writeTranslation(
      tmpDir,
      'kn',
      {
        audiences: {
          org: {
            documents: {
              terms: { '1': { title: 'ನೆಟ್‌ವರ್ಕ್', content: 'a' } },
              privacy: { '1': { title: 'ಗೌಪ್ಯತೆ', content: 'b' } },
            },
          },
        },
      },
      'blue_dot',
    );
    expect(await loadConsentTranslation('blue_dot', 'kn', 'ka-dhwd', tmpDir)).toEqual({
      audiences: {
        org: { documents: { privacy: { '1': { title: 'ಗೌಪ್ಯತೆ', content: 'b' } } } },
      },
    });
  });

  it('returns null for English, a malformed code, or no file', async () => {
    writeConsentFile(tmpDir, 'blue_dot');
    writeTranslation(tmpDir, 'hi', terms('शर्तें'), 'blue_dot');
    expect(await loadConsentTranslation('blue_dot', 'en', undefined, tmpDir)).toBeNull();
    expect(await loadConsentTranslation('blue_dot', '../hi', undefined, tmpDir)).toBeNull();
    expect(await loadConsentTranslation('blue_dot', 'mr', undefined, tmpDir)).toBeNull();
  });

  it('throws a ConfigError for a file that is not JSON', async () => {
    writeConsentFile(tmpDir, 'blue_dot');
    const dir = join(tmpDir, 'config', 'blue_dot', 'schemas', 'aggregator', 'locales');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'consent.hi.json'), '{ nope', 'utf8');
    await expect(
      loadConsentTranslation('blue_dot', 'hi', undefined, tmpDir),
    ).rejects.toBeInstanceOf(ConfigError);
  });
});
