import { NATIVE_PROVIDER_IDS } from '@timeline/db/integration-providers';
import { z } from 'zod';

import { REVIEWED_POSTHOG_EU_ORIGIN, reviewedPostHogHost } from '#src/analytics/posthog-host.js';
import {
  isCurrentOpenRouterPrivacyAttestation,
  isValidOpenRouterGuardrailId,
} from '#src/llm/privacy-attestation.js';
import { OPENROUTER_OFFICIAL_BASE_URL, isOfficialOpenRouterBaseUrl } from '#src/llm/privacy.js';
import { isValidRecallWebhookSecret } from '#src/meeting-bots/svix.js';

// Deploy templates can render an unset reference as the literal string "undefined".
function unsetPlaceholder(value: unknown): unknown {
  return value === '' || value === 'undefined' ? undefined : value;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function booleanString(value: unknown): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === true || value === 'true' || value === '1' || value === 1) return true;
  if (value === false || value === 'false' || value === '0' || value === 0) return false;
  return value as boolean;
}

function emptyStringAsUnset(value: unknown): unknown {
  return value === '' ? undefined : value;
}

const evidenceMode = z.enum(['off', 'shadow', 'enforced']).default('off');

/** Production and default Firecrawl Cloud origin for website scans. */
export const DEFAULT_FIRECRAWL_API_ORIGIN = 'https://api.firecrawl.dev';

const FIRECRAWL_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * True when `value` is exactly a loopback HTTP origin (no path/query/userinfo).
 * Used to allow Firecrawl Local in non-production without a cloud API key.
 */
export function isFirecrawlLoopbackApiOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'http:' &&
      FIRECRAWL_LOOPBACK_HOSTS.has(url.hostname) &&
      !url.username &&
      !url.password &&
      (url.pathname === '/' || url.pathname === '') &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

/**
 * Normalize and validate a Firecrawl API origin candidate.
 * Production may only use the cloud origin; elsewhere allow https origins or
 * loopback http (Firecrawl Local).
 */
export function parseFirecrawlApiOrigin(
  value: string,
  nodeEnv: string,
): { ok: true; origin: string } | { ok: false; message: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, message: 'FIRECRAWL_API_ORIGIN must be a valid absolute URL' };
  }
  if (url.username || url.password) {
    return { ok: false, message: 'FIRECRAWL_API_ORIGIN must not include credentials' };
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    return {
      ok: false,
      message: 'FIRECRAWL_API_ORIGIN must be an origin only (no path, query, or hash)',
    };
  }
  const origin = url.origin;
  if (nodeEnv === 'production') {
    if (origin !== DEFAULT_FIRECRAWL_API_ORIGIN) {
      return {
        ok: false,
        message: `FIRECRAWL_API_ORIGIN must be ${DEFAULT_FIRECRAWL_API_ORIGIN} in production`,
      };
    }
    return { ok: true, origin };
  }
  if (url.protocol === 'https:') return { ok: true, origin };
  if (url.protocol === 'http:' && isFirecrawlLoopbackApiOrigin(origin)) {
    return { ok: true, origin };
  }
  return {
    ok: false,
    message:
      'FIRECRAWL_API_ORIGIN must be an https origin or a loopback http origin (localhost, 127.0.0.1, [::1]) outside production',
  };
}

/**
 * Cloud Firecrawl always needs a key. Loopback Firecrawl Local in non-production
 * may omit it (or use a dummy). Safe against raw process.env before getEnv().
 */
export function allowsMissingFirecrawlApiKey(
  env: {
    NODE_ENV?: string | undefined;
    FIRECRAWL_API_ORIGIN?: string | undefined;
  } = process.env,
): boolean {
  if ((env.NODE_ENV ?? 'development') === 'production') return false;
  const raw = env.FIRECRAWL_API_ORIGIN?.trim();
  if (!raw) return false;
  try {
    return isFirecrawlLoopbackApiOrigin(new URL(raw).origin);
  } catch {
    return false;
  }
}

const recallWebhookSecretSchema = z.preprocess(
  emptyStringAsUnset,
  z
    .string()
    .refine(
      isValidRecallWebhookSecret,
      'Recall webhook secrets must use a whsec_ prefix and canonical base64 encoding of at least 24 secret bytes',
    )
    .optional(),
);

const reviewedPostHogServerHost = z
  .url()
  .refine(
    (value) => reviewedPostHogHost(value) !== undefined,
    'POSTHOG_HOST must use the reviewed EU PostHog ingestion origin',
  );

const reviewedPostHogBrowserHost = z.url().refine((value) => {
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    ['https://m.thetimeline.cc', REVIEWED_POSTHOG_EU_ORIGIN].includes(url.origin)
  );
}, 'NEXT_PUBLIC_POSTHOG_HOST must use the managed proxy or reviewed EU PostHog ingestion origin');

const OFFICIAL_RECALL_API_HOSTS = new Set([
  'us-west-2.recall.ai',
  'us-east-1.recall.ai',
  'eu-central-1.recall.ai',
  'ap-northeast-1.recall.ai',
]);

function isOfficialHostedRecallBaseUrl(value: string): boolean {
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    OFFICIAL_RECALL_API_HOSTS.has(url.hostname) &&
    (url.pathname === '/api/v1' || url.pathname === '/api/v1/') &&
    !url.search &&
    !url.hash
  );
}

function isHostedRecallTranscriptWebhookUrl(value: string | undefined, authUrl: string): boolean {
  const appUrl = new URL(authUrl);
  const callbackUrl = value
    ? new URL(value)
    : new URL('/api/webhooks/recall/transcript', appUrl.origin);
  return (
    appUrl.protocol === 'https:' &&
    callbackUrl.protocol === 'https:' &&
    !callbackUrl.username &&
    !callbackUrl.password &&
    callbackUrl.origin === appUrl.origin &&
    callbackUrl.pathname === '/api/webhooks/recall/transcript' &&
    !callbackUrl.search &&
    !callbackUrl.hash
  );
}

function applyAuthAliases(raw: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...raw,
    AUTH_SECRET: nonEmptyString(raw.AUTH_SECRET) ?? nonEmptyString(raw.NEXTAUTH_SECRET),
    AUTH_URL: nonEmptyString(raw.AUTH_URL) ?? nonEmptyString(raw.NEXTAUTH_URL),
  };
}

/**
 * Keys permitted non-empty on production `WORKER_MODE=document-extract`.
 * Enforced against raw `process.env` (not just parsed schema keys) so
 * undocumented secrets like `SLACK_CANARY_*` cannot
 * hitch a ride on a copied Railway variable set (ADR 0013).
 */
const DOCUMENT_EXTRACT_PROCESS_ENV_ALLOWLIST = new Set([
  'NODE_ENV',
  'TIMELINE_DEPLOYMENT_MODE',
  'LEGAL_PUBLICATION_READY',
  'LOG_LEVEL',
  'WORKER_MODE',
  'DOCUMENT_EXTRACT_ENABLED',
  'DOCUMENT_EXTRACT_ALLOW_INPROCESS',
  'DOCUMENT_EXTRACT_SPARSE_TEXT_CHARS',
  'DOCUMENT_EXTRACT_MAX_VISION_PAGES',
  'DAYTONA_API_KEY',
  'DAYTONA_API_URL',
  'DAYTONA_TARGET',
  'DAYTONA_SNAPSHOT',
  'DAYTONA_SNAPSHOT_ENSURE',
  'DATABASE_URL',
  'REDIS_URL',
  'OPENROUTER_API_KEY',
  'OPENROUTER_BASE_URL',
  'OPENROUTER_GUARDRAIL_ID',
  'OPENROUTER_PRIVACY_POLICY_ATTESTATION',
  'S3_ENDPOINT',
  'S3_PUBLIC_ENDPOINT',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_FORCE_PATH_STYLE',
  'S3_BUCKET_DOCUMENTS',
  // Crash reporting only — not SENTRY_AUTH_TOKEN (release upload).
  'SENTRY_DSN',
  'SENTRY_ENVIRONMENT',
  'SENTRY_TRACES_SAMPLE_RATE',
  'SENTRY_PROFILES_SAMPLE_RATE',
  'SENTRY_RELEASE',
  'SENTRY_ORG',
  'SENTRY_PROJECT',
  'BILLING_CHARGES_ENABLED',
]);

/** Exact shell/runtime keys (not prefixes — avoid `LANG` matching `LANGSMITH_*`). */
const DOCUMENT_EXTRACT_PROCESS_ENV_EXACT_ALLOWLIST = new Set([
  '_',
  'PORT',
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'TZ',
  'HOSTNAME',
  'HOSTTYPE',
  'MACHTYPE',
  'OSTYPE',
  'SHLVL',
  'PWD',
  'OLDPWD',
  'COLORTERM',
  'CI',
  // Non-secret platform telemetry toggle injected into some runtimes even
  // when it is absent from the service's configured Railway variables.
  'ANTHROPIC_OPEN_TELEMETRY',
  // Exact, non-secret runtime paths injected by the pinned Bun container.
  'BUN_INSTALL_BIN',
  'BUN_RUNTIME_TRANSPILER_CACHE_PATH',
  // Railpack's mise toolchain/runtime metadata. Keep these exact so a future
  // credential-bearing MISE_* or RAILPACK_* variable is still rejected.
  'MISE_DATA_DIR',
  'MISE_SHIMS_DIR',
  'MISE_CACHE_DIR',
  'MISE_CONFIG_DIR',
  'MISE_INSTALLS_DIR',
  'RAILPACK_VERSION',
  'RAILPACK_BUILT_AT',
  '__MISE_SHIM',
  '__MISE_DIFF',
]);

const DOCUMENT_EXTRACT_PROCESS_ENV_PREFIX_ALLOWLIST = [
  'LC_',
  'XDG_',
  'SSH_',
  'NODE_',
  'npm_',
  'NPM_',
  'PNPM_',
  'COREPACK_',
  'RAILWAY_',
  'NIX_',
  'SSL_CERT_',
  'OPENSSL_',
] as const;

/** Exported for unit tests. */
export function isAllowedDocumentExtractProcessEnvKey(key: string): boolean {
  if (DOCUMENT_EXTRACT_PROCESS_ENV_ALLOWLIST.has(key)) return true;
  if (DOCUMENT_EXTRACT_PROCESS_ENV_EXACT_ALLOWLIST.has(key)) return true;
  return DOCUMENT_EXTRACT_PROCESS_ENV_PREFIX_ALLOWLIST.some((prefix) => key.startsWith(prefix));
}

function assertDocumentExtractProcessEnvAllowlist(
  raw: NodeJS.ProcessEnv,
  ctx: z.RefinementCtx,
): void {
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === '') continue;
    if (isAllowedDocumentExtractProcessEnvKey(key)) continue;
    ctx.addIssue({
      code: 'custom',
      path: [key],
      message: `${key} must not be set on WORKER_MODE=document-extract (credential-thin extract service)`,
    });
  }
}

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /**
   * Distinguishes Timeline-operated hosting from a separately operated
   * deployment. Default to hosted so production-only provider restrictions
   * fail closed unless a self-managed operator opts into its own boundary.
   */
  TIMELINE_DEPLOYMENT_MODE: z.enum(['hosted', 'self-managed']).default('hosted'),
  /**
   * Operator approval to publish the legal text.
   * The web app otherwise withholds binding terms and legal acceptance.
   */
  LEGAL_PUBLICATION_READY: z.preprocess(booleanString, z.boolean().default(false)),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),

  /**
   * Worker process role. `document-extract` boots only the document-extract
   * BullMQ consumer (credential-thin extract service). `full` boots the
   * normal worker set; pair with `DOCUMENT_EXTRACT_ENABLED=false` on the
   * main worker when a dedicated extract service owns that queue.
   */
  WORKER_MODE: z.enum(['full', 'document-extract']).default('full'),
  /**
   * When false, a `full` worker skips starting the document-extract consumer.
   * Ignored in `WORKER_MODE=document-extract` (that mode always starts it).
   */
  DOCUMENT_EXTRACT_ENABLED: z.preprocess(booleanString, z.boolean().default(true)),
  /**
   * Dev-only: allow in-process PDF/DOCX parsers when Daytona is unset.
   * Production extract mode must use Daytona sandboxes.
   */
  DOCUMENT_EXTRACT_ALLOW_INPROCESS: z.preprocess(booleanString, z.boolean().default(false)),
  // Daytona sandbox isolation for untrusted document parsers (ADR 0013).
  DAYTONA_API_KEY: z.string().optional(),
  DAYTONA_API_URL: z.preprocess(emptyStringAsUnset, z.url().default('https://app.daytona.io/api')),
  DAYTONA_TARGET: z.preprocess(emptyStringAsUnset, z.string().default('us')),
  /**
   * Daytona snapshot name for document-extract sandboxes.
   * Unset / `auto` / `content-hash` → `timeline-document-extract-<sandboxHash>`
   * (resolved in the worker; see ADR 0013).
   */
  DAYTONA_SNAPSHOT: z.preprocess(emptyStringAsUnset, z.string().optional()),
  /**
   * When true (default), extract-main ensures the named snapshot exists once
   * at boot (create-if-missing; never rebuilds an existing snapshot).
   */
  DAYTONA_SNAPSHOT_ENSURE: z.preprocess(booleanString, z.boolean().default(true)),
  /** Sparse-PDF text threshold (chars) before rendering pages for vision. */
  DOCUMENT_EXTRACT_SPARSE_TEXT_CHARS: z.coerce.number().int().positive().default(500),
  /** Max pages rendered for sparse-PDF vision (hard-capped at 100 in code). */
  DOCUMENT_EXTRACT_MAX_VISION_PAGES: z.coerce.number().int().positive().default(20),

  // Auth — required for web + full worker; optional for document-extract mode.
  AUTH_SECRET: z.string().min(16, 'AUTH_SECRET must be at least 16 chars').optional(),
  AUTH_URL: z.url().default('http://localhost:3000'),
  AUTH_GITHUB_ID: z.string().optional(),
  AUTH_GITHUB_SECRET: z.string().optional(),
  OPENAI_APPS_CHALLENGE_TOKEN: z.preprocess(emptyStringAsUnset, z.string().max(512).optional()),

  // Database
  DATABASE_URL: z.url(),

  // Redis (optional in Phase 1; required from Phase 3)
  REDIS_URL: z.url().optional(),
  INTEGRATION_REQUEST_GOVERNOR_PROVIDERS: z.string().default(NATIVE_PROVIDER_IDS.join(',')),
  INTEGRATION_RECOVERY_PROVIDERS: z.string().default(NATIVE_PROVIDER_IDS.join(',')),

  // Qdrant (Phase 5+)
  QDRANT_URL: z.url().optional(),
  QDRANT_API_KEY: z.string().optional(),
  QDRANT_COLLECTION: z.string().default('events'),
  /**
   * Quantization used when auto-creating a collection. `scalar` (default)
   * stores int8 quantized vectors in RAM with original float32 vectors on
   * disk. `binary` is the more aggressive option; pair it with search
   * rescore/oversampling. Existing collections are not rewritten — copy
   * points into a new collection, then switch `QDRANT_COLLECTION`.
   */
  QDRANT_QUANTIZATION: z.preprocess(
    emptyStringAsUnset,
    z.enum(['scalar', 'binary']).default('scalar'),
  ),
  /** Search-time rescore of quantized hits against original vectors. */
  QDRANT_QUANTIZATION_RESCORE: z.preprocess(booleanString, z.boolean().default(true)),
  /**
   * Extra quantized candidates fetched before rescore. Unset uses 2 for
   * scalar and 4 for binary. Blank values from `.env.example` are unset.
   * Qdrant 1.19.2 rejects oversampling below 1.
   */
  QDRANT_QUANTIZATION_OVERSAMPLING: z.preprocess(
    emptyStringAsUnset,
    z.coerce.number().min(1).optional(),
  ),

  // S3 / RustFS (Phase 3+)
  S3_ENDPOINT: z.url().optional(),
  /**
   * Public HTTPS endpoint used when signing browser-facing PUT/GET URLs.
   * S3_ENDPOINT is typically Railway's private hostname (HTTP) which workers
   * use happily but the browser blocks as mixed content. Set this to a
   * publicly reachable HTTPS URL for the same RustFS instance. Falls back
   * to S3_ENDPOINT when unset (fine for local dev).
   *
   * `preprocess` so an empty value in .env (`S3_PUBLIC_ENDPOINT=`) is read
   * the same as "unset" — `.url()` would otherwise reject empty string and
   * crash startup for anyone who copied .env.example verbatim.
   */
  S3_PUBLIC_ENDPOINT: z.preprocess(emptyStringAsUnset, z.url().optional()),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().optional(),
  S3_BUCKET_AUDIO: z.string().optional(),
  S3_BUCKET_ATTACHMENTS: z.string().optional(),
  S3_BUCKET_EXPORTS: z.string().optional(),
  /**
   * Phase 9 — team document drive. Object keys are versioned and never
   * overwritten in place (see `documents/object-key.ts`), so this bucket
   * can have its own lifecycle policy distinct from `S3_BUCKET_ATTACHMENTS`.
   */
  S3_BUCKET_DOCUMENTS: z.string().optional(),

  // OpenRouter (Phase 3+)
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_BASE_URL: z.url().optional(),
  /**
   * OpenRouter's official guardrail id assigned to the shared inference key.
   * The application uses it only to bind deployment intent; a separate
   * management-key canary must verify the provider-side assignment/settings.
   */
  OPENROUTER_GUARDRAIL_ID: z.preprocess(
    emptyStringAsUnset,
    z
      .string()
      .refine(isValidOpenRouterGuardrailId, 'OPENROUTER_GUARDRAIL_ID is not a valid opaque id')
      .optional(),
  ),
  /**
   * Generated non-secret drift token for the shared production inference key.
   * It binds policy version, model-catalog digest, inference-key fingerprint,
   * and guardrail id. It does not prove the provider-side guardrail assignment.
   */
  OPENROUTER_PRIVACY_POLICY_ATTESTATION: z.preprocess(emptyStringAsUnset, z.string().optional()),
  /**
   * Emergency stop for task categories. When true, the env transform forces
   * classification, enqueue, the worker, backfill, and the UI off together.
   * Individual flags still work when this is false. Historical backfill stays
   * default-off so a deploy cannot enqueue the backlog.
   */
  TASK_CATEGORY_DISABLED: z.preprocess(booleanString, z.boolean().default(false)),
  IDENTITY_SEMANTIC_ENABLED: z.preprocess(booleanString, z.boolean().default(true)),
  TASK_CATEGORY_CLASSIFICATION_ENABLED: z.preprocess(booleanString, z.boolean().default(true)),
  TASK_CATEGORY_AUTO_ENQUEUE_ENABLED: z.preprocess(booleanString, z.boolean().default(true)),
  TASK_CATEGORY_WORKER_ENABLED: z.preprocess(booleanString, z.boolean().default(true)),
  TASK_CATEGORY_BACKFILL_ENABLED: z.preprocess(booleanString, z.boolean().default(false)),
  TASK_CATEGORY_UI_ENABLED: z.preprocess(booleanString, z.boolean().default(true)),
  CROSS_SOURCE_EVIDENCE_MODE: evidenceMode,
  TELEGRAM_EVIDENCE_MODE: evidenceMode,
  SLACK_EVIDENCE_MODE: evidenceMode,
  MEETING_EVIDENCE_MODE: evidenceMode,
  E2E_DETERMINISTIC_EMBEDDINGS: z.preprocess(booleanString, z.boolean().default(false)),

  // LangSmith LLM observability (optional)
  // Enable only after the processor/access/retention review in docs/providers.md.
  WORKSPACE_EVALUATION_TRACING_READY: z.preprocess(booleanString, z.boolean().default(false)),
  LANGSMITH_TRACING: z.preprocess(booleanString, z.boolean().default(false)),
  LANGSMITH_TRACING_SAMPLING_RATE: z.preprocess(
    emptyStringAsUnset,
    z.coerce.number().min(0).max(1).optional(),
  ),
  LANGSMITH_API_KEY: z.string().optional(),
  LANGSMITH_PROJECT: z.preprocess(emptyStringAsUnset, z.string().optional()),
  LANGSMITH_ENDPOINT: z.preprocess(
    emptyStringAsUnset,
    z.url().default('https://api.smith.langchain.com'),
  ),
  LANGSMITH_WORKSPACE_ID: z.string().optional(),

  // Telegram (Phase 2+)
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  TELEGRAM_BOT_USERNAME: z.string().optional(),

  // Resend (Phase 7)
  RESEND_API_KEY: z.string().optional(),
  TRANSACTIONAL_EMAIL_FROM: z.string().optional(),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  /**
   * Public support/contact form destination. In production, support
   * submissions are sent through Resend to this address. Leave unset in
   * local/dev environments where the public form should show a config error
   * instead of silently dropping messages.
   */
  SUPPORT_EMAIL: z.preprocess(emptyStringAsUnset, z.email().optional()),
  INBOUND_EMAIL_DOMAIN: z.string().optional(),
  /** Required by web/worker website scanning; validated before enqueue/provider work. */
  WEBSITE_MAX_SOURCES: z.coerce.number().int().min(1).default(100),
  WEBSITE_MAX_DAILY_PAGES: z.coerce.number().int().min(5).default(10_000),
  WEBSITE_COOLDOWN_MS: z.coerce.number().int().min(1).default(3_600_000),
  WEBSITE_GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).default(2),
  /**
   * Parallel LLM jobs per worker process. Above 1, a redelivered event can be
   * extracted twice before either run commits (facts stay deduplicated, but the
   * model is called twice).
   */
  EXTRACT_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(1),
  /**
   * Above 1, suggestion jobs for one workspace still run one at a time within a
   * process, but waiting jobs hold their slots, admission checks can reorder
   * them, and separate worker processes do not coordinate.
   */
  SUGGESTION_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(1),
  WEBSITE_HOST_DELAY_MS: z.coerce.number().int().min(1).default(10_000),
  FIRECRAWL_COST_EUR_PER_CREDIT: z.preprocess(
    emptyStringAsUnset,
    z.coerce.number().nonnegative().optional(),
  ),
  WEBSITE_CRAWLS_DISABLED: z.preprocess(booleanString, z.boolean().default(false)),
  WEBSITE_SCHEDULES_ENABLED: z.preprocess(booleanString, z.boolean().default(false)),
  /**
   * Firecrawl API origin for website scans. Defaults to Firecrawl Cloud.
   * Outside production, may point at Firecrawl Local on loopback HTTP
   * (`http://localhost:3002`) or any https origin. Production may only use
   * `https://api.firecrawl.dev`.
   */
  FIRECRAWL_API_ORIGIN: z.preprocess(emptyStringAsUnset, z.string().trim().optional()),
  FIRECRAWL_WEBHOOK_SECRET: z.preprocess(emptyStringAsUnset, z.string().trim().min(1).optional()),
  FIRECRAWL_API_KEY: z.preprocess(emptyStringAsUnset, z.string().trim().min(1).optional()),
  // Cloudflare Turnstile (Phase 13 abuse controls). Only public/anonymous
  // forms use it: email/password registration and public support/contact.
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),

  // Slack first-party conversational capture.
  SLACK_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  SLACK_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  SLACK_SIGNING_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),

  /**
   * Shared secret for protected cron / admin endpoints (e.g. job reconciler).
   * The caller passes `Authorization: Bearer <secret>`. When unset, the
   * endpoint is gated off entirely. Set this only on environments where a
   * cron schedule exists (Railway scheduler, GitHub Actions, etc.).
   */
  CRON_SECRET: z.string().optional(),

  // Sentry (optional)
  SENTRY_DSN: z.string().optional(),
  SENTRY_ENVIRONMENT: z.string().optional(),
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),
  NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
  // Sentry JS 11 removed transaction `profilesSampleRate`. These stay accepted
  // so existing deploys keep validating; they currently have no SDK effect.
  NEXT_PUBLIC_SENTRY_PROFILES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
  SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
  SENTRY_PROFILES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
  SENTRY_AUTH_TOKEN: z.string().optional(),
  SENTRY_ORG: z.string().optional(),
  SENTRY_PROJECT: z.string().optional(),
  SENTRY_RELEASE: z.string().optional(),

  // PostHog product analytics. Server and browser keys are deliberately
  // separate so private product events never depend on a browser-visible key.
  POSTHOG_PROJECT_KEY: z.preprocess(unsetPlaceholder, z.string().optional()),
  POSTHOG_HOST: z.preprocess(
    unsetPlaceholder,
    reviewedPostHogServerHost.default(REVIEWED_POSTHOG_EU_ORIGIN),
  ),
  ANALYTICS_PSEUDONYMIZATION_KEY: z.preprocess(unsetPlaceholder, z.string().min(32).optional()),
  // These public values are used only by the affirmative-consent public-site
  // client. Authenticated routes must not import or initialize that client.
  NEXT_PUBLIC_POSTHOG_KEY: z.preprocess(emptyStringAsUnset, z.string().optional()),
  NEXT_PUBLIC_POSTHOG_UI_HOST: z.preprocess(
    emptyStringAsUnset,
    z
      .url()
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.protocol === 'https:' && !url.username && !url.password;
        } catch {
          return false;
        }
      }, 'NEXT_PUBLIC_POSTHOG_UI_HOST must be an HTTPS URL without credentials')
      .default('https://eu.posthog.com'),
  ),
  NEXT_PUBLIC_POSTHOG_HOST: z.preprocess(
    emptyStringAsUnset,
    reviewedPostHogBrowserHost.default('https://m.thetimeline.cc'),
  ),

  // Phase 10 — Meeting bots. The workspace verification secret signs both
  // status and realtime transcript deliveries. Accounts created before
  // 2025-12-15 may additionally need the legacy endpoint-specific status
  // secret. RECALL_TRANSCRIPT_WEBHOOK_URL is passed to the provider when
  // starting a bot so transcripts stream back to us.
  RECALL_API_KEY: z.string().optional(),
  RECALL_BASE_URL: z.url().default('https://us-west-2.recall.ai/api/v1'),
  RECALL_WORKSPACE_VERIFICATION_SECRET: recallWebhookSecretSchema,
  RECALL_STATUS_WEBHOOK_SECRET: recallWebhookSecretSchema,
  RECALL_TRANSCRIPT_WEBHOOK_URL: z.preprocess(emptyStringAsUnset, z.url().optional()),
  /**
   * Recall recording-media retention for meeting bots.
   *
   * Unset / empty => timed retention for 1 hour. Development and explicitly
   * self-managed deployments can choose another positive hour count or
   * "forever". Timeline-hosted production is constrained below to one hour
   * because Recall's zero-retention mode is incompatible with
   * prioritize_accuracy.
   */
  RECALL_RETENTION: z.preprocess(emptyStringAsUnset, z.string().optional()),
  /**
   * Bot display name. The bot still appears as a participant in silent
   * mode — meeting platforms surface it in the participant list. Defaults
   * to "Timeline" so attendees see a recognisable label rather than a
   * generic provider name.
   */
  RECALL_BOT_DISPLAY_NAME: z.string().default('Timeline'),

  // Polar usage billing (sandbox or production). Blank = billing UI + ledger
  // still work in shadow mode; checkout/portal/ingest stay disabled.
  POLAR_ACCESS_TOKEN: z.string().optional(),
  POLAR_SERVER: z.preprocess(
    emptyStringAsUnset,
    z.enum(['sandbox', 'production']).default('sandbox'),
  ),
  POLAR_ORGANIZATION_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  POLAR_WEBHOOK_SECRET: z.string().optional(),
  POLAR_WEBHOOK_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  POLAR_PRODUCT_ID_TEAM: z.preprocess(emptyStringAsUnset, z.string().optional()),
  /** Timeline Enterprise: custom platform fee plus the six metered prices. */
  POLAR_PRODUCT_ID_ENTERPRISE: z.preprocess(emptyStringAsUnset, z.string().optional()),
  /** When true, spend-cap gates block costly work. Default shadow = record only. */
  BILLING_CHARGES_ENABLED: z.preprocess(booleanString, z.boolean().default(false)),
  /**
   * Comma-separated emails allowed to assign comped plans and per-team price
   * overrides. Team owner/admin is not enough. Empty denies everyone.
   */
  PLATFORM_ADMIN_EMAILS: z.preprocess(emptyStringAsUnset, z.string().optional()),

  // Phase 11 — Third-party integrations.
  //
  // AES-256-GCM key (32 bytes, base64) used by
  // `packages/shared/src/crypto/secrets.ts` to encrypt every integration
  // auth secret (OAuth refresh+access tokens, bearer tokens, header
  // values, basic auth) at rest. Required
  // when ANY integration is configured. The helper throws
  // on first encrypt/decrypt if unset.
  //
  // Generate with:
  //   bun -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  SECRETS_ENCRYPTION_KEY: z.string().optional(),

  // Per-team integrations. The catalog hides any native provider whose
  // OAuth credentials aren't set; provider-specific webhook secrets only
  // apply to providers that expose inbound webhooks.
  // Blank values from `.env.example` must stay unset so providerApplicationKey
  // (and catalog visibility) fall back to the provider name defaults.
  GOOGLE_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  LINEAR_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  LINEAR_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  LINEAR_WEBHOOK_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  NOTION_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  NOTION_WEBHOOK_VERIFICATION_TOKEN: z.preprocess(emptyStringAsUnset, z.string().optional()),
  NOTION_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  HUBSPOT_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  HUBSPOT_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  GITHUB_APP_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  GITHUB_APP_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  GITHUB_APP_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  GITHUB_APP_PRIVATE_KEY: z.preprocess(emptyStringAsUnset, z.string().optional()),
  GITHUB_WEBHOOK_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  MONDAY_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  MONDAY_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  MONDAY_WEBHOOK_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  SENTRY_INTEGRATION_CLIENT_ID: z.preprocess(emptyStringAsUnset, z.string().optional()),
  SENTRY_INTEGRATION_CLIENT_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
  /**
   * Counted connectivity/auth/access_revoked/permanent failures pause native
   * sync after this many hours (default 72). Minimum 1 hour.
   */
  INTEGRATION_HEALTH_PAUSE_AFTER_HOURS: z.preprocess(
    emptyStringAsUnset,
    z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 30)
      .default(72),
  ),
  // HMAC secret for Google Drive push-channel tokens. The Drive watch
  // registration sets channel_token = HMAC-SHA256(secret, integration.id)
  // so the /api/webhooks/google-drive handler can verify the inbound
  // x-goog-channel-token. Without it, anyone who guesses or leaks an
  // integration UUID can trigger sync jobs for that team.
  GOOGLE_DRIVE_WEBHOOK_SECRET: z.preprocess(emptyStringAsUnset, z.string().optional()),
});

const schema = baseSchema
  .superRefine((env, ctx) => {
    if (env.FIRECRAWL_API_ORIGIN !== undefined) {
      const parsedOrigin = parseFirecrawlApiOrigin(env.FIRECRAWL_API_ORIGIN, env.NODE_ENV);
      if (!parsedOrigin.ok) {
        ctx.addIssue({
          code: 'custom',
          path: ['FIRECRAWL_API_ORIGIN'],
          message: parsedOrigin.message,
        });
      }
    }
    if (env.LANGSMITH_TRACING && !env.LANGSMITH_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['LANGSMITH_API_KEY'],
        message: 'LANGSMITH_API_KEY is required when LANGSMITH_TRACING=true',
      });
    }
    if (env.NODE_ENV === 'production' && env.LANGSMITH_TRACING) {
      ctx.addIssue({
        code: 'custom',
        path: ['LANGSMITH_TRACING'],
        message:
          'LANGSMITH_TRACING must be false in production because traces may contain customer content',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.TIMELINE_DEPLOYMENT_MODE === 'hosted' &&
      env.OPENROUTER_API_KEY
    ) {
      if (!env.OPENROUTER_GUARDRAIL_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['OPENROUTER_GUARDRAIL_ID'],
          message: 'OPENROUTER_GUARDRAIL_ID is required with OPENROUTER_API_KEY in production',
        });
      } else {
        let currentAttestation = false;
        try {
          currentAttestation = isCurrentOpenRouterPrivacyAttestation(
            env.OPENROUTER_PRIVACY_POLICY_ATTESTATION,
            {
              apiKey: env.OPENROUTER_API_KEY,
              guardrailId: env.OPENROUTER_GUARDRAIL_ID,
            },
          );
        } catch {
          // Keep validation errors generic so neither the key nor its fingerprint
          // can be copied into process logs.
        }
        if (!currentAttestation) {
          ctx.addIssue({
            code: 'custom',
            path: ['OPENROUTER_PRIVACY_POLICY_ATTESTATION'],
            message:
              'OPENROUTER_PRIVACY_POLICY_ATTESTATION must be regenerated for the current inference key, guardrail id, model catalog, and privacy policy',
          });
        }
      }
    }
    if (
      env.NODE_ENV === 'production' &&
      env.TIMELINE_DEPLOYMENT_MODE === 'hosted' &&
      env.OPENROUTER_API_KEY &&
      !isOfficialOpenRouterBaseUrl(env.OPENROUTER_BASE_URL ?? OPENROUTER_OFFICIAL_BASE_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENROUTER_BASE_URL'],
        message: `OPENROUTER_BASE_URL must use ${OPENROUTER_OFFICIAL_BASE_URL} in hosted production`,
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.TIMELINE_DEPLOYMENT_MODE === 'hosted' &&
      env.RECALL_API_KEY &&
      env.RECALL_RETENTION !== undefined &&
      env.RECALL_RETENTION.trim() !== '1'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['RECALL_RETENTION'],
        message: 'RECALL_RETENTION must be unset or 1 in hosted production',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.TIMELINE_DEPLOYMENT_MODE === 'hosted' &&
      env.RECALL_API_KEY &&
      !isOfficialHostedRecallBaseUrl(env.RECALL_BASE_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['RECALL_BASE_URL'],
        message:
          'RECALL_BASE_URL must use an official Recall regional /api/v1 HTTPS endpoint in hosted production',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.TIMELINE_DEPLOYMENT_MODE === 'hosted' &&
      env.RECALL_API_KEY &&
      !isHostedRecallTranscriptWebhookUrl(env.RECALL_TRANSCRIPT_WEBHOOK_URL, env.AUTH_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['RECALL_TRANSCRIPT_WEBHOOK_URL'],
        message:
          'Hosted production Recall transcripts must use the AUTH_URL HTTPS origin and exact /api/webhooks/recall/transcript path',
      });
    }
    if (
      env.NODE_ENV === 'production' &&
      env.RECALL_API_KEY &&
      !env.RECALL_WORKSPACE_VERIFICATION_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['RECALL_WORKSPACE_VERIFICATION_SECRET'],
        message:
          'RECALL_WORKSPACE_VERIFICATION_SECRET is required with RECALL_API_KEY in production so status and transcript webhooks authenticate before processing',
      });
    }
    // Web + full worker still need Auth.js secrets. The credential-thin
    // document-extract service must not require them (and should not set them).
    if (env.WORKER_MODE !== 'document-extract' && !env.AUTH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_SECRET'],
        message: 'AUTH_SECRET is required unless WORKER_MODE=document-extract',
      });
    }
    // Dev escape hatch must never ship to production (full or extract worker).
    if (env.NODE_ENV === 'production' && env.DOCUMENT_EXTRACT_ALLOW_INPROCESS) {
      ctx.addIssue({
        code: 'custom',
        path: ['DOCUMENT_EXTRACT_ALLOW_INPROCESS'],
        message: 'DOCUMENT_EXTRACT_ALLOW_INPROCESS must be false in production',
      });
    }
    // Note: production full workers must set DOCUMENT_EXTRACT_ENABLED=false.
    // That gate lives in apps/worker (index.ts), not here — web also calls
    // getEnv() with WORKER_MODE defaulting to full and must not be rejected.
    if (env.WORKER_MODE === 'document-extract' && env.NODE_ENV === 'production') {
      const requiredOnExtract: { key: keyof typeof env; label: string }[] = [
        { key: 'DAYTONA_API_KEY', label: 'DAYTONA_API_KEY' },
        { key: 'OPENROUTER_API_KEY', label: 'OPENROUTER_API_KEY' },
        { key: 'REDIS_URL', label: 'REDIS_URL' },
        { key: 'S3_ENDPOINT', label: 'S3_ENDPOINT' },
        { key: 'S3_REGION', label: 'S3_REGION' },
        { key: 'S3_ACCESS_KEY_ID', label: 'S3_ACCESS_KEY_ID' },
        { key: 'S3_SECRET_ACCESS_KEY', label: 'S3_SECRET_ACCESS_KEY' },
        { key: 'S3_BUCKET_DOCUMENTS', label: 'S3_BUCKET_DOCUMENTS' },
      ];
      for (const { key, label } of requiredOnExtract) {
        if (!env[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${label} is required when WORKER_MODE=document-extract in production`,
          });
        }
      }
      // Credential-thin boundary (ADR 0013): allowlist against raw process.env
      // so unparsed secrets cannot survive a copied shared Railway env.
      assertDocumentExtractProcessEnvAllowlist(process.env, ctx);
    }
  })
  .transform((env) => ({
    ...env,
    FIRECRAWL_API_ORIGIN:
      env.FIRECRAWL_API_ORIGIN === undefined
        ? DEFAULT_FIRECRAWL_API_ORIGIN
        : new URL(env.FIRECRAWL_API_ORIGIN).origin,
    LANGSMITH_PROJECT: env.LANGSMITH_PROJECT ?? `timeline-${env.NODE_ENV}`,
    ...(env.TASK_CATEGORY_DISABLED
      ? {
          TASK_CATEGORY_CLASSIFICATION_ENABLED: false as const,
          TASK_CATEGORY_AUTO_ENQUEUE_ENABLED: false as const,
          TASK_CATEGORY_WORKER_ENABLED: false as const,
          TASK_CATEGORY_BACKFILL_ENABLED: false as const,
          TASK_CATEGORY_UI_ENABLED: false as const,
        }
      : {}),
  }));

export type Env = z.infer<typeof schema>;

/** True when website scanning may run with the current Firecrawl key/origin. */
export function isFirecrawlConfigured(
  env: Pick<Env, 'FIRECRAWL_API_KEY' | 'FIRECRAWL_API_ORIGIN' | 'NODE_ENV'> = getEnv(),
): boolean {
  if (env.FIRECRAWL_API_KEY?.trim()) return true;
  return allowsMissingFirecrawlApiKey({
    NODE_ENV: env.NODE_ENV,
    FIRECRAWL_API_ORIGIN: env.FIRECRAWL_API_ORIGIN,
  });
}

let _env: Env | undefined;
let _authUrlConfigured = false;

export function getEnv(): Env {
  if (_env) return _env;
  const raw = applyAuthAliases(process.env);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  _env = parsed.data;
  _authUrlConfigured = raw.AUTH_URL !== undefined;
  return _env;
}

/**
 * Reset the memoised env. Intended for test setup that mutates
 * `process.env` between cases; do not call from app code.
 */
export function resetEnvForTests(): void {
  _env = undefined;
  _authUrlConfigured = false;
}

const HOSTED_APP_ORIGIN = 'https://thetimeline.cc';

/**
 * Absolute app URL for links leaving the request (emails, OAuth redirects,
 * webhooks). AUTH_URL's schema default is a development origin, so a
 * production process without AUTH_URL links to the hosted origin instead of
 * localhost.
 */
export function appUrl(path = ''): string {
  const env = getEnv();
  const origin =
    !_authUrlConfigured && env.NODE_ENV === 'production' ? HOSTED_APP_ORIGIN : env.AUTH_URL;
  return `${origin.replace(/\/+$/u, '')}${path}`;
}

/**
 * Auth.js / OAuth-state secret. Required for web and full worker; omitted
 * on the credential-thin document-extract service.
 */
export function requireAuthSecret(): string {
  const secret = getEnv().AUTH_SECRET;
  if (!secret) {
    throw new Error('AUTH_SECRET is required');
  }
  return secret;
}
