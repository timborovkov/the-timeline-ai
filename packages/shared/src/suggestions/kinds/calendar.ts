import { EVENT_VISIBILITIES } from '@timeline/db/contracts/workspace-access';
import { z } from 'zod';

import { CALENDAR_AVAILABILITIES, RECURRENCE_EDIT_SCOPES } from '#src/calendar/contract.js';
import { uuid } from '#src/suggestions/kinds/fields.js';
import type { ProposalKindSpec } from '#src/suggestions/kinds/index.js';
import {
  calendarCreateDraftIssues,
  normalizeCalendarProposalAliases,
} from '#src/suggestions/proposal-payload.js';

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const calendarCreatePayload = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  startDate: z.string().regex(LOCAL_DATE_RE).optional(),
  endDate: z.string().regex(LOCAL_DATE_RE).optional(),
  timezone: z.string().max(100).default('UTC'),
  allDay: z.boolean().default(false),
  location: z.string().trim().max(500).nullable().optional(),
  showAs: z.enum(CALENDAR_AVAILABILITIES).optional(),
  rrule: z.string().trim().max(2000).nullable().optional(),
  recurrenceEditMode: z.enum(RECURRENCE_EDIT_SCOPES).optional(),
  visibility: z.enum(EVENT_VISIBILITIES).default('team'),
  visibilityUserIds: z.array(uuid).nullable().optional(),
  reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  linkedEntityIds: z.array(uuid).max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  proposalGroupId: z.string().trim().max(120).optional(),
  proposalStatus: z.enum(['tentative', 'confirmed']).optional(),
  proposalRole: z.enum(['slot', 'selected_slot']).optional(),
});

export const calendarUpdatePayload = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  startAt: z.iso.datetime().optional(),
  endAt: z.iso.datetime().optional(),
  startDate: z.string().regex(LOCAL_DATE_RE).optional(),
  endDate: z.string().regex(LOCAL_DATE_RE).optional(),
  timezone: z.string().max(100).optional(),
  allDay: z.boolean().optional(),
  location: z.string().trim().max(500).nullable().optional(),
  showAs: z.enum(CALENDAR_AVAILABILITIES).optional(),
  rrule: z.string().trim().max(2000).nullable().optional(),
  recurrenceEditMode: z.enum(RECURRENCE_EDIT_SCOPES).optional(),
  visibility: z.enum(EVENT_VISIBILITIES).optional(),
  visibilityUserIds: z.array(uuid).nullable().optional(),
  reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  linkedEntityIds: z.array(uuid).max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  proposalGroupId: z.string().trim().max(120).optional(),
  proposalStatus: z.enum(['tentative', 'confirmed']).optional(),
  proposalRole: z.enum(['slot', 'selected_slot']).optional(),
});

export const calendarEventKind = {
  label: 'calendar event',
  draftable: true,
  surface: 'calendar',
  payloads: {
    create: calendarCreatePayload,
    update: calendarUpdatePayload,
    archive_or_cancel: calendarUpdatePayload,
  },
  unsupportedOperation: 'Calendar proposals only support create/update/cancel',
  missingTarget: 'The target calendar event is missing.',
  revisionLockedKeys: [],
  normalizeDraft: normalizeCalendarProposalAliases,
  draftIssues: (payload, operation) =>
    operation === 'create' ? calendarCreateDraftIssues(payload) : [],
} satisfies ProposalKindSpec;
