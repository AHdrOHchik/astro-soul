import {
  Button,
  Notice,
  Progress,
  Screen,
  ScreenHeading,
  Skeleton,
  SkeletonGroup,
  StateView,
  type ScreenProps,
} from '@astro-soul/ui';
import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import type { Track } from '../../analytics';
import { isApiError, reasonOf, serverTextOf, type Api, type Me, type Solar, type SolarSection } from '../../api';
import { Markdown } from '../../components/Markdown';
import { SupportButton } from '../../components/SupportButton';
import { ru } from '../../i18n/ru';
import type { IdempotencyKeys } from '../../lib/idempotency';
import { reportOpenFor, useReportAccess } from '../../lib/reportAccess';
import type { Telegram } from '../../telegram';
import styles from './SolarScreen.module.css';
import { useSolar, type SolarFlow, type SolarView } from './useSolar';
import { yearBordersOf } from './yearBorders';

const copy = ru.solar;
const SKELETON_LINES = [0, 1, 2];

export interface SolarScreenProps {
  api: Pick<Api, 'createSolar' | 'getSolar'>;
  keys: IdempotencyKeys;
  /** The server's last word about this user: the right to the year is read from it and from nowhere else. */
  me: Me;
  /** The chart the year is for; null when the user has none. */
  chartId: string | null;
  /** The year this session already knows of; null when the app has not heard of one. */
  solarId: string | null;
  /**
   * The zone of the birth place, from the data (the natal chart's place), never from the device: the year
   * is counted for the birth place, so its borders are read there. Without it the end is a date, not a time.
   */
  birthTimeZone?: string | null;
  /** The tap that led here asked for the year: it is ordered at once. */
  orderAtOnce?: boolean;
  track: Track;
  telegram: Pick<Telegram, 'isTelegram' | 'close' | 'openLink'>;
  back?: ScreenProps['back'];
  supportLink: string;
  /** Names the year as soon as the server does, so the cabinet can open it after the screen is left. */
  onSolarId?: (solarId: string) => void;
  /** Every new word of the server about the year: the cabinet shows the same year in short. */
  onSolar?: (solar: Solar) => void;
  /** Asks the server again whether the report right is open (`Me.report_access`). */
  onRefreshAccess?: () => Promise<unknown>;
  /** Leads to the birth data: the year is counted from the natal chart. */
  onBuildChart?: () => void;
}

/**
 * The map of the year (contract 1.7.0): the year from one birthday to the next, in five chapters.
 *
 * Whether it may be opened is the server's `Me.report_access`, read through `useReportAccess` and never
 * computed from the entitlements. There is no price for the year in the catalogue, so this screen sells
 * nothing: it builds the year, or says why it cannot.
 */
export function SolarScreen({
  api,
  keys,
  me,
  chartId,
  solarId,
  birthTimeZone = null,
  orderAtOnce = false,
  track,
  telegram,
  back,
  supportLink,
  onSolarId,
  onSolar,
  onRefreshAccess,
  onBuildChart,
}: SolarScreenProps) {
  const titleId = useId();
  const access = useReportAccess(me);
  const openForThisChart = reportOpenFor(access, chartId);
  const flow = useSolar({ api, keys, chartId, solarId, track, onSolarId, onSolar });
  const support = <SupportButton link={supportLink} telegram={telegram} />;

  // The tap that led here asked for the year. Once per mount, and only where the server says there is a
  // right: the idempotency key makes a second mount of a development build the same order, not a new one.
  const asked = useRef(false);
  useEffect(() => {
    if (!orderAtOnce || asked.current || !openForThisChart || chartId === null) return;
    asked.current = true;
    flow.order();
  }, [orderAtOnce, openForThisChart, chartId, flow]);

  let body: ReactNode;
  if (access.status === 'unknown') {
    // The server did not say whether the report is open. A guess here is how the app offered to sell
    // a report somebody already owned (round 46): the year is not built on a guess either.
    body = (
      <StateView title={copy.unknownAccessTitle} text={copy.unknownAccessText}>
        {onRefreshAccess !== undefined && (
          <Button
            onClick={() => {
              void Promise.resolve(onRefreshAccess()).catch(() => undefined);
            }}
          >
            {copy.refreshAccess}
          </Button>
        )}
      </StateView>
    );
  } else if (access.status === 'none') {
    // No price and no way to pay: the catalogue has none for the year.
    body = <StateView title={copy.noAccessTitle} text={copy.noAccessText} />;
  } else if (chartId === null) {
    body = (
      <StateView title={copy.noChartTitle} text={copy.noChartText}>
        {onBuildChart !== undefined && <Button onClick={onBuildChart}>{copy.buildChart}</Button>}
      </StateView>
    );
  } else if (!openForThisChart) {
    // The right names another chart: a purchase of one chart does not open another.
    body = <StateView title={copy.noAccessTitle} text={copy.noAccessOtherChart} />;
  } else {
    body = <Flow view={flow.view} flow={flow} support={support} onBuildChart={onBuildChart} timeZone={birthTimeZone} />;
  }

  return (
    <Screen labelledBy={titleId} back={back}>
      <div className={styles.content}>
        <ScreenHeading id={titleId} title={copy.title} text={copy.lead} focusOnMount />
        {body}
      </div>
    </Screen>
  );
}

/** Everything the year can be: the first step, the order on its way, the build, and every refusal. */
function Flow({
  view,
  flow,
  support,
  onBuildChart,
  timeZone,
}: {
  view: SolarView;
  flow: SolarFlow;
  support: ReactNode;
  onBuildChart?: () => void;
  /** The zone of the birth place; null when the data does not name one. */
  timeZone: string | null;
}) {
  if (view.kind === 'idle') {
    return (
      <StateView title={copy.idleTitle} text={copy.idleText}>
        <Button
          onClick={() => {
            flow.order();
          }}
        >
          {copy.build}
        </Button>
      </StateView>
    );
  }
  if (view.kind === 'ordering') {
    return (
      <SkeletonGroup label={copy.building}>
        {SKELETON_LINES.map((line) => (
          <Skeleton key={line} />
        ))}
      </SkeletonGroup>
    );
  }
  if (view.kind === 'loading') {
    return (
      <SkeletonGroup label={copy.pendingTitle}>
        {SKELETON_LINES.map((line) => (
          <Skeleton key={line} variant="block" />
        ))}
      </SkeletonGroup>
    );
  }
  if (view.kind === 'exists') {
    // The year is there and the server named no id for it: said as news — not as an error, and with no
    // «Попробовать снова» (there is nothing to order: the year already exists).
    return (
      <StateView
        title={copy.existsTitle}
        text={view.status === 'ready' ? copy.existsReady : copy.existsPending}
        note={copy.existsNoId}
      />
    );
  }
  if (view.kind === 'error') {
    if (view.from === 'load') {
      return (
        <StateView title={copy.loadFailedTitle} text={serverTextOf(view.error) ?? undefined} role="alert">
          <Button onClick={flow.reload}>{copy.retry}</Button>
        </StateView>
      );
    }
    return <OrderFailure error={view.error} flow={flow} support={support} onBuildChart={onBuildChart} />;
  }
  const { solar } = view;
  if (solar.status === 'failed') {
    // The right came back with the failure: the rebuild costs nothing, and it is asked for by a tap.
    return (
      <StateView title={copy.failedTitle} text={copy.failedText} role="alert" caption={support}>
        <Button
          onClick={() => {
            flow.order({ renew: true });
          }}
        >
          {copy.retry}
        </Button>
      </StateView>
    );
  }
  if (solar.status === 'pending') {
    return (
      <div className={styles.pending}>
        <h2 className={styles.pendingTitle}>{copy.pendingTitle}</h2>
        <Progress value={solar.progress ?? 0} label={copy.progressLabel} />
        <p className={styles.note}>{copy.pendingText}</p>
      </div>
    );
  }
  return <Year solar={solar} timeZone={timeZone} />;
}

/**
 * The year: where it begins and ends, how sure its houses are, and the five chapters in the server's order.
 *
 * The borders are shown in the words the server made for them (`return_local`), in the time of the birth
 * place: the time zone of the device is not the time zone the year was counted in.
 */
function Year({ solar, timeZone }: { solar: Solar; timeZone: string | null }) {
  const borders = yearBordersOf(solar, timeZone);
  const chapters = useMemo(() => solar.sections, [solar.sections]);
  return (
    <>
      <div className={styles.borders}>
        {/*
          The year is an interval, and both of its borders are read in the clock of the birth place — the
          zone comes from the data (the chart's place), never from the device. Without a zone the end has no
          clock to be read in, so it is a date, and the start keeps the server's own wording.
        */}
        {borders.kind === 'range' ? (
          <p className={styles.bordersValue}>
            {copy.rangeFrom}{' '}
            <time dateTime={solar.solar_year_start}>{borders.from}</time> {copy.rangeTo}{' '}
            <time dateTime={solar.solar_year_end}>{borders.to}</time>
          </p>
        ) : (
          <>
            {borders.start !== null && (
              <p className={styles.bordersValue}>
                <time dateTime={solar.solar_year_start}>{borders.start}</time>
              </p>
            )}
            {borders.until !== null && <p className={styles.bordersValue}>{copy.until(borders.until)}</p>}
          </>
        )}
        <span className={styles.bordersNote}>{copy.localTimeNote}</span>
        {solar.place_label !== null && <span className={styles.place}>{solar.place_label}</span>}
      </div>
      {!solar.houses_reliable && (
        // Said here, under the borders of the year, and not at the end of five chapters.
        <Notice tone="warning">
          <strong>{copy.housesTitle}</strong> {copy.housesText}
          {solar.caveats.map((caveat) => (
            <span key={caveat} className={styles.caveat}>
              {caveat}
            </span>
          ))}
        </Notice>
      )}
      {solar.houses_reliable && solar.caveats.length > 0 && (
        <ul className={styles.caveats}>
          {solar.caveats.map((caveat) => (
            <li key={caveat} className={styles.caveat}>
              {caveat}
            </li>
          ))}
        </ul>
      )}
      {!solar.is_paid && (
        // The year is not open to this reader. The card says so, and the server's opening is shown as it came.
        <div className={styles.locked}>
          <h2 className={styles.chapterTitle}>{copy.lockedTitle}</h2>
          <p className={styles.note}>{copy.lockedText}</p>
          {solar.teaser !== '' && <Markdown text={solar.teaser} />}
        </div>
      )}
      {solar.is_paid && (
        <div className={styles.chapters} aria-label={copy.chapters}>
          {chapters.map((section) => (
            <Chapter key={section.key} section={section} />
          ))}
        </div>
      )}
    </>
  );
}

function Chapter({ section }: { section: SolarSection }) {
  const titleId = useId();
  return (
    <section className={styles.chapter} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.chapterTitle}>
        {section.title}
      </h2>
      <Markdown text={section.body_md} />
    </section>
  );
}

/**
 * The refusal of an order, in the contract's own reasons: a missing right, a missing chart, a year that
 * has not begun, a closed breaker. Only failures the user can repeat offer «Попробовать снова», and the
 * app never repeats a refusal on its own.
 */
function OrderFailure({
  error,
  flow,
  support,
  onBuildChart,
}: {
  error: unknown;
  flow: SolarFlow;
  support: ReactNode;
  onBuildChart?: () => void;
}) {
  const reason = reasonOf(error);
  const status = isApiError(error) ? error.status : 0;

  if (status === 402) {
    // The right is spent or was never there. A calm state: no price, no alarm, nothing to buy here.
    return reason === 'report_grant_settled' ? (
      <StateView title={copy.grantSettledTitle} text={copy.grantSettledText} />
    ) : (
      <StateView title={copy.noAccessTitle} text={copy.noAccessText} />
    );
  }
  if (status === 422 && (reason === 'chart_required' || reason === 'chart_not_found')) {
    return (
      <StateView title={copy.noChartTitle} text={copy.noChartText}>
        {onBuildChart !== undefined && <Button onClick={onBuildChart}>{copy.buildChart}</Button>}
      </StateView>
    );
  }
  if (status === 422 && reason === 'solar_not_available') {
    return <StateView title={copy.notAvailableTitle} text={copy.notAvailableText} />;
  }
  if (status === 503) {
    // A closed breaker is not retried by the app: the tap is the user's, and the text says it is temporary.
    return (
      <StateView title={copy.breakerTitle} text={copy.breakerText}>
        <Button
          onClick={() => {
            flow.order();
          }}
        >
          {copy.retry}
        </Button>
      </StateView>
    );
  }
  return (
    <StateView
      title={copy.orderFailedTitle}
      text={serverTextOf(error) ?? (isApiError(error) ? ru.errors[error.code].text : undefined)}
      role="alert"
      caption={support}
    >
      <Button
        onClick={() => {
          flow.order();
        }}
      >
        {copy.retry}
      </Button>
    </StateView>
  );
}
