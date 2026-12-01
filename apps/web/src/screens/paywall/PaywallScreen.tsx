import { Button, Notice, OptionCard, Screen, ScreenHeading, Skeleton, SkeletonGroup, StarsIcon, StateView, VisuallyHidden, type ScreenProps } from '@astro-soul/ui';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Track } from '../../analytics';
import {
  failureCodeOf,
  fieldErrorsOf,
  isAbortError,
  isApiError,
  reasonOf,
  rejectionTextOf,
  resetAtOf,
  serverTextOf,
  type Api,
  type CompatibilityList,
  type Invoice,
  type Me,
  type OrderablePlanCode,
  type PlanKind,
  type PlanOffer,
} from '../../api';
import { Reference } from '../../components/Reference';
import { Stars } from '../../components/Stars';
import { formatCount, formatDay, formatMoment } from '../../i18n/format';
import { ru } from '../../i18n/ru';
import { copy30 } from '../../i18n/round30';
import { usePlans } from '../../hooks/usePlans';
import { grants, REPORT_PLAN } from '../../lib/plans';
import { wait } from '../../lib/wait';
import type { InvoiceStatus, Telegram } from '../../telegram';
import styles from './PaywallScreen.module.css';

const copy = ru.paywall;
const isReportOffer = (offer: PlanOffer): boolean => offer.plan_code === REPORT_PLAN || (offer.test && offer.kind === 'one_off');

/**
 * How many times the server is asked whether the purchase arrived, by what Telegram said
 * when the invoice closed: twice after `paid`, three times after `pending` (payments.md §6).
 */
const CONFIRM_ATTEMPTS: Record<Extract<InvoiceStatus, 'paid' | 'pending'>, number> = { paid: 2, pending: 3 };
/** The pause between two such questions. */
export const CONFIRM_INTERVAL_MS = 2000;
const isSignalAborted = (signal: AbortSignal): boolean => signal.aborted;

export interface PaywallScreenProps {
  api: Pick<Api, 'getPlans' | 'createInvoice'>;
  telegram: Pick<Telegram, 'isTelegram' | 'canPay' | 'openInvoice' | 'bindMainButton'>;
  /** Who the user is, by the server's last word. What it grants is all the screen believes about a purchase. */
  me: Me;
  /**
   * Asks the server again. The answer also becomes the app's `me`, and the app counts the
   * payment as succeeded when that answer grants a plan Telegram called paid.
   */
  refreshMe: (signal?: AbortSignal) => Promise<Me>;
  /** The chart a report purchase is associated with when there is one. */
  reportChartId: string | null;
  /** Whether this paywall was opened from a full-report flow. */
  offersReport: boolean;
  /** Prefer this kind from the live catalogue, e.g. a one-off plan opened from the report teaser. */
  initialKind: PlanKind | null;
  /**
   * Whether this build sells subscriptions (`VITE_SUBSCRIPTIONS`); it does not unless told to.
   * Without `true` the screen sells the full report alone: the plans are not in the list, and
   * nothing on the screen speaks of a subscription the user could buy.
   */
  subscriptions?: boolean;
  /** The server refused to order a report and sent the user here: the screen says why it opened. */
  reportRequired?: boolean;
  compatibilityPurchase?: boolean;
  refreshCompatibility?: (signal?: AbortSignal) => Promise<CompatibilityList>;
  onCompatibilityPaid?: () => void;
  /**
   * A plan Telegram called paid in this visit of the app and the server has not granted yet.
   * While there is one the screen sells nothing: a second payment for the same thing is the
   * one mistake a paywall can make with the user's money.
   */
  awaiting?: { planCode: OrderablePlanCode; kind: PlanKind; report: boolean } | null;
  /**
   * The chart of that purchase when it is the report: the server confirms a report for the
   * chart it was bought for, and that need not be the chart this screen sells one for.
   * Left out, it is this screen's own chart.
   */
  awaitingChartId?: string | null;
  /** Telegram called the invoice paid, or about to be; retain only its server-supplied code and kind. */
  onAwaiting?: (plan: PlanOffer, report: boolean) => void;
  track: Track;
  back?: ScreenProps['back'];
  /** The way to a code from a partner: a gift is not something to pay for. */
  onHaveCode?: () => void;
  onOpenTerms: () => void;
  /** The server confirmed that the report is paid for. */
  onReportPaid: () => void;
  /** On to the report. Absent when there is no chart to have a report about. */
  onOpenReport?: () => void;
  /** Leaves the paywall for where the user came from. */
  onClose: () => void;
  /** Starts the clean onboarding when a newly confirmed subscription survives without its deleted chart. */
  onBuildChart?: () => void;
  /**
   * The server refused the invoice because the chart the report is for is not the user's
   * (`chart_id` among the rejected fields): it went with the user's data. The caller leads
   * on from there; without this prop the refusal is shown like any other.
   */
  onChartGone?: () => void;
}

/**
 * What the screen is busy with. `invoicing`: the server is making the invoice. `paying`:
 * Telegram is showing it. `confirming`: the server is asked whether the purchase arrived.
 * `processing`: it did not arrive in time.
 */
type Phase = 'choosing' | 'invoicing' | 'paying' | 'confirming' | 'processing';

/** What went wrong with the last attempt, said next to the button. A cancelled invoice is not one of these. */
type Problem =
  | { kind: 'unsupported' | 'outdated' | 'failed' }
  | { kind: 'rate_limited'; until: Date | undefined }
  | { kind: 'rejected'; text: string | undefined; requestId: string | undefined }
  | { kind: 'price_changed' }
  | { kind: 'error'; text: string; requestId: string | undefined };

/**
 * The server's machine reason for a missing purchase: `422` with `details.reason = report_already_owned`
 * says the report is the user's already. That is not a failure — the answer is the report itself, and
 * the app opens it instead of asking for money a second time (round46). Read by reason, never by
 * `status === 422`: the same status also carries `chart_not_found` and a form the server did not like.
 */
function isAlreadyOwned(error: unknown): boolean {
  if (!isApiError(error) || error.code !== 'VALIDATION_FAILED') return false;
  const reason = reasonOf(error);
  return reason === 'report_already_owned' || reason === 'already_owned';
}

function problemOf(error: unknown): Problem {
  const requestId = isApiError(error) ? error.requestId : undefined;
  const code = isApiError(error) ? error.code : 'INTERNAL';
  if (code === 'RATE_LIMITED') return { kind: 'rate_limited', until: resetAtOf(error) };
  // Our bug or an outdated build, never the user's doing: the server's words, in either form it sends them.
  if (code === 'VALIDATION_FAILED') return { kind: 'rejected', text: rejectionTextOf(error), requestId };
  return { kind: 'error', text: serverTextOf(error) ?? ru.errors[code].text, requestId };
}

/**
 * Screen 7. Sells the full report (once, for one chart) and the subscriptions.
 *
 * The screen never decides that something was paid for. Telegram's «paid» only starts the
 * question to the server; what the server's `Me` grants is the answer.
 */
/**
 * The plan the screen is about to sell. The user's pick wins while the server still offers it; otherwise the kind the
 * screen was opened for is picked, and nothing is picked where the catalogue has no such plan.
 */
function chosenPlan(available: PlanOffer[], picked: OrderablePlanCode | null, initialKind: PlanKind | null): PlanOffer | null {
  if (picked !== null) {
    const found = available.find((offer) => offer.plan_code === picked);
    if (found !== undefined) return found;
  }
  const regular = available.filter((offer) => !offer.test);
  const preferred = initialKind === null ? undefined : regular.find((offer) => offer.kind === initialKind);
  return preferred ?? null;
}

function displayablePlans(
  plans: PlanOffer[],
  options: { subscriptions: boolean; subscribed: boolean; offersReport: boolean; hasChart: boolean; compatibilityPurchase?: boolean },
): PlanOffer[] {
  return plans.filter((offer) => {
    if (options.compatibilityPurchase) return offer.plan_code === 'compat_249' && !offer.test;
    if (offer.kind === 'subscription' && (!options.subscriptions || options.subscribed)) return false;
    if (offer.test && offer.kind === 'one_off' && !options.hasChart) return false;
    if (!offer.test && offer.kind === 'one_off' && !options.offersReport) return false;
    return true;
  });
}

export function PaywallScreen({
  api,
  telegram,
  me,
  refreshMe,
  reportChartId,
  offersReport,
  initialKind,
  subscriptions = false,
  reportRequired = false,
  compatibilityPurchase = false,
  refreshCompatibility,
  onCompatibilityPaid,
  awaiting = null,
  awaitingChartId = null,
  onAwaiting,
  track,
  back,
  onHaveCode,
  onOpenTerms,
  onReportPaid,
  onOpenReport,
  onClose,
  onBuildChart,
  onChartGone,
}: PaywallScreenProps) {
  const titleId = useId();
  const groupName = useId();
  const subscribed = me.entitlements.is_active;
  // The catalogue is one request for the whole app (hooks/usePlans): this screen only reads it.
  const catalogue = usePlans(api);
  // What the user picked on this visit: the plan on screen is derived from it and from the catalogue, so a plan the
  // server stopped offering cannot stay chosen, and no effect has to write the choice back into state (round 48).
  const [picked, setPicked] = useState<OrderablePlanCode | null>(null);
  const answered = catalogue.plans ?? [];
  const visiblePlans = displayablePlans(answered, {
    subscriptions,
    subscribed,
    offersReport,
    hasChart: reportChartId !== null,
    compatibilityPurchase,
  });
  const offered = visiblePlans.filter((offer) => !offer.test);
  const testOffered = visiblePlans.filter((offer) => offer.test);
  const plan = chosenPlan(visiblePlans, picked, initialKind);
  const expectedPlanMissing = catalogue.plans !== null && (
    compatibilityPurchase
      ? !answered.some((offer) => offer.plan_code === 'compat_249' && !offer.test)
      : offersReport
        ? !answered.some((offer) => offer.plan_code === REPORT_PLAN && !offer.test)
        : initialKind === 'subscription' && subscriptions && !subscribed && !answered.some((offer) => offer.kind === 'subscription' && !offer.test)
  );
  // Opened while a payment is still on its way to the server: the screen starts where that payment left off.
  const [phase, setPhase] = useState<Phase>(awaiting === null ? 'choosing' : 'processing');
  const [problem, setProblem] = useState<Problem | null>(null);
  // Only a subscription just confirmed by the server, with no chart in that same Me, gets the recovery message.
  const [subscriptionSuccessWithoutChart, setSubscriptionSuccessWithoutChart] = useState<Me | null>(null);
  /** The purchase the server is being asked about: its catalogue kind and associated chart, if any. */
  const [awaited, setAwaited] = useState<{ planCode: OrderablePlanCode; kind: PlanKind; report: boolean; chartId: string | null } | null>(
    awaiting === null
      ? null
      : { planCode: awaiting.planCode, kind: awaiting.kind, report: awaiting.report, chartId: awaitingChartId ?? (awaiting.report ? reportChartId : null) },
  );
  // Invoices stay in memory only for this screen, to reopen the same invoice after the user reviews a changed server price.
  const [invoices, setInvoices] = useState<Partial<Record<OrderablePlanCode, Invoice>>>({});
  const priceOf = (offer: PlanOffer) => invoices[offer.plan_code]?.stars ?? offer.stars;

  // Ends everything the screen started when it is left.
  const life = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    return () => {
      controller.abort();
    };
  }, []);


  /** Asks the server whether the purchase arrived, `attempts` times at most. */
  const confirm = async (
    bought: { planCode: OrderablePlanCode; kind: PlanKind; report: boolean },
    chartId: string | null,
    attempts: number,
    signal: AbortSignal,
  ) => {
    setAwaited({ ...bought, chartId });
    setPhase('confirming');
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let fresh: Me | null = null;
      try {
        if (attempt > 0) await wait(CONFIRM_INTERVAL_MS, signal);
        if (compatibilityPurchase && bought.planCode === 'compat_249') {
          if (refreshCompatibility === undefined) continue;
          const compatibility = await refreshCompatibility(signal);
          if (signal.aborted) return;
          if (compatibility.quota.kind === 'purchase' && compatibility.quota.left > 0) {
            track('payment_succeeded', { plan_code: bought.planCode });
            onCompatibilityPaid?.();
            return;
          }
        } else {
          fresh = await refreshMe(signal);
        }
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return;
        // A question that got no answer is a question that confirmed nothing.
      }
      if (signal.aborted) return;
      if (fresh !== null && grants(fresh, bought.report, chartId)) {
        // Counted by the app, where the server's answer lands: a payment confirmed from another screen counts the same.
        if (bought.kind === 'one_off' && chartId !== null) onReportPaid();
        else {
          if (fresh.subscription.is_active && !fresh.has_chart) setSubscriptionSuccessWithoutChart(fresh);
          setPhase('choosing');
        }
        return;
      }
    }
    setPhase('processing');
  };

  const refreshCatalogue = () => {
    setProblem(null);
    setInvoices({});
    catalogue.retry();
  };

  const pay = async () => {
    const signal = life.current?.signal;
    if (plan === null || phase !== 'choosing' || signal === undefined) return;
    setProblem(null);
    if (!telegram.canPay) {
      // Nothing here can open an invoice, so none is asked for.
      console.warn('[paywall] A Stars invoice opens only inside Telegram, version 6.1 or newer.');
      setProblem({ kind: telegram.isTelegram ? 'outdated' : 'unsupported' });
      return;
    }
    track('checkout_started', { plan_code: plan.plan_code });

    let invoice = invoices[plan.plan_code];
    if (invoice === undefined) {
      setPhase('invoicing');
      // A one-off is associated with the chart currently shown, when there is one.
      const forChart = isReportOffer(plan) && reportChartId !== null ? { chart_id: reportChartId } : null;
      try {
        invoice = await api.createInvoice({ plan_code: plan.plan_code, ...forChart }, signal);
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return;
        if (isAlreadyOwned(error)) {
          // Nothing went wrong: the report is his. Asked again — the access the interface reads must show it —
          // and the report opens from here, with no error text and no price.
          try {
            await refreshMe(signal);
          } catch {
            if (isSignalAborted(signal)) return;
          }
          if (isSignalAborted(signal)) return;
          setPhase('choosing');
          onReportPaid();
          return;
        }
        if (isApiError(error) && isReportOffer(plan) && error.code === 'PAYMENT_REQUIRED') {
          // «The report is not paid» is what this screen is for, not a failure to report: the catalogue stays as it was.
          setPhase('choosing');
          return;
        }
        if (isApiError(error) && error.status === 409) {
          // A conflict can mean the webhook granted this product between catalogue load
          // and invoice creation. Only fresh server state may open it; never infer access
          // from the conflict or from Telegram's window closing.
          try {
            const fresh = await refreshMe(signal);
            if (isSignalAborted(signal)) return;
            if (grants(fresh, isReportOffer(plan), forChart === null ? null : reportChartId)) {
              if (isReportOffer(plan) && reportChartId !== null) onReportPaid();
              else setPhase('choosing');
              return;
            }
          } catch {
            if (isSignalAborted(signal)) return;
          }
        }
        setPhase('choosing');
        if (onChartGone && forChart !== null && fieldErrorsOf(error).some(({ field }) => field === 'chart_id')) {
          // The chart the report was to be bought for is not the user's any more. Nothing to show of it: the app leads on.
          onChartGone();
          return;
        }
        setProblem(problemOf(error));
        track('error_shown', { screen: 'paywall', code: failureCodeOf(error) });
        return;
      }
      if (signal.aborted) return;
      const made = invoice;
      setInvoices((current) => ({ ...current, [plan.plan_code]: made }));
      if (made.stars !== plan.stars) {
        // A changed server price invalidates this checkout. Do not cache or open the mismatched invoice.
        setPhase('choosing');
        setInvoices((current) => ({ ...current, [plan.plan_code]: undefined }));
        setProblem({ kind: 'price_changed' });
        // The API 1.6.0 closed event enum has no `price_mismatch_shown`; use its safe generic event/code.
        track('error_shown', { screen: 'paywall', code: 'price_mismatch' });
        return;
      }
    }

    setPhase('paying');
    track('checkout_opened', { plan_code: plan.plan_code });
    const outcome = await telegram.openInvoice(invoice.invoice_link);
    // An invoice that has been shown is never reused after its window closes, regardless
    // of whether the user paid, cancelled, or Telegram is still processing the webhook.
    setInvoices((current) => ({ ...current, [plan.plan_code]: undefined }));
    const maybePaid = outcome === 'paid' || outcome === 'pending';
    // Said before anything else, and even if the screen is gone by now: from here on the app must not offer to pay for this again.
    if (maybePaid) onAwaiting?.(plan, isReportOffer(plan));
    if (signal.aborted) {
      // The screen was left while the invoice was open. The server is still asked: the rest of the app shows what it grants.
      if (maybePaid) void refreshMe().catch(() => undefined);
      return;
    }
    switch (outcome) {
      case 'cancelled':
        // The user changed their mind. Not a failure: nothing to say about it.
        track('payment_cancelled', { plan_code: plan.plan_code });
        setPhase('choosing');
        return;
      case 'failed':
        track('error_shown', { screen: 'paywall', code: 'payment_failed' });
        setProblem({ kind: 'failed' });
        setPhase('choosing');
        return;
      case 'unsupported':
        // The client would not show the invoice after all.
        setProblem({ kind: telegram.isTelegram ? 'outdated' : 'unsupported' });
        setPhase('choosing');
        return;
      default:
        // Telegram's word that the invoice is paid, or about to be. It only tells when to ask the server.
        await confirm(
          { planCode: plan.plan_code, kind: plan.kind, report: isReportOffer(plan) },
          isReportOffer(plan) ? reportChartId : null,
          CONFIRM_ATTEMPTS[outcome],
          signal,
        );
    }
  };

  if (phase === 'confirming') {
    return (
      <Screen busy>
        <StateView icon={<StarsIcon />} title={copy.confirmingTitle} text={copy.confirmingText} />
      </Screen>
    );
  }
  if (phase === 'processing') {
    return (
      <Screen back={back}>
        <StateView icon={<StarsIcon />} title={copy.processingTitle} text={copy.processingText}>
          <Button
            onClick={() => {
              const signal = life.current?.signal;
              if (awaited !== null && signal !== undefined) void confirm(awaited, awaited.chartId, 1, signal);
            }}
          >
            {copy.checkAgain}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            {copy.leave}
          </Button>
        </StateView>
      </Screen>
    );
  }

  const until = me.subscription.expires_at === null ? '' : formatDay(me.subscription.expires_at);
  const activeLine = until === '' ? copy.active : copy.activeUntil(until);
  if (subscriptionSuccessWithoutChart !== null) {
    const successExpiry = subscriptionSuccessWithoutChart.subscription.expires_at;
    const successLine = successExpiry === null ? copy.active : copy.activeUntil(formatDay(successExpiry));
    return (
      <Screen back={back}>
        <StateView icon={<StarsIcon />} title={successLine} text={copy.subscriptionWithoutChart}>
          <Button onClick={onBuildChart ?? onClose}>{copy.buildChart}</Button>
        </StateView>
      </Screen>
    );
  }
  // The first answer has not arrived yet: a skeleton, never «nothing on sale».
  if (catalogue.plans === null && catalogue.loading) {
    return (
      <Screen labelledBy={titleId} back={back} busy>
        <div className={styles.content}>
          <ScreenHeading id={titleId} title={copy.title} text={copy.lead} focusOnMount />
          <SkeletonGroup label={copy.loadingPlans} className={styles.options}>
            {[0, 1, 2].map((item) => <Skeleton key={item} variant="block" />)}
          </SkeletonGroup>
        </div>
      </Screen>
    );
  }
  // Nothing to show and nothing on its way: either the session is over (no price is guessed in its place) or the
  // request failed, and the question can be repeated.
  if (catalogue.plans === null) {
    const expired = catalogue.unauthorized;
    return (
      <Screen back={back}>
        <StateView
          icon={<StarsIcon />}
          title={expired ? copy.sessionExpired : copy.plansError}
        >
          {!expired && <Button onClick={catalogue.retry}>{copy.retryPlans}</Button>}
        </StateView>
      </Screen>
    );
  }
  // The server answered with an empty list: the prices are not there, and this is said instead of «nothing on sale».
  if (answered.length === 0) {
    return (
      <Screen back={back}>
        <StateView icon={<StarsIcon />} title={copy.plansEmpty} text={copy.plansEmptyText}>
          <Button onClick={catalogue.retry}>{copy.retryPlans}</Button>
          {/* A code is not a purchase: the way to it stays open whatever the catalogue says. */}
          {onHaveCode && (
            <Button variant="secondary" onClick={onHaveCode}>
              {copy.haveCode}
            </Button>
          )}
        </StateView>
      </Screen>
    );
  }
  if (visiblePlans.length === 0) {
    return (
      <Screen back={back}>
        <StateView icon={<StarsIcon />} title={expectedPlanMissing ? copy.priceUnavailable : subscribed ? activeLine : copy.nothingOnSale}>
          {expectedPlanMissing ? (
            <Button onClick={refreshCatalogue}>{copy.retryPlans}</Button>
          ) : onOpenReport ? (
            <Button onClick={onOpenReport}>{ru.chart.openReport}</Button>
          ) : (
            <Button onClick={onClose}>{copy.leave}</Button>
          )}
          {onHaveCode && (
            <Button
              variant="secondary"
              onClick={() => {
                onHaveCode();
              }}
            >
              {copy.haveCode}
            </Button>
          )}
        </StateView>
      </Screen>
    );
  }

  const busy = phase !== 'choosing';
  const reportOffer = offered.find((offer) => offer.kind === 'one_off');
  const renderOffer = (offer: PlanOffer) => (
    <div key={offer.plan_code} className={styles.offer}>
      <OptionCard
        name={groupName}
        value={offer.plan_code}
        checked={plan?.plan_code === offer.plan_code}
        onSelect={(value) => {
          setPicked(value);
          setProblem(null);
        }}
        title={offer.title}
        description={offer.kind === 'subscription' ? undefined : offer.subtitle}
        aside={<Stars count={priceOf(offer)} />}
      />
      {offer.includes.filter((item) => offer.kind !== 'subscription' || !copy30.unapprovedSubscriptionClaim.test(item)).length > 0 && (
        <ul className={styles.includes}>
          {offer.includes.filter((item) => offer.kind !== 'subscription' || !copy30.unapprovedSubscriptionClaim.test(item)).map((item, index) => <li key={`${String(index)}:${item}`}>{item}</li>)}
        </ul>
      )}
    </div>
  );
  return (
    <Screen
      labelledBy={titleId}
      back={back}
      busy={busy}
      footer={
        <>
          {problem && <ProblemNote problem={problem} onRefresh={refreshCatalogue} />}
          {problem?.kind !== 'price_changed' && (
            <PayAction telegram={telegram} phase={phase} price={plan === null ? null : priceOf(plan)} pay={pay} />
          )}
          {plan?.test && <p className={styles.note}>{copy.testPlansNote}</p>}
        </>
      }
    >
      <div className={styles.content}>
        <ScreenHeading
          id={titleId}
          title={compatibilityPurchase ? ru.compatibility.title : copy.title}
          text={compatibilityPurchase ? ru.compatibility.purchaseDisclosure : copy.lead}
          focusOnMount
        />
        {reportRequired && reportOffer !== undefined && (
          <Notice>
            {copy.reportRequired} <Stars count={priceOf(reportOffer)} />
          </Notice>
        )}
        {subscribed && <Notice>{activeLine}</Notice>}
        {/* Prices of an older answer stay on screen while a newer one is on its way: the line says which they are. */}
        {catalogue.loading && (
          <p role="status" className={styles.note}>
            {copy.refreshingPlans}
          </p>
        )}
        {offered.length > 0 && (
          <fieldset className={styles.options} disabled={busy}>
            <legend>
              <VisuallyHidden>{copy.optionsLabel}</VisuallyHidden>
            </legend>
            {offered.map(renderOffer)}
          </fieldset>
        )}
        {testOffered.length > 0 && (
          <section className={styles.testOffers} aria-labelledby={`${titleId}-test-plans`}>
            <h2 id={`${titleId}-test-plans`} className={styles.testTitle}>{copy.testPlans}</h2>
            <fieldset className={styles.options} disabled={busy}>
              <legend>
                <VisuallyHidden>{copy.testPlans}</VisuallyHidden>
              </legend>
              {testOffered.map(renderOffer)}
            </fieldset>
          </section>
        )}
        {offersReport && offered.some((offer) => offer.kind === 'subscription') && <p className={styles.note}>{copy.reportIsSeparate}</p>}
        {plan?.kind === 'subscription' && <p className={styles.note}>{copy.renewal}</p>}
        <Button variant="ghost" onClick={onOpenTerms}>
          {copy.terms}
        </Button>
        {onHaveCode && (
          <Button
            variant="secondary"
            onClick={() => {
              onHaveCode();
            }}
          >
            {copy.haveCode}
          </Button>
        )}
      </div>
    </Screen>
  );
}

/** The same transaction in either host. Never leave a native handler behind on Back. */
function PayAction({ telegram, phase, price, pay }: {
  telegram: PaywallScreenProps['telegram']; phase: Phase; price: number | null; pay: () => Promise<void>;
}) {
  const [native, setNative] = useState(false);
  const busy = phase !== 'choosing';
  const disabled = busy || price === null;
  const label = phase === 'invoicing' ? copy.creating : phase === 'paying' ? copy.paying : price === null ? copy.choose : `${copy.pay} ${formatCount(price)} ${ru.common.starSign}`;
  const latest = useRef(pay);
  const inFlight = useRef(false);
  useLayoutEffect(() => { latest.current = pay; }, [pay]);
  useLayoutEffect(() => {
    const off = telegram.canPay && telegram.bindMainButton?.(label, disabled, busy, () => {
      if (disabled || inFlight.current) return;
      inFlight.current = true;
      void latest.current().finally(() => { inFlight.current = false; });
    });
    setNative(Boolean(off));
    return off || undefined;
  }, [telegram, label, disabled, busy]);
  return native ? null : <Button disabled={disabled} onClick={() => { void pay(); }}><PayLabel phase={phase} price={price} /></Button>;
}

function PayLabel({ phase, price }: { phase: Phase; price: number | null }) {
  if (phase === 'invoicing') return <>{copy.creating}</>;
  if (phase === 'paying') return <>{copy.paying}</>;
  if (price === null) return <>{copy.choose}</>;
  return (
    <span>
      {copy.pay} <Stars count={price} />
    </span>
  );
}

function ProblemNote({ problem, onRefresh }: { problem: Problem; onRefresh: () => void }) {
  const requestId = 'requestId' in problem ? problem.requestId : undefined;
  return (
    <div className={styles.problem} role="alert">
      <Notice tone="warning">
        <ProblemText problem={problem} />
      </Notice>
      {problem.kind === 'price_changed' && <Button onClick={onRefresh}>{copy.priceChangedAction}</Button>}
      {requestId && <Reference value={requestId} label={ru.common.requestId(requestId)} />}
    </div>
  );
}

function ProblemText({ problem }: { problem: Problem }) {
  switch (problem.kind) {
    case 'unsupported':
      return <>{copy.unsupported}</>;
    case 'outdated':
      return <>{copy.outdated}</>;
    case 'failed':
      return <>{copy.failed}</>;
    case 'rate_limited':
      return <>{problem.until ? `${copy.rateLimited} ${copy.rateLimitedUntil(formatMoment(problem.until))}` : copy.rateLimited}</>;
    case 'rejected':
      return <>{problem.text ? `${copy.invoiceRejected} ${problem.text}` : copy.invoiceRejected}</>;
    case 'price_changed':
      return <>{copy.priceChanged}</>;
    default:
      return <>{problem.text}</>;
  }
}
