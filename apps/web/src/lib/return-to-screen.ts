/**
 * Calls back every time the person comes back to the screen: the app became visible again, or the window took
 * focus.
 *
 * Round 51: an answer written once per session kept standing for a screen the person had left and come back
 * to, so the screen showed «Всего: 0» and «нет цены» until the mini-app was restarted. What was true a minute
 * ago is worth asking again on the way back — the server is the one who knows.
 */
export function onReturnToScreen(callback: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined;
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') callback();
  };
  const onFocus = () => {
    callback();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onFocus);
  };
}
