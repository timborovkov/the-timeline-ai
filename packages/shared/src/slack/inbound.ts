import { createHash } from 'node:crypto';

import { z } from 'zod';

import { isExpectedBillingAdmissionFailure } from '#src/billing/index.js';
import { decryptJson, encryptJson } from '#src/crypto/secrets.js';
import { getSlackInboundQueue, type SlackInboundJobData } from '#src/queue/queues.js';
import { getRedisConnection } from '#src/redis/connection.js';
import {
  handleSlackEnvelope,
  handleSlackSlashCommand,
  handleSlackInteraction,
  type SlackIngestDeps,
} from '#src/slack/dispatcher.js';
import { slackEventCallbackSchema } from '#src/slack/types.js';

const commandInput = z.object({
  command: z.enum(['/ask', '/timeline']),
  text: z.string(),
  user_id: z.string().min(1),
  team_id: z.string().min(1),
  channel_id: z.string().min(1),
  response_url: z.url(),
  trigger_id: z.string().min(1).optional(),
});
const interactionInput = z
  .object({
    type: z.literal('block_actions'),
    team: z.object({ id: z.string().min(1) }),
    user: z.object({ id: z.string().min(1) }),
    actions: z.array(z.object({ action_id: z.string(), value: z.string() }).loose()).min(1),
  })
  .loose();
const queuedAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), envelope: slackEventCallbackSchema }),
  z.object({ kind: z.literal('command'), command: commandInput }),
  z.object({ kind: z.literal('interaction'), interaction: interactionInput }),
]);
const queuedEvent = z.object({
  acceptedAt: z.number(),
  action: queuedAction,
});
const encryptedEvent = z.object({ ciphertext: z.string(), iv: z.string(), tag: z.string() });
const payloadKey = (eventKey: string) => `slack:inbound:payload:${eventKey}`;

/** Call only after verifying the Slack signature against the raw request body. */
export async function enqueueSlackInbound(raw: unknown): Promise<void> {
  const parsed = slackEventCallbackSchema.safeParse(raw);
  if (!parsed.success) return;
  const envelope = parsed.data;
  await enqueueAction({ kind: 'event', envelope }, [
    envelope.team_id,
    envelope.api_app_id,
    envelope.event_id,
  ]);
}

/** Call only after verifying the Slack signature against the raw form body. */
export async function enqueueSlackCommand(raw: unknown): Promise<void> {
  const parsed = commandInput.safeParse(raw);
  if (!parsed.success) throw new Error('slack_command_invalid');
  await enqueueAction({ kind: 'command', command: parsed.data }, parsed.data);
}

/** Call only after verifying the Slack signature against the raw form body. */
export async function enqueueSlackInteraction(raw: unknown): Promise<void> {
  const parsed = interactionInput.safeParse(raw);
  if (!parsed.success) return;
  await enqueueAction({ kind: 'interaction', interaction: parsed.data }, parsed.data);
}

function payloadLifetimeSeconds(kind: z.infer<typeof queuedAction>['kind']): number {
  return kind === 'event' ? 24 * 3600 : 30 * 60;
}

async function enqueueAction(
  action: z.infer<typeof queuedAction>,
  identity: unknown,
): Promise<void> {
  const secret = encryptJson({ acceptedAt: Date.now(), action });
  const jobId = createHash('sha256')
    .update(JSON.stringify([action.kind, identity]))
    .digest('hex');
  const admission = (async () => {
    // BullMQ age cleanup is lazy. Expire content independently of job receipts,
    // including when no more jobs arrive or processing never starts.
    await getRedisConnection().set(
      payloadKey(jobId),
      JSON.stringify({
        ciphertext: secret.ciphertext.toString('base64'),
        iv: secret.iv.toString('base64'),
        tag: secret.tag.toString('base64'),
      }),
      'EX',
      payloadLifetimeSeconds(action.kind),
      'NX',
    );
    await getSlackInboundQueue().add(
      'receive',
      { eventKey: jobId },
      {
        jobId: `slack-${jobId}`,
        // Commands can reset history, start paid meetings or send replies. Do not replay ambiguous failures.
        ...(action.kind !== 'event' ? { attempts: 1 } : {}),
      },
    );
  })();
  // Redis may reconnect indefinitely; leave time for Slack's three-second acknowledgement.
  // A late successful enqueue is safe because retries use the same receipt.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      admission,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('slack_admission_unconfirmed'));
        }, 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function processSlackInbound(
  deps: SlackIngestDeps,
  data: SlackInboundJobData,
  handlers: {
    event?: typeof handleSlackEnvelope;
    command?: typeof handleSlackSlashCommand;
    interaction?: typeof handleSlackInteraction;
  } = {},
): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(data.eventKey)) throw new Error('slack_inbound_invalid_payload');
  const redis = getRedisConnection();
  const raw = await redis.get(payloadKey(data.eventKey));
  if (!raw) return;
  let parsed: z.infer<typeof queuedEvent>;
  try {
    const encrypted = encryptedEvent.parse(JSON.parse(raw));
    parsed = queuedEvent.parse(
      decryptJson({
        ciphertext: Buffer.from(encrypted.ciphertext, 'base64'),
        iv: Buffer.from(encrypted.iv, 'base64'),
        tag: Buffer.from(encrypted.tag, 'base64'),
      }),
    );
  } catch {
    throw new Error('slack_inbound_invalid_payload');
  }
  const maxAge = payloadLifetimeSeconds(parsed.action.kind);
  if (Date.now() - parsed.acceptedAt > maxAge * 1000) {
    await redis.del(payloadKey(data.eventKey));
    return;
  }
  // Dispatcher resolves current workspace bindings, visibility and actor authority.
  try {
    if (parsed.action.kind === 'event') {
      const result = await (handlers.event ?? handleSlackEnvelope)(deps, parsed.action.envelope);
      if (result.retryable) throw new Error('slack_inbound_dispatch_failed');
    } else if (parsed.action.kind === 'command') {
      const { trigger_id, ...command } = parsed.action.command;
      await (handlers.command ?? handleSlackSlashCommand)(deps, {
        ...command,
        ...(trigger_id ? { trigger_id } : {}),
      });
    } else {
      await (handlers.interaction ?? handleSlackInteraction)(deps, parsed.action.interaction);
    }
  } catch (error) {
    if (!isExpectedBillingAdmissionFailure(error)) {
      // Never put provider content or credentials in Redis failure records.
      throw new Error('slack_inbound_dispatch_failed');
    }
  }
  // Cleanup failure must not replay a dispatch that already succeeded; TTL remains.
  await redis.del(payloadKey(data.eventKey)).catch(() => undefined);
}
