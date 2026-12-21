import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  attachUniqueHubsToBundles,
  hubEvidenceText,
  hubMentionedInText,
  hubsChanged,
  mentionKeysForHub,
  qualifyWorkspaceContainerHubs,
  qualifyWorkspaceHubs,
  recallRelatedDecisions,
  recallRelatedOpenWork,
  selectPromptObjects,
  stripAmbiguousLifecycleUpdates,
  type WorkspaceHub,
} from '#src/suggestions/hub-context.js';
const cloverCompany: WorkspaceHub = {
  id: 'company-clover',
  type: 'company',
  name: 'Clover',
  aliases: ['Clover Studio'],
  status: 'active',
};

const cloverProject: WorkspaceHub = {
  id: 'project-clover',
  type: 'project',
  name: 'Clover website redesign',
  aliases: [],
  status: 'active',
};

const acmeCompany: WorkspaceHub = {
  id: 'company-acme',
  type: 'company',
  name: 'Acme Labs',
  aliases: ['Acme'],
  status: 'active',
};

const acmeProject: WorkspaceHub = {
  id: 'project-acme',
  type: 'project',
  name: 'Acme project',
  aliases: ['Acme'],
  status: 'active',
};

const otherProject: WorkspaceHub = {
  id: 'project-other',
  type: 'project',
  name: 'Internal tooling',
  aliases: [],
  status: 'active',
};

describe('mentionKeysForHub', () => {
  it('keeps distinctive client tokens and drops generic project words', () => {
    expect(mentionKeysForHub(cloverProject)).toEqual(
      expect.arrayContaining(['Clover website redesign', 'Clover']),
    );
    expect(mentionKeysForHub(cloverProject).map((key) => key.toLowerCase())).not.toContain(
      'website',
    );
    expect(mentionKeysForHub(cloverProject).map((key) => key.toLowerCase())).not.toContain(
      'redesign',
    );
  });
});

describe('hubMentionedInText', () => {
  it('matches a short client name inside a meeting title', () => {
    expect(hubMentionedInText(cloverCompany, 'Clover weekly: ship the login page')).toBe(true);
    expect(hubMentionedInText(cloverProject, 'Clover weekly: ship the login page')).toBe(true);
    expect(hubMentionedInText(acmeCompany, 'Clover weekly: ship the login page')).toBe(false);
  });
});

describe('qualifyWorkspaceHubs', () => {
  it('prefers an exact project name over siblings sharing the same client token', () => {
    const sibling = { ...cloverProject, id: 'project-portal', name: 'Clover partner portal' };
    const qualified = qualifyWorkspaceHubs({
      hubs: [cloverCompany, cloverProject, sibling],
      text: 'For Clover partner portal, implement the invitation form.',
    });
    expect(qualified.uniqueProject).toEqual(sibling);
    expect(qualified.uniqueCompany).toEqual(cloverCompany);
  });

  it('keeps independently named nested projects ambiguous', () => {
    const short = { ...cloverProject, id: 'short', name: 'Northstar', aliases: [] };
    const long = { ...short, id: 'long', name: 'Northstar Mobile' };
    expect(
      qualifyWorkspaceHubs({
        hubs: [short, long],
        text: 'Northstar and Northstar Mobile both need updated onboarding.',
      }).uniqueProject,
    ).toBeNull();
    expect(
      qualifyWorkspaceHubs({
        hubs: [short, long],
        text: 'Northstar Mobile needs updated onboarding.',
      }).uniqueProject,
    ).toEqual(long);
  });

  it('keeps explicitly named sibling projects ambiguous', () => {
    const sibling = { ...cloverProject, id: 'project-portal', name: 'Clover partner portal' };
    expect(
      qualifyWorkspaceHubs({
        hubs: [cloverProject, sibling],
        text: 'Clover website redesign and Clover partner portal both need this.',
      }).uniqueProject,
    ).toBeNull();
  });

  it('does not use a shared short alias to disambiguate sibling projects', () => {
    const sibling = {
      ...cloverProject,
      id: 'project-portal',
      name: 'Clover partner portal',
      aliases: ['Clover'],
    };
    expect(
      qualifyWorkspaceHubs({
        hubs: [{ ...cloverProject, aliases: ['Clover'] }, sibling],
        text: 'Clover needs an invitation form.',
      }).uniqueProject,
    ).toBeNull();
  });

  it('returns unique company and project when one client is named', () => {
    const qualified = qualifyWorkspaceHubs({
      hubs: [cloverCompany, cloverProject, acmeCompany, otherProject],
      text: 'In the Clover meeting we should prepare the login page.',
    });
    expect(qualified.uniqueCompany).toEqual(cloverCompany);
    expect(qualified.uniqueProject).toEqual(cloverProject);
    expect(qualified.mentioned.map((hub) => hub.id).sort()).toEqual([
      'company-clover',
      'project-clover',
    ]);
  });

  it('does not prefer an exact company name over a second company mentioned by short name', () => {
    expect(
      qualifyWorkspaceHubs({
        hubs: [cloverCompany, { ...acmeCompany, aliases: [] }],
        text: 'After the Clover call, also ping Acme about the login page.',
      }).uniqueCompany,
    ).toBeNull();
  });

  it('does not attach a client when two companies are named', () => {
    const qualified = qualifyWorkspaceHubs({
      hubs: [cloverCompany, acmeCompany, cloverProject],
      text: 'After the Clover call, also ping Acme about the login page.',
    });
    expect(qualified.uniqueCompany).toBeNull();
    expect(qualified.uniqueProject).toEqual(cloverProject);
  });

  it('does not treat generic website language as a project mention', () => {
    const qualified = qualifyWorkspaceHubs({
      hubs: [cloverProject, otherProject],
      text: 'We should update the website copy this week.',
    });
    expect(qualified.mentioned).toEqual([]);
    expect(qualified.uniqueProject).toBeNull();
  });
});

describe('hubEvidenceText', () => {
  it('includes meeting titles from metadata so the transcript need not repeat the client', () => {
    const text = hubEvidenceText({
      text: 'We should prepare the login page.',
      sourceMetadata: { meeting_title: 'Clover weekly' },
    });
    expect(text).toContain('We should prepare the login page.');
    expect(text).toContain('Clover weekly');
  });

  it('includes Slack channel, Monday board, and Telegram chat container labels', () => {
    const text = hubEvidenceText({
      text: 'ok lets just do the login thing tomorrow',
      sourceMetadata: { slack_channel_name: 'acme-project-development' },
      window: [
        {
          contentText: 'Status: Working on login',
          sourceMetadata: { monday_board_name: 'Clover-ext' },
        },
      ],
      linkedContext: [
        {
          contentText: 'Voice note from the client chat',
          sourceMetadata: { tg_chat_title: 'Clover client' },
        },
      ],
    });
    expect(text).toContain('acme-project-development');
    expect(text).toContain('Clover-ext');
    expect(text).toContain('Clover client');
  });

  it('reads nested GitHub repo and Linear team names without a provider switch in callers', () => {
    const text = hubEvidenceText({
      text: 'merged the login fix',
      sourceMetadata: {
        github: { type: 'pull_request', repo: 'acme/app', number: 88 },
        linear: {
          team: { name: 'Clover delivery', key: 'FAB' },
          project: { name: 'Clover website' },
        },
      },
    });
    expect(text).toContain('acme/app');
    expect(text).toContain('Clover delivery');
    expect(text).toContain('Clover website');
  });
});

describe('qualifyWorkspaceHubs from container labels', () => {
  it('qualifies Acme from a Slack channel named acme-project-development', () => {
    const qualified = qualifyWorkspaceHubs({
      hubs: [acmeProject, cloverProject, cloverCompany],
      text: hubEvidenceText({
        text: 'yeah we should just ship the login, I can take it',
        sourceMetadata: { slack_channel_name: 'acme-project-development' },
      }),
    });
    expect(qualified.uniqueProject).toEqual(acmeProject);
    expect(qualified.mentioned.map((hub) => hub.id)).toEqual(['project-acme']);
  });

  it('qualifies Clover from a Monday board named Clover-ext', () => {
    const qualified = qualifyWorkspaceHubs({
      hubs: [cloverCompany, cloverProject, acmeCompany, otherProject],
      text: hubEvidenceText({
        text: 'move login to done after QA',
        sourceMetadata: { monday_board_name: 'Clover-ext', monday_item_board_name: 'Clover-ext' },
      }),
    });
    expect(qualified.uniqueCompany).toEqual(cloverCompany);
    expect(qualified.uniqueProject).toEqual(cloverProject);
  });

  it('does not treat a generic #general channel as a unique hub', () => {
    const generalProject: WorkspaceHub = {
      id: 'project-general',
      type: 'project',
      name: 'General website redesign',
      aliases: [],
      status: 'active',
    };
    const qualified = qualifyWorkspaceHubs({
      hubs: [generalProject, cloverProject],
      text: hubEvidenceText({
        text: 'we should update the website copy this week',
        sourceMetadata: { slack_channel_name: 'general' },
      }),
    });
    expect(qualified.mentioned).toEqual([]);
    expect(qualified.uniqueProject).toBeNull();
  });

  it('refuses when a mixed channel name hits two companies and two projects', () => {
    const qualified = qualifyWorkspaceHubs({
      hubs: [cloverCompany, acmeCompany, cloverProject, acmeProject],
      text: hubEvidenceText({
        text: 'can someone take the login page',
        sourceMetadata: { slack_channel_name: 'acme-clover-shared' },
      }),
    });
    expect(qualified.uniqueCompany).toBeNull();
    expect(qualified.uniqueProject).toBeNull();
    expect(qualified.mentioned.map((hub) => hub.id).sort()).toEqual([
      'company-acme',
      'company-clover',
      'project-acme',
      'project-clover',
    ]);
  });
});

describe('qualifyWorkspaceContainerHubs', () => {
  const route = (conversationText: string, slack_channel_name = 'acme-project-development') =>
    qualifyWorkspaceContainerHubs({
      hubs: [acmeProject, cloverProject, cloverCompany],
      sourceMetadata: { slack_channel_name },
      conversationText,
    })?.uniqueProject?.id;

  it('routes a dedicated channel even when the chat uses ordinary hedges and prepositions', () => {
    for (const text of [
      'If the login still fails, could you look at it? Not urgent, maybe tomorrow.',
      'I might fix the export for Friday without the new API.',
      'Acme wants the login fixed before the demo.',
      'Can you ship the login for review by Friday?',
    ])
      expect(route(text)).toBe('project-acme');
  });

  it('yields when the chat names a different project or company, or rules out the container', () => {
    for (const text of [
      'Can someone fix the Clover website redesign header?',
      'This is for the Zephyr project, not this channel.',
      'The export bug is not part of Acme, it is internal.',
      'Unrelated to this channel: please renew the office lease.',
      'Please ship the login as standalone work.',
      'Please ship the login for orion portal.',
      'Please ship the login. It is probably for Clover.',
      'This could be for the mobile app.',
      'The export bug is not related to this channel.',
      'Please ship the login for our orion portal.',
    ])
      expect(route(text)).toBeUndefined();
    expect(route('Please fix the login.', 'general')).toBeUndefined();
  });

  it('yields when the chat names a different deal or vendor, or rules out this deal', () => {
    const hubs: WorkspaceHub[] = [
      acmeProject,
      { id: 'deal-globex', type: 'deal', name: 'Globex renewal', aliases: [], status: 'active' },
      { id: 'vendor-initech', type: 'vendor', name: 'Initech', aliases: [], status: 'active' },
    ];
    const routeWith = (conversationText: string) =>
      qualifyWorkspaceContainerHubs({
        hubs,
        sourceMetadata: { slack_channel_name: 'acme-project-development' },
        conversationText,
      })?.uniqueProject?.id;
    expect(routeWith('Please send the contract today.')).toBe('project-acme');
    for (const text of [
      'Please send the Globex renewal contract today.',
      'Initech needs the signed contract today.',
      'Please send the contract today; it is not for the deal.',
    ])
      expect(routeWith(text)).toBeUndefined();
  });

  it('routes to a container whose own name starts with a possessive', () => {
    const ourWorld: WorkspaceHub = {
      id: 'project-our-world',
      type: 'project',
      name: 'Our World',
      aliases: [],
      status: 'active',
    };
    const routeOurWorld = (conversationText: string) =>
      qualifyWorkspaceContainerHubs({
        hubs: [ourWorld, cloverProject],
        sourceMetadata: { slack_channel_name: 'our-world-development' },
        conversationText,
      })?.uniqueProject?.id;
    expect(routeOurWorld('Please fix the login for Our World.')).toBe('project-our-world');
    expect(routeOurWorld('Please fix the login for our orion portal.')).toBeUndefined();
  });
});

describe('selectPromptObjects', () => {
  it('keeps mentioned hubs ahead of recency-only objects', () => {
    const mentioned = [{ id: 'company-clover' }];
    const recent = Array.from({ length: 40 }, (_, index) => ({ id: `noise-${String(index)}` }));
    const selected = selectPromptObjects({ mentioned, recent, limit: 40 });
    expect(selected[0]).toEqual({ id: 'company-clover' });
    expect(selected).toHaveLength(40);
    expect(selected.some((row) => row.id === 'noise-39')).toBe(false);
  });

  it('keeps related open work ahead of recency fill', () => {
    const related = [{ id: 'task-branding' }];
    const recent = Array.from({ length: 40 }, (_, index) => ({ id: `noise-${String(index)}` }));
    const selected = selectPromptObjects({ mentioned: [], related, recent, limit: 40 });
    expect(selected[0]).toEqual({ id: 'task-branding' });
    expect(selected).toHaveLength(40);
  });
});

describe('recallRelatedOpenWork', () => {
  it('recalls a week-old branding task from later brand-book evidence', () => {
    const recalled = recallRelatedOpenWork({
      objects: [
        {
          id: 'task-branding',
          type: 'task',
          name: 'Create branding and name proposal',
          aliases: [],
          status: 'open',
        },
        {
          id: 'task-login',
          type: 'task',
          name: 'Prepare the login page',
          aliases: [],
          status: 'open',
        },
        ...Array.from({ length: 40 }, (_, index) => ({
          id: `topic-${String(index)}`,
          type: 'topic',
          name: `Noise topic ${String(index)}`,
          aliases: [],
          status: 'active',
        })),
      ],
      text: 'the final branding guide is in Drive, we picked the sample name and already emailed Clover the PDF',
    });
    expect(recalled.map((row) => row.id)).toEqual(['task-branding']);
  });

  it('lists both overlapping open tasks so the model can refuse a guess', () => {
    const recalled = recallRelatedOpenWork({
      objects: [
        {
          id: 'task-branding',
          type: 'task',
          name: 'Create branding and name proposal',
          status: 'open',
        },
        {
          id: 'task-print',
          type: 'task',
          name: 'Print the brand book',
          status: 'open',
        },
      ],
      text: 'brand book v3 is in drive',
    });
    expect(recalled.map((row) => row.id).sort()).toEqual(['task-branding', 'task-print']);
  });

  it('does not recall done work or generic website tasks from brand-book evidence', () => {
    const recalled = recallRelatedOpenWork({
      objects: [
        {
          id: 'task-done',
          type: 'task',
          name: 'Create branding and name proposal',
          status: 'done',
        },
        {
          id: 'task-website',
          type: 'task',
          name: 'Update the website copy',
          status: 'open',
        },
      ],
      text: 'brand book v3 is in drive',
    });
    expect(recalled).toEqual([]);
  });
});

describe('stripAmbiguousLifecycleUpdates', () => {
  it('drops a guessed done when two related open tasks could own the write', () => {
    const stripped = stripAmbiguousLifecycleUpdates({
      relatedOpenWorkIds: ['task-branding', 'task-print'],
      bundles: [
        {
          items: [
            {
              operation: 'update',
              targetKind: 'task',
              targetId: 'task-branding',
              title: 'Mark branding done',
              proposedPayload: { status: 'done' },
            },
          ],
        },
      ],
    });
    expect(stripped).toEqual([]);
  });

  it('keeps a unique related-task done and non-lifecycle fields on an ambiguous target', () => {
    const unique = stripAmbiguousLifecycleUpdates({
      relatedOpenWorkIds: ['task-branding'],
      bundles: [
        {
          items: [
            {
              operation: 'update',
              targetKind: 'task',
              targetId: 'task-branding',
              title: 'Mark branding done',
              proposedPayload: { status: 'done' },
            },
          ],
        },
      ],
    });
    expect(unique[0]?.items[0]?.proposedPayload).toEqual({ status: 'done' });

    const assigneeKept = stripAmbiguousLifecycleUpdates({
      relatedOpenWorkIds: ['task-branding', 'task-print'],
      bundles: [
        {
          items: [
            {
              operation: 'update',
              targetKind: 'task',
              targetId: 'task-branding',
              title: 'Assign branding',
              proposedPayload: { status: 'done', ownerUserId: 'user-1' },
            },
          ],
        },
      ],
    });
    expect(assigneeKept[0]?.items[0]?.proposedPayload).toEqual({ ownerUserId: 'user-1' });
  });
});

describe('attachUniqueHubsToBundles', () => {
  it('fills a bare task create with the unique project and company relation', () => {
    const [bundle] = attachUniqueHubsToBundles({
      bundles: [
        {
          items: [
            {
              operation: 'create',
              targetKind: 'task',
              title: 'Prepare the login page',
              proposedPayload: { canonicalName: 'Prepare the login page' },
            },
          ],
        },
      ],
      qualified: {
        mentioned: [cloverCompany, cloverProject],
        uniqueProject: cloverProject,
        uniqueCompany: cloverCompany,
      },
    });
    expect(bundle?.items[0]?.proposedPayload).toMatchObject({
      canonicalName: 'Prepare the login page',
      parentObjectId: 'project-clover',
      projectName: 'Clover website redesign',
      localRef: 'prepare-the-login-page',
    });
    expect(bundle?.items[1]).toMatchObject({
      targetKind: 'object_relationship',
      proposedPayload: {
        kind: 'related',
        fromRef: 'prepare-the-login-page',
        toEntityId: 'company-clover',
      },
    });
  });

  it('overwrites a model-proposed project with the unique qualified hub', () => {
    const existing = [
      {
        operation: 'create',
        targetKind: 'task',
        title: 'Prepare the login page',
        proposedPayload: {
          canonicalName: 'Prepare the login page',
          parentObjectId: 'project-other',
          localRef: 'login',
        },
      },
      {
        operation: 'create',
        targetKind: 'object_relationship',
        title: 'Relate login to Clover',
        proposedPayload: { kind: 'related', fromRef: 'login', toEntityId: 'company-clover' },
      },
    ];
    const [bundle] = attachUniqueHubsToBundles({
      bundles: [{ items: existing }],
      qualified: {
        mentioned: [cloverCompany, cloverProject],
        uniqueProject: cloverProject,
        uniqueCompany: cloverCompany,
      },
    });
    expect(bundle?.items).toHaveLength(2);
    expect(bundle?.items[0]?.proposedPayload).toMatchObject({
      parentObjectId: 'project-clover',
      projectName: 'Clover website redesign',
    });
  });

  it('strips a model-proposed project when qualify is silent', () => {
    const [bundle] = attachUniqueHubsToBundles({
      bundles: [
        {
          items: [
            {
              operation: 'create',
              targetKind: 'task',
              title: 'Update the website copy',
              proposedPayload: {
                canonicalName: 'Update the website copy',
                parentObjectId: 'project-clover',
                projectName: 'Clover website redesign',
              },
            },
          ],
        },
      ],
      qualified: { mentioned: [], uniqueProject: null, uniqueCompany: null },
    });
    expect(bundle?.items[0]?.proposedPayload.parentObjectId).toBeUndefined();
    expect(bundle?.items[0]?.proposedPayload.projectName).toBeUndefined();
  });

  it('reports when attached hubs changed the pending items', () => {
    const before = [
      {
        operation: 'create',
        targetKind: 'task',
        title: 'Prepare the login page',
        proposedPayload: { canonicalName: 'Prepare the login page' },
      },
    ];
    const [after] = attachUniqueHubsToBundles({
      bundles: [{ items: before }],
      qualified: {
        mentioned: [cloverCompany],
        uniqueProject: null,
        uniqueCompany: cloverCompany,
      },
    });
    expect(hubsChanged(before, after?.items ?? [])).toBe(true);
    expect(hubsChanged(before, before)).toBe(false);
  });
});

describe('explicit completion among recalled candidates', () => {
  const relatedOpenWork = [
    { id: 'access', name: 'Review access matrix' },
    { id: 'backup', name: 'Review backup matrix' },
  ];
  for (const evidenceText of [
    'Is the access matrix review finished?',
    'If the access matrix review is finished, tell me.',
    'I think the access matrix review is finished.',
    'The access matrix review is not finished.',
    'Review access matrix is finished. Review access matrix is not finished.',
    'Review access matrix is finished. Review access matrix is still not done.',
    'Review access matrix is finished. Review access matrix is only partially finished.',
    'Review access matrix is finished. Review access matrix isn’t finished.',
    'Review access matrix is finished. Review access matrix is still in progress.',
    'Review access matrix is finished. Review access matrix has been reopened.',
    'The matrix review is finished.',
    'Review access matrix is still pending while the deployment finished.',
  ]) {
    it(`does not treat uncertain or incomplete identification as completion: ${evidenceText}`, () => {
      expect(
        stripAmbiguousLifecycleUpdates({
          evidenceText,
          relatedOpenWork,
          relatedOpenWorkIds: ['access', 'backup'],
          bundles: [
            {
              items: [
                {
                  operation: 'update',
                  targetKind: 'task',
                  targetId: 'access',
                  title: 'Access review',
                  proposedPayload: { status: 'done' },
                },
              ],
            },
          ],
        }),
      ).toEqual([]);
    });
  }
  it('does not lose short words that distinguish two identities', () => {
    expect(
      stripAmbiguousLifecycleUpdates({
        evidenceText: 'Review US policy is done.',
        relatedOpenWork: [
          { id: 'eu', name: 'Review EU policy' },
          { id: 'backup', name: 'Review backup matrix' },
        ],
        relatedOpenWorkIds: ['eu', 'backup'],
        bundles: [
          {
            items: [
              {
                operation: 'update',
                targetKind: 'object',
                targetId: 'eu',
                title: 'Review EU policy',
                proposedPayload: { status: 'done' },
              },
            ],
          },
        ],
      }),
    ).toEqual([]);
  });
  it('does not let older linked evidence override a later correction', () => {
    expect(
      stripAmbiguousLifecycleUpdates({
        sourceEvidence: [
          { contentText: 'Review access matrix is not done.', occurredAt: new Date('2026-06-12') },
          { contentText: 'Review access matrix is done.', occurredAt: new Date('2026-06-11') },
        ],
        relatedOpenWork,
        relatedOpenWorkIds: ['access', 'backup'],
        bundles: [
          {
            items: [
              {
                operation: 'update',
                targetKind: 'object',
                targetId: 'access',
                title: 'Access review',
                proposedPayload: { status: 'done' },
              },
            ],
          },
        ],
      }),
    ).toEqual([]);
  });
  it('does not let a forwarded body override the envelope introduction', () => {
    for (const date of ['', 'Date: Thu, 11 Jun 2026 08:00:00 GMT\n']) {
      expect(
        stripAmbiguousLifecycleUpdates({
          sourceEvidence: [
            {
              source: 'email',
              occurredAt: new Date('2026-06-12T08:00:00Z'),
              contentText: `Review access matrix is not done.\n\nForwarded message 1:\nFrom: Jordan <jordan@example.test>\n${date}Subject: Review access matrix\n\nReview access matrix is done.`,
            },
          ],
          relatedOpenWork,
          relatedOpenWorkIds: ['access', 'backup'],
          bundles: [
            {
              items: [
                {
                  operation: 'update',
                  targetKind: 'object',
                  targetId: 'access',
                  title: 'Access review',
                  proposedPayload: { status: 'done' },
                },
              ],
            },
          ],
        }),
      ).toEqual([]);
    }
  });
  it('orders an undated nested forward before the dated enclosing message', () => {
    const contentText = [
      'Forwarded message 1:',
      'From: Jordan <jordan@example.test>',
      'Date: Thu, 11 Jun 2026 08:00:00 GMT',
      '',
      'Review access matrix is not done.',
      '',
      'Forwarded message 2:',
      'From: Lee <lee@example.test>',
      '',
      'Review access matrix is done.',
    ].join('\n');
    expect(
      stripAmbiguousLifecycleUpdates({
        sourceEvidence: [
          { source: 'email', occurredAt: new Date('2026-06-12T08:00:00Z'), contentText },
        ],
        relatedOpenWork,
        relatedOpenWorkIds: ['access', 'backup'],
        bundles: [
          {
            items: [
              {
                operation: 'update',
                targetKind: 'object',
                targetId: 'access',
                title: 'Access review',
                proposedPayload: { status: 'done' },
              },
            ],
          },
        ],
      }),
    ).toEqual([]);
  });
  it('cannot complete a migration in the opposite direction', () => {
    expect(
      stripAmbiguousLifecycleUpdates({
        evidenceText: 'Migrate US to EU is done.',
        relatedOpenWork: [
          { id: 'eu-to-us', name: 'Migrate EU to US' },
          { id: 'backup', name: 'Review backup matrix' },
        ],
        relatedOpenWorkIds: ['eu-to-us', 'backup'],
        bundles: [
          {
            items: [
              {
                operation: 'update',
                targetKind: 'object',
                targetId: 'eu-to-us',
                title: 'Migrate EU to US',
                proposedPayload: { status: 'done' },
              },
            ],
          },
        ],
      }),
    ).toEqual([]);
  });
  it('preserves the latest affirmative completion after a denial', () => {
    const bundles = [
      {
        items: [
          {
            operation: 'update',
            targetKind: 'object',
            targetId: 'access',
            title: 'Access review',
            proposedPayload: { status: 'done' },
          },
        ],
      },
    ];
    expect(
      stripAmbiguousLifecycleUpdates({
        evidenceText: 'Review access matrix is not finished. Review access matrix is finished.',
        relatedOpenWork,
        relatedOpenWorkIds: ['access', 'backup'],
        bundles,
      }),
    ).toEqual(bundles);
  });
});

it('does not use a model project name to resolve a broad shared client mention', () => {
  const hubs = ['Orion Client Portal', 'Orion Team Console'].map((name, index) => ({
    ...cloverProject,
    id: `orion-${index}`,
    name,
  }));
  const qualified = qualifyWorkspaceHubs({
    hubs,
    text: 'For Orion, prepare the migration checklist.',
  });
  expect(qualified.mentioned).toHaveLength(2);
  expect(qualified.explicitlyNamed).toEqual([]);
  const [bundle] = attachUniqueHubsToBundles({
    qualified,
    bundles: [
      {
        items: [
          {
            operation: 'create',
            targetKind: 'task',
            title: 'Prepare migration checklist',
            proposedPayload: {
              canonicalName: 'Prepare migration checklist',
              parentObjectId: 'orion-0',
              projectName: 'Orion Client Portal',
            },
          },
        ],
      },
    ],
  });
  expect(bundle?.items[0]?.proposedPayload.parentObjectId).toBeUndefined();
});

describe('recallRelatedDecisions', () => {
  const decision = (id: string, name: string, status: string, type = 'decision') => ({
    id,
    type,
    name,
    aliases: [],
    status,
  });

  it('recalls standing decisions that a reversal mentions loosely', () => {
    const recalled = recallRelatedDecisions({
      objects: [
        decision('postgres', 'Use Postgres for analytics', 'accepted'),
        decision('pricing', 'Raise annual pricing', 'accepted'),
      ],
      text: 'We are dropping Postgres and switching to ClickHouse instead.',
    });

    expect(recalled.map((row) => row.id)).toEqual(['postgres']);
  });

  it('skips decisions that are no longer standing and records that are not decisions', () => {
    const recalled = recallRelatedDecisions({
      objects: [
        decision('superseded', 'Use Postgres for analytics', 'superseded'),
        decision('rejected', 'Host Postgres ourselves', 'rejected'),
        decision('task', 'Migrate Postgres backups', 'open', 'task'),
      ],
      text: 'We are dropping Postgres and switching to ClickHouse instead.',
    });

    expect(recalled).toEqual([]);
  });
});
