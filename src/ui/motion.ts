type Bezier = readonly [number, number, number, number];

export const MOTION_EASE = {
  pane: [.32, .72, 0, 1],
  out: [.22, 1, .36, 1],
  pop: [.2, .8, .2, 1],
} as const satisfies Record<string, Bezier>;

export const MOTION_DURATION = {
  pane: 0.42, // seconds: the motion library consumes this directly
  sheet: 0.34,
  base: 0.16,
  slow: 0.18,
  fast: 0.12,
} as const;

export const cssEase = (curve: Bezier) => `cubic-bezier(${curve.join(',')})`;
export const PANE_SETTLE_MS = MOTION_DURATION.pane * 1000 + 40;
