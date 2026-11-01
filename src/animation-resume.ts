/**
 * iOS can resume an installed app with its CSS animations still frozen on the
 * frame they had when the app went to the background. The page looks alive and
 * state updates still arrive, but an infinite status indicator such as the
 * running ring in the session list stops turning. WebKit reports the animation
 * as running, so this cannot be detected from the animation itself.
 *
 * Disabling the indicator animations for one committed style flush and then
 * re-enabling them starts every declaration from zero, which is the reliable
 * way to wake them up. Only status indicators are listed in the stylesheet:
 * replaying an entrance animation would look like the content arrived twice.
 */
const RESTART_KEY = 'animationsRestart';

export interface AnimationRestartRoot {
  dataset: { [key: string]: string | undefined };
  getBoundingClientRect: () => unknown;
}

/** Restart the indicator animations on the document element once. */
export function restartRunningAnimations(root: AnimationRestartRoot): void {
  root.dataset[RESTART_KEY] = '';
  // Reading layout commits the disabled declarations before the attribute is
  // lifted; without it the two style writes would coalesce into one.
  root.getBoundingClientRect();
  delete root.dataset[RESTART_KEY];
}

/** Wake frozen indicators whenever the app returns to the foreground. */
export function installAnimationResume(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  let frame = 0;
  const restart = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      restartRunningAnimations(document.documentElement);
    });
  };
  const onVisibility = () => { if (document.visibilityState === 'visible') restart(); };
  document.addEventListener('visibilitychange', onVisibility);
  // Restoring from the back/forward cache does not always fire visibilitychange.
  window.addEventListener('pageshow', restart);
  return () => {
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', restart);
  };
}
