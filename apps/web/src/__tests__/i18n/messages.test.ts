import { describe, it, expect } from 'vitest';
import en from '@/i18n/messages/en.json';
import kn from '@/i18n/messages/kn.json';
import hi from '@/i18n/messages/hi.json';
import { SUPPORTED_LOCALES } from '@/i18n/config';

const catalogues = import.meta.glob<Record<string, unknown>>('../../i18n/messages/*.json', {
  eager: true,
  import: 'default',
});
const others = Object.entries(catalogues)
  .map(([path, messages]) => [/([a-z]+)\.json$/.exec(path)?.[1] ?? path, messages] as const)
  .filter(([locale]) => locale !== 'en');

/** Leaf strings of a nested message object, keyed by dotted path. */
function leaves(obj: Record<string, unknown>, prefix = ''): Map<string, unknown> {
  return new Map(
    Object.entries(obj).flatMap(([k, v]) => {
      const path = prefix ? `${prefix}.${k}` : k;
      return v && typeof v === 'object' && !Array.isArray(v)
        ? [...leaves(v as Record<string, unknown>, path)]
        : [[path, v] as const];
    }),
  );
}

/** ICU argument names and rich-text tags in a message, which a translation must keep. */
function structure(text: unknown): string[] {
  const s = String(text);
  // Walk the braces so plural/select branch bodies such as `one {is}` are not read as arguments.
  // A selector whose branches never print `#` only picks wording, which a language without that
  // agreement may drop, so it is left out.
  const args: (string | null)[] = [];
  const stack: { kind: 'arg' | 'choice' | 'body'; at: number; hash: boolean }[] = [];
  for (let i = 0; i < s.length; i++) {
    const top = stack.at(-1);
    const choice = s[i] === '#' ? stack.findLast((f) => f.kind === 'choice') : undefined;
    if (choice) choice.hash = true;
    if (s[i] === '}') {
      const done = stack.pop();
      if (done?.kind === 'choice' && !done.hash) args[done.at] = null;
    }
    if (s[i] !== '{') continue;
    if (top?.kind === 'choice') {
      stack.push({ kind: 'body', at: -1, hash: false });
      continue;
    }
    const m = /^\{\s*(\w+)\s*(?:,\s*(\w+))?/.exec(s.slice(i));
    if (m) args.push(`{${m[1]}}`);
    const isChoice = Boolean(m?.[2] && /^(plural|select|selectordinal)$/.test(m[2]));
    stack.push({ kind: isChoice ? 'choice' : 'arg', at: args.length - 1, hash: false });
  }
  const tags = s.match(/<\/?[a-zA-Z][\w-]*\s*\/?>/g) ?? [];
  return [...args.filter((a): a is string => a !== null), ...tags].sort();
}

/** Recursively collects dotted key paths from a nested message object. */
function keyPaths(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    return v && typeof v === 'object' && !Array.isArray(v)
      ? keyPaths(v as Record<string, unknown>, path)
      : [path];
  });
}

describe('message catalogs', () => {
  const enKeys = keyPaths(en).sort((a, b) => a.localeCompare(b));

  it('en has at least the seed namespaces', () => {
    expect(enKeys).toContain('language.label');
    expect(enKeys).toContain('metadata.title');
  });

  it('has a catalogue for every supported locale', () => {
    expect(others.map(([locale]) => locale).sort()).toEqual(
      SUPPORTED_LOCALES.filter((l) => l !== 'en').sort(),
    );
  });

  it.each(others)('%s has exactly the same keys as en', (_locale, messages) => {
    expect(keyPaths(messages).sort((a, b) => a.localeCompare(b))).toEqual(enKeys);
  });

  it.each(others)('%s keeps every ICU argument and tag of en', (_locale, messages) => {
    const own = leaves(messages);
    const mismatched = [...leaves(en)]
      .filter(([key, text]) => structure(text).join() !== structure(own.get(key)).join())
      .map(([key]) => key);
    expect(mismatched).toEqual([]);
  });

  // Call-back is deferred (#1123): the participant places the call, so no
  // locale may say they can request one.
  it.each([
    ['en', en.registration_mode.voice_or_form.hint, /request a call/i],
    ['hi', hi.registration_mode.voice_or_form.hint, /अनुरोध/],
    ['kn', kn.registration_mode.voice_or_form.hint, /ಕೋರ/],
  ])('%s voice_or_form hint does not promise a call-back', (_locale, hint, forbidden) => {
    expect(hint).not.toMatch(forbidden);
  });
});
