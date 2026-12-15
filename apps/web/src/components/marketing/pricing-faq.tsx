import { Plus } from 'lucide-react';

import { PRICING_FAQS } from '@/components/marketing/pricing-faq-content';
import page from '@/components/marketing/product-pages.module.css';

export function PricingFaq() {
  return (
    <div className={page.faq} data-pricing-faq>
      {PRICING_FAQS.map((faq) => (
        <details key={faq.question}>
          <summary>
            {faq.question}
            <Plus aria-hidden="true" size={18} />
          </summary>
          <p>{faq.answer}</p>
        </details>
      ))}
    </div>
  );
}
