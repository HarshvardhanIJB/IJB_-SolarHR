import { describe, expect, it } from 'vitest';
import { createClaudeBillReader, readingPrompt } from './claude.server';
import {
  DEFAULT_READER_MODEL,
  MAX_READ_BYTES,
  READABLE_MEDIA_TYPES,
  readerConfigFrom,
  type ReaderInput,
} from './reader';
import { SAMPLE_MARK, createStandInReader } from './stand-in';

const categories = [
  { code: 'MEALS', name: 'Meals' },
  { code: 'LODGING', name: 'Lodging' },
];
const input = (over: Partial<ReaderInput> = {}): ReaderInput => ({
  bytes: Buffer.from('an invented bill'),
  mediaType: 'image/png',
  categories,
  ...over,
});
const signal = new AbortController().signal;

/** Stands in for the SDK client: records the request and answers as told. Nothing leaves. */
function fakeClient(reply: { stop_reason: string; text?: string }) {
  const sent: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (request: Record<string, unknown>) => {
          sent.push(request);
          return {
            stop_reason: reply.stop_reason,
            content: reply.text ? [{ type: 'text', text: reply.text }] : [],
          };
        },
      },
    },
  };
  return { sent, client: client as never };
}

const answer = JSON.stringify({
  vendor: { value: 'Demo Cafe', confidence: 0.9 },
  amount: { value: '315.00', confidence: 0.99 },
  gstin: { value: '', confidence: 0 },
});
const config = { apiKey: 'test-key-never-sent', model: DEFAULT_READER_MODEL };

describe('the Claude bill reader', () => {
  it('takes its key and model from the environment only', () => {
    expect(readerConfigFrom({})).toEqual({ apiKey: null, model: DEFAULT_READER_MODEL });
    expect(readerConfigFrom({ ANTHROPIC_API_KEY: ' k ', BILL_READER_MODEL: 'm' })).toEqual({
      apiKey: 'k',
      model: 'm',
    });
    expect(() => createClaudeBillReader({ apiKey: null, model: 'm' })).toThrow(/key/);
  });

  it.each(READABLE_MEDIA_TYPES)('sends a %s with the categories and nothing else', async (type) => {
    const { sent, client } = fakeClient({ stop_reason: 'end_turn', text: answer });
    const reading = await createClaudeBillReader(config, { client }).read(
      input({ mediaType: type }),
      signal,
    );
    expect(reading).toEqual({
      vendor: { value: 'Demo Cafe', confidence: 0.9 },
      amount: { value: '315.00', confidence: 0.99 },
    });
    expect(sent).toHaveLength(1);
    const request = sent[0]! as {
      model: string;
      output_config: { format: { type: string } };
      messages: { content: { type: string; text?: string; source?: unknown }[] }[];
    };
    expect(request.model).toBe(DEFAULT_READER_MODEL);
    expect(request.output_config.format.type).toBe('json_schema');
    expect(request.messages).toHaveLength(1);
    const [file, words] = request.messages[0]!.content;
    expect(file!.type).toBe(type === 'application/pdf' ? 'document' : 'image');
    expect(file!.source).toMatchObject({ type: 'base64', media_type: type });
    expect(words!.text).toBe(readingPrompt(categories));
    // No system prompt, no name, no company: the image and the category list only.
    expect(request).not.toHaveProperty('system');
    expect(request).not.toHaveProperty('metadata');
  });

  it('reads a file at the size limit and refuses one above it, unsent', async () => {
    const at = fakeClient({ stop_reason: 'end_turn', text: answer });
    await createClaudeBillReader(config, { client: at.client }).read(
      input({ bytes: Buffer.alloc(MAX_READ_BYTES) }),
      signal,
    );
    expect(at.sent).toHaveLength(1);
    const over = fakeClient({ stop_reason: 'end_turn', text: answer });
    const reader = createClaudeBillReader(config, { client: over.client });
    await expect(
      reader.read(input({ bytes: Buffer.alloc(MAX_READ_BYTES + 1) }), signal),
    ).rejects.toMatchObject({ code: 'too_large' });
    await expect(
      reader.read(input({ mediaType: 'image/gif' as never }), signal),
    ).rejects.toMatchObject({ code: 'unsupported_type' });
    expect(over.sent).toHaveLength(0);
  });

  it.each([
    [{ stop_reason: 'refusal' }, 'declined'],
    [{ stop_reason: 'max_tokens', text: answer }, 'unreadable'],
    [{ stop_reason: 'end_turn', text: 'not json' }, 'unreadable'],
    [{ stop_reason: 'end_turn' }, 'unreadable'],
  ])('treats %o as %s', async (reply, code) => {
    const { client } = fakeClient(reply);
    await expect(
      createClaudeBillReader(config, { client }).read(input(), signal),
    ).rejects.toMatchObject({ code });
  });
});

describe('the stand-in reader', () => {
  it('knows its invented samples by their mark, and no other file', async () => {
    const reader = createStandInReader({ date: '2026-09-21' });
    const bytes = Buffer.from(`picture ${SAMPLE_MARK}meal`);
    await expect(reader.read(input({ bytes }), signal)).resolves.toMatchObject({
      vendor: { value: 'Annapurna Demo Kitchen' },
      billDate: { value: '2026-09-21' },
    });
    await expect(reader.read(input(), signal)).rejects.toMatchObject({ code: 'unreadable' });
    expect(reader.calls).toHaveLength(2);
  });
});
