import styles from '@/components/marketing/agents/agents-hub.module.css';

const SOURCES = [
  {
    id: 'claude-mcp-source-1',
    n: 1,
    title: 'Slack decision',
    detail: 'Keep the old importer until backfill validation passes',
  },
  {
    id: 'claude-mcp-source-2',
    n: 2,
    title: 'Linear validation task',
    detail: 'Priya owns the remaining backfill check',
  },
] as const;

export function ClaudeMcpExample() {
  return (
    <article data-claude-mcp-example aria-label="Claude MCP example" className={styles.exchange}>
      <header className={styles.exchangeHead}>
        <span>Claude</span>
        <span>MCP</span>
      </header>
      <div className={styles.exchangeBody}>
        <p className={styles.exchangeQuestion}>Why are we keeping the old importer?</p>
        <ol className={styles.exchangeCalls} aria-label="Timeline tools the agent called">
          <li>
            <code>timeline.subject</code>
            <span>subject: Acme rollout</span>
          </li>
          <li>
            <code>timeline.get</code>
            <span>name: Backfill validation</span>
          </li>
        </ol>
        <p className={styles.exchangeAnswer}>
          The team agreed to keep the old importer until backfill validation passes
          <SourceLink n={1} label="Slack decision" />. Priya owns that check, which is still open
          <SourceLink n={2} label="Linear validation task" />. The new implementation alone does not
          settle that condition.
        </p>
      </div>
      <ol className={styles.exchangeSources} aria-label="Sources">
        {SOURCES.map((source) => (
          <li key={source.id} id={source.id}>
            <span>[{source.n}]</span>
            <strong>{source.title}</strong>
            <span>{source.detail}</span>
          </li>
        ))}
      </ol>
    </article>
  );
}

function SourceLink({ n, label }: { n: number; label: string }) {
  return (
    <a href={`#claude-mcp-source-${n}`}>
      <span aria-hidden="true">[{n}]</span>
      <span className="sr-only">
        Source {n}: {label}
      </span>
    </a>
  );
}
