export function searchErrorMessage(error: string | undefined, status?: number): string {
  switch (error) {
    case 'search_unconfigured':
      return 'Search is not configured yet. Captured events are saved, but semantic search needs OpenRouter and Qdrant before it can answer.';
    case 'search_failed':
    case 'embed_failed':
    case 'qdrant_failed':
      return 'Search is temporarily unavailable. Try again in a moment.';
    case 'rate_limited':
      return 'Search is cooling down for this account. Wait a moment, then try again.';
    case 'unauthenticated':
      return 'Sign in again to search this timeline.';
    case 'invalid_input':
      return 'Search could not read those filters. Clear them and try again.';
    case 'no_active_team':
      return 'Choose a team before searching.';
    default:
      return error ?? `Search failed${status ? ` (${String(status)})` : ''}.`;
  }
}

export function chatErrorMessage(error: string | undefined, status?: number): string {
  switch (error) {
    case 'chat_unconfigured':
      return 'Chat needs OpenRouter and Qdrant before it can answer. Capture and timeline browsing still work.';
    case 'rate_limited':
      return 'Chat is cooling down for this account. Wait a moment, then try again.';
    case 'unauthenticated':
      return 'Sign in again to ask the timeline.';
    case 'session_not_found':
      return 'That chat session is no longer available. Start a new chat to continue.';
    case 'invalid_messages':
    case 'invalid_input':
      return 'Chat could not read that message. Try rephrasing and sending again.';
    default:
      return error ?? `Chat failed${status ? ` (${String(status)})` : ''}.`;
  }
}

function hasGithubRepoAccessFailure(error: string | undefined): boolean {
  return /GitHub GET \/repos\/[^\s)]*(?: failed with status)?\s+(?:401|403|404)\b/u.test(
    error ?? '',
  );
}

function hasGithubRepoReadFailure(error: string | undefined): boolean {
  return error?.includes('GitHub GET /repos/') ?? false;
}

export function connectionErrorMessage(error: string | undefined, status?: number): string {
  if (!error) return `Connection failed${status ? ` (${String(status)})` : ''}.`;
  if (
    error.includes('github_rate_limited') ||
    error.includes('API rate limit exceeded') ||
    error.includes('secondary rate limit')
  ) {
    return 'GitHub is rate limiting this connection. Sync will resume automatically after the cooldown window.';
  }
  if (error.includes('Pull requests read permission required')) {
    return 'GitHub needs pull request read access for one or more selected repos. Update the GitHub App permissions, then reconnect.';
  }
  if (hasGithubRepoAccessFailure(error)) {
    return 'GitHub could not read one or more selected repos. Check that the connection still has access, then sync again.';
  }
  if (hasGithubRepoReadFailure(error)) {
    return 'GitHub returned a temporary error while syncing one or more selected repos. Timeline will keep reconciliation available; try again after GitHub is stable.';
  }
  if (error.includes('github_incremental_partial') || error.includes('github_backfill_partial')) {
    if (error.includes('commits:page_cap')) {
      return 'GitHub has more commit history to catch up. Timeline saved the current checkpoint and the next sync will continue from there.';
    }
    return 'GitHub synced partially. Some selected repos need attention before Timeline can finish syncing them.';
  }
  if (error.includes('Provider connection deleted')) {
    return 'The provider account for this sync was deleted. Choose a replacement shared source before syncing again.';
  }
  switch (error) {
    case 'unauthorized':
    case 'unauthenticated':
      return 'Sign in again to manage this connection.';
    case 'forbidden':
      return 'Only an admin can do this. Ask a team admin to help.';
    case 'not_found':
      return 'This connection no longer exists. Refresh the page to update the list.';
    case 'no_team':
      return 'Choose a team before connecting a source.';
    case 'unknown_provider':
      return 'This source is not supported yet.';
    case 'oauth_denied':
      return 'The provider denied access. Try connecting again.';
    case 'oauth_callback_failed':
      return 'Could not finish connecting. Try again; if it keeps failing, ask your administrator to check the provider app settings.';
    case 'hubspot_missing_read_scopes':
      return 'HubSpot did not grant all required read permissions. Ask a HubSpot admin to approve the requested CRM access, then reconnect HubSpot.';
    case 'slack_token_rotation_unsupported':
      return 'This Slack app uses expiring tokens, which Timeline does not support yet. Ask your administrator to configure a separate Slack app without token rotation, then reconnect.';
    case 'oauth_start_failed':
      return 'Could not start the connection. The provider may be temporarily unavailable — try again in a moment.';
    case 'no_active_team':
      return 'Choose a team before managing connections.';
    case 'disconnect_failed':
      return 'Could not disconnect this connection. Try again, then check the server logs if it keeps failing.';
    case 'health_paused':
      return 'This connection is paused. Reconnect or resume it before syncing.';
    case 'request_failed':
      return `Connection request failed${status ? ` (${String(status)})` : ''}. Try again in a moment.`;
    default:
      return error;
  }
}
