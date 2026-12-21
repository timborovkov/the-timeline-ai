import { BillingStateBanner } from '@/components/billing/billing-state-banner';

export function BillingCompNotice(props: {
  planName: string;
  expired: boolean;
  reason: string | null;
  expiresOn: string | null;
  subscriptionActive?: boolean;
}) {
  const comped = `Comped${props.expiresOn ? ` through ${props.expiresOn}` : ''}.`;
  const title = props.expired
    ? 'Comp ended. This workspace is on Free.'
    : props.subscriptionActive
      ? `${comped} The previous subscription has not been stopped yet and may still charge.`
      : `${comped} No charge.`;
  return <BillingStateBanner title={title} />;
}
