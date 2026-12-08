import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  absoluteDigestAppUrl,
  digestActivityStats,
  digestContentSections,
  digestSectionBody,
  digestSummaryParagraphs,
  formatDigestActivityLines,
  formatDigestCalendarEvent,
  formatDigestCalendarEventDetail,
  formatDigestDate,
  formatDigestObjectType,
  formatDigestTask,
  formatDigestTaskDetail,
  formatDigestWindowRange,
} from '#src/messaging/digest-format.js';
import type {
  BillingUsageAlertMessageInput,
  ConnectionAttentionMessageInput,
  DailyDigestMessageInput,
  EmailVerificationMessageInput,
  MessageInput,
  MessageIntent,
  PasswordResetMessageInput,
  RenderedMessage,
  SupportRequestMessageInput,
  TeamInviteMessageInput,
  TeamDeletionMessageInput,
  WelcomeMessageInput,
} from '#src/messaging/types.js';
import {
  updateCoveringRange,
  updateSectionLabel,
  updateSubject,
  updateWorkspaceUrl,
} from '#src/messaging/update-format.js';

type TemplateName =
  | 'base'
  | 'billing-usage-alert'
  | 'daily-digest'
  | 'email-verification'
  | 'password-reset'
  | 'support-request'
  | 'team-invite'
  | 'welcome';

const templateDir = join(dirname(fileURLToPath(import.meta.url)), 'email-templates');
const templateCache = new Map<TemplateName, string>();

function loadTemplate(name: TemplateName): string {
  const cached = templateCache.get(name);
  if (cached) return cached;
  const template = readFileSync(join(templateDir, `${name}.html`), 'utf8');
  templateCache.set(name, template);
  return template;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric' });
}

function renderTemplate(
  template: string,
  values: Record<string, string>,
  rawValues: Record<string, string> = {},
): string {
  return template
    .replaceAll(/\{\{\{\s*([a-zA-Z0-9_]+)\s*\}\}\}/g, (_match, key: string) => rawValues[key] ?? '')
    .replaceAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) =>
      escapeHtml(values[key] ?? ''),
    );
}

function htmlLayout(input: {
  preview: string;
  title: string;
  body: string;
  cta?: { href: string; label: string };
}): string {
  const cta = input.cta
    ? `<p style="margin: 24px 0;"><a href="${escapeHtml(input.cta.href)}" style="display: inline-block; padding: 10px 14px; background: #68a500; color: #fff; text-decoration: none; border-radius: 4px; font-weight: 600;">${escapeHtml(
        input.cta.label,
      )}</a></p>`
    : '';
  return renderTemplate(
    loadTemplate('base'),
    {
      preview: input.preview,
      title: input.title,
    },
    {
      body: input.body,
      ctaBlock: cta,
    },
  );
}

function htmlList(items: string[]): string {
  return items.length
    ? `<ul style="font-size: 14px; line-height: 1.55; padding-left: 20px;">${items
        .map((item) => `<li>${escapeHtml(item)}</li>`)
        .join('')}</ul>`
    : '<p style="font-size: 14px; color: #747b7b;">None</p>';
}

function htmlAppLinks(title: string, items: { href: string | null; label: string }[]): string {
  const links = items.flatMap((item) =>
    item.href ? [{ href: item.href, label: item.label }] : [],
  );
  if (links.length === 0) return '';
  return `<p style="font-size: 13px; line-height: 1.55; margin: 20px 0 0">${escapeHtml(
    title,
  )} ${links
    .map(
      (item) =>
        `<a href="${escapeHtml(item.href)}" style="color: #68a500; text-decoration: underline;">${escapeHtml(item.label)}</a>`,
    )
    .join(' · ')}</p>`;
}

function htmlNamedLinkedList(
  title: string,
  items: { href: string | null; label: string; detail: string }[],
): string {
  if (items.length === 0) return '';
  const list = `<ul style="font-size: 14px; line-height: 1.55; padding-left: 20px;">${items
    .map((item) => {
      const label = item.href
        ? `<a href="${escapeHtml(item.href)}" style="color: #68a500; text-decoration: underline;">${escapeHtml(item.label)}</a>`
        : escapeHtml(item.label);
      const detail = item.detail ? ` ${escapeHtml(item.detail)}` : '';
      return `<li>${label}${detail}</li>`;
    })
    .join('')}</ul>`;
  return `<h2 style="font-size: 14px; margin: 20px 0 8px">${escapeHtml(title)}</h2>\n${list}`;
}

function textLinkedLines(items: { href: string | null; text: string }[]): string[] {
  return items.flatMap((item) =>
    item.href ? [`- ${item.text}`, `  ${item.href}`] : [`- ${item.text}`],
  );
}

function htmlParagraphs(items: string[]): string {
  return items
    .map(
      (item) =>
        `<p style="font-size: 15px; line-height: 1.55; margin: 0 0 14px">${escapeHtml(item)}</p>`,
    )
    .join('\n');
}

function htmlActivityBlock(lines: string[]): string {
  if (lines.length === 0) return '';
  return [
    `<h2 style="font-size: 14px; margin: 20px 0 8px">Activity</h2>`,
    `<p style="font-size: 14px; line-height: 1.55; margin: 0 0 8px">${lines
      .map((line) => escapeHtml(line))
      .join(' · ')}</p>`,
  ].join('\n');
}

function htmlDateBlock(date: string): string {
  return `<p style="font-size: 14px; margin: 0 0 16px">${escapeHtml(date)}</p>`;
}

function htmlWindowBlock(range: string): string {
  return `<p style="font-size: 12px; color: #747b7b; margin: 20px 0 0;">Covering ${escapeHtml(range)}</p>`;
}

function htmlDigestSections(sections: ReturnType<typeof digestContentSections>): string {
  return sections
    .map((section) => {
      const body = digestSectionBody(section);
      const content = section.body
        ? `<p style="font-size: 14px; line-height: 1.55; margin: 0 0 8px">${escapeHtml(body)}</p>`
        : htmlList(section.items);
      return [
        `<h2 style="font-size: 14px; margin: 20px 0 8px">${escapeHtml(section.title)}</h2>`,
        content,
      ].join('\n');
    })
    .join('\n');
}

function htmlListItems(items: string[]): string {
  return items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
}

function renderBody(
  name: Exclude<TemplateName, 'base'>,
  values: Record<string, string>,
  rawValues: Record<string, string> = {},
): string {
  return renderTemplate(loadTemplate(name), values, rawValues);
}

function renderTeamInvite(input: TeamInviteMessageInput): RenderedMessage {
  const roleLabel = input.role === 'admin' ? 'an admin' : 'a member';
  const expires = formatDate(input.expiresAt);
  const subject = `You're invited to join ${input.teamName} on The Timeline`;
  const preview = `${input.inviterName} invited you to join ${input.teamName}.`;
  const textBody = [
    `${input.inviterName} invited you to join ${input.teamName} as ${roleLabel}.`,
    '',
    `Accept the invite: ${input.inviteUrl}`,
    '',
    `This invite expires on ${expires}.`,
  ].join('\n');
  const htmlBody = htmlLayout({
    preview,
    title: `Join ${input.teamName}`,
    body: renderBody('team-invite', {
      inviterName: input.inviterName,
      teamName: input.teamName,
      roleLabel,
      expires,
      inviteUrl: input.inviteUrl,
    }),
    cta: { href: input.inviteUrl, label: 'Join team' },
  });
  return {
    intent: 'team_invite',
    to: input.to,
    subject,
    textBody,
    htmlBody,
    previewText: preview,
    metadata: { message_intent: 'team_invite' },
  };
}

function renderSupportRequest(input: SupportRequestMessageInput): RenderedMessage {
  const typeLabel = input.tag ?? input.requestType;
  const subject = `[Timeline support] ${typeLabel} from ${input.name}`;
  const textBody = [
    `Support request ${input.requestId}`,
    `Type: ${input.requestType}`,
    ...(input.tag ? [`Tag: ${input.tag}`] : []),
    `Name: ${input.name}`,
    `Email: ${input.email}`,
    `Surface: ${input.surface ?? 'n/a'}`,
    `Error reference: ${input.errorReference ?? 'n/a'}`,
    `Release: ${input.release ?? 'n/a'}`,
    `User ID: ${input.userId ?? 'anonymous'}`,
    `Team ID: ${input.teamId ?? 'n/a'}`,
    `Team role: ${input.teamRole ?? 'n/a'}`,
    '',
    input.message,
  ].join('\n');
  const htmlBody = htmlLayout({
    preview: `Support request from ${input.name}`,
    title: `Support request: ${typeLabel}`,
    body: renderBody('support-request', {
      name: input.name,
      email: input.email,
      requestId: input.requestId,
      userId: input.userId ?? 'anonymous',
      teamId: input.teamId ?? 'n/a',
      teamRole: input.teamRole ?? 'n/a',
      surface: input.surface ?? 'n/a',
      errorReference: input.errorReference ?? 'n/a',
      release: input.release ?? 'n/a',
      message: input.message,
    }),
  });
  return {
    intent: 'support_request',
    to: input.supportEmail,
    replyTo: input.email,
    subject,
    textBody,
    htmlBody,
    previewText: `Support request from ${input.name}`,
    metadata: {
      message_intent: 'support_request',
      support_request_id: input.requestId,
      request_type: input.requestType,
      ...(input.tag ? { support_tag: input.tag } : {}),
    },
  };
}

function renderWelcome(input: WelcomeMessageInput): RenderedMessage {
  const name = input.name?.trim() ?? 'there';
  const subject = 'Welcome to The Timeline';
  const preview = `Recover the context behind the work in ${input.teamName}.`;
  const steps = [
    'Start with one project source: a Slack channel, Telegram group, or existing document.',
    'Ask why a decision was made or what remains open, then check the answer’s sources.',
    'Review proposed changes to keep shared records current for teammates and agents.',
  ];
  const textBody = [
    `Hi ${name},`,
    '',
    `Welcome to The Timeline. Your ${input.teamName} workspace is ready.`,
    '',
    ...steps.map((step, i) => `${i + 1}. ${step}`),
    '',
    `Open your dashboard: ${input.dashboardUrl}`,
  ].join('\n');
  const htmlBody = htmlLayout({
    preview,
    title: 'Welcome to The Timeline',
    body: renderBody(
      'welcome',
      {
        name,
        teamName: input.teamName,
      },
      { steps: htmlListItems(steps) },
    ),
    cta: { href: input.dashboardUrl, label: 'Open dashboard' },
  });
  return {
    intent: 'welcome',
    to: input.to,
    subject,
    textBody,
    htmlBody,
    previewText: preview,
    metadata: { message_intent: 'welcome' },
  };
}

function renderEmailVerification(input: EmailVerificationMessageInput): RenderedMessage {
  const expires = formatDate(input.expiresAt);
  const subject = 'Verify your email for The Timeline';
  const preview = 'Confirm this email address to finish setting up The Timeline.';
  const textBody = [
    'Verify your email address for The Timeline.',
    '',
    `Verify email: ${input.verificationUrl}`,
    '',
    `This link expires on ${expires}.`,
  ].join('\n');
  const htmlBody = htmlLayout({
    preview,
    title: 'Verify your email',
    body: renderBody('email-verification', {
      expires,
      verificationUrl: input.verificationUrl,
    }),
    cta: { href: input.verificationUrl, label: 'Verify email' },
  });
  return {
    intent: 'email_verification',
    to: input.to,
    subject,
    textBody,
    htmlBody,
    previewText: preview,
    metadata: { message_intent: 'email_verification' },
  };
}

function renderPasswordReset(input: PasswordResetMessageInput): RenderedMessage {
  const expires = input.expiresAt.toUTCString();
  const subject = 'Reset your password for The Timeline';
  const preview = 'Choose a new password for your Timeline account.';
  const textBody = [
    'Reset your password for The Timeline.',
    '',
    `Reset password: ${input.resetUrl}`,
    '',
    `This link expires on ${expires} (30 minutes after the request).`,
    'If you did not request this, you can ignore this email. Your password has not changed.',
  ].join('\n');
  const htmlBody = htmlLayout({
    preview,
    title: 'Reset your password',
    body: renderBody('password-reset', {
      expires,
      resetUrl: input.resetUrl,
    }),
    cta: { href: input.resetUrl, label: 'Reset password' },
  });
  return {
    intent: 'password_reset',
    to: input.to,
    subject,
    textBody,
    htmlBody,
    previewText: preview,
    metadata: { message_intent: 'password_reset' },
  };
}

function renderScheduledUpdate(input: DailyDigestMessageInput): RenderedMessage {
  const { payload, digestUrl, teamId } = input;
  const subject = updateSubject(payload);
  const date = formatDigestDate(payload.windowEnd, payload.timezone);
  const previewText = payload.summary;
  const groups = (payload.update?.groups ?? []).map((group) => ({
    title: updateSectionLabel(group.section),
    items: group.items.map((item) => ({
      ...item,
      links: item.links.flatMap((source) => {
        const href = teamId
          ? updateWorkspaceUrl(digestUrl, source.href, teamId)
          : absoluteDigestAppUrl(digestUrl, source.href);
        return href ? [{ label: source.label, href }] : [];
      }),
    })),
  }));
  const textBody = [
    subject,
    date,
    '',
    ...groups.flatMap((group) => [
      group.title,
      ...group.items.flatMap((item) => [
        `- ${item.title}${item.detail ? ` · ${item.detail}` : ''}`,
        ...item.links.map((source) => `  ${source.label} ${source.href}`),
      ]),
      '',
    ]),
    `Covering ${updateCoveringRange(payload)}`,
    `Open update ${digestUrl}`,
  ].join('\n');
  const body = [
    htmlDateBlock(date),
    ...groups.map((group) =>
      [
        `<h2 style="font-size: 15px; margin: 26px 0 4px;">${escapeHtml(group.title)}</h2>`,
        ...group.items.map((item) => {
          const links = item.links
            .map(
              (source) =>
                `<a href="${escapeHtml(source.href)}" style="color: #436b08; text-decoration: underline;">${escapeHtml(source.label)}</a>`,
            )
            .join(' · ');
          return [
            '<div style="border-top: 1px solid #e1e5de; padding: 12px 0;">',
            `<p style="font-size: 15px; font-weight: 600; line-height: 1.45; margin: 0;">${escapeHtml(item.title)}</p>`,
            item.detail
              ? `<p style="font-size: 14px; line-height: 1.5; margin: 4px 0 0;">${escapeHtml(item.detail)}</p>`
              : '',
            links
              ? `<p style="font-size: 13px; line-height: 1.5; margin: 4px 0 0;">${links}</p>`
              : '',
            '</div>',
          ].join('');
        }),
      ].join('\n'),
    ),
    htmlWindowBlock(updateCoveringRange(payload)),
  ].join('\n');
  return {
    intent: 'daily_digest',
    to: input.to,
    subject,
    textBody,
    htmlBody: htmlLayout({
      preview: previewText,
      title: subject,
      body,
      cta: { href: digestUrl, label: 'Open update' },
    }),
    previewText,
    metadata: { message_intent: 'daily_digest' },
  };
}

function renderDailyDigest(input: DailyDigestMessageInput): RenderedMessage {
  if (input.payload.update) return renderScheduledUpdate(input);
  const p = input.payload;
  const subject = p.updateRevision
    ? 'Your Timeline update is ready'
    : `Daily digest for ${p.teamName}`;
  const timezone = p.timezone;
  const windowRange = formatDigestWindowRange(p.windowStart, p.windowEnd, timezone);
  const digestDate = formatDigestDate(p.windowEnd, timezone);
  const summaryParagraphs = digestSummaryParagraphs(p.summary);
  const sections = digestContentSections(p);
  const activity = digestActivityStats(p);
  const activityLines = formatDigestActivityLines(activity);
  const completedTasks = p.completedTasks ?? [];
  const newObjects = p.newObjects ?? [];
  const windowCalendar = p.windowCalendar ?? [];
  const now = new Date(p.windowEnd);
  const newTaskItems = p.tasks.map((task) => ({
    href: absoluteDigestAppUrl(input.digestUrl, task.href),
    label: task.title,
    detail: formatDigestTaskDetail(task, timezone, now),
    text: formatDigestTask(task, timezone, now),
  }));
  const completedTaskItems = completedTasks.map((task) => ({
    href: absoluteDigestAppUrl(input.digestUrl, task.href),
    label: task.title,
    detail: formatDigestTaskDetail(task, timezone, now),
    text: formatDigestTask(task, timezone, now),
  }));
  const newObjectItems = newObjects.map((object) => ({
    href: absoluteDigestAppUrl(input.digestUrl, object.href),
    label: object.title,
    detail: `(${formatDigestObjectType(object.type)})`,
    text: `${object.title} (${formatDigestObjectType(object.type)})`,
  }));
  const windowCalendarItems = windowCalendar.map((event) => ({
    href: absoluteDigestAppUrl(input.digestUrl, event.href),
    label: event.title,
    detail: formatDigestCalendarEventDetail(event, timezone),
    text: formatDigestCalendarEvent(event, timezone),
  }));
  const calendarItems = p.upcomingCalendar.map((event) => ({
    href: absoluteDigestAppUrl(input.digestUrl, event.href),
    label: event.title,
    detail: formatDigestCalendarEventDetail(event, timezone),
    text: formatDigestCalendarEvent(event, timezone),
  }));
  const dashboardLinks = p.links.map((link) => ({
    href: absoluteDigestAppUrl(input.digestUrl, link.href),
    label: link.label,
  }));
  const textBody = [
    subject,
    digestDate,
    '',
    ...summaryParagraphs.flatMap((paragraph) => [paragraph, '']),
    ...sections.flatMap((section) => {
      const body = digestSectionBody(section);
      if (section.body || section.items.length === 0) return [section.title, body, ''];
      return [section.title, ...section.items.map((item) => `- ${item}`), ''];
    }),
    ...(activityLines.length ? ['Activity', ...activityLines.map((line) => `- ${line}`), ''] : []),
    ...(newTaskItems.length ? ['New tasks:', ...textLinkedLines(newTaskItems), ''] : []),
    ...(completedTaskItems.length
      ? ['Completed tasks:', ...textLinkedLines(completedTaskItems), '']
      : []),
    ...(newObjectItems.length ? ['New objects:', ...textLinkedLines(newObjectItems), ''] : []),
    ...(windowCalendarItems.length
      ? ['Calendar this window:', ...textLinkedLines(windowCalendarItems), '']
      : []),
    ...(calendarItems.length ? ['Upcoming calendar:', ...textLinkedLines(calendarItems), ''] : []),
    ...(dashboardLinks.some((link) => link.href)
      ? [
          'Open on the dashboard:',
          ...dashboardLinks.flatMap((link) => (link.href ? [`- ${link.label}: ${link.href}`] : [])),
          '',
        ]
      : []),
    `Covering ${windowRange}`,
    `Open digest: ${input.digestUrl}`,
  ].join('\n');
  const htmlBody = htmlLayout({
    preview: p.summary,
    title: subject,
    body: renderBody(
      'daily-digest',
      {},
      {
        dateBlock: htmlDateBlock(digestDate),
        windowBlock: htmlWindowBlock(windowRange),
        summaryBlock: htmlParagraphs(summaryParagraphs),
        summarySections: htmlDigestSections(sections),
        activityBlock: htmlActivityBlock(activityLines),
        newTasksBlock: htmlNamedLinkedList('New tasks', newTaskItems),
        completedTasksBlock: htmlNamedLinkedList('Completed tasks', completedTaskItems),
        newObjectsBlock: htmlNamedLinkedList('New objects', newObjectItems),
        windowCalendarBlock: htmlNamedLinkedList('Calendar this window', windowCalendarItems),
        calendarBlock: htmlNamedLinkedList('Upcoming calendar', calendarItems),
        linksBlock: htmlAppLinks('Open on the dashboard:', dashboardLinks),
      },
    ),
    cta: { href: input.digestUrl, label: 'Open this digest' },
  });
  return {
    intent: 'daily_digest',
    to: input.to,
    subject,
    textBody,
    htmlBody,
    previewText: p.summary,
    metadata: { message_intent: 'daily_digest' },
  };
}

function renderConnectionAttention(input: ConnectionAttentionMessageInput): RenderedMessage {
  const subject = `Timeline integration needs attention for ${input.teamName}`;
  const preview = input.summary;
  const textBody = [
    input.summary,
    '',
    `Open Connections: ${input.actionUrl}`,
    '',
    'Existing timeline events remain available; this only affects future sync.',
  ].join('\n');
  const htmlBody = htmlLayout({
    preview,
    title: 'Integration needs attention',
    body: [
      `<p style="font-size: 14px; line-height: 1.55;">${escapeHtml(input.summary)}</p>`,
      '<p style="font-size: 13px; color: #747b7b;">Existing timeline events remain available; this only affects future sync.</p>',
    ].join('\n'),
    cta: { href: input.actionUrl, label: 'Open Connections' },
  });
  return {
    intent: 'connection_attention',
    to: input.to,
    subject,
    textBody,
    htmlBody,
    previewText: preview,
    metadata: { message_intent: 'connection_attention' },
  };
}

function billingUsageAlertCopy(input: BillingUsageAlertMessageInput): {
  subject: string;
  title: string;
  intro: string;
  ctaLabel: string;
  ctaHref: string;
} {
  switch (input.kind) {
    case 'spend_cap_50':
      return {
        subject: `${input.teamName}: halfway through this month’s spend cap`,
        title: 'Halfway through the spend cap',
        intro: 'Your workspace has used about half of its monthly spend cap.',
        ctaLabel: 'View usage',
        ctaHref: input.usageUrl,
      };
    case 'spend_cap_75':
      return {
        subject: `${input.teamName}: 75% of spend cap used`,
        title: 'Spend cap at 75%',
        intro: 'Your workspace has used about three quarters of its monthly spend cap.',
        ctaLabel: 'View usage',
        ctaHref: input.usageUrl,
      };
    case 'spend_cap_90':
      return {
        subject: `${input.teamName}: 90% of spend cap used`,
        title: 'Spend cap nearly reached',
        intro:
          'Your workspace is close to its monthly additional-spending cap. New billable processing pauses when the cap is reached.',
        ctaLabel: 'Manage billing',
        ctaHref: input.billingUrl,
      };
    case 'spend_cap_100':
      return {
        subject: `${input.teamName}: monthly spend cap reached`,
        title: 'Spend cap reached',
        intro:
          'New billable processing is paused. A workspace admin can review the cap in Billing, or you can wait for the next monthly reset. Existing records remain available.',
        ctaLabel: 'Manage billing',
        ctaHref: input.billingUrl,
      };
    case 'free_near_limit':
      return {
        subject: `${input.teamName}: approaching Free allowance`,
        title: 'Approaching Free allowance',
        intro:
          'Your Free workspace is close to using its shared monthly Included usage. AI processing and Timeline’s meeting bot share this allowance. Check Usage for the reset date or review Team for more Included usage.',
        ctaLabel: 'Review billing',
        ctaHref: input.billingUrl,
      };
    case 'free_exhausted':
      return {
        subject: `${input.teamName}: Free allowance used up`,
        title: 'Free allowance used up',
        intro:
          'Your Free workspace has used its monthly Included usage. New AI processing and Timeline’s meeting bot are paused. Reading and export remain available. Wait for the allowance to renew or review Team in Billing.',
        ctaLabel: 'Review Team',
        ctaHref: input.billingUrl,
      };
    case 'subscription_past_due':
      return {
        subject: `${input.teamName}: subscription payment failed`,
        title: 'Subscription payment failed',
        intro:
          'Polar could not collect the subscription invoice. New cost-bearing work is paused until the card on file succeeds. Reading and export stay available.',
        ctaLabel: 'Update payment method',
        ctaHref: input.billingUrl,
      };
  }
}

function renderBillingUsageAlert(input: BillingUsageAlertMessageInput): RenderedMessage {
  const copy = billingUsageAlertCopy(input);
  const ownerName = input.ownerName?.trim() ?? 'there';
  const preview = copy.intro;
  const textBody = [
    `Hi ${ownerName},`,
    '',
    copy.intro,
    '',
    `Workspace: ${input.teamName} · Plan: ${input.planName} · Period: ${input.periodYm}`,
    input.detailLine,
    '',
    `${copy.ctaLabel}: ${copy.ctaHref}`,
    `Usage: ${input.usageUrl}`,
  ].join('\n');
  const htmlBody = htmlLayout({
    preview,
    title: copy.title,
    body: renderBody('billing-usage-alert', {
      ownerName,
      intro: copy.intro,
      teamName: input.teamName,
      planName: input.planName,
      periodYm: input.periodYm,
      detailLine: input.detailLine,
    }),
    cta: { href: copy.ctaHref, label: copy.ctaLabel },
  });
  return {
    intent: 'billing_usage_alert',
    to: input.to,
    subject: copy.subject,
    textBody,
    htmlBody,
    previewText: preview,
    metadata: {
      message_intent: 'billing_usage_alert',
      billing_alert_kind: input.kind,
      period_ym: input.periodYm,
    },
  };
}

export function renderMessage<TIntent extends MessageIntent>(
  intent: TIntent,
  input: MessageInput<TIntent>,
): RenderedMessage {
  switch (intent) {
    case 'team_deletion': {
      const message = input as TeamDeletionMessageInput;
      const subject = message.admin
        ? 'Team deletion request requires review'
        : 'Your team deletion request was received';
      const text = `Team ID: ${message.teamId}. The team is disabled for all members. New usage accrual has stopped and subscription renewal cancellation is being processed. Permanent deletion requires platform administrator action. Contact support to request restoration before deletion starts.`;
      return {
        intent,
        to: message.to,
        subject,
        textBody: text,
        htmlBody: htmlLayout({
          title: subject,
          preview: subject,
          body: `<p>${escapeHtml(text)}</p>`,
        }),
      };
    }
    case 'team_invite':
      return renderTeamInvite(input as TeamInviteMessageInput);
    case 'support_request':
      return renderSupportRequest(input as SupportRequestMessageInput);
    case 'welcome':
      return renderWelcome(input as WelcomeMessageInput);
    case 'password_reset':
      return renderPasswordReset(input as PasswordResetMessageInput);
    case 'email_verification':
      return renderEmailVerification(input as EmailVerificationMessageInput);
    case 'daily_digest':
      return renderDailyDigest(input as DailyDigestMessageInput);
    case 'connection_attention':
      return renderConnectionAttention(input as ConnectionAttentionMessageInput);
    case 'billing_usage_alert':
      return renderBillingUsageAlert(input as BillingUsageAlertMessageInput);
    default:
      intent satisfies never;
      throw new Error(`Unsupported message intent: ${String(intent)}`);
  }
}
