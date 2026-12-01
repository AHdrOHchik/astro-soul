import { Button, Card, Skeleton, SkeletonGroup } from '@astro-soul/ui';
import { useEffect, useId, useState } from 'react';
import type { Api, CompatibilityQuota, PlanOffer } from '../../api';
import { formatDayMonth } from '../../i18n/format';
import { ru } from '../../i18n/ru';
import { usePlans } from '../../hooks/usePlans';
import styles from './CompatibilityEntry.module.css';

const copy = ru.compatibility;
const COMPAT_PLAN = 'compat_249';

type EntryState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; quota: CompatibilityQuota };

export interface CompatibilityEntryProps {
  api: Pick<Api, 'getCompatibilities' | 'getPlans'>;
  chartId: string | null;
  onOpenForm: (chartId: string) => void;
  onBuy: (chartId: string) => void;
  /** The final report uses a lower-friction heading; settings keeps the product title. */
  reportEntry?: boolean;
  forcePurchase?: boolean;
}

/** Reads the server's current quota and, only when there is none, the live catalogue price. */
export function CompatibilityEntry({ api, chartId, onOpenForm, onBuy, reportEntry = false, forcePurchase = false }: CompatibilityEntryProps) {
  const headingId = useId();
  const [reload, setReload] = useState(0);
  const [entry, setEntry] = useState<EntryState>({ status: 'loading' });
  // The price belongs to the catalogue, not to this card: the quota says whether it is needed at all.
  const [needsPrice, setNeedsPrice] = useState(forcePurchase);
  const plans = usePlans(api, { enabled: needsPrice });
  const offer: PlanOffer | null = plans.plans?.find((plan) => plan.plan_code === COMPAT_PLAN && !plan.test) ?? null;
  // A price that is still on its way is a loading card, not a card without a price.
  const waitingForPrice = needsPrice && plans.plans === null && plans.loading;
  const shown: EntryState = entry.status === 'ready' && waitingForPrice ? { status: 'loading' } : entry;

  useEffect(() => {
    const controller = new AbortController();
    void api.getCompatibilities(20, 0, controller.signal).then(({ quota }) => {
      if (controller.signal.aborted) return;
      setEntry({ status: 'ready', quota });
      setNeedsPrice(forcePurchase || quota.kind === 'none');
    }).catch(() => {
      if (!controller.signal.aborted) setEntry({ status: 'error' });
    });
    return () => { controller.abort(); };
  }, [api, forcePurchase, reload]);

  const title = reportEntry ? copy.entryTitle : copy.title;
  let status: string | null = null;
  let action: { label: string; disabled: boolean; onClick: () => void } | null = null;
  if (shown.status === 'ready') {
    const { quota } = shown;
    if (forcePurchase) {
      status = offer ? copy.quotaNone(offer.stars) : copy.noPrice;
      action = offer === null ? null : { label: copy.buy(offer.stars), disabled: chartId === null, onClick: () => { if (chartId !== null) onBuy(chartId); } };
    } else if (quota.kind === 'purchase') {
      status = copy.quotaPaid;
      action = { label: copy.entryTitle, disabled: chartId === null, onClick: () => { if (chartId !== null) onOpenForm(chartId); } };
    } else if (quota.kind === 'subscription' && quota.left > 0) {
      const reset = quota.resets_at ? formatDayMonth(quota.resets_at.slice(0, 10)) : undefined;
      status = copy.quotaSubscription(quota.left, reset);
      action = { label: copy.entryTitle, disabled: chartId === null, onClick: () => { if (chartId !== null) onOpenForm(chartId); } };
    } else if (quota.kind === 'subscription') {
      const reset = quota.resets_at ? formatDayMonth(quota.resets_at.slice(0, 10)) : null;
      status = reset ? copy.quotaNext(reset) : copy.quotaNextUnknown;
      action = { label: copy.entryTitle, disabled: true, onClick: () => undefined };
    } else if (offer !== null) {
      status = copy.quotaNone(offer.stars);
      action = { label: copy.buy(offer.stars), disabled: chartId === null, onClick: () => { if (chartId !== null) onBuy(chartId); } };
    } else if (needsPrice && plans.plans === null) {
      // The catalogue did not answer: the price is not guessed, and the question can be repeated.
      status = copy.noPrice;
      action = { label: ru.common.retry, disabled: false, onClick: plans.retry };
    } else {
      status = copy.noPrice;
    }
  }

  return (
    <Card labelledBy={headingId} className={styles.entry}>
      <h2 id={headingId} className={styles.title}>{title}</h2>
      {shown.status === 'loading' && <SkeletonGroup label={copy.loadingQuota}><Skeleton variant="line" /></SkeletonGroup>}
      {shown.status === 'error' && (
        <div role="alert" className={styles.message}>
          <p>{copy.quotaError}</p>
          <Button variant="secondary" onClick={() => { setEntry({ status: 'loading' }); setReload((value) => value + 1); }}>{ru.common.retry}</Button>
        </div>
      )}
      {shown.status === 'ready' && (
        <>
          <p className={styles.status}>{status}</p>
          <p className={styles.note}>{copy.purchaseDisclosure}</p>
          {chartId === null && <p className={styles.note}>{copy.emptyChart}</p>}
          {action && <Button disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>}
        </>
      )}
    </Card>
  );
}
