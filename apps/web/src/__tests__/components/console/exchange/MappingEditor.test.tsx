import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useState } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { OWN_A, PACK_A, reply, routeFetch, show } from './helpers';

import { MappingEditor } from '@/components/console/exchange/MappingEditor';

const CHECK = '/api/console/exchange/mappings/check';
const TEST = '/api/console/exchange/mappings/test';

/** The editor with its text held, as the forms hold it. */
function Harness({
  initial = '',
  mapTo = OWN_A,
  showTest = true,
}: Readonly<{ initial?: string; mapTo?: string; showTest?: boolean }>) {
  const [text, setText] = useState(initial);
  return (
    <MappingEditor
      pack={PACK_A}
      exchangeId="b.example.org"
      mapTo={mapTo}
      value={text}
      onChange={setText}
      showTest={showTest}
    />
  );
}

const editor = () =>
  screen.getByLabelText('Mapping for blue_dot/jobs/job_posting') as HTMLTextAreaElement;
const checkButton = () =>
  screen.getByRole('button', { name: 'Check the mapping for blue_dot/jobs/job_posting' });
const testButton = () =>
  screen.getByRole('button', {
    name: 'Test the mapping for blue_dot/jobs/job_posting on a live record of the other exchange',
  });
const type = (text: string) => fireEvent.change(editor(), { target: { value: text } });
const lastBody = (fetchMock: ReturnType<typeof routeFetch>) =>
  JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body));

describe('MappingEditor', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('offers Check but not the test unless asked', () => {
    show(<Harness initial="request: $" showTest={false} />);
    expect(checkButton()).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Test the mapping/ })).toBeNull();
    expect(screen.queryByText('Test with your own record')).toBeNull();
  });

  describe('format', () => {
    it('detects JSON or YAML from the text and shows nothing for an empty editor', () => {
      show(<Harness />);
      expect(screen.queryByTestId('mapping-format')).toBeNull();
      type('{"request": "$"}');
      expect(screen.getByTestId('mapping-format')).toHaveTextContent('JSON');
      type('request: $\nrequired: []');
      expect(screen.getByTestId('mapping-format')).toHaveTextContent('YAML');
    });

    it('offers Format only for JSON, and re-indents it', () => {
      show(<Harness initial={'request: $'} />);
      expect(screen.queryByRole('button', { name: /^Format/ })).toBeNull();
      type('{"a":{"b":1}}');
      fireEvent.click(screen.getByRole('button', { name: /^Format the mapping/ }));
      expect(editor().value).toBe('{\n  "a": {\n    "b": 1\n  }\n}\n');
    });

    it('says so when the JSON cannot be formatted, and leaves the text', () => {
      show(<Harness initial={'{"a":'} />);
      fireEvent.click(screen.getByRole('button', { name: /^Format the mapping/ }));
      expect(screen.getByRole('alert')).toHaveTextContent(/not valid JSON/);
      expect(editor().value).toBe('{"a":');
      type('{"a":1}');
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  describe('check', () => {
    it('keeps Check and Test disabled while the editor is empty', () => {
      show(<Harness />);
      expect(checkButton()).toBeDisabled();
      expect(testButton()).toBeDisabled();
    });

    it('says the mapping checks, with the format the Adapter read', async () => {
      const fetchMock = routeFetch({
        [`POST ${CHECK}`]: () => reply({ valid: true, format: 'yaml', errors: [] }),
      });
      show(<Harness initial={'request: $'} />);
      fireEvent.click(checkButton());
      expect(await screen.findByRole('status')).toHaveTextContent('The mapping checks (YAML).');
      expect(lastBody(fetchMock)).toEqual({ content: 'request: $' });
    });

    it('says the mapping checks when the Adapter names no format', async () => {
      routeFetch({ [`POST ${CHECK}`]: () => reply({ valid: true, errors: [] }) });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(checkButton());
      expect(await screen.findByRole('status')).toHaveTextContent(/^The mapping checks\.$/);
    });

    it('lists the errors with their line numbers, and clears them when the text changes', async () => {
      routeFetch({
        [`POST ${CHECK}`]: () =>
          reply({
            valid: false,
            format: 'yaml',
            errors: [{ message: 'unexpected token', line: 3 }, { message: 'no request' }],
          }),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(checkButton());
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('The mapping has errors:');
      expect(alert).toHaveTextContent('Line 3: unexpected token');
      expect(alert).toHaveTextContent('no request');
      expect(alert).not.toHaveTextContent('Line undefined');
      type('a: 2');
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it("shows the API's message when the check cannot run", async () => {
      routeFetch({
        [`POST ${CHECK}`]: () =>
          reply({ error: { code: 'EXCHANGE_ADAPTER_UNAVAILABLE', detail: 'adapter down' } }, 502),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(checkButton());
      expect(await screen.findByRole('alert')).toHaveTextContent('adapter down');
    });
  });

  describe('test on a sample record', () => {
    const body = { exchangeId: 'b.example.org', schemaPack: PACK_A, mapTo: OWN_A, content: 'a: 1' };

    it('needs our schema, and says so', () => {
      show(<Harness initial={'a: 1'} mapTo="" />);
      expect(testButton()).toBeDisabled();
      expect(screen.getByText('Choose our schema to test the mapping.')).toBeInTheDocument();
    });

    it('runs on a live record and shows input and output side by side, with no schema errors', async () => {
      const fetchMock = routeFetch({
        [`POST ${TEST}`]: () =>
          reply({ source: 'live', input: { title: 'Cook' }, output: { name: 'Cook' }, errors: [] }),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      const result = await screen.findByTestId('mapping-test-result');
      expect(lastBody(fetchMock)).toEqual(body);
      expect(result).toHaveTextContent('Run on a live record from the other exchange.');
      const [input, output] = within(result).getAllByText(/"(title|name)": "Cook"/);
      expect(input).toHaveTextContent('"title": "Cook"');
      expect(output).toHaveTextContent('"name": "Cook"');
      expect(within(result).getByText('Input (other exchange)')).toBeInTheDocument();
      expect(within(result).getByText('Output (our schema)')).toBeInTheDocument();
      expect(within(result).getByRole('status')).toHaveTextContent(
        'Our schema finds no errors in the output.',
      );
    });

    it('lists the errors our schema finds, with the field when there is one', async () => {
      routeFetch({
        [`POST ${TEST}`]: () =>
          reply({
            source: 'live',
            input: {},
            output: {},
            errors: [{ field: 'age', message: 'must be a number' }, { message: 'record is empty' }],
          }),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Errors our schema finds in the output:');
      expect(alert).toHaveTextContent('age: must be a number');
      expect(alert).toHaveTextContent('record is empty');
    });

    it('opens a box for a sample when there is no live record, and tests with it', async () => {
      const fetchMock = routeFetch({
        [`POST ${TEST}`]: (init) =>
          JSON.parse(String(init?.body)).sample
            ? reply({ source: 'sample', input: { id: 7 }, output: { id: '7' }, errors: [] })
            : reply({ error: { code: 'EXCHANGE_NO_SAMPLE', detail: 'paste one' } }, 409),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      expect(await screen.findByRole('note')).toHaveTextContent('No live record is available');
      expect(screen.queryByTestId('mapping-test-result')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      const run = screen.getByRole('button', {
        name: 'Test the mapping for blue_dot/jobs/job_posting with the pasted record',
      });
      expect(run).toBeDisabled();

      fireEvent.change(screen.getByLabelText('Sample record for blue_dot/jobs/job_posting'), {
        target: { value: '{"id": 7}' },
      });
      fireEvent.click(run);
      const result = await screen.findByTestId('mapping-test-result');
      expect(lastBody(fetchMock)).toEqual({ ...body, sample: { id: 7 } });
      expect(result).toHaveTextContent('Run on the record you pasted.');
      expect(screen.queryByRole('note')).toBeNull();
    });

    it('refuses a sample that is not a JSON object, without calling the API', async () => {
      const fetchMock = routeFetch({
        [`POST ${TEST}`]: () => reply({ error: { code: 'EXCHANGE_NO_SAMPLE' } }, 409),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      await screen.findByRole('note');
      fireEvent.change(screen.getByLabelText('Sample record for blue_dot/jobs/job_posting'), {
        target: { value: '[1, 2]' },
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Test the mapping for blue_dot/jobs/job_posting with the pasted record',
        }),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The record must be a JSON object, in curly brackets.',
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('tests a pasted record at any time, even when a live record is available', async () => {
      const fetchMock = routeFetch({
        [`POST ${TEST}`]: (init) =>
          JSON.parse(String(init?.body)).sample
            ? reply({ source: 'sample', input: { k: 1 }, output: { k: '1' }, errors: [] })
            : reply({ source: 'live', input: {}, output: {}, errors: [] }),
      });
      show(<Harness initial={'a: 1'} />);
      expect(screen.getByText('Test with your own record')).toBeInTheDocument();
      expect(screen.queryByRole('note')).toBeNull();
      fireEvent.change(screen.getByLabelText('Sample record for blue_dot/jobs/job_posting'), {
        target: { value: '{"k": 1}' },
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Test the mapping for blue_dot/jobs/job_posting with the pasted record',
        }),
      );
      const result = await screen.findByTestId('mapping-test-result');
      expect(lastBody(fetchMock)).toEqual({ ...body, sample: { k: 1 } });
      expect(result).toHaveTextContent('Run on the record you pasted.');
      // The live test leaves the pasted record out.
      fireEvent.click(testButton());
      await screen.findByText('Run on a live record from the other exchange.');
      expect(lastBody(fetchMock).sample).toBeUndefined();
    });

    it('lists the mapping errors when the test is refused because the mapping does not check', async () => {
      routeFetch({
        [`POST ${TEST}`]: () =>
          reply(
            {
              error: {
                code: 'EXCHANGE_MAPPING_INVALID',
                fields: { errors: [{ message: 'bad expression', line: 5 }] },
              },
            },
            400,
          ),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      expect(await screen.findByRole('alert')).toHaveTextContent('Line 5: bad expression');
    });

    it("shows the API's message for any other failure", async () => {
      routeFetch({
        [`POST ${TEST}`]: () =>
          reply(
            { error: { code: 'EXCHANGE_PEER_FAILED', detail: 'could not fetch a record' } },
            502,
          ),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      expect(await screen.findByRole('alert')).toHaveTextContent('could not fetch a record');
      expect(screen.queryByRole('note')).toBeNull();
    });

    it('clears the result when the text changes', async () => {
      routeFetch({
        [`POST ${TEST}`]: () => reply({ source: 'live', input: {}, output: {}, errors: [] }),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      await screen.findByTestId('mapping-test-result');
      type('a: 2');
      await waitFor(() => expect(screen.queryByTestId('mapping-test-result')).toBeNull());
    });

    it('says there is no output when the mapping failed, and shows why', async () => {
      routeFetch({
        [`POST ${TEST}`]: () =>
          reply({
            source: 'live',
            input: { a: 1 },
            output: null,
            errors: [{ message: 'response: S0203 expected )' }],
          }),
      });
      show(<Harness initial={'a: 1'} />);
      fireEvent.click(testButton());
      const result = await screen.findByTestId('mapping-test-result');
      expect(result).toHaveTextContent('No output: the mapping was refused or failed.');
      expect(result).toHaveTextContent('S0203');
    });
  });
});
