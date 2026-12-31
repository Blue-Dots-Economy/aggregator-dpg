import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { OWN_A, OWN_B, PACK_A, PACK_B, reply, routeFetch, show } from './helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { MappingsPanel } from '@/components/console/exchange/MappingsPanel';

const preview = {
  id: 'b.example.org',
  name: 'B',
  operator: 'Op',
  status: 'Active',
  revision: 2,
  keyFingerprint: 'ab',
  schemaPacks: [PACK_A, PACK_B],
  ageGatedDomains: [],
  operatingProfile: [],
  ownSchemas: [OWN_A, OWN_B],
};

describe('MappingsPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('shows a data-flow row: their pack, the file name only, our schema', () => {
    const url =
      'https://a.example.org/mappings/b.example.org/job_posting-20261228T111900Z-aaaaaaaa.json';
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_B, mapping: url }]}
      />,
    );
    expect(screen.getByTitle(PACK_A)).toHaveTextContent('Jobs · Job posting 1.0.0');
    expect(screen.getByTitle(OWN_B)).toHaveTextContent('Jobs · Job seeker 1.0.0');
    const file = screen.getByTitle(url);
    expect(file).toHaveTextContent('job_posting-20261228T111900Z-aaaaaaaa.json');
    expect(file).not.toHaveTextContent('https://');
    expect(screen.getByRole('button', { name: 'Copy mapping link' })).toBeInTheDocument();
    expect(screen.queryByText('Stored as-is')).toBeNull();
  });

  it('shows "Stored as-is" and no View for a pack without a mapping', () => {
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    expect(screen.getByTitle(PACK_A)).toBeInTheDocument();
    expect(screen.getByText('Stored as-is')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^View/ })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Edit the mapping for Jobs · Job posting 1.0.0' }),
    ).toBeInTheDocument();
  });

  it('copies the mapping link', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: 'https://m.example.org/a.json' }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy mapping link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://m.example.org/a.json'));
  });

  it('opens the saved mapping read-only with View, and closes it', async () => {
    const fetchMock = routeFetch({
      [`GET /api/console/exchange/exchanges/b.example.org/mapping?schemaPack=${encodeURIComponent(PACK_A)}`]:
        () =>
          reply({
            schemaPack: PACK_A,
            mapTo: OWN_A,
            url: 'https://m.example.org/a.json',
            format: 'json',
            content: '{"request": "$"}',
          }),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: 'https://m.example.org/a.json' }]}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'View the mapping for Jobs · Job posting 1.0.0' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('{"request": "$"}')).toBeInTheDocument();
    expect(within(dialog).getByText('JSON')).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the message in the View dialog when the mapping cannot be read', async () => {
    routeFetch({
      [`GET /api/console/exchange/exchanges/b.example.org/mapping?schemaPack=${encodeURIComponent(PACK_A)}`]:
        () => reply({ error: { code: 'EXCHANGE_NOT_FOUND', detail: 'no saved mapping' } }, 404),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: 'https://m.example.org/a.json' }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^View/ }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
      'no saved mapping',
    );
  });

  it('opens the editor from a row Edit button', async () => {
    routeFetch({ [`POST ${PREVIEW}`]: () => reply(preview) });
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Edit the mapping for Jobs · Job posting 1.0.0' }),
    );
    expect(await screen.findByRole('button', { name: 'Save mappings' })).toBeInTheDocument();
  });

  it('shows an empty state and no editor when there are no packs', () => {
    show(<MappingsPanel id="b.example.org" packs={[]} mappings={[]} />);
    expect(screen.getByText('No mappings.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change mappings' })).toBeNull();
  });

  const PREVIEW = '/api/console/exchange/preview';
  const MAPPINGS_URL = '/api/console/exchange/exchanges/b.example.org/mappings';
  const readUrl = (pack: string) =>
    `/api/console/exchange/exchanges/b.example.org/mapping?schemaPack=${encodeURIComponent(pack)}`;
  const saved = (pack: string, content: string) => ({
    schemaPack: pack,
    mapTo: OWN_A,
    url: 'https://a.example.org/mappings/b.example.org/p-20261228T100000.json',
    format: 'json',
    content,
  });
  const URL_A = 'https://a.example.org/mappings/b.example.org/p-20261228T100000.json';
  const editorA = () =>
    screen.getByLabelText('Mapping for blue_dot/jobs/job_posting') as HTMLTextAreaElement;

  it('opens each saved mapping as text, with no file address to edit', async () => {
    const fetchMock = routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () => reply(saved(PACK_A, '{"request": "$"}')),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A, PACK_B]}
        mappings={[
          { schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A },
          { schemaPack: PACK_B, mapTo: OWN_B },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await waitFor(() => expect(editorA().value).toBe('{"request": "$"}'));
    expect(
      (screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker') as HTMLTextAreaElement).value,
    ).toBe('');
    expect(screen.queryByLabelText(/Mapping file/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps Save disabled after a failed Check until the text checks clean', async () => {
    routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () => reply(saved(PACK_A, '{"request": "$"}')),
      'POST /api/console/exchange/mappings/check': (init) =>
        reply(
          String(init?.body).includes('fixed')
            ? { valid: true, format: 'json', errors: [] }
            : { valid: false, format: 'json', errors: [{ message: 'bad' }] },
        ),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await waitFor(() => expect(editorA().value).toBe('{"request": "$"}'));
    const save = () => screen.getByRole('button', { name: 'Save mappings' });
    const check = () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Check the mapping for blue_dot/jobs/job_posting' }),
      );
    check();
    await waitFor(() => expect(save()).toBeDisabled());
    fireEvent.change(editorA(), { target: { value: '{"request": "fixed"}' } });
    expect(save()).toBeDisabled();
    check();
    await waitFor(() => expect(save()).toBeEnabled());
  });

  it('sends changed text as content and unchanged text as its saved address', async () => {
    const fetchMock = routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () => reply(saved(PACK_A, '{"request": "$"}')),
      [`PUT ${MAPPINGS_URL}`]: () => reply({ schemaMappings: [] }),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A, PACK_B]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await waitFor(() => expect(editorA().value).not.toBe(''));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    fireEvent.change(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker'), {
      target: { value: 'request: $' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(screen.getByText('Mappings saved.')).toBeInTheDocument());
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]?.body))).toEqual({
      mappings: [
        { schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A },
        { schemaPack: PACK_B, mapTo: OWN_B, content: 'request: $' },
      ],
    });
    expect(refresh).toHaveBeenCalled();
  });

  it('sends edited text of a saved mapping as content', async () => {
    const fetchMock = routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () => reply(saved(PACK_A, '{"request": "$"}')),
      [`PUT ${MAPPINGS_URL}`]: () => reply({ schemaMappings: [] }),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await waitFor(() => expect(editorA().value).not.toBe(''));
    fireEvent.change(editorA(), { target: { value: '{"request": "$.x"}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(screen.getByText('Mappings saved.')).toBeInTheDocument());
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]?.body)).mappings).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A, content: '{"request": "$.x"}' },
    ]);
  });

  it('opens an empty editor when the pack has no saved mapping (404), and saves its schema only', async () => {
    const fetchMock = routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () =>
        reply({ error: { code: 'EXCHANGE_NOT_FOUND', detail: 'no mapping' } }, 404),
      [`PUT ${MAPPINGS_URL}`]: () => reply({ schemaMappings: [] }),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Mapping for blue_dot/jobs/job_posting');
    expect(editorA().value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(screen.getByText('Mappings saved.')).toBeInTheDocument());
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]?.body)).mappings).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A },
    ]);
  });

  it('keeps a saved mapping that cannot be read, unless new text is typed', async () => {
    const fetchMock = routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () =>
        reply({ error: { code: 'EXCHANGE_PEER_FAILED', detail: 'cannot fetch' } }, 502),
      [`PUT ${MAPPINGS_URL}`]: () => reply({ schemaMappings: [] }),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The current mapping for blue_dot/jobs/job_posting could not be read.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(screen.getByText('Mappings saved.')).toBeInTheDocument());
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]?.body)).mappings).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A },
    ]);
  });

  it('lists the mapping errors, with lines, when saving is refused, and stays in the editor', async () => {
    routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`PUT ${MAPPINGS_URL}`]: () =>
        reply(
          {
            error: {
              code: 'EXCHANGE_MAPPING_INVALID',
              detail: 'the mapping does not check',
              fields: {
                errors: [{ message: 'unclosed bracket', line: 4 }, { message: 'no request' }],
              },
            },
          },
          400,
        ),
    });
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_posting'), {
      target: { value: OWN_A },
    });
    fireEvent.change(editorA(), { target: { value: 'request: (' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Line 4: unclosed bracket');
    expect(alert).toHaveTextContent('no request');
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save mappings' })).toBeInTheDocument();
  });

  it('tests a saved mapping against this exchange', async () => {
    const fetchMock = routeFetch({
      [`POST ${PREVIEW}`]: () => reply(preview),
      [`GET ${readUrl(PACK_A)}`]: () => reply(saved(PACK_A, '{"request": "$"}')),
      ['POST /api/console/exchange/mappings/test']: () =>
        reply({ source: 'live', input: { a: 1 }, output: { a: 1 }, errors: [] }),
    });
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: URL_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await waitFor(() => expect(editorA().value).not.toBe(''));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test the mapping for blue_dot/jobs/job_posting on a live record of the other exchange',
      }),
    );
    await screen.findByTestId('mapping-test-result');
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/mappings/test'))!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      exchangeId: 'b.example.org',
      schemaPack: PACK_A,
      mapTo: OWN_A,
      content: '{"request": "$"}',
    });
  });

  it('cancels back to the list', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply(preview));
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Change mappings' })).toBeInTheDocument();
  });

  it('shows the message when the schemas cannot be read, and cannot save', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      reply({ error: { code: 'BAD_GATEWAY', message: 'could not verify b.example.org' } }, 502),
    );
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not verify b.example.org');
    expect(screen.getByRole('button', { name: 'Save mappings' })).toBeDisabled();
  });

  it("shows the API's message when the save fails, and stays in the editor", async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview))
      .mockResolvedValueOnce(
        reply({ error: { code: 'BAD_REQUEST', message: 'two mappings name x' } }, 400),
      );
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('two mappings name x');
    expect(refresh).not.toHaveBeenCalled();
  });
});
