/** The capsule only ever points at your own messages: those are the anchor when reading a reply. */
const isMine = (message: { role: string }) => message.role === 'user';

/**
 * Which message the floating capsule should point at.
 *
 * `firstVisible` is the index of the first message whose bottom is below the scroll viewport top,
 * so everything before it is out of sight above. A user message that is on screen already answers
 * the question, and the capsule stays away while it is visible.
 */
export function capsuleIndex(messages: { role: string }[], firstVisible: number, userVisible: boolean): number | null {
  if (userVisible) return null;
  for (let index = Math.min(firstVisible - 1, messages.length - 1); index >= 0; index -= 1) {
    if (isMine(messages[index])) return index;
  }
  return null;
}
