# Granola capture

Granola capture uses a personal or workspace API key and the [public REST API](https://docs.granola.ai/introduction). No OAuth app registration or MCP connection is required. There are no Granola-specific server environment variables: users enter their key in Connections, and managed webhooks use the existing public HTTPS `AUTH_URL`. API availability and workspace restrictions are controlled by Granola; verify the account's current plan and admin settings when connecting.

In Granola, create a personal API key under Settings → Connectors → API keys. Workspace admins create workspace keys under Settings → Connectors → Workspace API keys, choosing All spaces or selected spaces. Notes by ID keys do not support the folder discovery this integration requires. In Timeline Connections, choose Granola, paste the key and match its key type and access scopes. Select folders and confirm that summaries and available transcripts may be copied into the team workspace. An admin then activates those shared sources. Timeline registers HTTPS webhook endpoints in Granola and verifies incoming notifications with each endpoint's encrypted signing secret. Use a public HTTPS `AUTH_URL`; localhost cannot receive callbacks.

Folder selection includes descendants. Newly activated folders use either the last 30 days or new notes only, measured by Granola note creation time at activation. Already active folders retain their cutoff. A summary is labelled as generated or edited material; it is not represented as a verbatim transcript. The separate private-note fields and attachments are excluded. Granola generates summaries using handwritten notes as well as transcripts, so imported summaries may contain information from private notes; review them before sharing. Granola only exposes notes with generated summaries through this API. Selected content enters Timeline's ordinary immutable evidence and inference path with team visibility. Users must have permission to share that meeting content with the team.

Disconnect, key replacement and folder removal stop future capture without deleting captured history. Upstream deletion and access changes also do not erase Timeline's copies. Replacing a key pauses affected workspaces until sources are reviewed and activated again. If the old key can no longer remove its endpoints, remove the obsolete Timeline endpoints in Granola's webhook settings; local capture remains stopped. Workspace keys limited to selected spaces may only manage endpoints created with that exact key. An All spaces key in the same workspace can also remove workspace-owned endpoints created by other keys. See [Granola’s webhook management rules](https://docs.granola.ai/webhooks#manage-webhook-endpoints).

Webhooks are the prompt update path. Daily incremental recovery covers missed
notifications; a separate weekly inventory revisits older notes inside the
consented window. Timeline also repairs its registered endpoints. In Granola,
**Settings → Connectors → Webhooks** lets an operator inspect deliveries or remove
obsolete endpoints; ordinary activation does not require manual registration.
Workspace API keys additionally require the target space's **Integrations →
Granola API → Allow access with a workspace API key** setting.
