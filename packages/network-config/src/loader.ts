/**
 * File and HTTP network-config loader for the api and worker.
 *
 * Reads `aggregator.config.yaml` from disk, fetches the upstream
 * signalstack `network.json` over HTTPS, derives identity selectors, and
 * builds one {@link ResolvedNetworkConfig}. A last-known-good cache lets
 * the aggregator start when the upstream is briefly unavailable.
 *
 * @module @aggregator-dpg/network-config/loader
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { parse as parseYaml } from 'yaml';
import { UpstreamError, errorMessage, toError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';

import { dropVoiceBotsOutsideNetwork, sanitiseVoiceBots } from './voice-bots.js';
import {
  AggregatorYamlSchema,
  BrandAttributionSchema,
  BrandLogoSchema,
  BrandPaletteSchema,
  BrandTypographySchema,
  NetworkConfigLoaderBase,
  NetworkFeatureConfigSchema,
  ParticipantConsentDocSchema,
  SignalstackNetworkSchema,
  type AggregatorYaml,
  type NetworkConfigError,
  type NetworkConfigWarning,
  type NetworkFeatureConfig,
  type ParticipantConsentDoc,
  type ResolvedDomain,
  type ResolvedNetworkConfig,
  type SignalstackNetwork,
} from './interface.js';
import { sniffIdentitySelectors } from './sniffer.js';
import { applyUrlRule } from './uri-fields.js';
import {
  ConsentLocaleFileSchema,
  NetworkLanguagesSchema,
  NetworkLocaleFileSchema,
  buildEnglishLabels,
  localeFileLabels,
  mergeLabels,
  type ConsentLocaleFile,
  type LabelTree,
} from './labels.js';
import { resolveConsentSourceOverride, resolveNetworkSourceOverride } from './paths.js';

/**
 * Shape of the sibling `brand.json` file.
 *
 * Internal. Callers read the merged result on `ResolvedNetworkConfig.aggregator.brand`.
 */
const BrandJsonSchema = z.object({
  brand: z
    .object({
      name: z.string().optional(),
      wordmark: z.string().optional(),
      seededBy: z.string().optional(),
      strapline: z.string().optional(),
    })
    .optional(),
  logo: BrandLogoSchema.optional(),
  attribution: z.array(BrandAttributionSchema).optional(),
  colours: BrandPaletteSchema.optional(),
  typography: BrandTypographySchema.optional(),
});
type BrandJson = z.infer<typeof BrandJsonSchema>;

export interface FileNetworkConfigLoaderOptions {
  /** Absolute path to the aggregator YAML config. */
  configPath: string;
  /**
   * Directory for the last-known-good fetched files.
   *
   * Written on a successful fetch and read when the fetch fails. Unset disables the cache.
   */
  cacheDir?: string;
  /** Fetch implementation. Tests inject a stub. */
  fetchImpl?: typeof fetch;
  /** Per-request fetch timeout in milliseconds. */
  fetchTimeoutMs?: number;
  /**
   * Replaces the YAML `aggregator.network.source` URL.
   *
   * Defaults to `AGGREGATOR_NETWORK_SOURCE` (see {@link resolveNetworkSourceOverride}).
   * A malformed URL fails `load()` with `CONFIG_PARSE_FAILED`.
   */
  networkSourceOverride?: string;
  /**
   * Replaces the YAML `aggregator.network.consent_source` URL.
   *
   * Defaults to `AGGREGATOR_PARTICIPANT_CONSENT_SOURCE` (see {@link resolveConsentSourceOverride}).
   * A malformed URL fails `load()` with `CONFIG_PARSE_FAILED`.
   */
  consentSourceOverride?: string;
}

/**
 * Validates an env URL override.
 *
 * @returns The URL, `undefined` when the override is not set, or an error naming the env var.
 */
function checkedUrlOverride(
  value: string | undefined,
  envName: string,
): Result<string | undefined, NetworkConfigError> {
  if (value === undefined) return ok(undefined);
  const checked = z.url().safeParse(value);
  if (checked.success) return ok(checked.data);
  return err({ code: 'CONFIG_PARSE_FAILED', message: `${envName} is not a valid URL: "${value}"` });
}

export class FileNetworkConfigLoader extends NetworkConfigLoaderBase {
  private cached: ResolvedNetworkConfig | null = null;
  private readonly opts: Required<
    Pick<FileNetworkConfigLoaderOptions, 'configPath' | 'fetchTimeoutMs'>
  > &
    Pick<
      FileNetworkConfigLoaderOptions,
      'cacheDir' | 'fetchImpl' | 'networkSourceOverride' | 'consentSourceOverride'
    >;

  constructor(opts: FileNetworkConfigLoaderOptions) {
    super();
    const sourceOverride = opts.networkSourceOverride ?? resolveNetworkSourceOverride();
    const consentOverride = opts.consentSourceOverride ?? resolveConsentSourceOverride();
    this.opts = {
      configPath: opts.configPath,
      fetchTimeoutMs: opts.fetchTimeoutMs ?? 5000,
      ...(opts.cacheDir ? { cacheDir: opts.cacheDir } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(sourceOverride ? { networkSourceOverride: sourceOverride } : {}),
      ...(consentOverride ? { consentSourceOverride: consentOverride } : {}),
    };
  }

  async load(): Promise<Result<ResolvedNetworkConfig, BaseError | NetworkConfigError>> {
    if (this.cached) return ok(this.cached);

    const read = await this.readYaml();
    if (!read.success) return err(read.error);
    const { yaml, warnings: yamlWarnings } = read.value;

    // The env override replaces the YAML source, so the resolved config and the
    // fetch use the same URL. A malformed URL is an error, not a fallback.
    const override = checkedUrlOverride(
      this.opts.networkSourceOverride,
      'AGGREGATOR_NETWORK_SOURCE',
    );
    if (!override.success) return err(override.error);
    if (override.value) yaml.aggregator.network.source = override.value;

    // Either the YAML or the env override must provide a URL.
    const source = yaml.aggregator.network.source;
    if (!source) {
      return err({
        code: 'CONFIG_PARSE_FAILED',
        message:
          'no network.json source configured — set AGGREGATOR_NETWORK_SOURCE or ' +
          '`aggregator.network.source` in aggregator.config.yaml',
      });
    }

    const network = await this.fetchNetwork(source);
    if (!network.success) return err(network.error);

    const resolved = resolveDomains(yaml, network.value, yamlWarnings);
    if (!resolved.success) return err(resolved.error);

    const features = await this.fetchFeatureConfig(featureConfigUrl(source));
    if (!features.success) return err(features.error);
    if (features.value) resolved.value.features = features.value;

    // Network labels in every language the network offers. Never fails boot:
    // a missing or bad translation falls back to English.
    const labels = await this.loadLabels(source, network.value.network);
    resolved.value.labels = labels.labels;
    resolved.value.labelsDefaultLocale = labels.defaultLocale;
    if (labels.warnings.length > 0) {
      resolved.value.warnings = [...(resolved.value.warnings ?? []), ...labels.warnings];
    }

    // Participant consent is fetched like network.json, but a fetch failure is
    // not fatal: `participantConsent` stays undefined and the web app uses its
    // on-disk copy. A malformed override URL is still an error.
    const consentOverride = checkedUrlOverride(
      this.opts.consentSourceOverride,
      'AGGREGATOR_PARTICIPANT_CONSENT_SOURCE',
    );
    if (!consentOverride.success) return err(consentOverride.error);
    if (consentOverride.value) yaml.aggregator.network.consent_source = consentOverride.value;
    const consentSource = yaml.aggregator.network.consent_source;
    if (consentSource) {
      const consent = await this.fetchConsent(consentSource);
      if (consent) {
        resolved.value.participantConsent = consent;
        const consentLabels = await this.loadConsentLabels(consentSource, labels.languages);
        if (Object.keys(consentLabels.files).length > 0) {
          resolved.value.participantConsentLabels = consentLabels.files;
        }
        if (consentLabels.warnings.length > 0) {
          resolved.value.warnings = [...(resolved.value.warnings ?? []), ...consentLabels.warnings];
        }
      }
    }

    this.cached = resolved.value;
    return ok(resolved.value);
  }

  // ─── YAML ──────────────────────────────────────────────────────────────────

  private async readYaml(): Promise<Result<ParsedYaml, NetworkConfigError>> {
    let raw: string;
    try {
      raw = await fs.readFile(this.opts.configPath, 'utf8');
    } catch (e) {
      return err({
        code: 'CONFIG_FILE_MISSING',
        message: `aggregator config not found at ${this.opts.configPath}: ${errorMessage(e)}`,
      });
    }
    let parsed: unknown;
    try {
      parsed = parseYaml(raw);
    } catch (e) {
      return err({
        code: 'CONFIG_PARSE_FAILED',
        message: `YAML parse failed: ${errorMessage(e)}`,
        cause: toError(e),
      });
    }
    const sanitised = sanitiseVoiceBots(parsed);
    const validated = AggregatorYamlSchema.safeParse(sanitised.value);
    if (!validated.success) {
      return err({
        code: 'CONFIG_PARSE_FAILED',
        message: `aggregator.config.yaml failed schema validation: ${validated.error.message}`,
      });
    }
    const merged = await this.mergeBrandJson(validated.data);
    if (!merged.success) return err(merged.error);
    return ok({ yaml: merged.value, warnings: sanitised.warnings });
  }

  /**
   * Merges a sibling `brand.json` into the parsed YAML brand block.
   *
   * A missing file is fine. An invalid file returns `CONFIG_PARSE_FAILED`.
   *
   * @param yaml - The validated aggregator config.
   * @returns The config with brand tokens merged in, or a parse error.
   */
  private async mergeBrandJson(
    yaml: AggregatorYaml,
  ): Promise<Result<AggregatorYaml, NetworkConfigError>> {
    const brandPath = path.join(path.dirname(this.opts.configPath), 'brand.json');
    let raw: string;
    try {
      raw = await fs.readFile(brandPath, 'utf8');
    } catch {
      // brand.json is optional.
      return ok(yaml);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return err({
        code: 'CONFIG_PARSE_FAILED',
        message: `brand.json at ${brandPath} is not valid JSON: ${errorMessage(e)}`,
        cause: toError(e),
      });
    }
    const validated = BrandJsonSchema.safeParse(parsed);
    if (!validated.success) {
      return err({
        code: 'CONFIG_PARSE_FAILED',
        message: `brand.json failed schema validation: ${validated.error.message}`,
      });
    }
    return ok(applyBrandJson(yaml, validated.data));
  }

  // ─── network.json ──────────────────────────────────────────────────────────

  private async fetchNetwork(
    url: string,
  ): Promise<Result<CheckedNetwork, BaseError | NetworkConfigError>> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.fetchTimeoutMs);
    try {
      const res = await fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        return this.recoverFromCache(url, `signalstack network.json fetch returned ${res.status}`);
      }
      const payload: unknown = await res.json();
      const checked = validateNetwork(payload);
      if (!checked.success) {
        return this.recoverFromCache(url, checked.error.message);
      }
      // The payload is cached as sent and re-checked on read, so a cache-served
      // load reports the same dropped blocks.
      await this.writeCacheFile(url, 'network', payload);
      return ok(checked.value);
    } catch (e) {
      return this.recoverFromCache(url, `network fetch transport failure: ${errorMessage(e)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  private async recoverFromCache(
    url: string,
    upstreamReason: string,
  ): Promise<Result<CheckedNetwork, BaseError | NetworkConfigError>> {
    const cachePath = this.cachePath(url);
    if (!cachePath) {
      return err(
        new UpstreamError(`${upstreamReason}; no cache configured`, {
          code: 'NETWORK_FETCH_FAILED',
        }),
      );
    }
    let cached: unknown;
    try {
      cached = JSON.parse(await fs.readFile(cachePath, 'utf8'));
    } catch (e) {
      return err(
        new UpstreamError(`${upstreamReason}; cache miss at ${cachePath}`, {
          cause: toError(e),
          code: 'NETWORK_FETCH_FAILED',
        }),
      );
    }
    const checked = validateNetwork(cached);
    if (!checked.success) {
      return err(
        new UpstreamError(
          `${upstreamReason}; cached network.json at ${cachePath} is invalid: ${checked.error.message}`,
          { code: 'NETWORK_FETCH_FAILED' },
        ),
      );
    }
    return ok(checked.value);
  }

  /**
   * Writes a fetched payload to its last-known-good cache file, best effort.
   *
   * @param url - Source URL; sets the file name.
   * @param kind - Selects the file name suffix.
   * @param payload - The data to write.
   */
  private async writeCacheFile(url: string, kind: CacheKind, payload: unknown): Promise<void> {
    const cachePath = this.cachePath(url, kind);
    if (!cachePath) return;
    try {
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.writeFile(cachePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Best effort. The next boot fetches again.
    }
  }

  private cachePath(url: string, kind: CacheKind = 'network'): string | null {
    if (!this.opts.cacheDir) return null;
    // One file per source URL, so deployments sharing a host do not collide.
    const safe = url.replace(/[^a-z0-9]/gi, '_').slice(0, 200);
    return path.join(this.opts.cacheDir, `${safe}.${kind}.json`);
  }

  /**
   * Fetches the `config.json` beside `network.json`, falling back to the cache.
   *
   * @param url - The `config.json` URL.
   * @returns The config, `null` when the file does not exist, or an error when it is malformed or unreachable with no cached copy.
   */
  private async fetchFeatureConfig(
    url: string,
  ): Promise<Result<NetworkFeatureConfig | null, BaseError | NetworkConfigError>> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.fetchTimeoutMs);
    let payload: unknown;
    try {
      const res = await fetchImpl(url, { signal: controller.signal });
      if (res.status === 404) return ok(null);
      if (!res.ok)
        return this.recoverFeatureConfigFromCache(url, `config.json fetch returned ${res.status}`);
      payload = await res.json();
    } catch (e) {
      return this.recoverFeatureConfigFromCache(
        url,
        `config.json fetch failed: ${errorMessage(e)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    const checked = validateFeatureConfig(payload);
    if (checked.success) await this.writeCacheFile(url, 'config', payload);
    return checked;
  }

  private async recoverFeatureConfigFromCache(
    url: string,
    upstreamReason: string,
  ): Promise<Result<NetworkFeatureConfig, BaseError | NetworkConfigError>> {
    const cachePath = this.cachePath(url, 'config');
    if (!cachePath) {
      return err(
        new UpstreamError(`${upstreamReason}; no cache configured`, {
          code: 'NETWORK_FETCH_FAILED',
        }),
      );
    }
    let cached: unknown;
    try {
      cached = JSON.parse(await fs.readFile(cachePath, 'utf8'));
    } catch (e) {
      return err(
        new UpstreamError(`${upstreamReason}; cache miss at ${cachePath}`, {
          cause: toError(e),
          code: 'NETWORK_FETCH_FAILED',
        }),
      );
    }
    return validateFeatureConfig(cached);
  }

  // ─── network labels (locales/<lang>.json) ──────────────────────────────────

  /**
   * Builds the network's labels: its own language (`languages.default`, `en`
   * when there is no block) from `network.json`, and each other language in
   * `languages.supported` laid over it from `locales/<lang>.json` beside
   * `network.json` (signals-dpg#809). The files are fetched in parallel.
   *
   * Never fails boot: a missing file means that language shows the default
   * text, an unreachable one falls back to its cached copy, and an invalid or
   * unreachable-without-cache one is skipped with a warning.
   *
   * @param source - The `network.json` URL.
   * @param network - The parsed `network.json`.
   * @returns Labels per language, the network's own language, the other languages offered, and any warnings.
   */
  private async loadLabels(
    source: string,
    network: SignalstackNetwork,
  ): Promise<{
    labels: Record<string, LabelTree>;
    defaultLocale: string;
    languages: string[];
    warnings: NetworkConfigWarning[];
  }> {
    const warnings: NetworkConfigWarning[] = [];
    const block = network['languages'];
    const parsed = block === undefined ? undefined : NetworkLanguagesSchema.safeParse(block);
    if (parsed && !parsed.success) {
      warnings.push({
        path: 'languages',
        code: 'MALFORMED_BLOCK_DROPPED',
        reason: parsed.error.issues[0]?.message ?? 'invalid',
      });
    }
    const languages = parsed?.success ? parsed.data : { default: 'en', supported: ['en'] };
    // network.json is written in the network's own language.
    const base = buildEnglishLabels(network);
    const labels: Record<string, LabelTree> = { [languages.default]: base };
    const others = languages.supported.filter((locale) => locale !== languages.default);
    const files = await Promise.all(
      others.map(async (locale) => ({
        locale,
        file: await this.fetchLocale(
          new URL(`locales/${locale}.json`, source).toString(),
          NetworkLocaleFileSchema,
        ),
      })),
    );
    for (const { locale, file } of files) {
      if (file.kind === 'found') {
        labels[locale] = mergeLabels(base, localeFileLabels(file.file));
      } else if (file.kind !== 'missing') {
        warnings.push({
          path: `locales/${locale}.json`,
          code: 'LOCALE_FILE_DROPPED',
          reason: file.kind === 'invalid' ? file.reason : 'unreachable, and no cached copy',
        });
      }
    }
    return { labels, defaultLocale: languages.default, languages: others, warnings };
  }

  /**
   * Loads `locales/consent.<lang>.json` beside the participant `consent.json`
   * for each other language the network offers (signals-dpg#1277), in
   * parallel. Same rules as {@link loadLabels}: never fails boot.
   *
   * @param consentSource - The participant `consent.json` URL.
   * @param languages - The languages to load, other than the network's own.
   * @returns The consent translations per language, and any warnings.
   */
  private async loadConsentLabels(
    consentSource: string,
    languages: readonly string[],
  ): Promise<{ files: Record<string, ConsentLocaleFile>; warnings: NetworkConfigWarning[] }> {
    const files: Record<string, ConsentLocaleFile> = {};
    const warnings: NetworkConfigWarning[] = [];
    const fetched = await Promise.all(
      languages.map(async (locale) => ({
        locale,
        file: await this.fetchLocale(
          new URL(`locales/consent.${locale}.json`, consentSource).toString(),
          ConsentLocaleFileSchema,
        ),
      })),
    );
    for (const { locale, file } of fetched) {
      if (file.kind === 'found') {
        files[locale] = file.file;
      } else if (file.kind !== 'missing') {
        warnings.push({
          path: `locales/consent.${locale}.json`,
          code: 'LOCALE_FILE_DROPPED',
          reason: file.kind === 'invalid' ? file.reason : 'unreachable, and no cached copy',
        });
      }
    }
    return { files, warnings };
  }

  /**
   * Fetches and validates one locale file, with timeout, one retry and cache.
   *
   * @param url - The locale file URL.
   * @param schema - The file's schema.
   * @returns `found`; `missing` on 404; `invalid` with the reason when it is not valid JSON or not the schema's shape; `unreachable` when it cannot be fetched and there is no cached copy.
   */
  private async fetchLocale<T>(url: string, schema: z.ZodType<T>): Promise<LocaleFetch<T>> {
    const res = await this.fetchLocaleBody(url);
    if (res?.status === 404) return { kind: 'missing' };
    if (!res || res.status < 200 || res.status >= 300) {
      return this.recoverLocaleFromCache(url, schema);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(res.body);
    } catch (e) {
      return { kind: 'invalid', reason: `not valid JSON: ${errorMessage(e)}` };
    }
    const checked = checkLocaleFile(payload, schema);
    if (checked.kind === 'found') await this.writeCacheFile(url, 'locale', payload);
    return checked;
  }

  /**
   * GETs a locale file, retrying once with a short backoff on a timeout, a
   * network error, a 429 or a 5xx.
   *
   * @param url - The locale file URL.
   * @returns The status and body, or null when every attempt failed to connect.
   */
  private async fetchLocaleBody(url: string): Promise<{ status: number; body: string } | null> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    for (let attempt = 1; attempt <= LOCALE_FETCH_ATTEMPTS; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.opts.fetchTimeoutMs);
      try {
        const res = await fetchImpl(url, { signal: controller.signal });
        const transient = res.status === 429 || res.status >= 500;
        if (!transient || attempt === LOCALE_FETCH_ATTEMPTS) {
          return { status: res.status, body: await res.text() };
        }
      } catch {
        // A timeout or connection error: try again, then the caller uses the cache.
        if (attempt === LOCALE_FETCH_ATTEMPTS) return null;
      } finally {
        clearTimeout(timer);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCALE_RETRY_BACKOFF_MS * attempt));
    }
    return null;
  }

  private async recoverLocaleFromCache<T>(
    url: string,
    schema: z.ZodType<T>,
  ): Promise<LocaleFetch<T>> {
    const cachePath = this.cachePath(url, 'locale');
    if (!cachePath) return { kind: 'unreachable' };
    let cached: string;
    try {
      cached = await fs.readFile(cachePath, 'utf8');
    } catch {
      // No cached copy yet: the caller warns that the file was unreachable.
      return { kind: 'unreachable' };
    }
    try {
      return checkLocaleFile(JSON.parse(cached), schema);
    } catch (e) {
      return { kind: 'invalid', reason: `cached copy is not valid JSON: ${errorMessage(e)}` };
    }
  }

  // ─── participant consent.json ───────────────────────────────────────────────

  /**
   * Fetches and validates the participant `consent.json`, with timeout and cache.
   *
   * Never fails boot.
   *
   * @param url - The consent document URL.
   * @returns The document, or null on failure with no cached copy.
   */
  private async fetchConsent(url: string): Promise<ParticipantConsentDoc | null> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.fetchTimeoutMs);
    try {
      const res = await fetchImpl(url, { signal: controller.signal });
      if (!res.ok) return this.recoverConsentFromCache(url);
      const checked = ParticipantConsentDocSchema.safeParse(await res.json());
      if (!checked.success) return this.recoverConsentFromCache(url);
      await this.writeCacheFile(url, 'consent', checked.data);
      return checked.data;
    } catch {
      return this.recoverConsentFromCache(url);
    } finally {
      clearTimeout(timer);
    }
  }

  private async recoverConsentFromCache(url: string): Promise<ParticipantConsentDoc | null> {
    const cachePath = this.cachePath(url, 'consent');
    if (!cachePath) return null;
    try {
      const parsed = ParticipantConsentDocSchema.safeParse(
        JSON.parse(await fs.readFile(cachePath, 'utf8')),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}

// ─── Resolution ──────────────────────────────────────────────────────────────

/** Which fetched file a cache entry holds. */
type CacheKind = 'network' | 'consent' | 'config' | 'locale';

/** How many times a locale file is requested before falling back to the cache. */
const LOCALE_FETCH_ATTEMPTS = 2;
/** Wait before a locale fetch retry, multiplied by the attempt number. */
const LOCALE_RETRY_BACKOFF_MS = 250;

/** Outcome of fetching one locale file. */
type LocaleFetch<T> =
  | { kind: 'found'; file: T }
  | { kind: 'missing' }
  | { kind: 'unreachable' }
  | { kind: 'invalid'; reason: string };

/**
 * Checks a locale file payload against its schema.
 *
 * @param payload - The parsed JSON body.
 * @param schema - The file's schema.
 */
function checkLocaleFile<T>(payload: unknown, schema: z.ZodType<T>): LocaleFetch<T> {
  const parsed = schema.safeParse(payload);
  if (parsed.success) return { kind: 'found', file: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    kind: 'invalid',
    reason: `${issue?.message ?? 'invalid'} at ${issue?.path.join('.') ?? ''}`,
  };
}

/**
 * Returns the URL of the `config.json` beside a `network.json` URL.
 *
 * @param networkUrl - The `network.json` source URL.
 */
export function featureConfigUrl(networkUrl: string): string {
  return new URL('config.json', networkUrl).toString();
}

/**
 * Checks a `config.json` payload against {@link NetworkFeatureConfigSchema}.
 *
 * @param payload - The parsed JSON body.
 * @returns The config, or `FEATURE_CONFIG_INVALID` naming the first problem.
 */
function validateFeatureConfig(payload: unknown): Result<NetworkFeatureConfig, NetworkConfigError> {
  const parsed = NetworkFeatureConfigSchema.safeParse(payload);
  if (parsed.success) return ok(parsed.data);
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? ` (at ${issue.path.join('.')})` : '';
  return err({
    code: 'FEATURE_CONFIG_INVALID',
    message: `config.json is invalid: ${issue?.message ?? 'unknown problem'}${where}`,
  });
}

/** A validated aggregator config and the voice-bot entries dropped from it. */
interface ParsedYaml {
  yaml: AggregatorYaml;
  warnings: NetworkConfigWarning[];
}

/** A validated network and the optional parts dropped while validating it. */
interface CheckedNetwork {
  network: SignalstackNetwork;
  warnings: NetworkConfigWarning[];
}

/**
 * Reads the optional blocks as sent, before validation drops any of them.
 *
 * Every field is `unknown`, so this parse succeeds for any payload that passed
 * {@link SignalstackNetworkSchema}.
 */
const RawOptionalBlocksSchema = z.object({
  display_name: z.unknown().optional(),
  description: z.unknown().optional(),
  dashboard_buckets: z.unknown().optional(),
  domains: z.array(
    z.object({
      description: z.unknown().optional(),
      dashboard_tiles: z.unknown().optional(),
      status_rules: z.unknown().optional(),
      guardian_consent_required: z.unknown().optional(),
      go_live_required: z.unknown().optional(),
    }),
  ),
});

/** The bucket label maps as sent, used to count dropped labels. */
const RawBucketMapsSchema = z.object({
  by_status: z.record(z.string(), z.unknown()).optional().catch(undefined),
  by_initiated_action_status: z.record(z.string(), z.unknown()).optional().catch(undefined),
  by_received_action_status: z.record(z.string(), z.unknown()).optional().catch(undefined),
});

/**
 * Checks a `network.json` payload against {@link SignalstackNetworkSchema}.
 *
 * @param payload - The parsed JSON body, from the upstream or the cache.
 * @returns The parsed network with warnings for dropped blocks, or
 *   `NETWORK_PARSE_FAILED` naming the first problem.
 */
function validateNetwork(payload: unknown): Result<CheckedNetwork, NetworkConfigError> {
  const parsed = SignalstackNetworkSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? ` (at ${issue.path.join('.')})` : '';
    return err({
      code: 'NETWORK_PARSE_FAILED',
      message: `${issue?.message ?? 'network.json is invalid'}${where}`,
    });
  }
  return ok({ network: parsed.data, warnings: droppedBlocks(payload, parsed.data) });
}

/**
 * Lists the optional blocks present in the payload that validation dropped.
 *
 * @param payload - The payload as sent.
 * @param network - The same payload after validation.
 */
function droppedBlocks(payload: unknown, network: SignalstackNetwork): NetworkConfigWarning[] {
  const raw = RawOptionalBlocksSchema.safeParse(payload);
  if (!raw.success) return [];
  const warnings: NetworkConfigWarning[] = [];
  const dropped = (path: string, sent: unknown, kept: unknown): void => {
    if (sent !== undefined && kept === undefined) {
      warnings.push({ path, code: 'MALFORMED_BLOCK_DROPPED' });
    }
  };
  raw.data.domains.forEach((sent, i) => {
    const kept = network.domains[i];
    if (!kept) return;
    dropped(`domains.${i}.description`, sent.description, kept.description);
    dropped(`domains.${i}.dashboard_tiles`, sent.dashboard_tiles, kept.dashboard_tiles);
    dropped(`domains.${i}.status_rules`, sent.status_rules, kept.status_rules);
    dropped(
      `domains.${i}.guardian_consent_required`,
      sent.guardian_consent_required,
      kept.guardian_consent_required,
    );
    dropped(`domains.${i}.go_live_required`, sent.go_live_required, kept.go_live_required);
    if (
      Array.isArray(sent.go_live_required) &&
      kept.go_live_required !== undefined &&
      kept.go_live_required.length < sent.go_live_required.length
    ) {
      warnings.push({ path: `domains.${i}.go_live_required`, code: 'NON_STRING_ENTRIES_DROPPED' });
    }
  });
  dropped('display_name', raw.data.display_name, network.display_name);
  dropped('description', raw.data.description, network.description);
  dropped('dashboard_buckets', raw.data.dashboard_buckets, network.dashboard_buckets);
  const sentBuckets = RawBucketMapsSchema.safeParse(raw.data.dashboard_buckets);
  const keptBuckets = network.dashboard_buckets;
  if (sentBuckets.success && keptBuckets) {
    for (const key of [
      'by_status',
      'by_initiated_action_status',
      'by_received_action_status',
    ] as const) {
      const sent = sentBuckets.data[key];
      const kept = keptBuckets[key];
      if (sent && kept && Object.keys(kept).length < Object.keys(sent).length) {
        warnings.push({ path: `dashboard_buckets.${key}`, code: 'NON_STRING_ENTRIES_DROPPED' });
      }
    }
  }
  return warnings;
}

function resolveDomains(
  yaml: AggregatorYaml,
  { network, warnings: networkWarnings }: CheckedNetwork,
  yamlWarnings: NetworkConfigWarning[],
): Result<ResolvedNetworkConfig, NetworkConfigError> {
  const overrides = yaml.aggregator.network.field_overrides ?? {};
  const labels = yaml.aggregator.domain_labels ?? {};
  const domains: Record<string, ResolvedDomain> = {};
  const order: string[] = [];

  for (const d of network.domains) {
    // The first item type is the domain's default.
    const [first] = Object.entries(d.item_schemas);
    if (!first) {
      return err({
        code: 'DOMAIN_RESOLUTION_FAILED',
        message: `domain ${d.id} has no item_schemas`,
      });
    }
    const [itemType, itemSchema] = first;
    // Link fields get Signals' URL rule here, once, so the registration form,
    // the public submit route and the bulk worker all validate them exactly as
    // Signals will on the push.
    const schema = applyUrlRule(itemSchema);
    const identity = overrides[d.id] ?? sniffIdentitySelectors(schema);
    if (!identity) {
      return err({
        code: 'DOMAIN_RESOLUTION_FAILED',
        message: `could not resolve identity selectors for domain '${d.id}' — add field_overrides.${d.id} to aggregator.config.yaml`,
      });
    }
    const tabLabel = labels[d.id]?.tab_label ?? titleCase(d.id);
    const singular = labels[d.id]?.singular ?? titleCase(d.id);
    const plural = labels[d.id]?.plural ?? `${singular}s`;
    domains[d.id] = {
      id: d.id,
      label: tabLabel,
      pluralLabel: plural,
      singularLabel: singular,
      itemType,
      schema,
      identity,
      // Missing keys default to off: no consent step and no birth year.
      guardianConsentRequired: d.guardian_consent_required === true,
      goLiveRequired: d.go_live_required ?? [],
      ...(d.dashboard_tiles !== undefined ? { dashboardTiles: d.dashboard_tiles } : {}),
      ...(d.status_rules !== undefined ? { statusRules: d.status_rules } : {}),
    };
    order.push(d.id);
  }

  const warnings = [
    ...networkWarnings,
    ...yamlWarnings,
    ...dropVoiceBotsOutsideNetwork(yaml.aggregator, new Set(order)),
  ];

  return ok({
    aggregator: yaml.aggregator,
    network,
    domains,
    domainIds: order,
    ...(network.dashboard_buckets !== undefined
      ? { dashboardBuckets: network.dashboard_buckets }
      : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  });
}

/**
 * Copies design tokens from `brand.json` onto the YAML brand block.
 *
 * Sets `palette`, `typography`, `logo`, `attribution` and `strapline`. Flat
 * YAML fields such as `primary_color` are not changed.
 */
function applyBrandJson(yaml: AggregatorYaml, brand: BrandJson): AggregatorYaml {
  return {
    ...yaml,
    aggregator: {
      ...yaml.aggregator,
      brand: {
        ...yaml.aggregator.brand,
        ...(brand.colours ? { palette: brand.colours } : {}),
        ...(brand.typography ? { typography: brand.typography } : {}),
        ...(brand.logo ? { logo: brand.logo } : {}),
        ...(brand.attribution ? { attribution: brand.attribution } : {}),
        ...(brand.brand?.strapline ? { strapline: brand.brand.strapline } : {}),
      },
    },
  };
}

function titleCase(s: string): string {
  return s
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}
