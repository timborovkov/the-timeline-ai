/** Name of the one-click webhook that agents without MCP post their notes to. */
export const AGENT_MEMORY_WEBHOOK_NAME = 'Agent memory';
export const MCP_REMEMBER_ORIGIN = 'mcp_remember';
/** Webhook name stored on MCP notes before agents identified themselves. */
export const LEGACY_MCP_NOTE_NAME = 'MCP remember';

/**
 * Who posted an agent note. `connection` is the credential Timeline
 * authenticated; everything else is what the agent said about itself.
 */
export interface AgentIdentity {
  harness: string | null;
  name: string | null;
  session: string | null;
  model: string | null;
  connection: string | null;
}

export interface AgentCapture {
  identity: AgentIdentity;
  title: string | null;
  /** The authored note, or null when the payload is not a recognized note. */
  text: string | null;
}

const HARNESS_LABELS: Record<string, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  claudeai: 'Claude',
  claudecode: 'Claude Code',
  codex: 'Codex',
  codexcli: 'Codex',
  codexmcpclient: 'Codex',
  cursor: 'Cursor',
  geminicli: 'Gemini CLI',
  grok: 'Grok',
  grokbot: 'Grok Bot',
  grokbuild: 'Grok Build',
  hermes: 'Hermes',
  nanoclaw: 'NanoClaw',
  openclaw: 'OpenClaw',
  opencode: 'OpenCode',
  vscode: 'VS Code',
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** One printable line, so a self-declared name cannot break the label it appears in. */
function line(value: unknown, max: number): string | null {
  const single = text(value)
    ?.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim();
  return single ? single.slice(0, max) : null;
}

/** Folds the spellings agents use for one harness (`claude-code`, `Claude Code`) into one name. */
export function agentHarnessLabel(value: string): string {
  return HARNESS_LABELS[value.toLowerCase().replace(/[^a-z0-9]+/g, '')] ?? value;
}

/** `connection` is a separate argument so a declared identity can never supply it. */
export function agentIdentity(value: unknown, connection: unknown): AgentIdentity {
  const input = record(value);
  const harness = line(input.harness, 80);
  return {
    harness: harness ? agentHarnessLabel(harness) : null,
    name: line(input.name, 120),
    session: line(input.session, 200),
    model: line(input.model, 120),
    connection: line(connection, 120),
  };
}

/**
 * Reads an agent's note from a captured event, or null when no agent sent it.
 * Agent notes are stored through the ingest-webhook path; surfaces use this so
 * they name the agent and never the transport.
 */
export function agentCaptureFromEvent(event: {
  source: string | null | undefined;
  sourceMetadata?: unknown;
}): AgentCapture | null {
  if (event.source !== 'ingest_webhook') return null;
  const meta = record(event.sourceMetadata);
  const rawBody = record(meta.source_snapshot).body;
  let body = record(rawBody);
  if (typeof rawBody === 'string' && rawBody.trimStart().startsWith('{')) {
    try {
      body = record(JSON.parse(rawBody));
    } catch {
      body = {};
    }
  }
  const remembered =
    meta.ingest_origin === MCP_REMEMBER_ORIGIN || body.source === MCP_REMEMBER_ORIGIN;
  const viaMemoryWebhook = meta.ingest_webhook_name === AGENT_MEMORY_WEBHOOK_NAME;
  if (!remembered && !viaMemoryWebhook) return null;
  return {
    identity: meta.agent
      ? agentIdentity(meta.agent, record(meta.agent).connection)
      : agentIdentity(
          body.agent,
          meta.ingest_webhook_name === LEGACY_MCP_NOTE_NAME ? null : meta.ingest_webhook_name,
        ),
    title: text(body.title),
    text: text(body.text),
  };
}

/** The product the note came from: harness, else the connection it authenticated with. */
export function agentSurfaceLabel(identity: AgentIdentity): string {
  return identity.harness ?? identity.connection ?? 'Agent';
}

/** The most specific name for the agent itself. */
export function agentLabel(identity: AgentIdentity): string {
  return identity.name ?? agentSurfaceLabel(identity);
}

/** Short form for one-line labels; details show the full value. */
export function agentSessionLabel(identity: AgentIdentity): string | null {
  if (!identity.session) return null;
  const id = identity.session.split(/[/\\]/).filter(Boolean).at(-1) ?? identity.session;
  const short = id.replace(/^session[_-]/i, '');
  return `session ${short.length > 12 ? `${short.slice(0, 12)}…` : short}`;
}

/** Full one-line attribution, e.g. `Release bot on Claude Code (session 01KihpLQzsmA…)`. */
export function agentAttribution(identity: AgentIdentity): string {
  const surface = agentSurfaceLabel(identity);
  const who =
    identity.name && identity.name !== surface && surface !== 'Agent'
      ? `${identity.name} on ${surface}`
      : agentLabel(identity);
  const session = agentSessionLabel(identity);
  return session ? `${who} (${session})` : who;
}

const STORED_ENVELOPE = /^Ingest webhook: (?:MCP remember|Agent memory)\n[^\n]*\n\n(\{[\s\S]*)$/;

/** Reads the note back out of the envelope older captures stored, for reads without metadata. */
export function readableAgentContent(contentText: string | null): string | null {
  const body = contentText ? STORED_ENVELOPE.exec(contentText)?.[1] : undefined;
  if (!body) return contentText;
  try {
    const note = record(JSON.parse(body));
    const written = text(note.text);
    const title = text(note.title);
    if (!written) return contentText;
    return title ? `${title}\n\n${written}` : written;
  } catch {
    return contentText;
  }
}

/** The readable note, replacing the transport envelope older captures stored as their text. */
export function agentCaptureText(capture: AgentCapture): string | null {
  if (!capture.text) return null;
  return capture.title ? `${capture.title}\n\n${capture.text}` : capture.text;
}
