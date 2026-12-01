import { Button, Card } from '@astro-soul/ui';
import { useId } from 'react';
import type { Me, SolarStatus } from '../../api';
import { formatDate } from '../../i18n/format';
import { ru } from '../../i18n/ru';
import { reportOpenFor, useReportAccess } from '../../lib/reportAccess';
import { readableLocalWording } from './yearBorders';
import styles from './SolarEntry.module.css';

const copy = ru.solar;

/** What this session knows of the year without opening it: enough for the entry to tell its state. */
export interface SolarMemory {
  solarId: string;
  status: SolarStatus;
  progress: number | null;
  /** The borders of the year in the server's words (`return_local`), when it has sent them. */
  localStart: string | null;
  /** `solar_year_start`, the server's UTC moment; read as a calendar date only. */
  yearStart: string;
}

export interface SolarEntryProps {
  me: Me;
  chartId: string | null;
  /** The year of this chart this session has seen; null when it has seen none. */
  solar: SolarMemory | null;
  /** Opens the year that exists. */
  onOpen: () => void;
  /** Opens the year screen, which orders a new year at once. */
  onBuild: () => void;
  onBuildChart?: () => void;
}

/**
 * The calendar date of a year border: the server's own wording when it is a wording for people, and the day
 * of the UTC moment otherwise — never a machine string on the card (round 49), and never the device's clock.
 */
const dateOf = (memory: SolarMemory): string =>
  readableLocalWording(memory.localStart) ?? formatDate(memory.yearStart.slice(0, 10));

/**
 * The one way into the map of the year: a card in the cabinet, beside compatibility.
 *
 * It is always there, and it always says what it can do right now — build the year, show it being built,
 * open it, or, with no right to a report, say the year is unavailable. There is no price anywhere in the
 * card: the catalogue has none for the year, and a card that invented one would be selling a thing the
 * server does not know how to take money for.
 */
export function SolarEntry({ me, chartId, solar, onOpen, onBuild, onBuildChart }: SolarEntryProps) {
  const headingId = useId();
  const access = useReportAccess(me);
  const open = reportOpenFor(access, chartId);

  let status: string;
  let note: string | null = null;
  let action: { label: string; onClick: () => void } | null = null;

  if (access.status === 'unknown') {
    // Not «доступно»: the server has not said. The card says so and offers nothing to buy.
    status = copy.entryUnknownAccess;
    note = copy.entryUnknownAccessText;
  } else if (chartId === null) {
    status = copy.entryNoChart;
    note = copy.entryNoChartText;
    if (onBuildChart !== undefined) action = { label: copy.buildChart, onClick: onBuildChart };
  } else if (!open) {
    // A right bought for another chart is not a right for this one, and neither is a spent grant.
    status = copy.entryNoAccess;
    note = copy.entryNoAccessText;
  } else if (solar === null) {
    status = copy.entryLead;
    // The card does not know whether the year exists — the server keeps one year per solar year, and the
    // same tap opens an existing one. So it promises nothing about the year being absent.
    note = copy.entryMaybeExists;
    action = { label: copy.entryBuild, onClick: onBuild };
  } else if (solar.status === 'pending') {
    status = copy.entryBuilding(solar.progress ?? 0);
    action = { label: copy.entryOpen, onClick: onOpen };
  } else if (solar.status === 'ready') {
    status = dateOf(solar);
    action = { label: copy.entryOpen, onClick: onOpen };
  } else {
    status = copy.entryFailed;
    action = { label: copy.entryBuild, onClick: onBuild };
  }

  return (
    <Card labelledBy={headingId} className={styles.entry}>
      <h2 id={headingId} className={styles.title}>
        {copy.entryTitle}
      </h2>
      <p className={styles.status}>{status}</p>
      {action !== null && <Button onClick={action.onClick}>{action.label}</Button>}
      {note !== null && <p className={styles.note}>{note}</p>}
    </Card>
  );
}
