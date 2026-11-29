import { z } from 'zod';

import { providerFetch } from '#src/integrations/request.js';

export const granolaCredentials = z
  .object({
    apiKey: z.string().trim().min(1).max(4096),
    keyType: z.enum(['personal', 'workspace']),
    scopes: z.array(z.enum(['personal', 'public', 'workspace'])).min(1),
  })
  .refine(
    (value) =>
      value.keyType === 'workspace'
        ? value.scopes.length === 1 && value.scopes[0] === 'workspace'
        : !value.scopes.includes('workspace'),
    'Scopes must match the key type',
  );
export type GranolaCredentials = z.infer<typeof granolaCredentials>;

export function granolaParse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  // Validation errors may contain provider content or credentials.
  if (!result.success) throw new Error('granola_invalid_response');
  return result.data;
}

const granolaError = z.object({
  code: z.enum(['FORBIDDEN', 'IP_ALLOWLIST_DENIED', 'ACCOUNT_SUSPENDED', 'SUBSCRIPTION_INACTIVE']),
});
type GranolaErrorCode = z.infer<typeof granolaError>['code'];

export class GranolaHttpError extends Error {
  readonly status: number;
  readonly code: GranolaErrorCode | null;
  constructor(status: number, code: GranolaErrorCode | null = null) {
    super(`Granola HTTP ${status}${code ? ` ${code}` : ''}`);
    this.status = status;
    this.code = code;
  }
}

const request = providerFetch('granola');
export async function granolaRequest(
  tokens: unknown,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const credentials = granolaParse(granolaCredentials, tokens);
  const response = await request(
    `https://public-api.granola.ai/v1${path}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        'Content-Type': 'application/json',
      },
    },
    { retries: 0, maxResponseBytes: 8 * 1024 * 1024 },
  );
  if (!response.ok) {
    // Preserve only known codes: provider messages/details can contain private data.
    const error = granolaError.safeParse(await response.json().catch(() => null));
    throw new GranolaHttpError(response.status, error.success ? error.data.code : null);
  }
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch {
    throw new Error('granola_invalid_json');
  }
}

export const granolaFolder = z.object({
  id: z.string().regex(/^fol_[a-zA-Z0-9]+$/),
  name: z.string(),
  parent_folder_id: z.string().nullable(),
});
export type GranolaFolder = z.infer<typeof granolaFolder>;
const page = { hasMore: z.boolean(), cursor: z.string().nullable() };
export const granolaNoteList = z.object({
  ...page,
  notes: z.array(
    z.object({
      id: z.string().regex(/^not_[a-zA-Z0-9]+$/),
      created_at: z.iso.datetime({ offset: true }),
      updated_at: z.iso.datetime({ offset: true }),
      deleted_at: z.string().nullable(),
    }),
  ),
});
const user = z.object({
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
});
// Deliberate allowlist: private_notes_* and attachments never leave this boundary.
export const granolaNote = z.object({
  id: z.string().regex(/^not_[a-zA-Z0-9]+$/),
  title: z.string().nullable(),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
  deleted_at: z.string().nullable(),
  web_url: z.url(),
  owner: user,
  attendees: z.array(user),
  folder_membership: z.array(granolaFolder),
  summary_text: z.string(),
  summary_markdown: z.string().nullable(),
  calendar_event: z
    .object({
      calendar_event_id: z.string().nullable(),
      scheduled_start_time: z.iso.datetime({ offset: true }).nullable(),
      scheduled_end_time: z.iso.datetime({ offset: true }).nullable(),
    })
    .nullable(),
});
export type GranolaNote = z.infer<typeof granolaNote>;
const transcriptItem = z.object({
  text: z.string(),
  start_time: z.string(),
  end_time: z.string(),
  speaker: z.object({
    source: z.string(),
    attribution: z.string().optional(),
    diarization_label: z.string().optional(),
    name: z.string().optional(),
  }),
});

export function granolaNextPage(
  value: { hasMore: boolean; cursor: string | null },
  seen: Set<string>,
): string | undefined {
  if (!value.hasMore) return undefined;
  if (!value.cursor || seen.has(value.cursor)) throw new Error('granola_invalid_pagination');
  seen.add(value.cursor);
  if (seen.size > 10_000) throw new Error('granola_pagination_limit');
  return value.cursor;
}

export async function listGranolaFolders(tokens: unknown): Promise<GranolaFolder[]> {
  const rows: GranolaFolder[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ page_size: '30', ...(cursor ? { cursor } : {}) });
    const value = granolaParse(
      z.object({ ...page, folders: z.array(granolaFolder) }),
      await granolaRequest(tokens, `/folders?${params.toString()}`),
    );
    rows.push(...value.folders);
    cursor = granolaNextPage(value, seen);
  } while (cursor);
  return rows;
}

export async function getGranolaNote(tokens: unknown, id: string): Promise<GranolaNote | null> {
  try {
    return granolaParse(
      granolaNote,
      await granolaRequest(tokens, `/notes/${encodeURIComponent(id)}`),
    );
  } catch (error) {
    if (error instanceof GranolaHttpError && error.status === 404) return null;
    throw error;
  }
}

export async function getGranolaTranscript(tokens: unknown, id: string): Promise<string | null> {
  const parts: string[] = [];
  let bytes = 0;
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const params = new URLSearchParams({ page_size: '100', ...(cursor ? { cursor } : {}) });
    let raw: unknown;
    try {
      raw = await granolaRequest(
        tokens,
        `/notes/${encodeURIComponent(id)}/transcript?${params.toString()}`,
      );
    } catch (error) {
      if (
        error instanceof GranolaHttpError &&
        (error.status === 404 || (error.status === 403 && error.code === 'FORBIDDEN'))
      )
        return null;
      throw error;
    }
    const value = granolaParse(z.object({ ...page, transcript: z.array(transcriptItem) }), raw);
    for (const item of value.transcript) {
      const relativeSpeaker =
        item.speaker.attribution === 'me'
          ? 'Note owner'
          : item.speaker.attribution === 'them'
            ? 'Other participants'
            : item.speaker.source;
      const label = item.speaker.name ?? item.speaker.diarization_label ?? relativeSpeaker;
      const line = `[${item.start_time}] ${label}: ${item.text}`;
      bytes += Buffer.byteLength(line);
      if (bytes > 16 * 1024 * 1024) throw new Error('granola_transcript_too_large');
      parts.push(line);
    }
    cursor = granolaNextPage(value, seen);
  } while (cursor);
  return parts.length ? parts.join('\n') : null;
}
