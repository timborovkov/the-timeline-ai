import type {
  EditorialExampleTable,
  EditorialFieldGuide,
} from '@/components/marketing/editorial/content';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';

export function GuideFieldCards({ fields }: { fields: EditorialFieldGuide }) {
  return (
    <section className="border-y border-border bg-surface/45" aria-label={fields.heading}>
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
        <EditorialSectionHeading title={fields.heading} intro={fields.intro} />
        <ul className="mt-12 flex flex-wrap overflow-hidden rounded-md border border-border">
          {fields.items.map((item) => (
            <li
              key={item.label}
              className="min-w-[16rem] flex-[1_1_16rem] border-r border-b border-border bg-bg p-6 sm:p-8"
            >
              <p className="font-mono text-[0.62rem] tracking-[0.12em] text-signal uppercase">
                {item.label}
              </p>
              <p className="mt-4 text-sm leading-7 text-fg-muted sm:text-base">{item.body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function GuideExampleTable({ example }: { example: EditorialExampleTable }) {
  return (
    <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20" aria-label={example.heading}>
      <EditorialSectionHeading title={example.heading} intro={example.intro} />
      <figure className="mt-10">
        <div className={styles.exampleTable}>
          <table>
            <thead>
              <tr>
                {example.columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {example.rows.map((row) => (
                <tr key={row.join('|')}>
                  {row.map((cell, index) => {
                    const heading = example.columns[index] ?? `Column ${index + 1}`;
                    return index === 0 ? (
                      <th key={`${heading}-${cell}`} scope="row">
                        {cell}
                      </th>
                    ) : (
                      <td key={`${heading}-${cell}`}>{cell}</td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <figcaption className={styles.exampleTableCaption}>
          {example.caption}
          <span className="mt-1 block font-normal text-fg-muted">
            Illustrative example · fictional team
          </span>
        </figcaption>
      </figure>
    </section>
  );
}
