import { describe, it, expect, afterEach } from 'vitest';
import {
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  isSupportedLocale,
  getEnabledLocales,
  parseEnabledLocales,
  resolveLocale,
} from '@/i18n/config';

const ENV_KEY = 'ENABLED_LANGUAGES';
const LEGACY_ENV_KEY = 'NEXT_PUBLIC_ENABLED_LANGUAGES';

afterEach(() => {
  delete process.env[ENV_KEY];
  delete process.env[LEGACY_ENV_KEY];
});

describe('i18n config', () => {
  it('supports en, kn, hi, mr, te, or with en as default', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'kn', 'hi', 'mr', 'te', 'or']);
    expect(DEFAULT_LOCALE).toBe('en');
  });

  it('offers mr, te and or only when ENABLED_LANGUAGES lists them', () => {
    expect(getEnabledLocales()).not.toContain('mr');
    process.env[ENV_KEY] = 'en,mr,te,or';
    expect(getEnabledLocales()).toEqual(['en', 'mr', 'te', 'or']);
  });

  it('resolveLocale ignores a locale the deployment does not offer', () => {
    expect(resolveLocale('mr', 'mr-IN,mr;q=0.9')).toBe('en');
    process.env[ENV_KEY] = 'en,mr';
    expect(resolveLocale('mr', null)).toBe('mr');
  });

  it('isSupportedLocale guards unknown/empty values', () => {
    expect(isSupportedLocale('kn')).toBe(true);
    expect(isSupportedLocale('fr')).toBe(false);
    expect(isSupportedLocale(undefined)).toBe(false);
    expect(isSupportedLocale('')).toBe(false);
  });

  it('getEnabledLocales returns en, kn, hi when env unset', () => {
    expect(getEnabledLocales()).toEqual(['en', 'kn', 'hi']);
  });

  it('getEnabledLocales honours the env list and order, always including en', () => {
    process.env[ENV_KEY] = 'hi,kn';
    expect(getEnabledLocales()).toEqual(['en', 'hi', 'kn']);
  });

  it('getEnabledLocales drops unsupported codes and trims whitespace', () => {
    process.env[ENV_KEY] = 'en, fr , kn';
    expect(getEnabledLocales()).toEqual(['en', 'kn']);
  });

  it('getEnabledLocales drops a language when it is left out of the list', () => {
    // The operator-facing case this whole mechanism exists for.
    process.env[ENV_KEY] = 'en,hi';
    expect(getEnabledLocales()).toEqual(['en', 'hi']);
  });

  it('getEnabledLocales returns en, kn, hi when the env var is empty', () => {
    process.env[ENV_KEY] = '';
    expect(getEnabledLocales()).toEqual(['en', 'kn', 'hi']);
  });

  it('getEnabledLocales ignores NEXT_PUBLIC_ENABLED_LANGUAGES', () => {
    process.env[ENV_KEY] = '';
    process.env[LEGACY_ENV_KEY] = 'en,hi';
    expect(getEnabledLocales()).toEqual(['en', 'kn', 'hi']);
  });

  it('parseEnabledLocales is pure and applies the same rules as the env read', () => {
    expect(parseEnabledLocales('hi,kn')).toEqual(['en', 'hi', 'kn']);
    expect(parseEnabledLocales('kn,kn')).toEqual(['en', 'kn']);
    // All codes unsupported → English only, NOT the full set: the operator did
    // ask for a narrowed list, they just named nothing valid.
    expect(parseEnabledLocales('fr')).toEqual(['en']);
    expect(parseEnabledLocales('')).toEqual(['en', 'kn', 'hi']);
    expect(parseEnabledLocales(undefined)).toEqual(['en', 'kn', 'hi']);
  });

  it('resolveLocale prefers a valid enabled cookie', () => {
    expect(resolveLocale('hi', 'en-US,en;q=0.9')).toBe('hi');
  });

  it('resolveLocale negotiates from Accept-Language when no cookie', () => {
    expect(resolveLocale(undefined, 'kn-IN,kn;q=0.9,en;q=0.8')).toBe('kn');
  });

  it('resolveLocale falls back to default for unknown cookie + header', () => {
    expect(resolveLocale('fr', 'fr-FR,fr;q=0.9')).toBe('en');
  });
});
