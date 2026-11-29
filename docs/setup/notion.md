# Notion pages, databases and comments

Create a public Notion connection with **Read content** and **Read comments**. Notion sets these capabilities in the developer portal. Existing installations must reauthorize after a capability increase. Register the exact OAuth redirect URI, for example `https://thetimeline.cc/api/integrations/notion/callback`. Set `NOTION_CLIENT_ID` and `NOTION_CLIENT_SECRET` on web and worker and use the shared [integration encryption key](integrations.md#encryption-key-required-first). Apply the native provider migration before enabling the connector. [Notion authorization](https://developers.notion.com/guides/authorization/overview)

## Register the webhook

One webhook subscription serves the hosted app. For an existing installation, daily recovery continues while you set up signed notifications.

1. For a new subscription, temporarily route the final webhook URL (for example `https://thetimeline.cc/api/webhooks/notion`) to an HTTPS handler you control. Have it accept Notion’s verification POST, return a 2xx response, and make the `verification_token` available only to the operator. Keep request bodies out of service logs.
2. Open **Webhooks** in the public Notion connection, enter that URL, select the current subscription API version and subscribe to the following events.

   | Group | Events to select |
   | --- | --- |
   | Pages | `page.created`, `page.content_updated`, `page.properties_updated`, `page.moved`, `page.deleted`, `page.undeleted`, `page.permissions_updated` |
   | Data sources | `data_source.created`, `data_source.content_updated`, `data_source.schema_updated`, `data_source.moved`, `data_source.deleted`, `data_source.undeleted` |
   | Comments | `comment.created`, `comment.updated`, `comment.deleted` |

3. Paste the received token into Notion and click **Verify subscription**. Set the same value as `NOTION_WEBHOOK_VERIFICATION_TOKEN` on the web service, deploy the setting, and route the URL back to Timeline. An existing verified subscription only needs the configured signing key. [Notion webhook setup](https://developers.notion.com/reference/webhooks)

## Select sources

Open **Connections → Sources → Notion** and choose which pages Notion grants Timeline access to. Share individual pages or database data sources in Timeline. An admin activates team sync and sets visibility. Each selected database source includes its direct page rows. Child pages and linked databases need their own selections. The initial sync captures page text, nested text blocks, common row properties and open comments on pages and supported blocks. Comment text carries its author and source ID. Attachments and synced blocks are outside capture. Notion’s API lists only unresolved comments. [Notion comments API](https://developers.notion.com/reference/list-comments)

Selecting all six data-source events still limits capture to sources the team selected in Timeline. On a move, deletion or restoration, Timeline checks current access and records changes in availability. Previously captured rows retain their history. Signed notifications wake the worker to read the latest accessible state. A daily reconciliation recovers changes missed in delivery. Multiple edits between reads can collapse into one observation. Resolving or deleting an observed comment can produce an unavailable marker. A comment that opens and closes before the worker reads it can be missed. If a selected page becomes unavailable, Timeline records that observation and a pending date change can no longer use the earlier snapshot. A database with more than 10,000 rows at the same last-edited timestamp can exceed Notion’s pagination limit. Select smaller sources if the connector reports that limit. Disconnecting stops future reads. Existing custom MCP connections require a separate native authorization for background capture.

## Verify the connection

Use a synthetic database with a populated **Launch date**. Select one row as a page and link it to a Timeline project. Confirm the initial snapshot cites the page. Add and edit page and inline comments while the page properties stay unchanged. Check Notion’s delivery log and confirm the changes arrive in Timeline before scheduled recovery. Delete a captured comment and check its unavailable marker. An unselected sibling outside any selected database must stay out of Ask.

Rename the linked page, then change its populated launch date. The rename supplies evidence. A team-visible date change that differs from the project's due date should produce one review item. Approving it updates the project. Date-only values use the workspace timezone. Restricted snapshots stay out of team proposals. Replay a notification and confirm the evidence is deduplicated.
