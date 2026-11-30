import { Button, Skeleton, SkeletonGroup } from '@astro-soul/ui';
import type { Api } from '../../api';
import { usePlans } from '../../hooks/usePlans';
import styles from './SubscriptionPromotion.module.css';
import { copy30 } from '../../i18n/round30';

/** The price of a subscription, read from the one catalogue hook: a cancelled answer is not «no subscription». */
export function SubscriptionPromotion({ api, onOpen }: { api: Pick<Api, 'getPlans'>; onOpen: () => void }) {
  const catalogue = usePlans(api);
  const offer = catalogue.plans?.find((plan) => plan.kind === 'subscription') ?? null;
  const loading = catalogue.plans === null && catalogue.loading;
  if (loading) return <SkeletonGroup label={copy30.map.loading}><Skeleton/><Skeleton/></SkeletonGroup>;
  if (offer === null) return null;
  return <section className={styles.card}>
    <h2>{copy30.map.title}</h2>
    <p>{copy30.map.description}</p>
    {offer.includes.filter((item) => !copy30.unapprovedSubscriptionClaim.test(item)).length > 0 && <ul>{offer.includes.filter((item) => !copy30.unapprovedSubscriptionClaim.test(item)).map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>}
    <p className={styles.price}>{copy30.map.price.replace('{stars}', String(offer.stars))}</p>
    <Button variant="secondary" onClick={onOpen}>{copy30.map.open}</Button>
  </section>;
}
