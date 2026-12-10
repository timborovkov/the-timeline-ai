'use client';

import { useId } from 'react';

import { CopyButton } from '@/components/copy-button';
import styles from '@/components/marketing/agents/agent-setup-card.module.css';
import { AGENT_SETUP_CARD, TIMELINE_AGENT_SETUP_COMMAND } from '@/components/marketing/copy';
import { ProviderLogo } from '@/components/provider-logo';
import { cn } from '@/lib/utils';

/**
 * Official agent marks on white tiles. Reuses the Connect-your-agent connector
 * assets rather than a second copy under /agents/. Never substitute letter discs.
 *
 * Sources (same files as CONNECT_AGENT_GUIDES):
 * - Claude: Simple Icons Anthropic starburst (`/connectors/claude.svg`)
 * - ChatGPT and Codex: Simple Icons OpenAI blossom (`/connectors/openai.svg`)
 * - Cursor: Simple Icons cube mirroring cursor.com (`/connectors/cursor.svg`)
 * - Grok: Wikimedia Commons XAI-Logo.svg (`/connectors/xai.svg`)
 * - OpenClaw: official pixel-lobster.svg (`/connectors/openclaw.svg`)
 * - Hermes: official Nous Hermes Agent icon (`/connectors/hermes.png`)
 * - Gemini CLI: Simple Icons Google Gemini (`/connectors/gemini.svg`)
 * - VS Code / GitHub Copilot: Simple Icons Visual Studio Code (`/connectors/vscode.svg`)
 */
const COMPATIBLE_AGENTS = [
  { name: 'Claude', src: '/connectors/claude.svg' },
  { name: 'ChatGPT and Codex', src: '/connectors/openai.svg' },
  { name: 'Cursor', src: '/connectors/cursor.svg' },
  { name: 'Gemini CLI', src: '/connectors/gemini.svg' },
  { name: 'VS Code / GitHub Copilot', src: '/connectors/vscode.svg' },
  { name: 'Grok', src: '/connectors/xai.svg' },
  { name: 'OpenClaw', src: '/connectors/openclaw.svg' },
  { name: 'Hermes', src: '/connectors/hermes.png' },
] as const;

export function AgentSetupCard({
  className,
  variant = 'standard',
}: {
  className?: string;
  variant?: 'standard' | 'compact' | 'hero';
}) {
  const titleId = useId();
  const compact = variant !== 'standard';
  const hero = variant === 'hero';
  const title = hero
    ? 'Paste into your agent'
    : compact
      ? 'Get started with your agent'
      : AGENT_SETUP_CARD.title;
  return (
    <section
      aria-labelledby={titleId}
      className={cn(styles.card, compact && styles.compact, hero && styles.hero, className)}
      data-agent-setup
    >
      <div className={styles.copy}>
        <p id={titleId} className={styles.title}>
          {title}
        </p>
        {hero ? null : (
          <p className={styles.lede}>
            {compact ? 'Paste this into your agent to set up The Timeline.' : AGENT_SETUP_CARD.body}
          </p>
        )}
      </div>
      <ul className={styles.marks} aria-label="Compatible agents">
        {COMPATIBLE_AGENTS.map((agent) => (
          <li key={agent.name} className={styles.mark} title={agent.name}>
            <ProviderLogo src={agent.src} size={compact ? 'xs' : 'sm'} />
            <span className="sr-only">{agent.name}</span>
          </li>
        ))}
      </ul>
      <div className={styles.commandRow}>
        <code className={styles.command}>{TIMELINE_AGENT_SETUP_COMMAND}</code>
        <CopyButton
          publicFeedback
          value={TIMELINE_AGENT_SETUP_COMMAND}
          label="Copy setup command"
          buttonLabel="Copy"
          className={cn('h-7 shrink-0 px-2', styles.copyButton)}
        />
      </div>
    </section>
  );
}
