import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  ENTERPRISE_RESPONSE_EXPECTATION,
  formatEnterprisePricingContext,
  parseEnterpriseEnquiryPrefill,
  parseEnterpriseTopicPrefill,
} from '@/lib/enterprise-enquiry';

describe('enterprise enquiry helpers', () => {
  it('keeps only known topics from a topic prefill', () => {
    expect(
      parseEnterpriseTopicPrefill({
        topics: 'on_premise_deployment,sso,not-a-topic',
      }),
    ).toEqual(['on_premise_deployment', 'sso']);
  });

  it('parses and formats bounded query-param context', () => {
    const prefill = parseEnterpriseEnquiryPrefill(
      new URLSearchParams(
        'from=pricing-calculator&plan=team&members=8&ai=25&meetings=12&websites=2&pages=5&frequency=weekly&topics=on_premise_deployment',
      ),
    );
    expect(prefill).toEqual({
      from: 'pricing-calculator',
      plan: 'team',
      members: '8',
      ai: '25',
      meetings: '12',
      websites: '2',
      pages: '5',
      frequency: 'weekly',
      topics: 'on_premise_deployment',
    });
    expect(formatEnterprisePricingContext(prefill)).toBe(
      'plan=team, from=pricing-calculator, members=8, ai=25, meetings=12, websites=2, pages=5, frequency=weekly, topics=on_premise_deployment',
    );
  });

  it('drops unsafe or oversized query values', () => {
    expect(
      parseEnterpriseEnquiryPrefill({
        plan: '<script>',
        members: '12',
        from: 'x'.repeat(80),
      }),
    ).toEqual({
      members: '12',
      from: 'x'.repeat(64),
    });
  });

  it('keeps the public response-expectation copy stable', () => {
    expect(ENTERPRISE_RESPONSE_EXPECTATION).toBe('We’ll reply to the work email you provide.');
  });
});
