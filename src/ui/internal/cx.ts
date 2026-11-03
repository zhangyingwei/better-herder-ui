/** Join class names, dropping falsey parts. Internal to src/ui. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
