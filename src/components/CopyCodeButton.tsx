import { useEffect, useRef, useState } from 'react';
import { Icon } from '../ui';

/** Copies the fenced block in place; the button itself reports the outcome. */
export function CopyCodeButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
  async function copy() {
    let next: 'copied' | 'failed';
    try {
      await navigator.clipboard.writeText(text);
      next = 'copied';
    } catch {
      next = 'failed';
    }
    setState(next);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setState('idle'), 2000);
  }
  const label = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制';
  return <button type="button" className={`cv-code-copy is-${state}`} aria-live="polite" onClick={() => void copy()}>
    {state === 'copied' && <Icon name="check" />}
    <span>{label}</span>
  </button>;
}
