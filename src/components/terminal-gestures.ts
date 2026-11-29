import { TerminalLineAccumulator, TerminalTouchTracker, terminalMomentumStep } from '../terminal-scroll';
import { terminalGeometry } from './terminal-geometry';

interface GestureOptions {
  scroll(lines: number, position: { column: number; row: number }): void;
  cancelPending(direction?: number): void;
  viewportRows(): number;
}

/** Handle mirror gestures before Ghostty can scroll its unrelated local buffer. */
export function installTerminalGestures(stage: HTMLElement, options: GestureOptions) {
  const accumulator = new TerminalLineAccumulator();
  const touch = new TerminalTouchTracker();
  let tracking = false;
  let consumedTouch = false;
  let position = { column: 1, row: 1 };
  let momentumFrame = 0;
  let speed = 0;
  const host = () => stage.querySelector<HTMLElement>('.terminal-pane-host');
  const isControl = (event: Event) => event.target instanceof Element
    && Boolean(event.target.closest('button, a, .terminal-pane-notice'));

  function stopMomentum(direction?: number) {
    if (direction !== undefined && Math.sign(direction) !== Math.sign(speed)) return;
    if (momentumFrame) cancelAnimationFrame(momentumFrame);
    momentumFrame = 0;
    speed = 0;
  }

  function cancel() {
    stopMomentum();
    touch.finish(performance.now(), true);
    tracking = false;
    accumulator.reset();
    options.cancelPending();
  }

  function move(delta: number, mode: number, x?: number, y?: number) {
    const target = host();
    const geometry = terminalGeometry(target);
    if (!geometry || !target) return;
    if (x !== undefined && y !== undefined && geometry.decided) {
      const box = target.getBoundingClientRect();
      const cell = geometry.cellAt(x - box.left, y - box.top);
      position = { column: cell.col + 1, row: cell.row + 1 };
    }
    const lines = accumulator.add(delta, mode, geometry.metrics.height, geometry.decided?.rows ?? options.viewportRows());
    if (lines) options.scroll(lines, position);
  }

  function startMomentum(initial: number) {
    stopMomentum();
    if (Math.abs(initial) < 0.35 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    speed = initial;
    let previousAt = performance.now();
    let distance = 0;
    const limit = Math.max(240, stage.clientHeight * 2);
    const tick = (at: number) => {
      momentumFrame = 0;
      const elapsed = at - previousAt;
      previousAt = at;
      // A suspended iOS/PWA animation must not jump on returning to the page.
      if (elapsed > 100 || document.hidden) { stopMomentum(); return; }
      const step = terminalMomentumStep(speed, elapsed);
      speed = step.velocity;
      const pixels = Math.sign(step.pixels) * Math.min(Math.abs(step.pixels), limit - distance);
      distance += Math.abs(pixels);
      move(pixels, 0);
      if (Math.abs(speed) >= 0.04 && distance < limit) momentumFrame = requestAnimationFrame(tick);
      else speed = 0;
    };
    momentumFrame = requestAnimationFrame(tick);
  }

  function onWheel(event: WheelEvent) {
    if (event.ctrlKey || isControl(event) || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    event.stopPropagation();
    if (momentumFrame) { stopMomentum(); options.cancelPending(); }
    move(event.deltaY, event.deltaMode, event.clientX, event.clientY);
  }

  function onTouchStart(event: TouchEvent) {
    cancel();
    if (isControl(event) || event.touches.length !== 1) return;
    const point = event.touches[0]!;
    consumedTouch = false;
    tracking = true;
    touch.start(point.clientX, point.clientY, performance.now());
  }

  function onTouchMove(event: TouchEvent) {
    if (!tracking) return;
    if (event.touches.length !== 1) { cancel(); return; }
    const point = event.touches[0]!;
    const motion = touch.move(point.clientX, point.clientY, performance.now());
    if (!motion.claimed) return;
    consumedTouch = true;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    move(motion.pixels, 0, point.clientX, point.clientY);
  }

  function finishTouch(event: TouchEvent) {
    if (consumedTouch) {
      // The canvas focuses the hidden textarea at the target: stop it in capture.
      event.stopPropagation();
      if (event.cancelable) event.preventDefault();
    }
    const cancelled = event.type === 'touchcancel';
    const motion = touch.finish(performance.now(), cancelled);
    tracking = false;
    consumedTouch = false;
    if (cancelled) cancel();
    else if (motion.consumed) startMomentum(motion.velocity);
  }

  const onVisibility = () => { if (document.hidden) cancel(); };
  stage.addEventListener('wheel', onWheel, { passive: false, capture: true });
  stage.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
  stage.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  stage.addEventListener('touchend', finishTouch, { passive: false, capture: true });
  stage.addEventListener('touchcancel', finishTouch, { passive: false, capture: true });
  stage.addEventListener('pointerdown', cancel, { capture: true });
  stage.addEventListener('keydown', cancel, { capture: true });
  document.addEventListener('visibilitychange', onVisibility);

  return {
    cancel,
    stopAtBoundary(direction: number) {
      stopMomentum(direction);
      accumulator.discard(direction);
      options.cancelPending(direction);
    },
    dispose() {
      cancel();
      stage.removeEventListener('wheel', onWheel, true);
      stage.removeEventListener('touchstart', onTouchStart, true);
      stage.removeEventListener('touchmove', onTouchMove, true);
      stage.removeEventListener('touchend', finishTouch, true);
      stage.removeEventListener('touchcancel', finishTouch, true);
      stage.removeEventListener('pointerdown', cancel, true);
      stage.removeEventListener('keydown', cancel, true);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
