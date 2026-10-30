import './settings.css';

type Props = {
  keepKeyboardOpen: boolean;
  onChange: (value: boolean) => void;
};

/** Per-device phone preference: keep the keyboard up after a message is sent. */
export function InputSettings({ keepKeyboardOpen, onChange }: Props) {
  return <div className="settings-card">
    <button
      type="button"
      role="switch"
      aria-checked={keepKeyboardOpen}
      className={`settings-row settings-switch-row${keepKeyboardOpen ? ' is-on' : ''}`}
      onClick={() => onChange(!keepKeyboardOpen)}
    >
      <span className="settings-row-copy">
        <strong>发送后保持键盘打开</strong>
        <small>{keepKeyboardOpen ? '可以连续发送下一条' : '发送后收起键盘'}</small>
      </span>
      <span className="settings-switch" aria-hidden="true"><i /></span>
    </button>
  </div>;
}
