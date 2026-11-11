/**
 * The phone / iPad-portrait conversation strip keeps one of two layouts:
 *
 * - `normal`: every tab shows its title at a fixed width; the current one is
 *   wider. Used whenever the whole row fits in the strip.
 * - `compact`: the other tabs collapse to a mark + tone dot and overlap like a
 *   deck, so the current conversation keeps its title while more tabs fit.
 *
 * The widths are mirrored in `session-rail.css`; keep the two in step.
 */
export const RAIL_TAB = {
  phone: { active: 168, inactive: 100, compact: 54 },
  tablet: { active: 190, inactive: 128, compact: 58 },
} as const;

/** The left padding of the scroll row; the measurement subtracts it. */
export const RAIL_TAB_PADDING = 8;

/**
 * Whether the tabs must collapse. `available` is the scroll row's content
 * width, excluding its left padding.
 */
export function railTabsCompact(input: { count: number; available: number; tablet: boolean }): boolean {
  if (input.count <= 1 || input.available <= 0) return false;
  const sizes = input.tablet ? RAIL_TAB.tablet : RAIL_TAB.phone;
  const needed = sizes.active + (input.count - 1) * sizes.inactive;
  return needed > input.available;
}
