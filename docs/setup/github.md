# GitHub

GitHub is a native Timeline integration. It is optional for non-engineering teams, but when connected it receives the same first-party treatment as Linear and Google Drive: person-owned OAuth, team source selection, audit rows, encrypted tokens, worker sync, and cited timeline events. Synced external work items can also map to task objects; visible task titles stay human-facing while provider IDs, issue keys, numbers, and URLs stay in integration metadata, aliases, or evidence. Envelope `signalClass` decides extract vs parse: merged PRs and closed issues are captured work and skip the models; workflow runs are pulses; review comments are findings. Timeline `event_class` is the inspector family and does not decide that skip. An active board import can apply issue and merge updates under the rule approved for that repository. Outside a board import, record maintenance can automatically accept a completed-task proposal when it verifies the merge, the project and the proposed fields against team-visible evidence. Ambiguous matches stay in review.

1.  Register one **GitHub App** for the native integration. The same registration authorizes connecting users and issues installation tokens for repository sync. Optional **Sign in with GitHub** uses separate `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET` credentials and the callback `/api/auth/callback/github`. Check deployed client IDs before retiring an existing OAuth App.

2.  Open [GitHub Apps](https://github.com/settings/apps) under the intended owner and choose **New GitHub App**. For production, enter `https://thetimeline.cc` as the homepage and `https://thetimeline.cc/api/integrations/github/callback` as the **Redirect URI**. Leave **Setup URL** blank and wildcard matching off. Keep **Expire user authorization tokens** checked. Leave **Request user authorization (OAuth) during installation** unchecked because users authorize through Timeline Connections.

3.  Choose **Any account** for installations by customers or other organizations. Choose **Only on this account** for an owner-only deployment. The installer chooses which repositories to share. Use the GitHub App permission selectors below to grant access. The legacy OAuth scopes in Timeline’s authorization URL do not grant GitHub App permissions.

4.  Grant repository read permissions for Contents, Issues, Pull requests, Actions, and Metadata. Missing Pull requests read access records a PR-surface partial sync on the `/pulls` endpoint while commits, issues, releases, and workflow runs continue to sync when readable. Timeline keeps the connection attention visible until that partial failure clears, so admins can reconnect or re-grant access without losing the other GitHub surfaces. HTTP 401, 403, and 404, plus removed-installation or deleted-repo errors, count as access revoked: Timeline surfaces that immediately and pauses the integration after the sustained-failure window. Keep both Issues and Pull requests read access: Timeline captures ordinary issue comments, PR conversation comments, review summaries, and inline review comments.

5.  Configure the GitHub webhook URL as `https://thetimeline.cc/api/webhooks/github` and use the same `GITHUB_WEBHOOK_SECRET` as the webhook secret. Timeline verifies `X-Hub-Signature-256`, stores `X-GitHub-Delivery`, and routes selected repo/org deliveries through `webhook-delivery`.

6.  Subscribe the GitHub App webhook to `push`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `issues`, `issue_comment`, `release`, and `workflow_run`. Timeline still reconciles selected repos slowly, but these events carry normal day-to-day activity and review conversation without waiting for the reconciliation tick.

7.  Click **Create GitHub App**. From the new registration, copy the app **Client ID**, generate/copy a **Client secret**, copy the numeric **App ID**, and generate a private key. Use the entire downloaded PEM, including its header and footer. Store it as a quoted multiline value in a `.env` file or with literal `\n` escapes.

8.  Set the four `GITHUB_APP_*` values on both the web app and worker. Set the webhook secret on the web app, which verifies incoming deliveries. Redeploy the affected services to load the values.

        GITHUB_APP_CLIENT_ID=...
        GITHUB_APP_CLIENT_SECRET=...
        GITHUB_APP_ID=...
        GITHUB_APP_PRIVATE_KEY=...
        GITHUB_WEBHOOK_SECRET=...

9.  Any team member can connect GitHub in Connections → Sources (`/app/connections/sources#github`). The member then chooses which repos or organizations are shared with the current Timeline team.

10. A team admin activates shared sources from `/app/connections/sources`. **Import GitHub history** defaults to the past 30 days. Choose **New activity only** to start at activation, or save a longer window later to request older activity. Saving team sync also links explicitly selected repositories to projects, including repositories activated before project linking was available. A GitHub organization scope means all repos in that org the connection owner can access, including future repos; choose individual repos instead for a fixed list.

11. Selected GitHub sources still use slow reconciliation through the integration worker, but normal PR, issue, release, workflow, and push activity can arrive through signed webhooks first. When installation-token config is present, repo hydration uses the GitHub App installation quota instead of spending the connecting user's OAuth token quota. Issue, PR, workflow-run, and release dedup keys are lifecycle-stable (not `updated_at`), so title/body edits reuse the same raw event; commits still key by SHA and review/comment events keep their existing identity rules.

If **Set up GitHub App** returns HTTP 503 before reaching GitHub, check the deployed web app’s numeric App ID and matching PEM. Timeline signs a request to GitHub’s `GET /app` to look up the installation URL. A failed lookup also produces this error.

If Timeline reports missing installation access, choose **Set up GitHub App** in Connections. Select the repository owner on GitHub and include the repository in the installation. An organization owner may need to approve the request. Return to Timeline and choose **Retry sync**.

<span id="monday"></span>

Shared prerequisites, health and resync: [integrations](integrations.md).

## Import repository work into a board

From the active source, choose **Import and keep in sync**. Select the destination board and preview issues. Enable merged-PR tracking to record standalone merges as completed tasks in a chosen project. Past merges require the additional history option. Confirm possible matches once. Closing, cancelling or reopening a linked issue updates its task status. Open a card to inspect its source or stop syncing. [Board import authority](../relational-memory.md#one-way-board-imports)

To verify the live workflow, use a disposable repository with the Timeline GitHub App installed. Import an issue that matches an existing task and merge a PR that closes it. Check for one completed task with both source references. With merged-PR tracking enabled, merge a second PR without a linked issue and check for one new completed task in the chosen project. Replay the deliveries or run a catch-up sync, then check the task counts again.
