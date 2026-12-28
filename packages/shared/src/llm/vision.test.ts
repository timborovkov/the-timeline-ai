import { expect, vi } from '@timeline/test-support';
import type { LanguageModel } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { afterEach, beforeEach, describe, it } from 'bun:test';

await vi.mock(
  import.meta.resolve('#src/billing/runtime.js'),
  () => ({
    withAiMetering: async (
      _input: unknown,
      fn: () => Promise<{ value: { text: string } }>,
    ): Promise<{ text: string }> => {
      const { value } = await fn();
      return JSON.parse(JSON.stringify(value)) as { text: string };
    },
  }),
  () => import('#src/billing/runtime.js'),
);

const { resetEnvForTests } = await import('#src/env.js');
const { TIMELINE_MODELS } = await import('#src/llm/models.js');
const { extractTextFromMedia } = await import('#src/llm/vision.js');

// The v3 model layer in `ai` doesn't re-export its call-options type from
// the package root. We only need the prompt + maxOutputTokens fields for
// our assertions, so type the captured call narrowly.
interface MockCallOptions {
  prompt: { role: string; content: unknown }[];
  maxOutputTokens?: number;
}

const ENV_BACKUP = { ...process.env };

interface CapturedCall {
  prompt: MockCallOptions['prompt'];
  maxOutputTokens?: number;
}

function makeCapturingModel(responseText: string): {
  model: LanguageModel;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  // MockLanguageModelV3.doGenerate receives the full call options; we
  // snapshot `prompt` and `maxOutputTokens` so the tests can assert what
  // shape extractTextFromMedia handed the SDK. Casting to `never` on the
  // implementation matches the chat.test.ts pattern.
  const model = new MockLanguageModelV3({
    doGenerate: ((options: MockCallOptions) => {
      calls.push({
        prompt: options.prompt,
        ...(options.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: options.maxOutputTokens }),
      });
      return Promise.resolve({
        finishReason: { unified: 'stop', raw: undefined },
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        content: [{ type: 'text', text: responseText }],
        warnings: [],
      });
    }) as never,
  });
  return { model, calls };
}

beforeEach(() => {
  process.env = {
    ...ENV_BACKUP,
    AUTH_SECRET: 'a'.repeat(32),
    DATABASE_URL: 'postgres://x:y@localhost:5432/x',
    OPENROUTER_API_KEY: 'sk-test-key',
    OPENROUTER_BASE_URL: 'https://example.test/v1',
  };
  resetEnvForTests();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

describe('extractTextFromMedia', () => {
  it('recovers OCR text when billing replays a JSON-cached vision result', async () => {
    const { model, calls } = makeCapturingModel(
      'SUGGESTED_TITLE:\nScan\n\nSOURCE_TEXT:\nkept ocr\n\nVISUAL_DESCRIPTION:\nA page.',
    );
    const result = await extractTextFromMedia(
      { body: Buffer.from([0xff, 0xd8, 0xff]), mediaType: 'image/jpeg' },
      { model },
    );
    expect(result.text).toBe('kept ocr');
    expect(result.suggestedTitle).toBe('Scan');
    expect(result.visualDescription).toBe('A page.');
    expect(calls).toHaveLength(1);
  });

  it('continues a transcription that reaches the output limit, without losing or repeating lines', async () => {
    const outputs = [
      { finish: 'length', text: 'SUGGESTED_TITLE:\nScan\n\nSOURCE_TEXT:\npage one\npage tw' },
      { finish: 'length', text: 'page two\npage three\npa' },
      { finish: 'stop', text: 'page four\n\nVISUAL_DESCRIPTION:\nFour pages.' },
    ];
    const model = new MockLanguageModelV3({
      doGenerate: (() => {
        const next = outputs.shift();
        if (!next) throw new Error('unexpected extra call');
        return Promise.resolve({
          finishReason: { unified: next.finish, raw: undefined },
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          content: [{ type: 'text', text: next.text }],
          warnings: [],
        });
      }) as never,
    });
    const result = await extractTextFromMedia(
      { body: Buffer.from('%PDF-1.4'), mediaType: 'application/pdf' },
      { model },
    );

    expect(result).toEqual({
      text: 'page one\npage two\npage three\npage four',
      suggestedTitle: 'Scan',
      visualDescription: 'Four pages.',
      model: TIMELINE_MODELS.vision.id,
    });
    const continued = JSON.stringify(model.doGenerateCalls[1]?.prompt);
    expect(continued).toContain('application/pdf');
    expect(continued).toContain('page one');
    expect(continued).not.toContain('page tw');
  });

  it('marks the text as incomplete when the document outlasts every call', async () => {
    let calls = 0;
    const model = new MockLanguageModelV3({
      doGenerate: (() => {
        calls += 1;
        return Promise.resolve({
          finishReason: { unified: 'length', raw: undefined },
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          content: [
            { type: 'text', text: `${calls === 1 ? 'SOURCE_TEXT:\n' : ''}line ${String(calls)}\n` },
          ],
          warnings: [],
        });
      }) as never,
    });
    const result = await extractTextFromMedia(
      { body: Buffer.from('%PDF-1.4'), mediaType: 'application/pdf' },
      { model },
    );

    expect(calls).toBeLessThan(20);
    expect(result.truncated).toBe(true);
    expect(result.text).toContain(`line ${String(calls)}`);
    expect(result.text).toContain('has not been read');
  });

  it('sends an image content part for image/* media types', async () => {
    const { model, calls } = makeCapturingModel(
      'SUGGESTED_TITLE:\nCRM export screenshot\n\nSOURCE_TEXT:\nalt text from screenshot\n\nVISUAL_DESCRIPTION:\nA screenshot of a web app.',
    );
    const result = await extractTextFromMedia(
      {
        body: Buffer.from([0xff, 0xd8, 0xff]), // JPEG magic bytes
        mediaType: 'image/jpeg',
      },
      { model },
    );
    expect(result.text).toBe('alt text from screenshot');
    expect(result.suggestedTitle).toBe('CRM export screenshot');
    expect(result.visualDescription).toBe('A screenshot of a web app.');
    expect(calls).toHaveLength(1);
    // ai-sdk normalises image parts into `type: 'file'` with the image
    // mediaType by the time they reach the v3 model layer — both Image
    // and File parts ride the same "file" wire shape. Verify by mediaType
    // rather than by part type discriminator.
    const userMsg = calls[0]?.prompt.find((m: { role: string }) => m.role === 'user');
    if (!userMsg) throw new Error('no user message captured');
    const parts = userMsg.content as { type: string; mediaType?: string }[];
    expect(Array.isArray(parts)).toBe(true);
    const imageLike = parts.find((p) => p.mediaType === 'image/jpeg');
    expect(imageLike).toBeDefined();
  });

  it('sends a file content part for application/pdf', async () => {
    // Vision-capable models read PDFs natively as file parts. Image-only
    // models would silently degrade; the mediaType on the file part is
    // the routing signal the model uses.
    const { model, calls } = makeCapturingModel('# Contract\n\nParties: ...');
    const pdfBytes = Buffer.from('%PDF-1.4\n', 'utf-8');
    const result = await extractTextFromMedia(
      { body: pdfBytes, mediaType: 'application/pdf', filename: 'lease.pdf' },
      { model },
    );
    expect(result.text).toContain('Contract');
    const userMsg = calls[0]?.prompt.find((m: { role: string }) => m.role === 'user');
    if (!userMsg) throw new Error('no user message captured');
    const filePart = (userMsg.content as { type: string }[]).find((p) => p.type === 'file');
    expect(filePart).toMatchObject({
      type: 'file',
      mediaType: 'application/pdf',
      filename: 'lease.pdf',
    });
  });

  it('refuses non-image / non-PDF media types so callers route them elsewhere', async () => {
    const { model } = makeCapturingModel('unused');
    await expect(
      extractTextFromMedia(
        {
          body: Buffer.from('PK'),
          mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        { model },
      ),
    ).rejects.toThrow(/unsupported mediaType/);
    // DOCX is extracted in a Daytona sandbox (anydoc), not via vision.
  });

  it('sends sparse PDF pageImages as PNG parts (not a PDF file part)', async () => {
    const { model, calls } = makeCapturingModel(
      'SUGGESTED_TITLE:\nScan\n\nSOURCE_TEXT:\npage ocr\n\nVISUAL_DESCRIPTION:\nTwo pages.',
    );
    const result = await extractTextFromMedia(
      {
        body: Buffer.from('%PDF-1.4'),
        mediaType: 'application/pdf',
        filename: 'scan.pdf',
        pageImages: [Buffer.from('png-a'), Buffer.from('png-b')],
      },
      { model },
    );
    expect(result.text).toBe('page ocr');
    const userMsg = calls[0]?.prompt.find((m: { role: string }) => m.role === 'user');
    if (!userMsg) throw new Error('no user message');
    // ai-sdk may normalise ImagePart → type:'file' with image mediaType.
    const parts = userMsg.content as { type: string; mediaType?: string }[];
    const pngParts = parts.filter((p) => p.mediaType === 'image/png');
    const pdfParts = parts.filter((p) => p.mediaType === 'application/pdf');
    expect(pngParts).toHaveLength(2);
    expect(pdfParts).toHaveLength(0);
  });

  it('caps maxOutputTokens to bound cost (default 8000, overridable)', async () => {
    const { model, calls } = makeCapturingModel('ok');
    await extractTextFromMedia(
      { body: Buffer.from([0xff, 0xd8]), mediaType: 'image/jpeg' },
      { model },
    );
    expect(calls[0]?.maxOutputTokens).toBe(8000);

    const { model: model2, calls: calls2 } = makeCapturingModel('ok');
    await extractTextFromMedia(
      {
        body: Buffer.from([0xff, 0xd8]),
        mediaType: 'image/jpeg',
        maxOutputTokens: 500,
      },
      { model: model2 },
    );
    expect(calls2[0]?.maxOutputTokens).toBe(500);
  });

  it('attaches an OCR system prompt so output is plain transcription (no commentary)', async () => {
    const { model, calls } = makeCapturingModel('ok');
    await extractTextFromMedia(
      { body: Buffer.from([0xff, 0xd8]), mediaType: 'image/png' },
      { model },
    );
    const systemMsg = calls[0]?.prompt.find((m: { role: string }) => m.role === 'system');
    if (!systemMsg) throw new Error('no system message captured');
    // System prompt must forbid commentary so chunks don't get garbage
    // preamble ("Here is the text:") that contaminates retrieval. The
    // v3 prompt normalises system content to either a string or an
    // array of text parts depending on the SDK version — handle both.
    const sysContent = systemMsg.content;
    const text =
      typeof sysContent === 'string'
        ? sysContent
        : (sysContent as { text?: string }[]).map((c) => c.text ?? '').join('\n');
    expect(text).toMatch(/no commentary|no preamble|transcribe faithfully/i);
    expect(text).toMatch(/SUGGESTED_TITLE/);
  });

  it('enforces ZDR routing and disables OpenRouter response caching at the HTTP boundary', async () => {
    let requestBody: unknown;
    let requestHeaders: Headers | undefined;
    const fetch: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (_input, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected a serialized JSON request');
      requestBody = JSON.parse(init.body) as unknown;
      requestHeaders = new Headers(init.headers);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chatcmpl-vision-test',
            object: 'chat.completion',
            created: 0,
            model: TIMELINE_MODELS.vision.id,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    'SUGGESTED_TITLE:\nSynthetic scan\n\nSOURCE_TEXT:\nhello\n\nVISUAL_DESCRIPTION:\nA synthetic scan.',
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    await expect(
      extractTextFromMedia(
        { body: Buffer.from([0xff, 0xd8, 0xff]), mediaType: 'image/jpeg' },
        { fetch },
      ),
    ).resolves.toMatchObject({ text: 'hello', model: TIMELINE_MODELS.vision.id });
    expect(requestBody).toMatchObject({
      model: TIMELINE_MODELS.vision.id,
      provider: { data_collection: 'deny', zdr: true },
    });
    expect(requestHeaders?.get('X-OpenRouter-Cache')).toBe('false');
  });
});
