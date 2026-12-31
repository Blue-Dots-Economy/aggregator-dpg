import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { OWN_A, OWN_B, reply, routeFetch, show } from './helpers';

import { SelfSchemas } from '@/components/console/exchange/SelfSchemas';

const url = (pack: string) => `/api/console/exchange/schemas?pack=${encodeURIComponent(pack)}`;

const VIEW = {
  pack: OWN_A,
  title: 'Job posting',
  sections: [
    { title: 'Basics', fields: ['title', 'status'] },
    { title: 'Contact', fields: ['email', 'ghost'] },
  ],
  fields: [
    {
      name: 'title',
      title: 'Job title',
      type: 'string',
      required: true,
      private: false,
      description: 'What the job is called',
    },
    {
      name: 'status',
      type: 'string',
      required: false,
      private: false,
      enum: ['open', 'closed'],
    },
    {
      name: 'email',
      title: 'Contact email',
      type: 'string',
      required: true,
      private: true,
      format: 'email',
      pattern: '^.+@.+$',
    },
    { name: 'notes', title: 'Notes', required: false, private: false },
  ],
};

const toggle = (name: string) => screen.getByRole('button', { name: new RegExp(name) });

describe('SelfSchemas', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('lists the packs closed, and reads nothing until one is opened', () => {
    const fetchMock = routeFetch({});
    show(<SelfSchemas packs={[OWN_A, OWN_B]} />);
    expect(toggle('Job posting')).toHaveAttribute('aria-expanded', 'false');
    expect(toggle('Job seeker')).toHaveAttribute('aria-expanded', 'false');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('opens a pack into a field table grouped by sections', async () => {
    const fetchMock = routeFetch({ [`GET ${url(OWN_A)}`]: () => reply(VIEW) });
    show(<SelfSchemas packs={[OWN_A]} />);
    fireEvent.click(toggle('Job posting'));
    expect(toggle('Job posting')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Reading the schema…')).toBeInTheDocument();
    await screen.findByText('Job posting');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const table = screen.getByRole('table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers.slice(0, 6)).toEqual([
      'Field',
      'Type',
      'Required',
      'Private',
      'Allowed values',
      'Format or pattern',
    ]);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      'Basics',
      expect.stringContaining('Job titletitleWhat the job is called'),
      expect.stringContaining('statusstring'),
      'Contact',
      expect.stringContaining('Contact emailemail'),
      'Other fields',
      expect.stringContaining('Notesnotes'),
    ]);
  });

  it('shows type, required, held back, allowed values, format and pattern per field', async () => {
    routeFetch({ [`GET ${url(OWN_A)}`]: () => reply(VIEW) });
    show(<SelfSchemas packs={[OWN_A]} />);
    fireEvent.click(toggle('Job posting'));
    await screen.findByText('Job posting');

    const row = (key: string) =>
      screen.getByText(key, { selector: 'span.font-mono' }).closest('tr')!;
    const title = within(row('title')).getAllByRole('cell');
    expect(title[1]).toHaveTextContent('string');
    expect(title[2]).toHaveTextContent('Yes');
    expect(title[3]).toHaveTextContent('—');

    const status = within(row('status')).getAllByRole('cell');
    expect(status[2]).toHaveTextContent('—');
    expect(status[4]).toHaveTextContent('open, closed');
    expect(status[0]).toHaveTextContent(/^status$/);

    const email = within(row('email')).getAllByRole('cell');
    expect(email[3]).toHaveTextContent('Held back');
    expect(email[5]).toHaveTextContent('email');
    expect(email[5]).toHaveTextContent('Pattern: ^.+@.+$');

    const notes = within(row('notes')).getAllByRole('cell');
    expect(notes[1]).toHaveTextContent('—');
    expect(notes[4]).toHaveTextContent('—');
    expect(notes[5]).toHaveTextContent('—');
  });

  it('shows one table with no section rows when the schema has no sections', async () => {
    routeFetch({
      [`GET ${url(OWN_A)}`]: () => reply({ ...VIEW, sections: [] }),
    });
    show(<SelfSchemas packs={[OWN_A]} />);
    fireEvent.click(toggle('Job posting'));
    await screen.findByText('Job posting');
    expect(screen.getAllByRole('columnheader')).toHaveLength(6);
    expect(screen.getAllByRole('row')).toHaveLength(5);
  });

  it('closes again, and opens again without reading the schema twice', async () => {
    const fetchMock = routeFetch({ [`GET ${url(OWN_A)}`]: () => reply(VIEW) });
    show(<SelfSchemas packs={[OWN_A]} />);
    fireEvent.click(toggle('Job posting'));
    await screen.findByText('Job posting');
    fireEvent.click(toggle('Job posting'));
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(toggle('Job posting'));
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows the API's message when the schema cannot be read, and reads again on the next open", async () => {
    let calls = 0;
    routeFetch({
      [`GET ${url(OWN_A)}`]: () =>
        ++calls === 1
          ? reply({ error: { code: 'EXCHANGE_NOT_FOUND', detail: 'not one of our packs' } }, 404)
          : reply(VIEW),
    });
    show(<SelfSchemas packs={[OWN_A]} />);
    fireEvent.click(toggle('Job posting'));
    expect(await screen.findByRole('alert')).toHaveTextContent('not one of our packs');
    fireEvent.click(toggle('Job posting'));
    fireEvent.click(toggle('Job posting'));
    expect(await screen.findByText('Job posting')).toBeInTheDocument();
  });

  it('says so when a schema has no fields', async () => {
    routeFetch({
      [`GET ${url(OWN_A)}`]: () =>
        reply({ pack: OWN_A, title: 'Empty', sections: null, fields: null }),
    });
    show(<SelfSchemas packs={[OWN_A]} />);
    fireEvent.click(toggle('Job posting'));
    expect(await screen.findByText('This schema has no fields.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('opens each pack on its own', async () => {
    routeFetch({
      [`GET ${url(OWN_A)}`]: () => reply(VIEW),
      [`GET ${url(OWN_B)}`]: () =>
        reply({ ...VIEW, pack: OWN_B, title: 'Job seeker', sections: [] }),
    });
    show(<SelfSchemas packs={[OWN_A, OWN_B]} />);
    fireEvent.click(toggle('Job seeker'));
    await screen.findByText('Job seeker');
    expect(screen.queryByText('Job posting')).toBeNull();
    expect(toggle('Job posting')).toHaveAttribute('aria-expanded', 'false');
  });
});
