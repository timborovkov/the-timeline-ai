import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  documentPresentation,
  isLikelyGeneratedDocumentName,
  normalizeSuggestedTitle,
  truncateFilenameMiddle,
} from '#src/documents/presentation.js';
describe('document presentation', () => {
  it('keeps human document names as the display title', () => {
    expect(
      documentPresentation({
        name: 'Acme contract.pdf',
        contentType: 'application/pdf',
        metadata: { suggested_title: 'Contract summary' },
      }),
    ).toMatchObject({
      displayTitle: 'Acme contract.pdf',
      storedName: 'Acme contract.pdf',
      suggestedTitle: 'Contract summary',
      isGeneratedName: false,
    });
  });

  it('uses suggested_title when the stored name is generated', () => {
    const presentation = documentPresentation({
      name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000002.png',
      contentType: 'image/png',
      metadata: { suggested_title: 'Spreadsheet screenshot with CRM export' },
      fileKind: 'captured',
    });
    expect(presentation).toMatchObject({
      displayTitle: 'Spreadsheet screenshot with CRM export',
      isGeneratedName: true,
    });
    expect(presentation.storedName).toContain('AgACAg');
  });

  it('falls back to generic attachment titles when no suggestion exists', () => {
    expect(
      documentPresentation({
        name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000003.png',
        contentType: 'image/png',
        metadata: {},
        fileKind: 'captured',
      }).displayTitle,
    ).toBe('Image attachment');
    expect(
      documentPresentation({
        name: '4f6dfcba7a6ef8085bdf0d3f604a8df3.pdf',
        contentType: 'application/pdf',
      }).displayTitle,
    ).toBe('PDF attachment');
  });

  it('normalizes suggested titles for metadata storage', () => {
    expect(normalizeSuggestedTitle('  Q3   board     pack  ')).toBe('Q3 board pack');
    expect(normalizeSuggestedTitle('[no title]')).toBeNull();
    expect(isLikelyGeneratedDocumentName('Screenshot 2026-06-11 at 10.32.24 PM.png')).toBe(false);
  });

  it('middle-truncates long stored filenames while preserving the extension', () => {
    expect(
      truncateFilenameMiddle('AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000001.jpg'),
    ).toBe('AgACAgQ…000001.jpg');
    expect(truncateFilenameMiddle('contract.pdf')).toBe('contract.pdf');
  });
});
