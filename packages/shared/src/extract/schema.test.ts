import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { extractionResultSchema, normalizeExtractionResult } from '#src/extract/schema.js';
describe('extractionResultSchema', () => {
  it('normalizes legacy text/entities fact payloads', () => {
    const parsed = normalizeExtractionResult({
      facts: [
        {
          text: 'CedarAI has a meeting scheduled for Monday.',
          confidence: 0.7,
          entities: [
            { name: 'CedarAI', type: 'project', role: 'subject' },
            { name: 'Monday meeting', type: 'topic', role: 'topic' },
          ],
        },
      ],
    });

    expect(parsed.facts[0]).toEqual({
      statement: 'CedarAI has a meeting scheduled for Monday.',
      confidence: 0.7,
      mentions: [
        { name: 'CedarAI', type: 'project', role: 'subject' },
        { name: 'Monday meeting', type: 'topic', role: 'topic' },
      ],
    });
  });

  it('rejects unknown entity types', () => {
    const parsed = extractionResultSchema.safeParse({
      facts: [
        {
          statement: 'x',
          confidence: 0.5,
          mentions: [{ name: 'X', type: 'unknown', role: 'subject' }],
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects confidence outside [0,1]', () => {
    const parsed = extractionResultSchema.safeParse({
      facts: [{ statement: 'x', confidence: 1.5, mentions: [] }],
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects unknown fact roles', () => {
    const parsed = extractionResultSchema.safeParse({
      facts: [
        {
          statement: 'x',
          confidence: 0.5,
          mentions: [{ name: 'X', type: 'person', role: 'witness' }],
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });
});
