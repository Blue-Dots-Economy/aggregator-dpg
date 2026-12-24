import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CATALOGUE_FILE,
  findDirectories,
  generateForDir,
  generateForSchemasRepo,
  stableJson,
} from '../generate.js';
import { DIRECTORIES, makeConfigRoot, makeSchemasRepo, REPO_CONFIG } from './helpers.js';

/** The fixed contracts: variable names, with `url` and `sensitive` marked. */
const INVITE = ['expiresOn', 'inviteUrl:url:sensitive', 'inviterEmail', 'orgName'];
const SUPPORT = [
  'details:sensitive',
  'email',
  'link:url',
  'name',
  'phone',
  'reference',
  'submittedAt',
  'type',
];
const CONTRACTS: Record<string, string[]> = {
  'aggregator.campaign.message': ['body:sensitive', 'subject'],
  'aggregator.export.ready': [
    'downloadUrl:url:sensitive',
    'expiresAt',
    'exported',
    'orgId',
    'purpose',
    'skipped',
  ],
  'aggregator.invite.coordinator': INVITE,
  'aggregator.invite.coordinator.named': [...INVITE, 'recipientName'],
  'aggregator.invite.existing_account': ['orgName', 'signInUrl:url'],
  'aggregator.invite.org': INVITE,
  'aggregator.invite.org.named': [...INVITE, 'recipientName'],
  'aggregator.joined.coordinator': ['consoleUrl:url', 'joinerEmail', 'joinerName', 'orgName'],
  'aggregator.joined.org': ['consoleUrl:url', 'orgName', 'ownerEmail', 'parentName'],
  'aggregator.org.admin_action': ['action', 'consoleUrl:url', 'orgName'],
  'aggregator.org.known_as': ['consoleUrl:url', 'orgName', 'parentName'],
  'aggregator.support.request': SUPPORT,
  'aggregator.support.request.with_attachments': [...SUPPORT, 'attachmentCount', 'attachmentList'],
};

const OPTS = { version: 'test' };

describe('findDirectories', () => {
  it('lists the directories with aggregator schemas and a matching config', () => {
    const schemas = makeSchemasRepo([...DIRECTORIES, 'green_dot']);
    expect(findDirectories(schemas, REPO_CONFIG)).toEqual(DIRECTORIES);
  });
});

describe('generateForSchemasRepo', () => {
  it('writes a passing catalogue into each of the eight directories', async () => {
    const schemas = makeSchemasRepo();
    const results = await generateForSchemasRepo(schemas, { ...OPTS, configRoot: REPO_CONFIG });

    expect(results.map((r) => [r.dir, r.ok])).toEqual(DIRECTORIES.map((d) => [d, true]));
    for (const dir of DIRECTORIES) {
      const written = JSON.parse(readFileSync(join(schemas, dir, CATALOGUE_FILE), 'utf8'));
      expect(written.templates).toHaveLength(13);
      expect(written.policies).toHaveLength(13);
    }
  });

  it('writes nothing for a failing directory and still writes the others', async () => {
    const schemas = makeSchemasRepo();
    const config = makeConfigRoot();
    mkdirSync(join(config, 'purple_dot/alimco/emails'));
    writeFileSync(
      join(config, 'purple_dot/alimco/emails/messages.properties'),
      'org_known_as.heading=Changed.\norg_known_as.intro=Changed.\n',
    );

    const results = await generateForSchemasRepo(schemas, { ...OPTS, configRoot: config });

    const failed = results.filter((r) => !r.ok).map((r) => r.dir);
    expect(failed).toEqual(['purple_dot/alimco']);
    expect(existsSync(join(schemas, 'purple_dot/alimco', CATALOGUE_FILE))).toBe(false);
    expect(existsSync(join(schemas, 'purple_dot', CATALOGUE_FILE))).toBe(true);
  });
});

describe('generateForDir', () => {
  it('gives every template its fixed contract, a policy and the aggregator prefix', async () => {
    const result = await generateForDir('blue_dot', { ...OPTS, configRoot: REPO_CONFIG });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    const { templates, policies } = result.catalogue;

    const contracts = Object.fromEntries(
      templates.map((t) => [
        t.template_key,
        t.variables.map((v) =>
          [v.name, v.type === 'url' ? 'url' : '', v.sensitive ? 'sensitive' : '']
            .filter(Boolean)
            .join(':'),
        ),
      ]),
    );
    expect(contracts).toEqual(
      Object.fromEntries(Object.entries(CONTRACTS).map(([key, names]) => [key, [...names].sort()])),
    );
    expect(templates.every((t) => t.variables.every((v) => v.required))).toBe(true);
    expect(policies).toEqual(
      templates.map((t) => ({
        domain: null,
        event_type: t.template_key,
        mode: 'first_available',
        channels: [{ channel: 'email', template_key: t.template_key }],
      })),
    );
  });

  it('writes stable, key-sorted JSON with no locale and a null domain', async () => {
    const result = await generateForDir('blue_dot', { ...OPTS, configRoot: REPO_CONFIG });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    const json = stableJson(result.catalogue);

    expect(json.endsWith('}\n')).toBe(true);
    expect(json.indexOf('"policies"')).toBeLessThan(json.indexOf('"templates"'));
    expect(json).not.toContain('"locale"');
    expect(JSON.parse(json).policies[0].domain).toBeNull();
    const again = await generateForDir('blue_dot', { ...OPTS, configRoot: REPO_CONFIG });
    if (!again.ok) throw new Error(again.errors.join('\n'));
    expect(stableJson(again.catalogue)).toBe(json);
  });

  it('uses the brand of the most specific directory', async () => {
    const result = await generateForDir('orange_dot/onetac', { ...OPTS, configRoot: REPO_CONFIG });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    const invite = result.catalogue.templates.find(
      (t) => t.template_key === 'aggregator.invite.org',
    );

    expect(invite?.subject).toBe('{{orgName}} invited you to register your organisation on OneTAC');
    expect(invite?.body_html).toContain('background:#9c5b1f');
  });

  it('falls back to the network brand when a brand directory has no config of its own', async () => {
    const config = makeConfigRoot();
    rmSync(join(config, 'orange_dot/onetac/aggregator.config.yaml'));
    const result = await generateForDir('orange_dot/onetac', { ...OPTS, configRoot: config });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    const invite = result.catalogue.templates.find(
      (t) => t.template_key === 'aggregator.invite.org',
    );

    expect(invite?.subject).toContain('on Orange Dots');
  });

  it('applies brand copy over network copy over the defaults', async () => {
    const config = makeConfigRoot();
    mkdirSync(join(config, 'blue_dot/upsdm/emails'), { recursive: true });
    writeFileSync(
      join(config, 'blue_dot/emails/messages.properties'),
      'org_joined.subject=Network: {{orgName}}\norg_known_as.subject=Network: {{orgName}}\n',
    );
    writeFileSync(
      join(config, 'blue_dot/upsdm/emails/messages.properties'),
      'org_joined.subject=Brand: {{orgName}}\n',
    );

    const result = await generateForDir('blue_dot/upsdm', { ...OPTS, configRoot: config });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    const subject = (key: string) =>
      result.catalogue.templates.find((t) => t.template_key === key)?.subject;

    expect(subject('aggregator.joined.org')).toBe('Brand: {{orgName}}');
    expect(subject('aggregator.org.known_as')).toBe('Network: {{orgName}}');
    expect(subject('aggregator.org.admin_action')).toBe('Blue Dots: a change to {{orgName}}');
  });

  it.each([
    [
      'a wording override that drops a token',
      'blue_dot/emails/messages.properties',
      'coordinator_invite.intro={{greeting}} You are invited to {{brandLong}}.\n',
      'aggregator.invite.coordinator: tokens differ from the contract (missing: inviterEmail; extra: none)',
    ],
    [
      'a wording override that adds a token',
      'blue_dot/emails/messages.properties',
      'coordinator_invite.subject=Hi {{recipientName}}, join {{orgName}}\n',
      'aggregator.invite.coordinator: tokens differ from the contract (missing: none; extra: recipientName)',
    ],
    [
      'an override key no email uses',
      'blue_dot/emails/messages.properties',
      'coordinator_invite.subjekt=Hello\n',
      'unknown key coordinator_invite.subjekt',
    ],
    [
      'a malformed override line',
      'blue_dot/emails/messages.properties',
      'not a property\n',
      'malformed lines 1',
    ],
  ])('fails on %s', async (_label, file, content, message) => {
    const config = makeConfigRoot();
    writeFileSync(join(config, file), content);
    const result = await generateForDir('blue_dot', { ...OPTS, configRoot: config });

    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.errors.join('\n')).toContain(message);
  });

  it('fails on a missing copy key', async () => {
    const config = makeConfigRoot();
    const defaults = join(config, 'emails/messages.properties');
    writeFileSync(defaults, readFileSync(defaults, 'utf8').replace(/^org_joined\.cta=.*$/m, ''));
    const result = await generateForDir('blue_dot', { ...OPTS, configRoot: config });

    expect(result.ok ? [] : result.errors).toEqual([
      'email copy is missing 1 key(s): org_joined.cta',
    ]);
  });

  it.each(['short_name', 'long_name', 'primary_color'])(
    'fails on a missing brand %s',
    async (field) => {
      const config = makeConfigRoot();
      const file = join(config, 'purple_dot/alimco/aggregator.config.yaml');
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(new RegExp(`^\\s+${field}:.*$`, 'm'), ''),
      );
      const result = await generateForDir('purple_dot/alimco', { ...OPTS, configRoot: config });

      expect(result.ok ? '' : result.errors.join('\n')).toContain(`aggregator.brand.${field}`);
    },
  );

  it('fails on a directory with no aggregator config', async () => {
    const config = makeConfigRoot();
    mkdirSync(join(config, 'green_dot'));
    appendFileSync(join(config, 'green_dot/.keep'), '');
    const result = await generateForDir('green_dot', { ...OPTS, configRoot: config });

    expect(result).toEqual({
      dir: 'green_dot',
      ok: false,
      errors: ['green_dot: no aggregator.config.yaml'],
    });
  });

  it('fails on a version NS would refuse', async () => {
    const result = await generateForDir('blue_dot', { version: 'a b', configRoot: REPO_CONFIG });

    expect(result.ok ? [] : result.errors).toEqual(['version "a b" is not [A-Za-z0-9._-]{1,64}']);
  });
});
