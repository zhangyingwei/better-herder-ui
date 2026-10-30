import { useState } from 'react';
import { applyTextSize, loadTextSize, saveTextSize, TEXT_SIZE_OPTIONS, type TextScope, type TextSize } from '../text-size';
import './settings.css';

type ControlProps = {
  scope: TextScope;
  label: string;
  hint: string;
};

function TextSizeControl({ scope, label, hint }: ControlProps) {
  const [value, setValue] = useState<TextSize>(() => loadTextSize(scope));

  function choose(next: TextSize) {
    setValue(next);
    saveTextSize(scope, next);
    applyTextSize(scope, next);
  }

  return <div className="settings-text-size">
    <span className="settings-row-copy">
      <strong>{label}</strong>
      <small>{hint}</small>
    </span>
    <div className="settings-segmented" role="radiogroup" aria-label={`${label}文字大小`}>
      {TEXT_SIZE_OPTIONS.map(option => <label
        key={option.value}
        className={`settings-segment${value === option.value ? ' is-selected' : ''}`}
      >
        <input
          type="radio"
          name={`text-size-${scope}`}
          value={option.value}
          checked={value === option.value}
          onChange={() => choose(option.value)}
        />
        <span>{option.label}</span>
      </label>)}
    </div>
  </div>;
}

/**
 * Two independent dimensions, like Codex's separate UI and code font sizes:
 * phones often want large chat text while the denser workbench chrome stays
 * compact. The preview uses the conversation scale so the choice is visible
 * even though the chat itself is behind the settings sheet.
 */
export function TextSizeSettings() {
  return <>
    <div className="settings-text-preview" aria-hidden="true">
      <div className="settings-text-preview-head"><span>预览</span><span>对话与输入</span></div>
      <p className="settings-text-preview-body">这版已经跑通了，我把测试结果和改动清单整理在下面。</p>
      <p className="settings-text-preview-tool"><strong>运行测试</strong><span>通过</span></p>
    </div>
    <div className="settings-card settings-text-sizes">
      <TextSizeControl scope="conversation" label="对话与输入" hint="消息正文、代码块与输入框" />
      <TextSizeControl scope="ui" label="工作台" hint="侧栏、顶栏、右栏工具与设置页" />
    </div>
    <p className="settings-footnote">代码块与终端输出跟随「对话与输入」。字号只保存在当前设备，不会同步到其他设备。</p>
  </>;
}
