import { createHmac, randomUUID } from 'node:crypto';

import { encryptJson } from '@timeline/shared/crypto';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { getDbClient } from '@timeline/db';

import { newSignedInContext, newSignedInPage, signIn, waitForPost } from './helpers.js';
import { E2E_PREFIX, e2eTeam, e2eUsers } from './test-data.js';

const SEED_PREFIX = `${E2E_PREFIX} integration health`;
const EXTERNAL_PREFIX = `${E2E_PREFIX}-integration-health`;
const MANAGE_PREFIX = `${E2E_PREFIX} integration manage`;
const MANAGE_EXTERNAL_PREFIX = `${E2E_PREFIX}-integration-manage`;
const SOURCE_LISTING_PREFIX = `${E2E_PREFIX} source listing`;
const SOURCE_LISTING_EXTERNAL_PREFIX = `${E2E_PREFIX}-source-listing`;
const SLACK_SETTINGS_PREFIX = `${E2E_PREFIX} Slack settings`;
const SLACK_SETTINGS_TEAM_ID = `${E2E_PREFIX}-slack-settings-team`;
const TELEGRAM_SETTINGS_PREFIX = `${E2E_PREFIX} Telegram settings`;
const TELEGRAM_SETTINGS_TG_USER_ID = 710_000_001;
const TELEGRAM_SETTINGS_CHAT_ID = -1_007_100_000_001;
const MCP_SHARE_PREFIX = `${E2E_PREFIX} MCP share`;
const OAUTH_CALLBACK_EXTERNAL_ACCOUNT_ID = 'e2e-github-user-42';

async function cleanupIntegrationHealthSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM connection_attention
    WHERE team_id = ${e2eTeam.id}
      AND summary LIKE ${`${SEED_PREFIX}%`}
  `;
  await sql`
    DELETE FROM integration_provider_budgets
    WHERE external_account_id LIKE ${`${EXTERNAL_PREFIX}%`}
  `;
  await sql`
    DELETE FROM integrations
    WHERE team_id = ${e2eTeam.id}
      AND display_name LIKE ${`${SEED_PREFIX}%`}
  `;
  await sql`
    DELETE FROM team_provider_resource_shares
    WHERE team_id = ${e2eTeam.id}
      AND external_label LIKE ${`${SEED_PREFIX}%`}
  `;
  await sql`
    DELETE FROM provider_connections
    WHERE owner_user_id = ${e2eUsers.member.id}
      AND external_account_id LIKE ${`${EXTERNAL_PREFIX}%`}
  `;
}

async function seedIntegrationHealthState(): Promise<void> {
  const sql = getDbClient();
  await cleanupIntegrationHealthSeed();

  const githubConnectionId = randomUUID();
  const githubShareId = randomUUID();
  const githubIntegrationId = randomUUID();
  const linearIntegrationId = randomUUID();
  const linearAccountId = `${EXTERNAL_PREFIX}-linear-account`;
  const linearAppKey = process.env.LINEAR_CLIENT_ID ?? 'linear';

  await sql`
    INSERT INTO provider_connections (
      id,
      owner_user_id,
      provider,
      display_name,
      external_account_id,
      scopes,
      auth_secret_ciphertext,
      auth_secret_iv,
      auth_secret_tag
    )
    VALUES (
      ${githubConnectionId},
      ${e2eUsers.member.id},
      'github',
      ${`${SEED_PREFIX} GitHub connection`},
      ${`${EXTERNAL_PREFIX}-github-account`},
      ARRAY['repo'],
      ${Buffer.from('ciphertext')},
      ${Buffer.from('iv')},
      ${Buffer.from('tag')}
    )
  `;
  await sql`
    INSERT INTO team_provider_resource_shares (
      id,
      team_id,
      provider_connection_id,
      resource_kind,
      external_id,
      external_label
    )
    VALUES (
      ${githubShareId},
      ${e2eTeam.id},
      ${githubConnectionId},
      'github.repo',
      'timeline/e2e-webhook-repo',
      ${`${SEED_PREFIX} repository`}
    )
  `;
  await sql`
    INSERT INTO integrations (
      id,
      team_id,
      connected_by_user_id,
      provider_connection_id,
      provider,
      display_name,
      external_account_id,
      enabled,
      last_synced_at
    )
    VALUES
      (
        ${githubIntegrationId},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        ${githubConnectionId},
        'github',
        ${`${SEED_PREFIX} GitHub`},
        ${`${EXTERNAL_PREFIX}-github-account`},
        true,
        NOW() - INTERVAL '1 hour'
      ),
      (
        ${linearIntegrationId},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        NULL,
        'linear',
        ${`${SEED_PREFIX} Linear`},
        ${linearAccountId},
        true,
        NOW() - INTERVAL '2 hours'
      )
  `;
  await sql`
    INSERT INTO integration_selections (
      integration_id,
      resource_share_id,
      selection_kind,
      external_id,
      external_label
    )
    VALUES (
      ${githubIntegrationId},
      ${githubShareId},
      'github.repo',
      'timeline/e2e-webhook-repo',
      ${`${SEED_PREFIX} repository`}
    )
  `;
  await sql`
    INSERT INTO connection_attention (
      team_id,
      provider_connection_id,
      integration_id,
      resource_share_id,
      category,
      summary
    )
    VALUES (
      ${e2eTeam.id},
      ${githubConnectionId},
      ${githubIntegrationId},
      ${githubShareId},
      'webhook_degraded',
      ${`${SEED_PREFIX} webhook provisioning failed; reconciliation remains active.`}
    )
  `;
  await sql`
    INSERT INTO integration_provider_budgets (
      provider,
      app_key,
      external_account_id,
      scope,
      remaining,
      "limit",
      reset_at,
      paused_until,
      reason
    )
    VALUES (
      'linear',
      ${linearAppKey},
      ${linearAccountId},
      'requests',
      0,
      1000,
      NOW() + INTERVAL '2 hours',
      NOW() + INTERVAL '2 hours',
      'retry_after'
    )
    ON CONFLICT (provider, app_key, external_account_id, scope)
    DO UPDATE SET
      remaining = EXCLUDED.remaining,
      "limit" = EXCLUDED."limit",
      reset_at = EXCLUDED.reset_at,
      paused_until = EXCLUDED.paused_until,
      reason = EXCLUDED.reason,
      updated_at = NOW()
  `;
}

async function cleanupIntegrationManageSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM connection_attention
    WHERE team_id = ${e2eTeam.id}
      AND (
        integration_id IN (
          SELECT id FROM integrations
          WHERE team_id = ${e2eTeam.id}
            AND display_name LIKE ${`${MANAGE_PREFIX}%`}
        )
        OR resource_share_id IN (
          SELECT id FROM team_provider_resource_shares
          WHERE team_id = ${e2eTeam.id}
            AND external_label LIKE ${`${MANAGE_PREFIX}%`}
        )
        OR provider_connection_id IN (
          SELECT id FROM provider_connections
          WHERE owner_user_id = ${e2eUsers.member.id}
            AND external_account_id LIKE ${`${MANAGE_EXTERNAL_PREFIX}%`}
        )
      )
  `;
  await sql`
    DELETE FROM integrations
    WHERE team_id = ${e2eTeam.id}
      AND display_name LIKE ${`${MANAGE_PREFIX}%`}
  `;
  await sql`
    DELETE FROM team_provider_resource_shares
    WHERE team_id = ${e2eTeam.id}
      AND external_label LIKE ${`${MANAGE_PREFIX}%`}
  `;
  await sql`
    DELETE FROM provider_connections
    WHERE owner_user_id = ${e2eUsers.member.id}
      AND external_account_id LIKE ${`${MANAGE_EXTERNAL_PREFIX}%`}
  `;
}

async function cleanupSourceListingSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM team_provider_resource_shares
    WHERE team_id = ${e2eTeam.id}
      AND external_label LIKE ${`${SOURCE_LISTING_PREFIX}%`}
  `;
  await sql`
    DELETE FROM provider_connections
    WHERE owner_user_id = ${e2eUsers.owner.id}
      AND external_account_id LIKE ${`${SOURCE_LISTING_EXTERNAL_PREFIX}%`}
  `;
}

async function cleanupOAuthCallbackSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM provider_connections
    WHERE owner_user_id = ${e2eUsers.owner.id}
      AND provider = 'github'
      AND external_account_id = ${OAUTH_CALLBACK_EXTERNAL_ACCOUNT_ID}
  `;
}

async function cleanupMcpShareSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM raw_events
    WHERE team_id = ${e2eTeam.id}
      AND content_text LIKE ${`%${MCP_SHARE_PREFIX}%`}
  `;
  await sql`
    DELETE FROM mcp_outbound_keys
    WHERE team_id = ${e2eTeam.id}
      AND name LIKE ${`${MCP_SHARE_PREFIX}%`}
  `;
}

async function seedMcpShareVisibilityEvents(input: {
  memberSpecificText: string;
  privateText: string;
  teamText: string;
}): Promise<void> {
  const sql = getDbClient();
  await cleanupMcpShareSeed();
  await sql`
    INSERT INTO raw_events (
      id,
      team_id,
      author_user_id,
      source,
      content_text,
      occurred_at,
      visibility,
      visibility_owner_user_id,
      visibility_user_ids,
      source_metadata
    )
    VALUES
      (
        ${randomUUID()},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        'web',
        ${input.teamText},
        '2030-01-02T10:00:00Z',
        'team',
        NULL,
        NULL,
        '{"e2e":"mcp-share","visibility":"team"}'::jsonb
      ),
      (
        ${randomUUID()},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        'web',
        ${input.privateText},
        '2030-01-02T10:01:00Z',
        'private',
        ${e2eUsers.owner.id},
        NULL,
        '{"e2e":"mcp-share","visibility":"private"}'::jsonb
      ),
      (
        ${randomUUID()},
        ${e2eTeam.id},
        ${e2eUsers.owner.id},
        'web',
        ${input.memberSpecificText},
        '2030-01-02T10:02:00Z',
        'specific_users',
        NULL,
        ARRAY[${e2eUsers.member.id}]::uuid[],
        '{"e2e":"mcp-share","visibility":"specific_users"}'::jsonb
      )
  `;
}

function signProviderOAuthState(): string {
  const payload = {
    teamId: e2eTeam.id,
    userId: e2eUsers.owner.id,
    provider: 'github',
    nonce: 'e2e-oauth-callback-success',
    iat: Date.now(),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const secret = process.env.AUTH_SECRET ?? 'e2e-auth-secret-at-least-sixteen-characters';
  const sig = createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

async function seedSourceListingState(
  provider: 'github' | 'monday' = 'github',
): Promise<{ connectionId: string }> {
  const sql = getDbClient();
  await cleanupSourceListingSeed();

  const connectionId = randomUUID();
  await sql`
    INSERT INTO provider_connections (
      id,
      owner_user_id,
      provider,
      display_name,
      external_account_id,
      scopes,
      auth_secret_ciphertext,
      auth_secret_iv,
      auth_secret_tag
    )
    VALUES (
      ${connectionId},
      ${e2eUsers.owner.id},
      ${provider},
      ${`${SOURCE_LISTING_PREFIX} ${provider === 'monday' ? 'Monday.com' : 'GitHub'} account`},
      ${`${SOURCE_LISTING_EXTERNAL_PREFIX}-${provider}-account`},
      ARRAY['repo'],
      ${Buffer.from('ciphertext')},
      ${Buffer.from('iv')},
      ${Buffer.from('tag')}
    )
  `;

  return { connectionId };
}

async function seedIntegrationManageState(): Promise<{
  firstConnectionId: string;
  secondConnectionId: string;
}> {
  const sql = getDbClient();
  await cleanupIntegrationManageSeed();

  const firstConnectionId = randomUUID();
  const secondConnectionId = randomUUID();
  const sharedExternalId = 'timeline/e2e-replace-repo';

  await sql`
    INSERT INTO provider_connections (
      id,
      owner_user_id,
      provider,
      display_name,
      external_account_id,
      scopes,
      auth_secret_ciphertext,
      auth_secret_iv,
      auth_secret_tag
    )
    VALUES
      (
        ${firstConnectionId},
        ${e2eUsers.member.id},
        'github',
        ${`${MANAGE_PREFIX} first GitHub connection`},
        ${`${MANAGE_EXTERNAL_PREFIX}-github-first`},
        ARRAY['repo'],
        ${Buffer.from('ciphertext')},
        ${Buffer.from('iv')},
        ${Buffer.from('tag')}
      ),
      (
        ${secondConnectionId},
        ${e2eUsers.member.id},
        'github',
        ${`${MANAGE_PREFIX} second GitHub connection`},
        ${`${MANAGE_EXTERNAL_PREFIX}-github-second`},
        ARRAY['repo'],
        ${Buffer.from('ciphertext')},
        ${Buffer.from('iv')},
        ${Buffer.from('tag')}
      )
  `;
  await sql`
    INSERT INTO team_provider_resource_shares (
      team_id,
      provider_connection_id,
      resource_kind,
      external_id,
      external_label
    )
    VALUES
      (
        ${e2eTeam.id},
        ${firstConnectionId},
        'github.repo',
        ${sharedExternalId},
        ${`${MANAGE_PREFIX} replacement repo`}
      ),
      (
        ${e2eTeam.id},
        ${secondConnectionId},
        'github.repo',
        ${sharedExternalId},
        ${`${MANAGE_PREFIX} replacement repo`}
      )
  `;

  return { firstConnectionId, secondConnectionId };
}

async function activeIntegrationConnectionIdForManageRepo(): Promise<string | null> {
  const sql = getDbClient();
  const rows = await sql<{ provider_connection_id: string | null }[]>`
    SELECT i.provider_connection_id
    FROM integration_selections s
    INNER JOIN integrations i ON i.id = s.integration_id
    WHERE i.team_id = ${e2eTeam.id}
      AND s.selection_kind = 'github.repo'
      AND s.external_id = 'timeline/e2e-replace-repo'
    ORDER BY i.updated_at DESC
    LIMIT 1
  `;
  return rows[0]?.provider_connection_id ?? null;
}

async function cleanupSlackSettingsSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM slack_workspaces
    WHERE slack_team_id = ${SLACK_SETTINGS_TEAM_ID}
  `;
}

async function seedSlackSettingsState(): Promise<void> {
  const sql = getDbClient();
  await cleanupSlackSettingsSeed();

  const workspaceId = randomUUID();
  const slackUserId = randomUUID();
  const token = encryptJson({ accessToken: 'xoxb-e2e-slack-settings' });
  await sql`
    INSERT INTO slack_workspaces (
      id,
      slack_team_id,
      name,
      domain,
      bot_user_id,
      app_id,
      scopes,
      token_ciphertext,
      token_iv,
      token_tag,
      installed_by_user_id
    )
    VALUES (
      ${workspaceId},
      ${SLACK_SETTINGS_TEAM_ID},
      ${`${SLACK_SETTINGS_PREFIX} workspace`},
      'timeline-e2e.slack.test',
      'B_E2E_TIMELINE',
      'A_E2E_TIMELINE',
      ARRAY['channels:history','groups:history'],
      ${token.ciphertext},
      ${token.iv},
      ${token.tag},
      ${e2eUsers.owner.id}
    )
  `;
  await sql`
    INSERT INTO slack_workspace_teams (
      workspace_id,
      team_id,
      installed_by_user_id,
      enabled
    )
    VALUES (
      ${workspaceId},
      ${e2eTeam.id},
      ${e2eUsers.owner.id},
      true
    )
  `;
  await sql`
    INSERT INTO slack_conversation_bindings (
      workspace_id,
      team_id,
      slack_conversation_id,
      conversation_type,
      title,
      bound_by_user_id,
      visibility_default,
      metadata
    )
    VALUES (
      ${workspaceId},
      ${e2eTeam.id},
      'C_E2E_LAUNCH',
      'channel',
      ${`${SLACK_SETTINGS_PREFIX} #launch`},
      ${e2eUsers.owner.id},
      'team',
      '{"purpose":"e2e"}'::jsonb
    )
  `;
  await sql`
    INSERT INTO slack_users (
      id,
      workspace_id,
      slack_user_id,
      name,
      real_name,
      email,
      metadata
    )
    VALUES (
      ${slackUserId},
      ${workspaceId},
      'U_E2E_MEMBER',
      'e2e-member',
      ${`${SLACK_SETTINGS_PREFIX} Member`},
      ${e2eUsers.member.email},
      '{"source":"e2e"}'::jsonb
    )
  `;
  await sql`
    INSERT INTO slack_user_teams (
      slack_user_id,
      team_id,
      user_id,
      linked_by_user_id,
      is_active
    )
    VALUES (
      ${slackUserId},
      ${e2eTeam.id},
      ${e2eUsers.member.id},
      ${e2eUsers.member.id},
      true
    )
  `;
}

async function slackBindingRows(): Promise<{ id: string; slack_conversation_id: string }[]> {
  const sql = getDbClient();
  return sql<{ id: string; slack_conversation_id: string }[]>`
    SELECT id, slack_conversation_id
    FROM slack_conversation_bindings
    WHERE team_id = ${e2eTeam.id}
      AND enabled = true
      AND slack_conversation_id IN ('C_E2E_LAUNCH', 'C_E2E_SUPPORT')
    ORDER BY slack_conversation_id ASC
  `;
}

async function cleanupTelegramSettingsSeed(): Promise<void> {
  const sql = getDbClient();
  await sql`
    DELETE FROM telegram_link_tokens
    WHERE team_id = ${e2eTeam.id}
      AND (
        target_tg_username IN ('seed_group_admin', 'e2egroupadmin')
        OR token LIKE ${`${E2E_PREFIX}-telegram-settings-%`}
      )
  `;
  await sql`
    DELETE FROM telegram_chat_bindings
    WHERE team_id = ${e2eTeam.id}
      AND title LIKE ${`${TELEGRAM_SETTINGS_PREFIX}%`}
  `;
  await sql`
    DELETE FROM telegram_user_teams
    WHERE team_id = ${e2eTeam.id}
      AND telegram_user_id IN (
        SELECT id FROM telegram_users WHERE tg_user_id = ${TELEGRAM_SETTINGS_TG_USER_ID}
      )
  `;
  await sql`
    DELETE FROM telegram_users
    WHERE tg_user_id = ${TELEGRAM_SETTINGS_TG_USER_ID}
  `;
}

async function seedTelegramSettingsState(): Promise<void> {
  const sql = getDbClient();
  await cleanupTelegramSettingsSeed();

  const telegramUserId = randomUUID();
  await sql`
    INSERT INTO telegram_link_tokens (
      token,
      team_id,
      scope,
      issued_by_user_id,
      target_tg_username,
      expires_at
    )
    VALUES (
      ${`${E2E_PREFIX}-telegram-settings-seeded-token`},
      ${e2eTeam.id},
      'group',
      ${e2eUsers.member.id},
      'seed_group_admin',
      ${new Date(Date.now() + 15 * 60 * 1000).toISOString()}
    )
  `;
  await sql`
    INSERT INTO telegram_chat_bindings (
      tg_chat_id,
      team_id,
      bound_by_user_id,
      title
    )
    VALUES (
      ${TELEGRAM_SETTINGS_CHAT_ID},
      ${e2eTeam.id},
      ${e2eUsers.owner.id},
      ${`${TELEGRAM_SETTINGS_PREFIX} group`}
    )
  `;
  await sql`
    INSERT INTO telegram_users (
      id,
      tg_user_id,
      username,
      first_name,
      last_name,
      user_id
    )
    VALUES (
      ${telegramUserId},
      ${TELEGRAM_SETTINGS_TG_USER_ID},
      'timeline_e2e_member',
      'Telegram',
      'Member',
      ${e2eUsers.member.id}
    )
  `;
  await sql`
    INSERT INTO telegram_user_teams (
      telegram_user_id,
      team_id,
      linked_by_user_id,
      is_active
    )
    VALUES (
      ${telegramUserId},
      ${e2eTeam.id},
      ${e2eUsers.member.id},
      true
    )
  `;
}

async function telegramPendingTokenUsernames(): Promise<string[]> {
  const sql = getDbClient();
  const rows = await sql<{ target_tg_username: string | null }[]>`
    SELECT target_tg_username
    FROM telegram_link_tokens
    WHERE team_id = ${e2eTeam.id}
      AND consumed_at IS NULL
      AND target_tg_username IN ('seed_group_admin', 'e2egroupadmin')
    ORDER BY target_tg_username ASC
  `;
  return rows.map((row) => row.target_tg_username ?? '');
}

async function telegramBoundGroupTitles(): Promise<string[]> {
  const sql = getDbClient();
  const rows = await sql<{ title: string | null }[]>`
    SELECT title
    FROM telegram_chat_bindings
    WHERE team_id = ${e2eTeam.id}
      AND title LIKE ${`${TELEGRAM_SETTINGS_PREFIX}%`}
    ORDER BY title ASC
  `;
  return rows.map((row) => row.title ?? '');
}

async function clickSourceCheckbox(sourceCard: Locator, label: string): Promise<void> {
  await sourceCard.locator('label').filter({ hasText: label }).getByRole('checkbox').check();
}

async function openProviderDetails(page: Page, label: string): Promise<Locator> {
  await page.getByRole('link', { name: `Open ${label} details`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: label });
  await expect(dialog).toBeVisible();
  return dialog;
}

// Team sync starts collapsed unless new shared sources are waiting for review.
async function openTeamSync(panel: Locator): Promise<void> {
  const section = panel.locator('details:has(> summary h3:text-is("Team sync"))');
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
  await expect(section).toHaveAttribute('open', '');
}

test('Slack settings page renders seeded workspace status for members', async ({ page }) => {
  await seedSlackSettingsState();
  await signIn(page, e2eUsers.member.email);

  await page.goto('/app/team/slack');

  await expect(page.getByRole('heading', { name: 'Slack', level: 1 })).toBeVisible();
  await expect(page.getByText(`${SLACK_SETTINGS_PREFIX} workspace`)).toBeVisible();
  await expect(page.getByText('Enabled', { exact: true })).toBeVisible();
  const workspaceDetails = page.locator('details').filter({ hasText: SLACK_SETTINGS_TEAM_ID });
  await expect(workspaceDetails).not.toHaveAttribute('open', '');
  await expect(page.getByText(SLACK_SETTINGS_TEAM_ID, { exact: true })).not.toBeVisible();
  await workspaceDetails.locator('summary').click();
  await expect(page.getByText(SLACK_SETTINGS_TEAM_ID, { exact: true })).toBeVisible();
  await expect(page.getByText(`${SLACK_SETTINGS_PREFIX} #launch`, { exact: true })).toBeVisible();
  await expect(
    page.getByText('Channel · Team visibility', { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByText(e2eUsers.member.name)).toBeVisible();
  await expect(
    page
      .getByText(`Slack ${SLACK_SETTINGS_PREFIX} Member · ${e2eUsers.member.email}`, {
        exact: true,
      })
      .filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByText('Active DM', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Connect identity' })).toHaveAttribute(
    'href',
    '/api/slack/user-link/start',
  );
  await expect(page.getByRole('link', { name: 'Reconnect' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Bind' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Unbind' })).toHaveCount(0);
});

test('Slack settings admins can bind and unbind seeded provider conversations', async ({
  page,
}) => {
  await seedSlackSettingsState();
  await signIn(page, e2eUsers.owner.email);

  await page.goto('/app/team/slack');

  await expect(page.getByRole('link', { name: 'Reconnect' })).toHaveAttribute(
    'href',
    '/api/slack/install/start',
  );
  await expect(page.getByRole('option', { name: '#support' })).toHaveCount(1);
  await expect(page.getByRole('option', { name: '#private-plans (invite bot first)' })).toHaveCount(
    1,
  );
  await expect(page.getByText(`${SLACK_SETTINGS_PREFIX} #launch`, { exact: true })).toBeVisible();

  await page.locator('select[name="conversationId"]').selectOption('C_E2E_SUPPORT');
  await page.getByRole('button', { name: 'Bind', exact: true }).click();
  await expect(page.getByText('support', { exact: true })).toBeVisible();
  await expect(page.getByText('C_E2E_SUPPORT', { exact: true })).not.toBeVisible();
  await expect(page.getByRole('option', { name: '#support' })).toHaveCount(0);
  await expect
    .poll(slackBindingRows)
    .toEqual([
      expect.objectContaining({ slack_conversation_id: 'C_E2E_LAUNCH' }),
      expect.objectContaining({ slack_conversation_id: 'C_E2E_SUPPORT' }),
    ]);

  const supportRow = page.getByRole('listitem').filter({ hasText: 'support' });
  await supportRow.getByRole('button', { name: 'Unbind' }).click();
  await expect(page.getByRole('option', { name: '#support' })).toHaveCount(1);
  await expect
    .poll(slackBindingRows)
    .toEqual([expect.objectContaining({ slack_conversation_id: 'C_E2E_LAUNCH' })]);
});

test('Telegram settings admins can generate tokens, revoke tokens, and unbind groups', async ({
  page,
}) => {
  await seedTelegramSettingsState();
  await signIn(page, e2eUsers.owner.email);

  await page.goto('/app/team/telegram');
  await expect(page).toHaveURL(/\/app\/connections\/sources#telegram$/);
  await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeVisible();
  const telegram = page.getByRole('dialog', { name: 'Telegram' });
  await expect(telegram).toBeVisible();
  await expect(telegram.getByText('Link a personal DM', { exact: true })).toBeVisible();
  await expect(telegram.getByText('Bind a group chat', { exact: true })).toBeVisible();
  await expect(page.getByText('Group binding', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Issued by another teammate', { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByText(`${TELEGRAM_SETTINGS_PREFIX} group`, { exact: true })).toBeVisible();
  const groupRow = page
    .getByRole('listitem')
    .filter({ hasText: `${TELEGRAM_SETTINGS_PREFIX} group` });
  const groupDetails = groupRow.locator('details');
  await expect(groupDetails).not.toHaveAttribute('open', '');
  await expect(
    page.getByText(String(TELEGRAM_SETTINGS_CHAT_ID), { exact: true }),
  ).not.toBeVisible();
  await groupDetails.locator('summary').click();
  await expect(page.getByText(String(TELEGRAM_SETTINGS_CHAT_ID), { exact: true })).toBeVisible();
  await expect(page.getByText(e2eUsers.member.name)).toBeVisible();
  await expect(
    page
      .getByText(`timeline_e2e_member · ${e2eUsers.member.email}`, { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByText('Active DM', { exact: true })).toBeVisible();

  await page.locator('#group-tg-username').fill('e2egroupadmin');
  await page.getByRole('button', { name: 'Generate group link' }).click();
  await expect(page.getByText('Single-use token, expires in 15 minutes.')).toBeVisible();
  await expect.poll(telegramPendingTokenUsernames).toEqual(['e2egroupadmin', 'seed_group_admin']);

  const seededTokenRow = page
    .getByRole('listitem')
    .filter({ hasText: 'Issued by another teammate' });
  await seededTokenRow.getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('Issued by another teammate', { exact: true })).toHaveCount(0);
  await expect.poll(telegramPendingTokenUsernames).toEqual(['e2egroupadmin']);

  await groupRow.getByRole('button', { name: 'Unbind' }).click();
  await expect(page.getByText('No groups bound yet')).toBeVisible();
  await expect.poll(telegramBoundGroupTitles).toEqual([]);
});

test('Connections tabs keep the directory mounted and restore each search through history', async ({
  browser,
}) => {
  const context = await newSignedInContext(browser, 'member', {
    viewport: { width: 320, height: 720 },
  });
  const page = await context.newPage();
  await page.goto('/app/connections/sources');
  const sourceSearch = page.getByRole('searchbox', { name: 'Search sources' });
  await sourceSearch.fill('GitHub');
  const tabs = page.getByRole('tablist', { name: 'Connections sections' });
  expect(await tabs.evaluate((strip) => strip.scrollHeight - strip.clientHeight)).toBe(0);
  const mountedTabs = await tabs.elementHandle();

  await page.getByRole('tab', { name: 'Agent tools' }).click();
  await expect(page).toHaveURL(/\/app\/connections\/agent-tools$/);
  await expect(page.getByRole('link', { name: 'Open Connected agents' })).toHaveAttribute(
    'href',
    '/app/connect-agent#connected-agents',
  );
  await page.getByRole('tab', { name: 'Agent tools' }).press('ArrowRight');
  await expect(page.getByText('Developer tools are admin-only')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Agent tools' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goBack();
  await expect(sourceSearch).toHaveValue('GitHub');
  await page.goForward();
  await expect(page.getByText('Agent access')).toBeVisible();
  expect(await mountedTabs?.evaluate((strip) => strip.isConnected)).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('tab', { name: 'Agent tools' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await context.close();
});

test.describe.serial('integrations health states', () => {
  test.beforeAll(async () => {
    await seedIntegrationHealthState();
  });

  test.afterAll(async () => {
    await cleanupIntegrationHealthSeed();
  });

  test('shows webhook degradation as non-blocking and provider cooldown as paused', async ({
    page,
  }) => {
    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/connections');

    await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeVisible();
    await expect(page.getByText('1 degraded webhook subscription')).toBeVisible();
    await expect(page.getByText('integration items need attention')).toHaveCount(0);

    const githubPanel = await openProviderDetails(page, 'GitHub');
    const githubActions = githubPanel.getByRole('group', {
      name: `Actions for ${SEED_PREFIX} GitHub`,
      exact: true,
    });
    await expect(
      githubPanel.getByRole('combobox', { name: 'Default visibility for GitHub' }),
    ).toBeVisible();
    await expect(githubPanel.getByText('Webhook delivery degraded:')).toBeVisible();
    await expect(githubPanel.getByText('reconciliation remains active')).toBeVisible();
    await expect(githubActions.getByRole('button', { name: 'Sync now' })).toBeEnabled();
    await page.keyboard.press('Escape');

    const linearPanel = await openProviderDetails(page, 'Linear');
    const linearActions = linearPanel.getByRole('group', {
      name: `Actions for ${SEED_PREFIX} Linear`,
      exact: true,
    });
    await expect(
      linearPanel.getByRole('combobox', { name: 'Default visibility for Linear' }),
    ).toBeVisible();
    await expect(linearPanel.getByText('Provider quota cooldown (requests).')).toBeVisible();
    await expect(linearActions.getByRole('button', { name: 'Paused' })).toBeDisabled();
  });

  test('keeps integration management usable on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/connections');

    await expect(page.getByText('1 degraded webhook subscription')).toBeVisible();
    const chatLauncher = page.getByLabel('Open floating agent chat');
    await expect(chatLauncher).toBeVisible();
    await expect(chatLauncher).toHaveAttribute('aria-expanded', 'false');

    const githubPanel = await openProviderDetails(page, 'GitHub');
    await openTeamSync(githubPanel);
    const sourceCard = githubPanel
      .getByText(`${SEED_PREFIX} GitHub connection`, { exact: true })
      .locator('xpath=ancestor::section[1]');
    const saveButton = sourceCard.getByRole('button', { name: 'Save team sync' });
    await expect(saveButton).toBeVisible();

    const sourceBox = await sourceCard.boundingBox();
    const buttonBox = await saveButton.boundingBox();
    expect(sourceBox).not.toBeNull();
    expect(buttonBox).not.toBeNull();
    expect(buttonBox?.width ?? 0).toBeGreaterThan(280);
    expect((buttonBox?.x ?? 0) + (buttonBox?.width ?? 0)).toBeLessThanOrEqual(
      (sourceBox?.x ?? 0) + (sourceBox?.width ?? 0) + 1,
    );

    const githubActions = githubPanel.getByRole('group', {
      name: `Actions for ${SEED_PREFIX} GitHub`,
      exact: true,
    });
    await expect(
      githubPanel.getByRole('combobox', { name: 'Default visibility for GitHub' }),
    ).toBeVisible();
    const attentionPanel = githubPanel
      .getByText('Webhook delivery degraded:', { exact: true })
      .locator('xpath=ancestor::div[1]');
    await expect(attentionPanel).toBeVisible();
    const attentionBox = await attentionPanel.boundingBox();
    expect(attentionBox).not.toBeNull();
    expect(attentionBox?.width ?? 0).toBeGreaterThan(300);

    const syncButton = githubActions.getByRole('button', { name: 'Sync now' });
    const disconnectButton = githubActions.getByRole('button', { name: /^Actions for / });
    const syncBox = await syncButton.boundingBox();
    const disconnectBox = await disconnectButton.boundingBox();
    expect(syncBox).not.toBeNull();
    expect(disconnectBox).not.toBeNull();
    // Compact actions replaced the old full-width buttons. Verify usable targets
    // and the destructive action's actual overflow-menu path on mobile.
    expect(syncBox?.width ?? 0).toBeGreaterThanOrEqual(32);
    expect(syncBox?.height ?? 0).toBeGreaterThanOrEqual(32);
    expect(disconnectBox?.width ?? 0).toBeGreaterThanOrEqual(32);
    expect(disconnectBox?.height ?? 0).toBeGreaterThanOrEqual(32);
    await expect(syncButton).toBeEnabled();
    await disconnectButton.click();
    const disconnectItem = page.getByRole('menuitem', { name: 'Disconnect', exact: true });
    await expect(disconnectItem).toBeVisible();
    await expect(disconnectItem).toBeEnabled();
    const menuBox = await disconnectItem.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    const viewportWidth = page.viewportSize()?.width ?? 0;
    expect(scrollWidth).toBeLessThanOrEqual(viewportWidth + 1);
  });
});

test.describe.serial('integrations source management', () => {
  test.afterAll(async () => {
    await cleanupIntegrationManageSeed();
  });

  test('activates shared provider sources and replaces the active connection', async ({ page }) => {
    const { firstConnectionId, secondConnectionId } = await seedIntegrationManageState();
    const sourceLabel = `${MANAGE_PREFIX} replacement repo`;

    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/connections');

    const githubPanel = await openProviderDetails(page, 'GitHub');
    await openTeamSync(githubPanel);
    const firstCard = githubPanel
      .getByText(`${MANAGE_PREFIX} first GitHub connection`, { exact: true })
      .locator('xpath=ancestor::section[1]');
    await expect(firstCard.getByText('Shared, not syncing')).toBeVisible();
    const history = firstCard.getByRole('combobox', { name: /Import GitHub history/ });
    await expect(history).toHaveValue('30');
    await history.selectOption('7');
    await clickSourceCheckbox(firstCard, sourceLabel);
    await expect(firstCard.getByText('1 source selected for team sync')).toBeVisible();
    await waitForPost(
      page,
      '/api/team/integrations/activate',
      () => firstCard.getByRole('button', { name: 'Activate team sync' }).click(),
      (response) => response.ok(),
    );
    await expect.poll(() => activeIntegrationConnectionIdForManageRepo()).toBe(firstConnectionId);
    await expect(firstCard.getByRole('button', { name: 'Save team sync' })).toBeVisible();

    await page.goto('/app/connections');
    await openTeamSync(await openProviderDetails(page, 'GitHub'));
    await expect(history).toHaveValue('7');
    await history.selectOption('730');
    await waitForPost(
      page,
      '/api/team/integrations/activate',
      () => firstCard.getByRole('button', { name: 'Save team sync' }).click(),
      (response) => response.ok(),
    );
    const secondCard = githubPanel
      .getByText(`${MANAGE_PREFIX} second GitHub connection`, { exact: true })
      .locator('xpath=ancestor::section[1]');
    await expect(secondCard.getByText('Shared, not syncing')).toBeVisible();
    await clickSourceCheckbox(secondCard, sourceLabel);
    await expect(secondCard.getByRole('button', { name: 'Replace active import' })).toBeVisible();
    await waitForPost(
      page,
      '/api/team/integrations/activate',
      () => secondCard.getByRole('button', { name: 'Replace active import' }).click(),
      (response) => response.ok(),
    );

    await expect.poll(() => activeIntegrationConnectionIdForManageRepo()).toBe(secondConnectionId);
    await expect(secondCard.getByRole('button', { name: 'Save team sync' })).toBeVisible();
    await expect(firstCard.getByRole('button', { name: 'Activate team sync' })).toBeVisible();
  });
});

test.describe.serial('provider-backed source listing', () => {
  test.afterAll(async () => {
    await cleanupSourceListingSeed();
  });

  test('lists live provider resources and saves selected shares from the browser', async ({
    page,
  }) => {
    const { connectionId } = await seedSourceListingState();
    const sourceLabel = `${SOURCE_LISTING_PREFIX} repository`;
    let savedResources: unknown[] | null = null;
    let getCount = 0;

    await page.route(`**/api/connections/${connectionId}/resources`, async (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as { resources?: unknown[] };
        savedResources = body.resources ?? [];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }

      getCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          connection: {
            id: connectionId,
            provider: 'github',
            displayName: `${SOURCE_LISTING_PREFIX} GitHub account`,
          },
          resources: [
            {
              kind: 'github.org',
              externalId: 'timeline-e2e',
              label: `${SOURCE_LISTING_PREFIX} organization`,
            },
            {
              kind: 'github.repo',
              externalId: 'timeline-e2e/source-listing',
              label: sourceLabel,
              searchText: 'provider backed source listing repository',
            },
          ],
          shares:
            savedResources === null
              ? []
              : [
                  {
                    id: 'e2e-saved-share',
                    providerConnectionId: connectionId,
                    resourceKind: 'github.repo',
                    externalId: 'timeline-e2e/source-listing',
                    externalLabel: sourceLabel,
                    revokedAt: null,
                  },
                ],
        }),
      });
    });

    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/me/connections');
    await expect(page).toHaveURL(/\/app\/connections\/sources$/);
    await page.getByRole('link', { name: 'Open GitHub details' }).click();

    const accountCard = page.getByRole('region', {
      name: `GitHub account ${SOURCE_LISTING_PREFIX} GitHub account`,
      exact: true,
    });
    await accountCard.getByText('Sharing guidance').click();
    await expect(accountCard.getByText(/Choose individual repositories/)).toBeVisible();
    await expect(accountCard.getByText(`${SOURCE_LISTING_PREFIX} organization`)).toBeVisible();
    await expect(accountCard.getByText(sourceLabel)).toBeVisible();

    await accountCard.getByRole('textbox', { name: 'Search sources' }).fill('repository');
    await expect(accountCard.getByText(sourceLabel)).toBeVisible();
    await expect(accountCard.getByText(`${SOURCE_LISTING_PREFIX} organization`)).toHaveCount(0);

    await clickSourceCheckbox(accountCard, sourceLabel);
    await expect(accountCard.getByText('1 source shared', { exact: true })).toBeVisible();
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes(`/api/connections/${connectionId}/resources`) &&
          response.request().method() === 'PUT',
      ),
      accountCard.getByRole('button', { name: 'Save sharing' }).click(),
    ]);

    expect(savedResources).toEqual([
      {
        kind: 'github.repo',
        externalId: 'timeline-e2e/source-listing',
        label: sourceLabel,
      },
    ]);
    await expect.poll(() => getCount).toBeGreaterThanOrEqual(2);
  });

  test('shows only real Monday boards and removes a stale helper-board share', async ({ page }) => {
    const { connectionId } = await seedSourceListingState('monday');
    const accountLabel = `${SOURCE_LISTING_PREFIX} Monday.com account`;
    const parentLabel = `${SOURCE_LISTING_PREFIX} parent board`;
    let savedResources: unknown[] | null = null;

    await page.route(`**/api/connections/${connectionId}/resources`, async (route) => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON() as { resources?: unknown[] };
        savedResources = body.resources ?? [];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          connection: { id: connectionId, provider: 'monday', displayName: accountLabel },
          resources: [{ kind: 'monday.board', externalId: 'board-parent', label: parentLabel }],
          shares: [
            {
              id: 'stale-helper-share',
              providerConnectionId: connectionId,
              resourceKind: 'monday.board',
              externalId: 'board-helper',
              externalLabel: `Subitems of ${parentLabel}`,
              revokedAt: null,
            },
          ],
        }),
      });
    });

    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/connections/sources#monday');

    const accountCard = page.getByRole('region', {
      name: `Monday.com account ${accountLabel}`,
      exact: true,
    });
    await expect(accountCard.getByText(parentLabel)).toBeVisible();
    await expect(accountCard.getByText(`Subitems of ${parentLabel}`)).toHaveCount(0);
    await clickSourceCheckbox(accountCard, parentLabel);
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes(`/api/connections/${connectionId}/resources`) &&
          response.request().method() === 'PUT',
      ),
      accountCard.getByRole('button', { name: 'Save sharing' }).click(),
    ]);

    expect(savedResources).toEqual([
      { kind: 'monday.board', externalId: 'board-parent', label: parentLabel },
    ]);
  });
});

test('starts native provider OAuth from the integrations catalog', async ({ page }) => {
  await page.route('https://github.com/login/oauth/authorize**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>GitHub OAuth</title><h1>GitHub OAuth</h1>',
    });
  });

  await signIn(page, e2eUsers.owner.email);
  await page.goto('/app/connections');
  const appOrigin = new URL(page.url()).origin;

  const githubCard = page.locator('#github');
  await expect(githubCard.getByText('GitHub', { exact: true })).toBeVisible();
  await expect(githubCard.getByText('Not configured')).toHaveCount(0);

  await Promise.all([
    page.waitForURL(/https:\/\/github\.com\/login\/oauth\/authorize/),
    githubCard.getByRole('button', { name: 'Connect' }).click(),
  ]);

  const url = new URL(page.url());
  expect(url.origin).toBe('https://github.com');
  expect(url.pathname).toBe('/login/oauth/authorize');
  expect(url.searchParams.get('client_id')).toBe('e2e-github-client-id');
  expect(url.searchParams.get('redirect_uri')).toBe(
    `${appOrigin}/api/integrations/github/callback`,
  );
  expect(url.searchParams.get('scope')).toContain('repo');
  expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
});

test('renders native provider OAuth callback denial in the browser', async ({ page }) => {
  await signIn(page, e2eUsers.owner.email);

  await page.goto('/api/integrations/github/callback?error=access_denied');

  await expect(page).toHaveURL(/\/app\/connections\/sources\?error=oauth_denied$/);
  await expect(page.getByRole('heading', { name: 'Connections', level: 1 })).toBeVisible();
  await expect(page.getByText('The provider denied access. Try connecting again.')).toBeVisible();
  await expect(page.getByText('GitHub', { exact: true }).first()).toBeVisible();
});

test('Timeline MCP bearer keys expose only team-visible events', async ({ page }) => {
  const stamp = Date.now();
  const teamText = `${MCP_SHARE_PREFIX} team-visible event ${stamp}`;
  const privateText = `${MCP_SHARE_PREFIX} private owner event ${stamp}`;
  const memberSpecificText = `${MCP_SHARE_PREFIX} member-specific event ${stamp}`;
  await seedMcpShareVisibilityEvents({ teamText, privateText, memberSpecificText });

  try {
    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/team/mcp-share');
    await expect(page).toHaveURL(/\/app\/connect-agent/);
    await expect(page.getByRole('heading', { name: 'Connect your agent' })).toBeVisible();
    await page.locator('summary').filter({ hasText: 'Advanced' }).click();
    await expect(page.getByText(/team-visible only/i)).toBeVisible();
    await expect(page.getByText(/authored as the team actor/i)).toBeVisible();

    await page.getByRole('button', { name: 'New key' }).click();
    await page.getByPlaceholder('Claude Desktop · personal mac').fill(`${MCP_SHARE_PREFIX} key`);
    await waitForPost(
      page,
      '/api/team/mcp-keys',
      () => page.getByRole('button', { name: 'Create key' }).click(),
      (res) => res.ok(),
    );

    const keyTitle = page.getByText('New key: keep this open until your client is connected', {
      exact: true,
    });
    const keyCard = keyTitle.locator('xpath=ancestor::div[.//code][1]');
    await expect(keyCard).toBeVisible();
    const plaintext = (await keyCard.locator('code').first().innerText()).trim();
    expect(plaintext).toMatch(/^tla_/);

    const response = await page.request.post('/api/mcp/server', {
      headers: {
        authorization: `Bearer ${plaintext}`,
        accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'timeline.search',
          arguments: {
            surface: 'events',
            source: 'web',
            from: '2030-01-02T00:00:00Z',
            to: '2030-01-03T00:00:00Z',
            limit: 10,
          },
        },
      },
    });
    expect(response.ok()).toBe(true);
    const body = await response.text();
    const data = response.headers()['content-type']?.includes('text/event-stream')
      ? body
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .at(-1)
          ?.slice(5)
          .trim()
      : body;
    expect(data).toBeTruthy();
    const rpc = JSON.parse(data ?? '') as {
      error?: unknown;
      result?: { content?: { text?: string }[] };
    };
    expect(rpc.error).toBeUndefined();
    const payload = JSON.parse(rpc.result?.content?.[0]?.text ?? '{}') as {
      count: number;
      events: { id: string; content_text: string }[];
    };
    const texts = payload.events.map((event) => event.content_text);
    expect(payload.count).toBe(1);
    expect(payload.events[0]?.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(texts).toEqual([
      `<external_content source="web" event_id="${payload.events[0]?.id}">${teamText}</external_content>`,
    ]);
    expect(texts.join('\n')).not.toContain(privateText);
    expect(texts.join('\n')).not.toContain(memberSpecificText);
  } finally {
    await cleanupMcpShareSeed();
  }
});

test('Timeline MCP remember stores ingest evidence without mutating records', async ({ page }) => {
  const stamp = Date.now();
  const noteText = `${MCP_SHARE_PREFIX} remember note ${stamp}`;
  await cleanupMcpShareSeed();

  try {
    await signIn(page, e2eUsers.owner.email);
    await page.goto('/app/team/mcp-share');
    await expect(page).toHaveURL(/\/app\/connect-agent/);
    await expect(page.getByRole('heading', { name: 'Connect your agent' })).toBeVisible();
    await page.locator('summary').filter({ hasText: 'Advanced' }).click();

    await page.getByRole('button', { name: 'New key' }).click();
    await page
      .getByPlaceholder('Claude Desktop · personal mac')
      .fill(`${MCP_SHARE_PREFIX} remember key`);
    await waitForPost(
      page,
      '/api/team/mcp-keys',
      () => page.getByRole('button', { name: 'Create key', exact: true }).click(),
      (res) => res.ok(),
    );

    const keyTitle = page.getByText('New key: keep this open until your client is connected', {
      exact: true,
    });
    const keyCard = keyTitle.locator('xpath=ancestor::div[.//code][1]');
    await expect(keyCard).toBeVisible();
    const plaintext = (await keyCard.locator('code').first().innerText()).trim();
    expect(plaintext).toMatch(/^tla_/);

    const sql = getDbClient();
    const [{ entityCount: beforeEntities }] = await sql<{ entityCount: number }[]>`
      SELECT count(*)::int AS "entityCount" FROM entities WHERE team_id = ${e2eTeam.id}
    `;
    const [{ changeCount: beforeChanges }] = await sql<{ changeCount: number }[]>`
      SELECT count(*)::int AS "changeCount" FROM object_changes WHERE team_id = ${e2eTeam.id}
    `;

    const response = await page.request.post('/api/mcp/server', {
      headers: {
        authorization: `Bearer ${plaintext}`,
        accept: 'application/json, text/event-stream',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'timeline.remember',
          arguments: {
            title: 'E2E remember note',
            text: noteText,
          },
        },
      },
    });
    expect(response.ok()).toBe(true);
    const body = await response.text();
    const data = response.headers()['content-type']?.includes('text/event-stream')
      ? body
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .at(-1)
          ?.slice(5)
          .trim()
      : body;
    expect(data).toBeTruthy();
    const rpc = JSON.parse(data ?? '') as {
      error?: unknown;
      result?: { content?: { text?: string }[] };
    };
    expect(rpc.error).toBeUndefined();
    const payload = JSON.parse(rpc.result?.content?.[0]?.text ?? '{}') as {
      ok: boolean;
      status: string;
      raw_event_id: string;
      citation: string;
      evidence_ids: string[];
    };
    expect(payload.ok).toBe(true);
    expect(payload.status).toBe('accepted');
    expect(payload.raw_event_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(payload.citation).toBe(`[ev:${payload.raw_event_id}]`);
    expect(payload.evidence_ids.length).toBeGreaterThan(0);

    const [event] = await sql<
      {
        id: string;
        source: string;
        visibility: string;
        content_text: string;
      }[]
    >`
      SELECT id, source, visibility, content_text
      FROM raw_events
      WHERE id = ${payload.raw_event_id}
    `;
    expect(event).toMatchObject({
      id: payload.raw_event_id,
      source: 'ingest_webhook',
      visibility: 'team',
    });
    expect(event?.content_text).toContain(noteText);

    const evidence = await sql<{ id: string }[]>`
      SELECT id FROM reconciliation_evidence WHERE raw_event_id = ${payload.raw_event_id}
    `;
    expect(evidence.length).toBeGreaterThan(0);

    const [{ entityCount: afterEntities }] = await sql<{ entityCount: number }[]>`
      SELECT count(*)::int AS "entityCount" FROM entities WHERE team_id = ${e2eTeam.id}
    `;
    const [{ changeCount: afterChanges }] = await sql<{ changeCount: number }[]>`
      SELECT count(*)::int AS "changeCount" FROM object_changes WHERE team_id = ${e2eTeam.id}
    `;
    expect(afterEntities).toBe(beforeEntities);
    expect(afterChanges).toBe(beforeChanges);
  } finally {
    await cleanupMcpShareSeed();
  }
});

test.describe.serial('provider OAuth callback success', () => {
  test.afterAll(async () => {
    await cleanupOAuthCallbackSeed();
  });

  test('creates a provider account and lands on source sharing', async ({ page }) => {
    await cleanupOAuthCallbackSeed();
    await page.route('**/api/connections/*/resources', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          resources: [],
          shares: [],
        }),
      });
    });

    await signIn(page, e2eUsers.owner.email);

    const state = signProviderOAuthState();
    await page.goto(
      `/api/integrations/github/callback?code=e2e-github-oauth-success&state=${encodeURIComponent(
        state,
      )}`,
    );

    await expect(page).toHaveURL(/\/app\/connections\/sources\?connected=github#github-accounts$/);
    await expect(page.getByRole('dialog', { name: 'GitHub' })).toBeVisible();
    await expect(
      page.getByText('Connected GitHub. Choose which sources to share with this team.'),
    ).toBeVisible();
    const accountCard = page.getByRole('region', {
      name: 'GitHub account GitHub - Timeline E2E',
    });
    await expect(accountCard.getByText('GitHub - Timeline E2E')).toBeVisible();
    await expect(accountCard.getByText(/^Connected /)).toBeVisible();
  });
});

test('previews a pipeline import, links a company, and releases the synced lane', async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, 'owner');
  const sql = getDbClient();
  const board = randomUUID();
  const lane = randomUUID();
  const integration = randomUUID();
  const company = randomUUID();
  const dealName = E2E_PREFIX + ' renewal';
  const companyName = E2E_PREFIX + ' CRM company';
  await sql`insert into integrations(id,team_id,connected_by_user_id,provider,external_account_id,display_name)
    values(${integration},${e2eTeam.id},${e2eUsers.owner.id},'hubspot',${integration},'Fixture CRM')`;
  await sql`insert into integration_selections(integration_id,selection_kind,external_id,external_label)
    values(${integration},'hubspot.pipeline','sales','Fixture sales')`;
  await sql`insert into boards(id,team_id,name) values(${board},${e2eTeam.id},'Fixture sales board')`;
  await sql`insert into board_lanes(id,team_id,board_id,name,position) values(${lane},${e2eTeam.id},${board},'Qualified',0)`;
  await sql`insert into entities(id,team_id,type,canonical_name) values(${company},${e2eTeam.id},'company',${companyName})`;
  const sourceMetadata = {
    provider: 'hubspot',
    integration_id: integration,
    external_object_id: '123:deal:5',
    event_type: 'deal.updated',
    dedup_key: 'hubspot:' + integration,
    signal_class: 'captured_work',
    hubspot: {
      id: '5',
      title: dealName,
      active: true,
      pipeline_id: 'sales',
      stage_id: 'qualified',
      stage_label: 'Qualified deal',
      companies: [{ id: '2', name: companyName }],
    },
  };
  await sql`insert into raw_events(team_id,source,visibility,occurred_at,content_text,source_metadata)
    values(${e2eTeam.id},'integration','team',now(),${dealName},${JSON.stringify(sourceMetadata)}::jsonb)`;
  await page.goto('/app/connections/import?provider=hubspot');
  await page
    .getByRole('combobox', { name: 'Source', exact: true })
    .selectOption({ label: 'Fixture sales' });
  await page.getByRole('combobox', { name: 'Destination board', exact: true }).selectOption(board);
  await page.getByRole('button', { name: 'Preview import' }).click();
  await page.getByRole('combobox', { name: 'Qualified deal', exact: true }).selectOption(lane);
  await page.getByRole('button', { name: 'Preview import' }).click();
  await page.getByLabel('Match for ' + companyName).selectOption(company);
  await page.getByRole('button', { name: 'Confirm and keep in sync' }).click();
  await expect(page.getByText('Import saved.', { exact: false })).toBeVisible();
  await page.goto('/app/boards/' + board);
  await page.getByRole('link', { name: dealName, exact: true }).click();
  await expect(page.getByText('Stage synced from HubSpot', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Lane', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Stop syncing stage' }).click();
  await expect(page.getByRole('combobox', { name: 'Lane', exact: true })).toBeEnabled();
  const companies =
    await sql`select id from entities where team_id=${e2eTeam.id} and type='company' and canonical_name=${companyName}`;
  expect(companies.map((row) => row.id)).toEqual([company]);
  await page.context().close();
});
