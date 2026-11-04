import { useRef } from 'react';
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';
import { Button } from './button';
import { Overlay } from './overlay';

/**
 * Destructive confirmations. The DOM order is the caller's order — usually
 * [cancel, dangerous]. Desktop renders compact right-aligned buttons; phones
 * keep the same order as two side-by-side iOS action rows.
 */

export interface AlertAction {
  label: string;
  tone?: 'default' | 'cancel' | 'destructive';
  onSelect: () => void;
  disabled?: boolean;
  busy?: boolean;
}

export type AlertDialogProps = Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children' | 'className' | 'style' | 'role' | 'aria-modal' | 'aria-labelledby' | 'aria-label' | 'draggable'> & {
  open: boolean;
  title: string;
  message: ReactNode;
  /** DOM order, usually [cancel, dangerous]. */
  actions: readonly AlertAction[];
  onClose: () => void;
  dismissible?: boolean;
  mobile?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Extra data-* attributes are forwarded to the surface root. */
  [key: `data-${string}`]: unknown;
};

export function AlertDialog({ open, title, message, actions, onClose, dismissible, mobile, className, style, ...rest }: AlertDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Overlay
      {...rest}
      open={open}
      presentation="alert"
      title={title}
      description={message}
      onClose={onClose}
      dismissible={dismissible}
      mobile={mobile}
      className={className}
      style={style}
      navAction="none"
      initialFocus="auto"
      // The safe choice holds the keyboard until the user answers.
      initialFocusRef={cancelRef}
      footer={
        <div className="ui-overlay-actions">
          {actions.map(action => (
            <Button
              key={action.label}
              ref={action.tone === 'cancel' ? cancelRef : undefined}
              variant={action.tone === 'destructive' ? 'danger' : action.tone === 'cancel' ? 'secondary' : 'primary'}
              size="lg"
              block
              loading={action.busy}
              disabled={action.disabled}
              onClick={action.onSelect}
            >{action.label}</Button>
          ))}
        </div>
      }
    />
  );
}
