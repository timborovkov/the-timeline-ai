CREATE TABLE slack_message_tombstones (
  workspace_id uuid NOT NULL REFERENCES slack_workspaces(id) ON DELETE CASCADE,
  channel_id text NOT NULL,
  message_ts text NOT NULL,
  PRIMARY KEY (workspace_id, channel_id, message_ts)
);
