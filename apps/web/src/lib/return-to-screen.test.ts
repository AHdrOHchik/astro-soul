import { afterEach, describe, expect, it, vi } from 'vitest';
import { onReturnToScreen } from './return-to-screen';

/** Round 51: coming back to the app is a reason to ask again, and a listener is dropped on the way out. */
describe('onReturnToScreen', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls back when the app becomes visible again', () => {
    const callback = vi.fn();
    const stop = onReturnToScreen(callback);

    document.dispatchEvent(new Event('visibilitychange'));

    expect(callback).toHaveBeenCalledTimes(1);
    stop();
  });

  it('calls back when the window takes focus', () => {
    const callback = vi.fn();
    const stop = onReturnToScreen(callback);

    window.dispatchEvent(new Event('focus'));

    expect(callback).toHaveBeenCalledTimes(1);
    stop();
  });

  it('says nothing while the app is hidden', () => {
    const callback = vi.fn();
    const stop = onReturnToScreen(callback);
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    document.dispatchEvent(new Event('visibilitychange'));

    expect(callback).not.toHaveBeenCalled();
    hidden.mockRestore();
    stop();
  });

  it('stops listening when the screen is gone', () => {
    const callback = vi.fn();
    onReturnToScreen(callback)();

    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));

    expect(callback).not.toHaveBeenCalled();
  });
});
