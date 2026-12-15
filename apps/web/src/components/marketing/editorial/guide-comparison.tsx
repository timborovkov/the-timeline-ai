import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import type { EditorialComparison } from '@/components/marketing/editorial/guide-types';
import { PublicSection } from '@/components/marketing/kit/page-hero';

export function GuideComparison({ comparison }: { comparison: EditorialComparison }) {
  return (
    <PublicSection tint aria-label={comparison.title}>
      <EditorialSectionHeading title={comparison.title} intro={comparison.intro} />
      <div className={styles.comparison}>
          <table>
            <caption className="sr-only">{comparison.title}</caption>
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Question</span>
                </th>
                {comparison.columns.map((column, index) => (
                  <th
                    key={column}
                    scope="col"
                    className={
                      index === comparison.columns.length - 1 ? styles.comparisonChoice : undefined
                    }
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {comparison.rows.map((row) => (
                <tr key={row.feature}>
                  <th scope="row">{row.feature}</th>
                  {row.cells.map((cell, index) => (
                    <td
                      key={`${row.feature}-${comparison.columns[index] ?? index}`}
                      className={
                        index === comparison.columns.length - 1
                          ? styles.comparisonChoice
                          : undefined
                      }
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
      </div>
    </PublicSection>
  );
}
