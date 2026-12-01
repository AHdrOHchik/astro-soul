import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Me, Solar } from '../../api';
import { ru } from '../../i18n/ru';
import { chart, meAllAccess, SOLAR_ID, solarPending, solarReady } from '../../test/fixtures';
import { SolarEntry, type SolarEntryProps, type SolarMemory } from './SolarEntry';

const copy = ru.solar;

const memoryOf = (solar: Solar): SolarMemory => ({
  solarId: solar.solar_id,
  status: solar.status,
  progress: solar.progress,
  localStart: solar.return_local,
  yearStart: solar.solar_year_start,
});

function setup(props: Partial<SolarEntryProps> = {}) {
  const onOpen = vi.fn();
  const onBuild = vi.fn();
  const onBuildChart = vi.fn();
  const view = render(
    <SolarEntry
      me={meAllAccess}
      chartId={chart.chart_id}
      solar={null}
      onOpen={onOpen}
      onBuild={onBuild}
      onBuildChart={onBuildChart}
      {...props}
    />,
  );
  return { onOpen, onBuild, onBuildChart, ...view };
}

/**
 * The one way into the year, and the one place the app tells the reader whether it can be built
 * (round 49). The card is never absent: a state it cannot open into is a state it explains.
 */
describe('SolarEntry: the way into the year', () => {
  it('offers to build the year when the right is open and no year is known', () => {
    const { onBuild } = setup();
    onBuild.mockClear();

    expect(screen.getByRole('heading', { name: copy.entryTitle })).toBeInTheDocument();
    expect(screen.getByText(copy.entryLead)).toBeInTheDocument();
    screen.getByRole('button', { name: copy.entryBuild }).click();
    expect(onBuild).toHaveBeenCalledTimes(1);
  });

  it('promises nothing about a year being absent, and says the existing one opens by the same tap', () => {
    setup();

    // The screen does not know whether a year exists — the server keeps one year per solar year — so the
    // card says what the tap will do, and not that there is no year.
    const button = screen.getByRole('button', { name: copy.entryBuild });
    const note = screen.getByText(copy.entryMaybeExists);
    expect(note).toBeInTheDocument();
    // The line about the tap goes under it: the note follows the button in the document.
    expect(button.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the build of the year with its progress, and opens it', () => {
    const { onOpen } = setup({ solar: memoryOf(solarPending) });
    onOpen.mockClear();

    expect(screen.getByText(copy.entryBuilding(20))).toBeInTheDocument();
    screen.getByRole('button', { name: copy.entryOpen }).click();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('shows the day the year begins once it is ready, in the words of the server', () => {
    setup({ solar: memoryOf(solarReady) });

    // The server's own local wording, not a date recomputed from the UTC moment.
    expect(screen.getByText(solarReady.return_local ?? '')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy.entryOpen })).toBeInTheDocument();
  });

  it('says the year is unavailable when the server reports no right, and offers nothing to buy', () => {
    const me: Me = { ...meAllAccess, report_access: { available: false, source: null, expires_at: null, chart_id: null } };
    setup({ me });

    expect(screen.getByText(copy.entryNoAccess)).toBeInTheDocument();
    expect(screen.getByText(copy.entryNoAccessText)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/₽|звёзд|купить/i)).not.toBeInTheDocument();
  });

  it('says the access could not be determined when report_access is missing, and does not say it is available', () => {
    const me: Me = { ...meAllAccess, report_access: undefined };
    setup({ me });

    expect(screen.getByText(copy.entryUnknownAccess)).toBeInTheDocument();
    expect(screen.getByText(copy.entryUnknownAccessText)).toBeInTheDocument();
    expect(screen.queryByText(copy.entryNoAccess)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('asks for a chart first when there is none, because the year is counted from it', () => {
    const { onBuildChart } = setup({ chartId: null });
    onBuildChart.mockClear();

    expect(screen.getByText(copy.entryNoChart)).toBeInTheDocument();
    screen.getByRole('button', { name: copy.buildChart }).click();
    expect(onBuildChart).toHaveBeenCalledTimes(1);
  });

  it('offers the build again after a failed year: the right came back with the failure', () => {
    const { onBuild } = setup({ solar: { ...memoryOf(solarReady), status: 'failed', localStart: null } });
    onBuild.mockClear();

    expect(screen.getByText(copy.entryFailed)).toBeInTheDocument();
    screen.getByRole('button', { name: copy.entryBuild }).click();
    expect(onBuild).toHaveBeenCalledTimes(1);
  });

  it('keeps a machine wording off the card, and shows the day of the moment instead', () => {
    // A server that ever sends an ISO moment in `return_local` must not put it on the card: it is not a date.
    setup({ solar: { ...memoryOf(solarReady), localStart: '2026-05-17T04:12:00Z' } });

    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}T/u)).not.toBeInTheDocument();
    expect(screen.getByText('17 мая 2026 г.')).toBeInTheDocument();
  });

  it('is the same year the screen named, whatever the id of it is', () => {
    setup({ solar: { solarId: SOLAR_ID, status: 'ready', progress: 100, localStart: null, yearStart: '2026-05-17T04:12:00Z' } });

    // Without the server's local wording the card reads the calendar date of the moment, and only that.
    expect(screen.getByText('17 мая 2026 г.')).toBeInTheDocument();
  });
});
