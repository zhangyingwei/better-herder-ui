import { Switch } from '../ui';
import './settings.css';

type Props = {
  keepKeyboardOpen: boolean;
  onChange: (value: boolean) => void;
};

/** Per-device phone preference: keep the keyboard up after a message is sent. */
export function InputSettings({ keepKeyboardOpen, onChange }: Props) {
  return <div className="settings-card">
    <Switch
      checked={keepKeyboardOpen}
      onCheckedChange={onChange}
      label="发送后保持键盘打开"
      description={keepKeyboardOpen ? '可以连续发送下一条' : '发送后收起键盘'}
      className="settings-row settings-switch-row"
    />
  </div>;
}
