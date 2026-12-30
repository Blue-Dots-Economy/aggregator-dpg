import { describe, it, expect } from 'vitest';
import {
  ConsentLocaleFileSchema,
  localiseConsent,
  buildEnglishLabels,
  localeFileLabels,
  localiseSchema,
  mergeLabels,
  pickLabelLocale,
  NetworkLanguagesSchema,
  NetworkLocaleFileSchema,
} from '../labels.js';

const SCHEMA = {
  title: 'Seeker profile',
  'x-form-layout': { sections: [{ title: 'Personal Details', fields: ['name', 'gender'] }] },
  properties: {
    name: { type: 'string', title: 'Full Name', placeholder: 'Your name' },
    gender: { type: 'string', title: 'Gender', enum: ['Male', 'Female'] },
    languages: {
      type: 'array',
      title: 'Languages',
      items: { type: 'string', enum: ['Hindi', 'Kannada'] },
    },
    address: {
      type: 'object',
      title: 'Address',
      properties: { city: { type: 'string', title: 'City' } },
    },
  },
};

const NETWORK = {
  id: 'blue_dot',
  display_name: 'Blue Dot',
  domains: [{ id: 'seeker', label: 'Seeker', item_schemas: { 'profile_1.0': SCHEMA } }],
};

describe('buildEnglishLabels', () => {
  it('reads titles, sections, options and domain names from network.json', () => {
    const labels = buildEnglishLabels(NETWORK);
    expect(labels['network']).toEqual({ display_name: 'Blue Dot' });
    expect(labels['domains']).toEqual({ seeker: { label: 'Seeker' } });
    const schema = (labels['schemas'] as Record<string, unknown>)['seeker/profile_1.0'];
    expect(schema).toMatchObject({
      title: 'Seeker profile',
      sections: { 'Personal Details': 'Personal Details' },
      properties: {
        name: { title: 'Full Name', placeholder: 'Your name' },
        gender: { title: 'Gender', enum: { Male: 'Male', Female: 'Female' } },
        languages: { title: 'Languages', items: { enum: { Hindi: 'Hindi', Kannada: 'Kannada' } } },
        address: { title: 'Address', properties: { city: { title: 'City' } } },
      },
    });
  });

  it('uses enumNames only when they name every option', () => {
    const labels = buildEnglishLabels({
      domains: [
        {
          id: 'd',
          item_schemas: {
            s: {
              properties: {
                full: { enum: ['a', 'b'], enumNames: ['Alpha', 'Beta'] },
                short: { enum: ['a', 'b'], enumNames: ['Alpha'] },
              },
            },
          },
        },
      ],
    });
    const props = (labels['schemas'] as never)['d/s']['properties'];
    expect(props.full.enum).toEqual({ a: 'Alpha', b: 'Beta' });
    expect(props.short.enum).toEqual({ a: 'a', b: 'b' });
  });
});

describe('mergeLabels', () => {
  it('takes translations, keeps English where one is missing or blank, and drops stale keys', () => {
    const merged = mergeLabels(
      { title: 'Gender', enum: { Male: 'Male', Female: 'Female' } },
      { title: 'लिंग', enum: { Male: 'पुरुष', Female: '  ' }, removed: 'पुराना' },
    );
    expect(merged).toEqual({ title: 'लिंग', enum: { Male: 'पुरुष', Female: 'Female' } });
  });
});

describe('locale file', () => {
  it('drops _review from what users see', () => {
    const file = NetworkLocaleFileSchema.parse({
      _review: { pending: ['/schemas'] },
      network: { display_name: 'ब्लू डॉट' },
    });
    expect(localeFileLabels(file)).toEqual({ network: { display_name: 'ब्लू डॉट' } });
  });

  it('refuses a languages block whose default is not supported', () => {
    expect(NetworkLanguagesSchema.safeParse({ default: 'en', supported: ['hi'] }).success).toBe(
      false,
    );
  });
});

describe('pickLabelLocale', () => {
  const available = ['en', 'hi', 'kn'];

  it('matches the language part of a tag', () => {
    expect(pickLabelLocale('hi-IN', available)).toBe('hi');
  });

  it('honours q weights and skips languages without labels', () => {
    expect(pickLabelLocale('fr;q=1, kn;q=0.5, hi;q=0.8', available)).toBe('hi');
  });

  it("falls back to the given language, the network's own", () => {
    expect(pickLabelLocale('fr', available, 'hi')).toBe('hi');
  });

  it('falls back to English with no header or no match', () => {
    expect(pickLabelLocale(undefined, available)).toBe('en');
    expect(pickLabelLocale('mr', available)).toBe('en');
  });
});

describe('localiseSchema', () => {
  const hindi = mergeLabels(
    (buildEnglishLabels(NETWORK)['schemas'] as never)['seeker/profile_1.0'],
    {
      title: 'प्रोफ़ाइल',
      sections: { 'Personal Details': 'निजी जानकारी' },
      properties: {
        name: { title: 'पूरा नाम', placeholder: 'आपका नाम' },
        gender: { title: 'लिंग', enum: { Male: 'पुरुष', Female: 'महिला' } },
        languages: { title: 'भाषाएँ', items: { enum: { Hindi: 'हिंदी' } } },
        address: { properties: { city: { title: 'शहर' } } },
      },
    },
  );

  it('replaces the text and returns option labels, keeping stored values', () => {
    const { schema, enumLabels } = localiseSchema(SCHEMA, hindi);
    expect(schema).toMatchObject({
      title: 'प्रोफ़ाइल',
      'x-form-layout': { sections: [{ title: 'निजी जानकारी', fields: ['name', 'gender'] }] },
      properties: {
        name: { title: 'पूरा नाम', placeholder: 'आपका नाम' },
        gender: { title: 'लिंग', enum: ['Male', 'Female'] },
        languages: { title: 'भाषाएँ', items: { enum: ['Hindi', 'Kannada'] } },
        address: { title: 'Address', properties: { city: { title: 'शहर' } } },
      },
    });
    expect(enumLabels).toEqual({
      gender: { Male: 'पुरुष', Female: 'महिला' },
      languages: { Hindi: 'हिंदी', Kannada: 'Kannada' },
    });
  });

  it('never changes the schema it was given', () => {
    const before = structuredClone(SCHEMA);
    localiseSchema(SCHEMA, hindi);
    expect(SCHEMA).toEqual(before);
  });

  it('returns an unchanged copy when there are no labels', () => {
    const { schema, enumLabels } = localiseSchema(SCHEMA, undefined);
    expect(schema).toEqual(SCHEMA);
    expect(schema).not.toBe(SCHEMA);
    expect(enumLabels).toEqual({});
  });
});

describe('localiseConsent (signals-dpg#1277)', () => {
  const CONSENT = {
    documents: {
      terms: {
        current_version: 2,
        versions: [
          { version: 1, title: 'Terms v1', content: 'Old terms' },
          {
            version: 2,
            title: 'Terms',
            content: 'Write to __SUPPORT_EMAIL__',
            effective_from: '2026-08-20',
          },
        ],
      },
      profile_creation: { current_version: 2, versions: [{ version: 2, statement: 'I agree' }] },
    },
  };
  const HINDI = ConsentLocaleFileSchema.parse({
    documents: {
      terms: { '2': { title: 'शर्तें', content: '__SUPPORT_EMAIL__ पर लिखें' } },
      profile_creation: { '2': { statement: 'मैं सहमत हूँ' } },
      privacy: { '2': { title: 'गोपनीयता' } },
    },
  });

  it('translates only the versions the file has, keeping versions and dates', () => {
    const out = localiseConsent(CONSENT, HINDI);
    expect(out.documents.terms.versions).toEqual([
      { version: 1, title: 'Terms v1', content: 'Old terms' },
      {
        version: 2,
        title: 'शर्तें',
        content: '__SUPPORT_EMAIL__ पर लिखें',
        effective_from: '2026-08-20',
      },
    ]);
    expect(out.documents.profile_creation.versions[0]).toEqual({
      version: 2,
      statement: 'मैं सहमत हूँ',
    });
    expect(out.documents).not.toHaveProperty('privacy');
  });

  it('ignores a translation made for another version, and blank text', () => {
    const stale = ConsentLocaleFileSchema.parse({
      documents: { terms: { '3': { title: 'नई शर्तें' }, '2': { content: '  ' } } },
    });
    expect(localiseConsent(CONSENT, stale)).toEqual(CONSENT);
  });

  it('returns an unchanged copy with no translation, never touching the input', () => {
    const before = structuredClone(CONSENT);
    const out = localiseConsent(CONSENT, undefined);
    expect(out).toEqual(CONSENT);
    expect(out).not.toBe(CONSENT);
    localiseConsent(CONSENT, HINDI);
    expect(CONSENT).toEqual(before);
  });
});
