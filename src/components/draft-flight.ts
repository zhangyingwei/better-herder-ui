export type FlightRect = { left: number; top: number; width: number; height: number };
export type DraftFlight = { retarget(rect: FlightRect, onLand?: () => void): void; cancel(): void };

export const flightRect = (element: Element): FlightRect => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
};

/** Travel is eased in both ends: it leaves its origin, then slows into the landing point. */
const ease = (t: number) => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** A shallow arc keeps the copy from sliding between two points. */
const bow = 16;
const travelTime = (distance: number) => clamp(distance * .7, 180, 360);
/** Fade starts here; the bubble it lands on is revealed at the same point. */
const fadeAt = .85;
const samples = 18;

/** The path is sampled so the whole flight can run on the compositor instead of the main thread. */
function keyframes(fromX: number, fromY: number, toX: number, toY: number): Keyframe[] {
  const frames: Keyframe[] = [];
  for (let index = 0; index <= samples; index += 1) {
    const t = index / samples;
    const e = ease(t);
    frames.push({
      offset: t,
      transform: `translate3d(${fromX + (toX - fromX) * e}px, ${fromY + (toY - fromY) * e - Math.sin(Math.PI * e) * bow}px, 0)`,
      opacity: t < fadeAt ? 1 : Math.max(0, 1 - (t - fadeAt) / (1 - fadeAt)),
    });
  }
  return frames;
}

/** The element's current on-screen offset, so an interrupted flight continues from where it is. */
function currentPoint(node: HTMLElement): { x: number; y: number } {
  const match = getComputedStyle(node).transform.match(/matrix(3d)?\(([^)]+)\)/);
  if (!match) return { x: 0, y: 0 };
  const values = match[2].split(',').map(Number);
  return match[1] ? { x: values[12] ?? 0, y: values[13] ?? 0 } : { x: values[4] ?? 0, y: values[5] ?? 0 };
}

/**
 * A copy of the draft that can be sent to several landing points in turn: the queue first,
 * then the message it became. It waits at its origin until retargeted; if that never happens
 * it fades out on its own so nothing is left floating.
 */
export function startDraftFlight({ text, origin, onDone }: {
  text: string;
  origin: FlightRect;
  onDone: () => void;
}): DraftFlight | null {
  if (typeof document === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const node = document.createElement('div');
  node.className = 'cv-flight';
  node.setAttribute('aria-hidden', 'true');
  node.textContent = text;
  document.body.appendChild(node);
  const measured = node.getBoundingClientRect();
  const style = getComputedStyle(node);
  const width = measured.width;
  const height = measured.height;
  let fromX = origin.left - parseFloat(style.paddingLeft);
  let fromY = origin.top - parseFloat(style.paddingTop);
  let animation: Animation | undefined;
  let landTimer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  let landed = false;
  let onLand: (() => void) | undefined;
  node.style.width = `${width}px`;
  node.style.maxHeight = `${height}px`;
  node.style.transform = `translate3d(${fromX}px, ${fromY}px, 0)`;
  // The paper tone surfaces after the text starts moving, so the first frame still reads as plain text.
  node.animate([{ backgroundColor: 'rgba(243, 243, 240, 0)', borderRadius: '6px' }, { backgroundColor: 'rgb(243, 243, 240)', borderRadius: '18px' }], { duration: 140, fill: 'forwards' });
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(landTimer);
    clearTimeout(waiting);
    animation?.cancel();
    node.remove();
    onDone();
  };
  const waiting = setTimeout(() => { if (!animation) finish(); }, 320);
  return {
    retarget(rect, land) {
      if (done) { land?.(); return; }
      onLand = land;
      landed = false;
      if (animation) {
        const point = currentPoint(node);
        animation.cancel();
        fromX = point.x;
        fromY = point.y;
      }
      node.style.transform = `translate3d(${fromX}px, ${fromY}px, 0)`;
      node.style.opacity = '1';
      const toX = rect.left;
      const toY = rect.top;
      const duration = travelTime(Math.hypot(toX - fromX, toY - fromY));
      clearTimeout(landTimer);
      animation = node.animate(keyframes(fromX, fromY, toX, toY), { duration, easing: 'linear', fill: 'forwards' });
      animation.onfinish = finish;
      landTimer = setTimeout(() => { if (!done && !landed) { landed = true; onLand?.(); } }, duration * fadeAt);
    },
    cancel: finish,
  };
}
