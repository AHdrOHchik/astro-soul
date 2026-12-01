import { render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Api } from '../api';
import { apiError, cataloguePlans, fakeApi, setupUser } from '../test/fixtures';
import { usePlans } from './usePlans';

/**
 * One price list for the whole app (round 48). These are the rules the screens rely on: a question is asked once
 * per screen visit, a second screen joins it, a cancelled answer changes nothing, and a failure keeps the retry.
 */

function Probe({ api }: { api: Pick<Api, 'getPlans'> }) {
  const plans = usePlans(api);
  const answer = plans.plans === null
    ? plans.loading
      ? 'loading'
      : plans.unauthorized
        ? 'unauthorized'
        : plans.failed
          ? 'failed'
          : 'idle'
    : `plans:${plans.plans.map((plan) => `${plan.plan_code}=${String(plan.stars)}`).join(',')}`;
  return (
    <div>
      <p role="status">{answer}</p>
      <button type="button" onClick={plans.retry}>
        retry
      </button>
    </div>
  );
}

describe('usePlans', () => {
  it('asks once for two screens in StrictMode and shows the server answer', async () => {
    const api = fakeApi();

    render(
      <StrictMode>
        <Probe api={api} />
        <Probe api={api} />
      </StrictMode>,
    );

    expect(await screen.findAllByText(new RegExp(`plans:.*one_149=${String(cataloguePlans[0]?.stars)}`))).toHaveLength(2);
    // A double mount is not a second question: the answer is the session's.
    expect(api.getPlans).toHaveBeenCalledTimes(1);
  });

  it('answers no question with an empty list when the request was cancelled', async () => {
    const api = fakeApi();
    api.getPlans.mockRejectedValue(new DOMException('Aborted', 'AbortError'));

    render(<Probe api={api} />);

    await waitFor(() => {
      expect(api.getPlans).toHaveBeenCalledTimes(1);
    });
    // Not «no tariffs»: the answer never arrived, so the screen keeps waiting.
    expect(screen.getByRole('status')).toHaveTextContent('loading');
    expect(screen.getByRole('status')).not.toHaveTextContent('plans:');
  });

  it('keeps the answer it has when a later request is cancelled', async () => {
    const api = fakeApi();
    api.getPlans.mockResolvedValueOnce(cataloguePlans).mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
    const first = render(<Probe api={api} />);

    expect(await screen.findByText(/plans:/)).toBeInTheDocument();
    first.unmount();
    // A screen that mounts again asks again, and shows what it already knows meanwhile.
    render(<Probe api={api} />);

    await waitFor(() => {
      expect(api.getPlans).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole('status')).toHaveTextContent('one_149');
  });

  it('says the request failed, then asks again on retry', async () => {
    const user = setupUser();
    const api = fakeApi();
    api.getPlans.mockRejectedValueOnce(apiError('INTERNAL', { status: 500 })).mockResolvedValueOnce(cataloguePlans);
    render(<Probe api={api} />);

    expect(await screen.findByText('failed')).toBeInTheDocument();
    expect(api.getPlans).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'retry' }));

    expect(await screen.findByText(/plans:/)).toBeInTheDocument();
    expect(api.getPlans).toHaveBeenCalledTimes(2);
  });

  it('does not ask at all where the price is not needed', () => {
    const api = fakeApi();
    function Gated() {
      const plans = usePlans(api, { enabled: false });
      return <p role="status">{plans.plans === null && !plans.loading ? 'not asked' : 'asked'}</p>;
    }
    render(<Gated />);

    expect(screen.getByRole('status')).toHaveTextContent('not asked');
    expect(api.getPlans).not.toHaveBeenCalled();
  });

  it('tells an expired session apart from a failure', async () => {
    const api = fakeApi();
    api.getPlans.mockRejectedValue(apiError('UNAUTHORIZED', { status: 401 }));
    render(<Probe api={api} />);

    expect(await screen.findByText('unauthorized')).toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent('failed');
  });

  it('reports no prices at all when the server answered with an empty list', async () => {
    const api = fakeApi();
    api.getPlans.mockResolvedValue([]);
    render(<Probe api={api} />);

    // An answer that is an empty list is an answer: the caller can say «temporarily unavailable» and offer a retry.
    expect(await screen.findByText('plans:')).toBeInTheDocument();
  });

  it('forgets an empty answer, so the next screen waits for the server instead of reading «цены нет»', async () => {
    const api = fakeApi();
    api.getPlans.mockResolvedValueOnce([]).mockResolvedValueOnce(cataloguePlans);
    const first = render(<Probe api={api} />);

    // The screen that asked sees the empty answer it got: a price list can be empty for a moment.
    expect(await screen.findByText('plans:')).toBeInTheDocument();
    first.unmount();

    render(<Probe api={api} />);
    // The next screen does not inherit it: nothing is said about the prices until the server answers again.
    expect(screen.getByRole('status')).toHaveTextContent('loading');
    expect(screen.getByRole('status')).not.toHaveTextContent('plans:');

    expect(await screen.findByText(new RegExp(`plans:.*one_149=${String(cataloguePlans[0]?.stars)}`))).toBeInTheDocument();
    expect(api.getPlans).toHaveBeenCalledTimes(2);
  });

  it('does not hand a failure to a screen that has not asked', async () => {
    const api = fakeApi();
    api.getPlans.mockRejectedValueOnce(apiError('INTERNAL', { status: 500 }));
    const first = render(<Probe api={api} />);

    expect(await screen.findByText('failed')).toBeInTheDocument();
    first.unmount();

    // A screen that does not need the price must not learn about a failure it did not cause.
    function Idle() {
      const plans = usePlans(api, { enabled: false });
      return <p role="status">{plans.plans === null && !plans.loading ? (plans.failed ? 'failed' : 'not asked') : 'asked'}</p>;
    }
    render(<Idle />);

    expect(screen.getByRole('status')).toHaveTextContent('not asked');
  });

  it('asks again when the person comes back to the app', async () => {
    const api = fakeApi();
    render(<Probe api={api} />);
    expect(await screen.findByText(/plans:/)).toBeInTheDocument();
    expect(api.getPlans).toHaveBeenCalledTimes(1);

    // The mini-app was hidden and is back: the price of before the departure is worth asking again.
    window.dispatchEvent(new Event('focus'));

    await waitFor(() => {
      expect(api.getPlans).toHaveBeenCalledTimes(2);
    });
  });

  it('survives a screen that leaves while the answer is on its way', async () => {
    const api = fakeApi();
    let resolve: (plans: typeof cataloguePlans) => void = () => undefined;
    api.getPlans.mockReturnValue(new Promise((done) => {
      resolve = done;
    }));
    const first = render(<Probe api={api} />);
    await waitFor(() => {
      expect(api.getPlans).toHaveBeenCalledTimes(1);
    });
    first.unmount();
    // The question belongs to the session, not to the screen: the answer arrives, and the next screen gets it
    // without asking a second time — no request was cancelled because a screen went away.
    resolve(cataloguePlans);
    render(<Probe api={api} />);
    expect(await screen.findByText(/plans:/)).toBeInTheDocument();
    expect(api.getPlans).toHaveBeenCalledTimes(1);
  });

  it('says nothing about the prices when the failure is not about them', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const api = fakeApi();
    api.getPlans.mockRejectedValue(new TypeError('boom'));
    render(<Probe api={api} />);

    expect(await screen.findByText('failed')).toBeInTheDocument();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
