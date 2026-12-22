import { suggestions, time } from '@timeline/shared';
import type { z } from 'zod';

import { groundEventLocalDayOnlyDeadline } from '#src/workers/communication-grounding.js';
import { evidenceNamePattern } from '#src/workers/proposal-evidence.js';
import { truncate } from '#src/workers/suggestions/common.js';
import { aliasesForRow, itemCanonicalName } from '#src/workers/suggestions/payload.js';
import type {
  SuggestionBundleOutput,
  SuggestionItemOutput,
  suggestionItemSchema,
} from '#src/workers/suggestions/schemas.js';

const NEXT_WEEKDAY_PATTERN =
  'monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun';
const COMMITMENT_TIME_PATTERN = new RegExp(
  `(?:^|[.!?]\\s+)(?:i'll|i will)\\s+([^.!?\\n]+(?:[.!?]\\s+(?:and|then|also)\\s+[^.!?\\n]+)?)\\s+(tomorrow|next\\s+(?:${NEXT_WEEKDAY_PATTERN}))\\b`,
  'i',
);

function commitmentActionBeforeTimePhrase(s: string): string {
  const fragment =
    s
      .split(/[.!?\n]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .at(-1) ?? s.trim();
  return fragment.replace(/^(?:and|then|also)\s+/i, '').trim();
}

/** Literal first-person commitments in one event, used to verify a drafted planned day. */
export function eventLocalCommitmentBundles(args: {
  text: string;
  timezone: string;
  occurredAt: Date;
  authorUserId: string | null;
}): SuggestionBundleOutput[] {
  // Parse the assertion outside the quotes. Restore inline titles only in the output
  // so words inside a title cannot supply a commitment, time, or decision.
  const titles: string[] = [];
  const unquoted = args.text
    .replace(/[\uE000\uE001]/g, '\uFFFC')
    .replace(/"[^"]*(?:"|$)|“[^”]*(?:”|$)|`[^`]*(?:`|$)/g, (quoted, offset: number) => {
      if (
        !quoted.endsWith(quoted.startsWith('“') ? '”' : '"') ||
        !/[ \t]/.test(args.text[offset - 1] ?? '') ||
        quoted.length > 202 ||
        !quoted.slice(1, -1).trim() ||
        /[\r\n]/.test(quoted)
      )
        return '\uFFFC';
      const index = titles.length;
      titles.push(quoted);
      return `\uE000${index}\uE001`;
    });
  const restoreTitles = (value: string) =>
    value.replace(/\uE000(\d+)\uE001/g, (_, index: string) => titles[Number(index)] ?? '');
  const retraction =
    /(?:^|[,;–—]\s*)(?:actually[, ]+)?(?:scratch that|cancel that|never mind|i (?:won['’]t|will not) (?:after all|do (?:it|that)(?: after all)?))(?=\s*(?:$|[.,;:!?–—-]))/i;
  const clauses = unquoted
    .trim()
    .split(/(?<=[.!?;])\s+(?!(?:and|then|also)\s)|\n+/i)
    .flatMap((clause, index, original): (string | null)[] => {
      const text = clause.trim();
      if (
        /\uFFFC|^>|\b(?:example|template)\s*:|\b(?:hypothetical|for reference only|no action)\b/i.test(
          text,
        ) ||
        /(?:example|template|said|wrote|for reference only):\s*$/i.test(original[index - 1] ?? '')
      )
        return [''];
      const match = retraction.exec(text);
      if (!match) return [text];
      // Keep the replacement as its own assertion. A null entry retracts only
      // the assertion immediately before it.
      const before = text.slice(0, match.index).trim();
      const after = text.slice(match.index + match[0].length).replace(/^[\s.,;:!?–—-]+/, '');
      return [...(before ? [before] : []), null, ...(after ? [after] : [])];
    });
  const bundles: SuggestionBundleOutput[] = [];
  for (const [index, text] of clauses.entries()) {
    if (!text || clauses[index + 1] === null) continue;
    const primaryDirective = text
      .replace(/,\s*(?:ping|tell|notify|message) me if\b.*$/i, '')
      .replace(
        /,\s*maybe (?:tomorrow|(?:next )?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))[.!]?$/i,
        '',
      );
    if (
      /\b(?:not|never|don['’]t|won['’]t|cancelled|canceled|if|unless|maybe)\b/i.test(
        primaryDirective,
      )
    )
      continue;
    const commitment = commitmentBundle(args, primaryDirective, restoreTitles);
    if (commitment && primaryDirective !== text) {
      commitment.quote = truncate(restoreTitles(text), 500);
      commitment.summary = commitment.quote;
    }
    if (!commitment) continue;
    const action = commitment.items[0]?.title;
    if (action) {
      const [verb = '', ...object] = action.toLowerCase().split(/\s+/);
      const cancelled = clauses.slice(index + 1).some((later, distance) => {
        if (!later) return false;
        const negation =
          /^(?:actually[, ]+)?(?:i will not|i won['’]t|do not|don['’]t) ([^.!?;]+)/i.exec(
            later.trim(),
          )?.[1];
        if (negation) {
          const targets =
            distance === 0 ? [action, verb + ' it', verb + ' that', verb + ' them'] : [action];
          return evidenceNamePattern(targets).test(restoreTitles(negation));
        }
        const subject = /^(?:actually[, ]+)?(.+?) (?:was|is|has been) cancel(?:l)?ed\b/i.exec(
          later.trim(),
        )?.[1];
        const target =
          /^(?:actually[, ]+)?(?:cancel|scratch) (?:the |that |this )?([^.!?;]+)/i.exec(
            later.trim(),
          )?.[1];
        const objectName = object.join(' ').replace(/^(?:the|that|this|a|an)\s+/, '');
        if (subject && distance === 0 && /^(?:it|that|this task)$/i.test(subject)) return true;
        const cancelledName = (subject ?? target)?.replace(/^(?:the|that|this|a|an)\s+/i, '');
        return Boolean(
          cancelledName && objectName && restoreTitles(cancelledName).toLowerCase() === objectName,
        );
      });
      if (cancelled) continue;
    }
    bundles.push(commitment);
  }
  return bundles.slice(0, 5);
}

function commitmentBundle(
  args: { timezone: string; occurredAt: Date; authorUserId: string | null },
  text: string,
  restoreTitles: (value: string) => string,
): SuggestionBundleOutput | null {
  const match = COMMITMENT_TIME_PATTERN.exec(text);
  if (!match) return null;
  const actionWithConnector = commitmentActionBeforeTimePhrase(match[1] ?? '');
  const isDeadline = /\bby$/i.test(actionWithConnector);
  const action = actionWithConnector
    .replace(/\s+(?:on|by)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const phrase = match[2] ?? 'tomorrow';
  if (!action || action.startsWith('\uE000') || text.endsWith('?')) return null;
  const resolved = time.resolveTimePhrase(phrase, {
    timezone: args.timezone,
    referenceDate: args.occurredAt,
  });
  const taskPayload: Record<string, unknown> = {
    canonicalName: restoreTitles(`${action.charAt(0).toUpperCase()}${action.slice(1)}`),
    ...(resolved
      ? isDeadline
        ? { dueAt: resolved.from.toISOString() }
        : { plannedDate: resolved.localStartDate }
      : {}),
    ownerUserId: args.authorUserId,
    metadata: { extracted_from_commitment: true, time_phrase: phrase },
  };
  text = restoreTitles(text);
  const items: z.infer<typeof suggestionItemSchema>[] = [
    {
      operation: 'create',
      targetKind: 'task',
      title: String(taskPayload.canonicalName),
      proposedPayload: taskPayload,
    },
  ];
  return {
    title: `Commitment: ${String(taskPayload.canonicalName)}`,
    summary: truncate(text, 500),
    reason: 'A team member said they would do this work.',
    confidence: 'medium',
    quote: truncate(text, 500),
    items,
  };
}

/** Collapse repeated task/decision creates from one extractor response before
 * routing can multiply them into duplicate hub links. Only independent records
 * with identical review context, identity and operational fields are eligible. */
export function collapseRepeatedEventCreates(bundles: SuggestionBundleOutput[], text: string) {
  const seen = new Map<string, SuggestionItemOutput[]>();
  for (const bundle of bundles) {
    if (
      !bundle.items.every(
        (item) =>
          item.operation === 'create' &&
          !item.targetId &&
          (item.targetKind === 'task' ||
            (item.targetKind === 'object' && item.proposedPayload.type === 'decision')),
      )
    )
      continue;
    const { items, ...context } = bundle;
    bundle.items = items.filter((item) => {
      const name = itemCanonicalName(item);
      // Fix a truncated display label only when the complete canonical name
      // also occurs in the source. References bind to the existing name/ref.
      if (
        name.toLowerCase().startsWith(item.title.trim().toLowerCase()) &&
        text.toLowerCase().includes(name.toLowerCase())
      )
        item.title = name;
      const { aliases, body, ...fields } = item.proposedPayload;
      const phrases = aliasesForRow({ aliases });
      if (aliases !== undefined && (!Array.isArray(aliases) || phrases.length !== aliases.length))
        return true;
      // Only an ordinary phrase copied from the title is redundant for identity.
      // IDs (including ticket keys, numeric IDs, handles and URLs) remain part of the key.
      const identityAliases = phrases.filter(
        (alias) => !/^[\p{L}\p{M} ]+$/u.test(alias) || !evidenceNamePattern([alias]).test(name),
      );
      const key = suggestions.suggestionDedupeKey({
        context,
        targetKind: item.targetKind,
        fields,
        title: item.title,
        description: item.description,
        evidence: item.evidenceRawEventIds,
        aliases: identityAliases,
      });
      const matches = seen.get(key) ?? [];
      const previous = matches.find(
        (candidate) =>
          body === undefined ||
          candidate.proposedPayload.body === undefined ||
          candidate.proposedPayload.body === body,
      );
      if (!previous) {
        matches.push(item);
        seen.set(key, matches);
        return true;
      }
      if (body !== undefined) previous.proposedPayload.body = body;
      if (Array.isArray(aliases)) {
        previous.proposedPayload.aliases = [
          ...new Set([...aliasesForRow({ aliases: previous.proposedPayload.aliases }), ...phrases]),
        ];
      }
      return false;
    });
  }
}

/** Ordinary creates can keep a planned day when the same event-local rule
 * independently resolves the literal commitment. Other writes need an audit. */
export function verifyEventLocalPlans(
  bundles: SuggestionBundleOutput[],
  evidence: Parameters<typeof eventLocalCommitmentBundles>[0] | null,
) {
  const items = bundles.flatMap((bundle) => bundle.items);
  for (const item of items) delete item.proposedPayload.plannedDate;
  if (!evidence) return;
  const tasks = items.filter((item) => item.operation === 'create' && item.targetKind === 'task');
  const task = tasks[0];
  if (tasks.length !== 1 || !task) return;
  const payload = task.proposedPayload;
  if (typeof payload.dueAt === 'string') {
    const deadline = groundEventLocalDayOnlyDeadline({
      ...evidence,
      name: itemCanonicalName(task),
      claimed: payload.dueAt,
      assignee: payload.assigneeName,
      project: payload.createProjectName ?? payload.projectName,
    });
    if (deadline) payload.dueAt = deadline;
  }
  const plan = eventLocalCommitmentBundles(evidence).find(
    (bundle) =>
      bundle.quote &&
      evidence.text.trim().endsWith(bundle.quote) &&
      typeof bundle.items[0]?.proposedPayload.plannedDate === 'string',
  )?.items[0];
  if (!plan) return;

  const normalizeAction = (value: string) =>
    value
      .toLowerCase()
      .replace(/\b(?:the|a|an)\s+/gu, '')
      .trim();
  const title = normalizeAction(itemCanonicalName(task));
  const action = normalizeAction(plan.title);
  if (title !== action) {
    // A model may expand a literal commitment with a recipient from nearby
    // context. Use the supported action as the new task's name only when it
    // occurs once and no other proposal depends on the expanded name.
    const recipient = title.startsWith(action + ' to ') ? title.slice(action.length + 4) : '';
    const originalName = itemCanonicalName(task);
    if (
      !recipient ||
      !evidenceNamePattern([recipient]).test(evidence.text) ||
      /\b(?:not|never|except|instead|unrelated|different|another)\b/i.test(evidence.text) ||
      Array.from(normalizeAction(evidence.text).matchAll(evidenceNamePattern([action]))).length !==
        1 ||
      items.some(
        (item) => item !== task && Object.values(item.proposedPayload).includes(originalName),
      )
    )
      return;
    task.title = plan.title;
    task.proposedPayload.canonicalName = plan.title;
  }
  payload.plannedDate = plan.proposedPayload.plannedDate;
  if (typeof payload.dueAt === 'string' && !/\b(?:due|deadline|before|by)\b/i.test(evidence.text)) {
    const claimed = Date.parse(payload.dueAt);
    if (
      Number.isFinite(claimed) &&
      time.localDateFromInstant(new Date(claimed).toISOString(), evidence.timezone) ===
        payload.plannedDate
    )
      delete payload.dueAt;
  }
}
