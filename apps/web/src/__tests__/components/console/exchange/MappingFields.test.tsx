import { describe, it, expect } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { OWN_A, OWN_B, PACK_A, PACK_B, show } from './helpers';
import {
  CHOOSE,
  MappingFields,
  draftsToMappings,
  effectiveDraft,
  packsMissingTarget,
} from '@/components/console/exchange/MappingFields';

const URL_A = 'https://a.example.org/mappings/b/p-1.json';

describe('draftsToMappings', () => {
  it('skips a pack with nothing chosen yet', () => {
    expect(draftsToMappings([PACK_A], { [PACK_A]: { mapTo: CHOOSE, content: 'a: 1' } })).toEqual(
      [],
    );
  });

  it('skips a pack with no schema chosen, or no draft', () => {
    expect(
      draftsToMappings([PACK_A, PACK_B], { [PACK_A]: { mapTo: '', content: 'a: 1' } }),
    ).toEqual([]);
  });

  it('sends typed text as content', () => {
    expect(draftsToMappings([PACK_A], { [PACK_A]: { mapTo: OWN_A, content: 'a: 1' } })).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A, content: 'a: 1' },
    ]);
  });

  it('sends a pack with only whitespace as its schema alone', () => {
    expect(draftsToMappings([PACK_A], { [PACK_A]: { mapTo: OWN_A, content: ' \n' } })).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A },
    ]);
  });

  it('sends text left as it was read as its saved address, and changed text as content', () => {
    const value = {
      [PACK_A]: { mapTo: OWN_A, content: '{"a":1}', loaded: '{"a":1}', url: URL_A },
      [PACK_B]: { mapTo: OWN_B, content: '{"a":2}', loaded: '{"a":1}', url: URL_A },
    };
    expect(draftsToMappings([PACK_A, PACK_B], value)).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A },
      { schemaPack: PACK_B, mapTo: OWN_B, content: '{"a":2}' },
    ]);
  });

  it('keeps the saved address of a mapping that was not read, until text is typed', () => {
    const base = { mapTo: OWN_A, url: URL_A, unread: true };
    expect(draftsToMappings([PACK_A], { [PACK_A]: { ...base, content: '' } })).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A },
    ]);
    expect(draftsToMappings([PACK_A], { [PACK_A]: { ...base, content: 'x: 1' } })).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A, content: 'x: 1' },
    ]);
  });

  it('drops the saved address when its text was read and then emptied', () => {
    expect(
      draftsToMappings([PACK_A], {
        [PACK_A]: { mapTo: OWN_A, content: '', loaded: 'a: 1', url: URL_A },
      }),
    ).toEqual([{ schemaPack: PACK_A, mapTo: OWN_A }]);
  });
});

describe('effectiveDraft and packsMissingTarget', () => {
  it('starts a pack that has the same schema here as Not mapped, and one that has not as unchosen', () => {
    expect(effectiveDraft(PACK_A, {}, [OWN_A]).mapTo).toBe('');
    expect(effectiveDraft(PACK_B, {}, [OWN_A]).mapTo).toBe(CHOOSE);
  });

  it('keeps what the user chose', () => {
    const chosen = { [PACK_B]: { mapTo: OWN_A, content: '' } };
    expect(effectiveDraft(PACK_B, chosen, [OWN_A]).mapTo).toBe(OWN_A);
    expect(packsMissingTarget([PACK_A, PACK_B], {}, [OWN_A])).toEqual([PACK_B]);
    expect(packsMissingTarget([PACK_A, PACK_B], chosen, [OWN_A])).toEqual([]);
  });
});

describe('MappingFields', () => {
  it('hides the editor and notes the same schema while Not mapped is chosen', () => {
    show(
      <MappingFields
        packs={[PACK_A]}
        ownSchemas={[OWN_A]}
        exchangeId="b"
        value={{}}
        onChange={() => undefined}
      />,
    );
    expect(screen.getByText('Same schema here: no mapping needed')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Mapping for/)).toBeNull();
    expect(screen.queryByText(/No matching schema here/)).toBeNull();
  });

  it('reports the choice, and shows the editor for a chosen schema', () => {
    const changes: Array<[string, string]> = [];
    show(
      <MappingFields
        packs={[PACK_A]}
        ownSchemas={[OWN_A, OWN_B]}
        exchangeId="b"
        value={{ [PACK_A]: { mapTo: OWN_B, content: '' } }}
        onChange={(p, d) => changes.push([p, d.mapTo])}
      />,
    );
    expect(screen.getByLabelText(/^Mapping for/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Our schema for/), { target: { value: '' } });
    expect(changes).toEqual([[PACK_A, '']]);
  });

  it('asks to choose when no schema here matches, without offering Not mapped', () => {
    show(
      <MappingFields
        packs={[PACK_A]}
        ownSchemas={[OWN_B]}
        exchangeId="b"
        value={{}}
        onChange={() => undefined}
      />,
    );
    expect(screen.getByText(/No matching schema here/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Choose one of our schemas' })).toBeDisabled();
    expect(screen.queryByRole('option', { name: 'Not mapped' })).toBeNull();
    expect(screen.queryByLabelText(/^Mapping for/)).toBeNull();
  });
});
