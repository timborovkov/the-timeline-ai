import {
  TIMELINE_AI_PRIVACY_POLICY_VERSION,
  TIMELINE_MODELS,
  timelineModelEntries,
} from '@timeline/shared/llm';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  PUBLIC_TRANSCRIPTION_PRIVACY_CLAIMS,
  TRUST_AI_MODEL_ITEMS,
  TRUST_AI_PRIVACY_LABELS,
  TRUST_AI_PRIVACY_SUMMARY,
  TRUST_AI_ROUTES,
  buildPublicTranscriptionPrivacyClaims,
} from '@/lib/trust-claims';

// Synthetic retained route: the catalog has no retained exception, but the builder still
// has to publish one faithfully if a future pin needs it.
const RETAINED_TRANSCRIBER = {
  id: 'provider/retained-transcriber',
  privacyMode: 'retained_no_training_exception',
  retainedNoTrainingDisclosure: {
    openRouter: {
      label: "OpenRouter's provider table",
      href: 'https://openrouter.ai/providers',
      statement: 'lists the provider as not training on prompts but retaining them',
    },
    upstream: {
      label: 'Provider API data controls',
      href: 'https://provider.example/data-controls',
      statement: 'document abuse-monitoring retention of inputs and outputs for up to 30 days',
    },
  },
} as const;

describe('public AI trust claims', () => {
  it('derives every published model and privacy classification from the code-owned registry', () => {
    expect(TRUST_AI_ROUTES).toEqual([
      expect.objectContaining({
        model: [
          ...new Set(
            (
              [
                'extraction',
                'suggestions',
                'structuredFallback',
                'agent',
                'summarization',
                'taskCategorization',
              ] as const
            ).map((role) => TIMELINE_MODELS[role].id),
          ),
        ].join(' + '),
        privacyMode: 'zdr_required',
      }),
      expect.objectContaining({
        model: TIMELINE_MODELS.vision.id,
        privacyMode: 'zdr_required',
      }),
      expect.objectContaining({
        model: TIMELINE_MODELS.embedding.id,
        privacyMode: 'zdr_required',
      }),
      expect.objectContaining({
        model: TIMELINE_MODELS.transcription.id,
        privacyMode: 'zdr_required',
      }),
    ]);
    expect(TRUST_AI_MODEL_ITEMS).toHaveLength(TRUST_AI_ROUTES.length);
  });

  it('projects every code-owned model role exactly once and deduplicates shared pins', () => {
    const publishedRoles = TRUST_AI_ROUTES.flatMap((route) => route.roles);
    const registryRoles = timelineModelEntries().map(([role]) => role);

    expect([...publishedRoles].sort()).toEqual([...registryRoles].sort());
    expect(new Set(publishedRoles).size).toBe(publishedRoles.length);
    for (const route of TRUST_AI_ROUTES) {
      const expectedModels = [...new Set(route.roles.map((role) => TIMELINE_MODELS[role].id))];
      expect(route.model).toBe(expectedModels.join(' + '));
    }
  });

  it('publishes ZDR transcription under the versioned policy', () => {
    expect(TRUST_AI_PRIVACY_SUMMARY).toContain(TIMELINE_AI_PRIVACY_POLICY_VERSION);
    expect(TRUST_AI_PRIVACY_SUMMARY).toContain(TIMELINE_MODELS.transcription.id);
    expect(TRUST_AI_PRIVACY_SUMMARY).toContain('fail closed');
    expect(TRUST_AI_PRIVACY_SUMMARY).not.toMatch(/up to 30 days|retaining them/iu);
    expect(PUBLIC_TRANSCRIPTION_PRIVACY_CLAIMS).toEqual(
      buildPublicTranscriptionPrivacyClaims(TIMELINE_MODELS.transcription),
    );
    expect(PUBLIC_TRANSCRIPTION_PRIVACY_CLAIMS).toMatchObject({
      privacyMode: 'zdr_required',
      trustSignalValue: 'ZDR for every AI role',
      retentionSources: [],
    });
    expect(TRUST_AI_ROUTES.at(-1)).toEqual({
      job: 'Non-meeting voice-note speech-to-text',
      roles: ['transcription'],
      model: TIMELINE_MODELS.transcription.id,
      privacyMode: 'zdr_required',
      selection: PUBLIC_TRANSCRIPTION_PRIVACY_CLAIMS.routeSelection,
    });
  });

  it('publishes a retained route in exact parity with its disclosure', () => {
    const claims = buildPublicTranscriptionPrivacyClaims(RETAINED_TRANSCRIBER);

    expect(claims).toMatchObject({
      model: 'provider/retained-transcriber',
      privacyMode: 'retained_no_training_exception',
      privacyLabel: 'Retained transcription; no training',
      trustSignalValue: 'ZDR by role',
      retentionSources: [
        { href: 'https://openrouter.ai/providers' },
        { href: 'https://provider.example/data-controls' },
      ],
    });
    expect(TRUST_AI_PRIVACY_LABELS.retained_no_training_exception).toContain(
      'Retained transcription; no training',
    );
    const publishedCopy = JSON.stringify(claims);
    expect(publishedCopy).toContain('not training on prompts but retaining them');
    expect(publishedCopy).toContain('up to 30 days');
    expect(claims.privacyDetail).toContain('without material regression');
    expect(claims.termsDetail).toContain('quality and reliability requirements described there');
    expect(publishedCopy).not.toMatch(
      /quality gate|non-inferiority|candidates are evaluated|evidence.*pending/iu,
    );
  });

  it('generates the complete ZDR outcome without retained-provider residue', () => {
    const claims = buildPublicTranscriptionPrivacyClaims({
      id: 'google/chirp-3',
      privacyMode: 'zdr_required',
    });

    expect(claims).toEqual({
      model: 'google/chirp-3',
      privacyMode: 'zdr_required',
      privacyLabel: 'ZDR required',
      routeSelection: 'Speech-to-text with a required ZDR route and no weaker-retention fallback.',
      privacySummary:
        'Non-meeting voice transcription uses google/chirp-3. It requires an eligible ZDR endpoint and fails closed instead of using a weaker-retention route.',
      privacyZdrRoleList:
        'generation, extraction, summarization, media text extraction, embeddings, and non-meeting voice transcription',
      trustSignalValue: 'ZDR for every AI role',
      trustSignalDetail:
        'Every AI role, including voice-note transcription, requires eligible ZDR routing and fails closed.',
      trustIntro:
        'Core AI roles, including non-meeting voice transcription, require zero-data-retention routes.',
      trustDataPath:
        'Only the content needed for a feature leaves Timeline. Every AI role requires an eligible ZDR route and stops rather than request weaker retention.',
      trustDetail:
        'Voice-note transcription uses google/chirp-3. It requires an eligible ZDR endpoint and cannot fall back to weaker retention.',
      trustChecklist: 'Voice-note transcription requires a ZDR route',
      privacyDetail:
        'Non-meeting voice-note transcription uses google/chirp-3. It requires an eligible ZDR endpoint, carries the supported no-collection and cache-disable controls, and fails closed instead of using weaker retention.',
      privacyProviderPurpose:
        'Zero-data-retention-required routing for generation, extraction, media processing, embeddings, and non-meeting voice-note transcription; and non-content usage metadata.',
      privacyRetentionDetail:
        'google/chirp-3 is classified as ZDR required. Timeline requires an eligible zero-data-retention endpoint and fails rather than use a weaker-retention transcription route.',
      termsDetail:
        'Non-meeting voice transcription uses google/chirp-3 with a required ZDR route. It may not downgrade to weaker retention during an outage.',
      retentionSources: [],
    });

    const publishedCopy = JSON.stringify(claims);
    expect(publishedCopy).not.toMatch(/openai|gpt-4o|30 days|quality exception|prompt-retaining/iu);
  });

  it('fails closed when retained disclosure metadata and the privacy class disagree', () => {
    expect(() =>
      buildPublicTranscriptionPrivacyClaims({
        id: 'provider/retained-transcriber',
        privacyMode: 'retained_no_training_exception',
      }),
    ).toThrow(/requires provider-specific public disclosure/iu);

    expect(() =>
      buildPublicTranscriptionPrivacyClaims({
        id: 'provider/zdr-transcriber',
        privacyMode: 'zdr_required',
        retainedNoTrainingDisclosure: RETAINED_TRANSCRIBER.retainedNoTrainingDisclosure,
      }),
    ).toThrow(/must not carry retained-route disclosure/iu);
  });
});
