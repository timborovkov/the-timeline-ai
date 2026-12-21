import { type FilePart, type LanguageModel } from 'ai';

import { digestAiBytes } from '#src/billing/ai-call.js';
import { openRouterFinishFromAiResult } from '#src/billing/openrouter-usage.js';
import { withAiMetering } from '#src/billing/runtime.js';
import {
  VISION_BUDGET_PRICE_CEILING,
  VisionBudgetDeferredError,
} from '#src/billing/vision-budget.js';
import { wrapAiFailure } from '#src/llm/errors.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { openRouterPrivateProviderOptions } from '#src/llm/privacy.js';
import { createOpenRouterProvider } from '#src/llm/provider.js';
import {
  generateText,
  sanitizeAiSdkInputs,
  withLangSmithProviderOptions,
} from '#src/llm/tracing.js';

/**
 * Vision-based text extraction. One inference layer for OCR/transcription of
 * non-text documents: images, PDFs, and any future media type a vision model
 * accepts natively.
 *
 * Routes through the same OpenRouter provider as `llm.chat` so model
 * selection, billing, and rate limits stay unified. The model id is pinned in
 * `TIMELINE_MODELS` because extraction quality + token cost depend sharply on
 * the model; cutovers should be deliberate and re-runnable via
 * `redocument-extract --force`.
 *
 * Cost notes:
 *   - Vision tokens are 5-10x text tokens on most providers. A 10-page PDF
 *     can run a few cents to ~$0.15 depending on resolution and the pinned
 *     Gemini 3.8 Flash route ($0.825/M prompt and image tokens).
 *   - The 25 MiB document cap upstream is the only structural ceiling
 *     today. Per-team monthly cost tracking is Phase 12.
 */

export interface ExtractTextFromMediaInput {
  /** Raw bytes of the document. */
  body: Buffer;
  /** MIME type — drives whether we send an image part or a file part. */
  mediaType: string;
  /** Optional filename hint surfaced to the model. Improves OCR on scans
   *  where the name carries domain context (e.g. "lease.pdf"). */
  filename?: string;
  /**
   * Optional rendered page images (PNG/JPEG) from isolated PDF extract.
   * When present, these are sent as vision image parts instead of the
   * original PDF file bytes (sparse-PDF Daytona path).
   */
  pageImages?: Buffer[];
  /** Override the configured vision model for this call. */
  model?: string;
  /** Hard cap on output tokens to bound cost and runtime. Defaults to
   *  8000 tokens (~6000 words), enough for ~10 pages of dense text. */
  maxOutputTokens?: number;
}

export interface ExtractTextFromMediaResult {
  text: string;
  suggestedTitle?: string;
  visualDescription?: string;
  model: string;
}

export interface VisionDeps {
  /** Inject a pre-built LanguageModel — used by tests. */
  model?: LanguageModel;
  /** Inject transport for provider-boundary tests. */
  fetch?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
}

function resolveVisionModelId(): string {
  return TIMELINE_MODELS.vision.id;
}

function buildDefaultModel(
  modelId: string,
  fetchImpl?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>,
): LanguageModel {
  const provider = createOpenRouterProvider({
    operation: 'llm.extractTextFromMedia',
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  return provider(modelId);
}

const SYSTEM_PROMPT = `You are an OCR + visual description engine. Output three clearly labeled sections:

SUGGESTED_TITLE:
A short human-readable title for this file. Prefer observable content, not business conclusions. Examples: "Signed Acme MSA", "Telegram screenshot of CRM export", "Whiteboard planning photo". If there is no useful signal, write [no title].

SOURCE_TEXT:
The document's readable text as plain text, preserving:
- paragraph breaks (one blank line between paragraphs)
- list structure (use "- " for bullets, "1. " for numbered lists)
- table structure (use plain pipe-delimited rows, header underline with dashes)
- headings (prefix with "# " for major sections, "## " for sub-sections)

VISUAL_DESCRIPTION:
A concise, neutral description of what is visibly shown. Describe layout, objects, UI, charts, photos, scans, and other non-text context. Do not infer business conclusions.

Rules:
- Output ONLY those three sections. No commentary, no preamble, no "Here is the text:".
- If there is no readable text, leave SOURCE_TEXT blank or write [no readable text].
- If text is illegible, write [illegible] inline.
- If the document is multiple pages, separate pages with two blank lines.
- Keep SUGGESTED_TITLE under 12 words.
- Do not paraphrase source text. Transcribe faithfully.`;

/**
 * Send a binary document (PDF, image) to a vision model and get back its
 * text content. Use for documents whose body is not directly readable as
 * UTF-8 (PDFs, scans, photos, screenshots).
 *
 * For DOCX / pptx / other Office formats, prefer a native extractor
 * (`mammoth`, `unzipper` + xml parse) — vision is more expensive and
 * lossier than the native XML.
 */
export async function extractTextFromMedia(
  input: ExtractTextFromMediaInput,
  deps: VisionDeps = {},
): Promise<ExtractTextFromMediaResult> {
  const modelId = input.model ?? resolveVisionModelId();
  const mediaType = input.mediaType.toLowerCase();
  const isImage = mediaType.startsWith('image/');
  const isPdf = mediaType === 'application/pdf';
  const pageImages = input.pageImages?.filter((buf) => buf.byteLength > 0) ?? [];
  if (!isImage && !isPdf && pageImages.length === 0) {
    throw new Error(
      `extractTextFromMedia: unsupported mediaType "${input.mediaType}" (images and PDFs only)`,
    );
  }

  // AI SDK 7 sends images as file parts with an image mediaType. PDFs stay
  // file attachments that vision-capable models read natively. Sparse PDFs
  // from Daytona pass rendered page PNGs as multiple image file parts.
  const mediaParts: FilePart[] =
    pageImages.length > 0
      ? pageImages.map((image) => ({
          type: 'file' as const,
          data: image,
          mediaType: 'image/png',
        }))
      : isImage
        ? [{ type: 'file' as const, data: input.body, mediaType }]
        : [
            {
              type: 'file' as const,
              data: input.body,
              mediaType: 'application/pdf',
              ...(input.filename ? { filename: input.filename } : {}),
            },
          ];

  const result = await wrapAiFailure(
    { operation: 'llm.extractTextFromMedia', model: modelId },
    async () => {
      const model = deps.model ?? buildDefaultModel(modelId, deps.fetch);
      const maxOutputTokens = input.maxOutputTokens ?? 8000;
      return withAiMetering(
        {
          operationClass: 'vision',
          model: modelId,
          stage: 'vision.extract_text',
          callMaterial: [
            modelId,
            mediaType,
            input.filename ?? '',
            String(maxOutputTokens),
            digestAiBytes(input.body),
            String(pageImages.length),
            ...pageImages.map((image) => digestAiBytes(image)),
            SYSTEM_PROMPT,
          ],
        },
        async (budgetEnforced) => {
          if (budgetEnforced && (modelId !== resolveVisionModelId() || maxOutputTokens > 8000)) {
            throw new VisionBudgetDeferredError();
          }
          const generated = await generateText({
            model,
            instructions: SYSTEM_PROMPT,
            messages: [
              {
                role: 'user',
                content: [
                  ...mediaParts,
                  {
                    type: 'text',
                    text: 'Extract readable text, suggest a concise title, and write a neutral visual description. Follow the section format in the system prompt.',
                  },
                ],
              },
            ],
            maxOutputTokens,
            ...(budgetEnforced ? { maxRetries: 0, abortSignal: AbortSignal.timeout(300_000) } : {}),
            providerOptions: withLangSmithProviderOptions(
              openRouterPrivateProviderOptions(
                budgetEnforced ? { provider: { max_price: VISION_BUDGET_PRICE_CEILING } } : {},
              ),
              {
                name: 'llm.extractTextFromMedia',
                model: modelId,
                processInputs: sanitizeAiSdkInputs,
                processChildLLMRunInputs: sanitizeAiSdkInputs,
                metadata: {
                  operation: 'extract_text_from_media',
                  media_type: mediaType,
                  input_bytes: input.body.byteLength,
                  page_image_count: pageImages.length,
                  has_filename: Boolean(input.filename),
                  max_output_tokens: input.maxOutputTokens ?? 8000,
                },
              },
            ),
          });
          // Cache a plain string. GenerateTextResult.text is a prototype getter,
          // so JSON.stringify of the SDK instance drops it and a later billing
          // retry replays an empty document.
          return {
            value: { text: generated.text },
            finish: openRouterFinishFromAiResult({
              usage: generated.usage,
              providerMetadata: generated.finalStep.providerMetadata,
              totalUsage: generated.usage,
            }),
          };
        },
      );
    },
  );

  const parsed = parseVisionSections(result.text);
  return {
    text: parsed.text,
    ...(parsed.suggestedTitle ? { suggestedTitle: parsed.suggestedTitle } : {}),
    ...(parsed.visualDescription ? { visualDescription: parsed.visualDescription } : {}),
    model: modelId,
  };
}

export { resolveVisionModelId };

function parseVisionSections(output: string): {
  text: string;
  suggestedTitle?: string;
  visualDescription?: string;
} {
  const titleMatch =
    /SUGGESTED_TITLE:\s*([\s\S]*?)(?:\n\s*SOURCE_TEXT:|\n\s*VISUAL_DESCRIPTION:|$)/i.exec(output);
  const sourceMatch = /SOURCE_TEXT:\s*([\s\S]*?)(?:\n\s*VISUAL_DESCRIPTION:|$)/i.exec(output);
  const visualMatch = /VISUAL_DESCRIPTION:\s*([\s\S]*)$/i.exec(output);
  if (!titleMatch && !sourceMatch && !visualMatch) return { text: output };
  const rawTitle = (titleMatch?.[1] ?? '').trim();
  const suggestedTitle =
    rawTitle && rawTitle !== '[no title]' ? rawTitle.replace(/\s+/g, ' ').slice(0, 96) : '';
  const text = (sourceMatch?.[1] ?? '').trim();
  const visualDescription = (visualMatch?.[1] ?? '').trim();
  return {
    text: text === '[no readable text]' ? '' : text,
    ...(suggestedTitle ? { suggestedTitle } : {}),
    ...(visualDescription ? { visualDescription } : {}),
  };
}
