import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import type {
  EditorialExampleTable,
  EditorialFieldGuide,
} from '@/components/marketing/editorial/guide-types';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection } from '@/components/marketing/kit/page-hero';

export function GuideFieldCards({ fields }: { fields: EditorialFieldGuide }) {
  return (
    <PublicSection tint aria-label={fields.heading}>
      <EditorialSectionHeading title={fields.heading} intro={fields.intro} />
      <ul className={styles.fieldCards}>
        {fields.items.map((item) => (
          <li key={item.label}>
            <div className={kit.card}>
              <p className={styles.fieldLabel}>{item.label}</p>
              <p className={kit.cardBody}>{item.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </PublicSection>
  );
}

export function GuideExampleTable({ example }: { example: EditorialExampleTable }) {
  return (
    <PublicSection aria-label={example.heading}>
      <EditorialSectionHeading title={example.heading} intro={example.intro} />
      <figure>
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
        <figcaption className={styles.exampleTableCaption}>{example.caption}</figcaption>
      </figure>
    </PublicSection>
  );
}
