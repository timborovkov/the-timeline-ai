# Notion pages, databases and comments

Create a public Notion connection with **Read content** and **Read comments**. Notion sets these capabilities in the developer portal. Existing installations must reauthorize after a capability increase. Register the exact OAuth redirect URI, for example `https://thetimeline.cc/api/integrations/notion/callback`. Set `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET` on web and worker and use the shared [integration encryption key](integrations.md#encryption-key-required-first). Apply the native provider migration before enabling the connector. [Notion authorization](https://developers.notion.com/guides/authorization/overview)

## Register the webhook

Deploy the receiver before verification. In the same Notion connection, open **Webhooks** and add `https://thetimeline.cc/api/webhooks/notion`. Select page creation, content and property updates, moves, deletion, restoration and permission changes. Also select data source content and schema updates and restoration, and **comment.created**, **comment.updated** and **comment.deleted**. Use the current subscription API version and public connection so deliveries identify the installations with access. One subscription serves the hosted app. For an existing OAuth installation, complete webhook setup as part of the upgrade. Until the receiver has its signing token, only daily recovery can refresh that installation.

Notion sends a one-time token to this URL when you create the subscription or click **Resend token**. In a private interactive shell in the deployed application environment, run the first command immediately before creating or resending. Run the second after delivery. The ten-minute window uses the application's Redis and integration encryption key. Keep the terminal output out of service logs.

```sh
bun -e "const i = await import('@timeline/shared/integrations'); await i.armNotionVerification(); process.exit(0)"
bun -e "if (!process.stdout.isTTY) throw Error('Use a private terminal'); const i = await import('@timeline/shared/integrations'); console.log(await i.takeNotionVerification()); process.exit(0)"
```

Paste the received token into **Verify** in Notion. Only after Notion accepts it, set the same value as `NOTION_WEBHOOK_VERIFICATION_TOKEN` on web and restart the web service. A failed verification can be retried by arming the receiver and resending. Timeline uses the confirmed token to authenticate deliveries. [Notion webhook setup](https://developers.notion.com/reference/webhooks)

## Select sources

Open **Connections → Sources → Notion** and choose which pages Notion grants Timeline access to. Share individual pages or database data sources in Timeline. An admin activates team sync and sets visibility. Each selected database source includes its direct page rows. Child pages and linked databases need their own selections. The initial sync captures page text, nested text blocks, common row properties and open comments on pages and supported blocks. Comment text carries its author and source ID. Attachments and synced blocks are outside capture. Notion’s API lists only unresolved comments. [Notion comments API](https://developers.notion.com/reference/list-comments)

Signed notifications wake the worker to read the latest accessible state. A daily reconciliation recovers changes missed in delivery. Multiple edits between reads can collapse into one observation. Resolving or deleting an observed comment can produce an unavailable marker. A comment that opens and closes before the worker reads it can be missed. If a selected page becomes unavailable, Timeline records that observation and a pending date change can no longer use the earlier snapshot. A database with more than 10,000 rows at the same last-edited timestamp can exceed Notion’s pagination limit. Select smaller sources if the connector reports that limit. Disconnecting stops future reads. Existing custom MCP connections require a separate native authorization for background capture.

## Verify the connection

Use a synthetic database with a populated **Launch date**. Select one row as a page and link it to a Timeline project. Confirm the initial snapshot cites the page. Add and edit page and inline comments while the page properties stay unchanged. Check Notion’s delivery log and confirm the changes arrive in Timeline before scheduled recovery. Delete a captured comment and check its unavailable marker. An unselected sibling outside any selected database must stay out of Ask.

Rename the linked page, then change its populated launch date. The rename supplies evidence. A team-visible date change that differs from the project's due date should produce one review item. Approving it updates the project. Date-only values use the workspace timezone. Restricted snapshots stay out of team proposals. Replay a notification and confirm the evidence is deduplicated.
