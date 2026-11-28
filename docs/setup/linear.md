# Linear

Timeline uses Linear OAuth plus an optional signed webhook. OAuth grants the connection owner read access; the team only activates Linear teams that owner shares.

1.  Create an OAuth application at [linear.app/settings/api/applications](https://linear.app/settings/api/applications).

2.  Redirect URI: `https://thetimeline.cc/api/integrations/linear/callback`.

3.  Grant the OAuth app the `read` scope.

4.  Copy the OAuth client id and client secret from the Linear application page.

5.  Set the OAuth credentials in the environment.

        LINEAR_CLIENT_ID=...
        LINEAR_CLIENT_SECRET=...
        LINEAR_WEBHOOK_SECRET=...

6.  For real-time updates, turn on **Webhooks** in the Linear OAuth application's settings. Use `https://thetimeline.cc/api/webhooks/linear` and select only **Issues**, **Issue comments**, and **Projects** (`Issue`, `Comment`, and `Project` in Linear's manifest). Set `LINEAR_WEBHOOK_SECRET` in Timeline's environment to the webhook signing secret. Configure this before connecting a workspace so Linear can create its webhook on authorization. [Linear webhook setup](https://linear.app/developers/webhooks)

7.  Any team member can connect Linear in Connections → Sources (`/app/connections/sources#linear`). The member chooses which Linear teams are shared with the current Timeline team.

8.  A team admin activates shared Linear teams from `/app/connections/sources`. Issue and project dedup keys are lifecycle-stable (status/state, not `updatedAt`), and comments key by id, so description or timestamp churn reuses the same raw event instead of minting another embed job. Envelope `signalClass` decides extract vs parse: Linear issues are captured work; comments are findings. Timeline `event_class` is presentation only and does not skip extract.

<span id="github"></span>

Shared prerequisites, health and resync: [integrations](integrations.md).

## Import issues into a board

In **Connections → Sources**, open Linear and choose **Import and keep in sync**. Select an activated, team-visible Linear team and a destination board that accepts tasks. Preview the issues already captured for that team. Timeline links an existing task with the same Linear issue ID even if its title changed. Review title and identifier matches before choosing a task.

Choose **Confirm and keep in sync** to import the selected team's issues and keep their task statuses up to date. Started issues appear as Doing, completed issues as Done, canceled issues as Cancelled, and other open issues as To do. When capture observes an issue move to another team or receives its removal webhook, the old board releases the status and keeps its card. If the destination team has a confirmed import, that board can pick up the same task and its current Linear status on the transfer event. Comments and projects remain available as evidence. An admin can use **Stop syncing status** on a task to edit its status locally. [Import workflow](integrations.md#import-and-keep-in-sync)
