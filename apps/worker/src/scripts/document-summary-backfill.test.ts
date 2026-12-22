import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  assertDocumentSummaryBackfillCost,
  DOCUMENT_SUMMARY_BACKFILL_MAX_BATCH_COST_USD,
  estimateDocumentSummaryBackfillCost,
} from '#src/scripts/document-summary-backfill.js';

describe('document summary backfill cost guard', () => {
  it('refuses to enqueue without an explicit cost limit', () => {
    expect(() => {
      assertDocumentSummaryBackfillCost({ estimatedCostUsd: 0, maxCostUsd: null });
    }).toThrow('--max-cost-usd');
    expect(() => {
      assertDocumentSummaryBackfillCost({ estimatedCostUsd: 0, maxCostUsd: Number.NaN });
    }).toThrow('--max-cost-usd');
  });

  it('refuses a batch projected above the limit or the batch ceiling', () => {
    const estimate = estimateDocumentSummaryBackfillCost(200);
    expect(() => {
      assertDocumentSummaryBackfillCost({ estimatedCostUsd: estimate, maxCostUsd: estimate / 2 });
    }).toThrow('exceeds --max-cost-usd');
    expect(() => {
      assertDocumentSummaryBackfillCost({
        estimatedCostUsd: estimate,
        maxCostUsd: DOCUMENT_SUMMARY_BACKFILL_MAX_BATCH_COST_USD + 1,
      });
    }).toThrow('batch ceiling');
    expect(() => {
      assertDocumentSummaryBackfillCost({ estimatedCostUsd: estimate, maxCostUsd: estimate });
    }).not.toThrow();
  });
});
