import { useState, type ReactNode } from 'react';
import { useIsMobile } from '../modal';
import type { AgentCapability } from '../../shared/types';
import { PreviewScopeSettings } from './PreviewScopeSettings';
import { AccessSettings } from './AccessSettings';
import { EmptyState } from './EmptyState';
import { NotificationSettings } from './NotificationSettings';
import { PwaSettings } from './PwaSettings';
import { WakeLockSettings } from './WakeLockSettings';
import { InputSettings } from './InputSettings';
import { TextSizeSettings } from './TextSizeSettings';
import './settings.css';

type IconName = 'globe' | 'file' | 'bell' | 'window' | 'link' | 'type' | 'refresh' | 'check' | 'close' | 'lock';

function SettingsGlyph({ name, size = 16 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, ReactNode> = {
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.6 2.5 4 5.6 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.6-4-9s1.4-6.5 4-9Z" /></>,
    file: <><path d="M6 3h7l5 5v13H6Z" /><path d="M13 3v5h5" /></>,
    bell: <><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>,
    window: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M3 8h18" /></>,
    link: <><path d="M10.5 13.5a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M13.5 10.5a4 4 0 0 0-5.7 0l-2.3 2.3a4 4 0 0 0 5.7 5.7l1-1" /></>,
    type: <><path d="M4 7V4h16v3" /><path d="M12 4v16" /><path d="M8.5 20h7" /></>,
    refresh: <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    lock: <><path d="M7 10V8a5 5 0 0 1 10 0v2" /><rect x="5" y="10" width="14" height="10" rx="2.5" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

type Props = {
  connected: boolean;
  capabilities: AgentCapability[];
  runningCount: number;
  refreshing: boolean;
  onRefresh: () => void;
  keepKeyboardOpen: boolean;
  onKeepKeyboardChange: (value: boolean) => void;
};

/**
 * Settings follows each platform's native structure: a source-list sidebar on
 * the desktop (System Settings) and one grouped list on phones (iOS Settings).
 * Section copy lives here so every pane keeps the same title/hint rhythm.
 */
export function SettingsPage({ connected, capabilities, runningCount, refreshing, onRefresh, keepKeyboardOpen, onKeepKeyboardChange }: Props) {
  const mobile = useIsMobile();
  const [active, setActive] = useState('appearance');

  const panes = [
    {
      id: 'appearance', label: '外观', icon: 'type' as const, title: '外观',
      sections: [{
        id: 'appearance', title: '文字大小',
        hint: '分别调整对话与工作台的文字大小，修改后立即生效。',
        body: <TextSizeSettings />,
      }],
    },
    {
      id: 'files', label: '文件', icon: 'file' as const, title: '文件',
      sections: [{
        id: 'preview', title: '文件预览',
        hint: '控制对话中点击文件路径时的预览范围，修改后立即生效。',
        body: <PreviewScopeSettings />,
      }],
    },
    {
      id: 'access', label: '访问', icon: 'lock' as const, title: '访问',
      sections: [{
        // Phones stack every pane, so this pane needs its own visible label.
        id: 'access', title: mobile ? '访问' : '', hint: '', body: <AccessSettings />,
      }],
    },
    {
      id: 'notifications', label: '通知', icon: 'bell' as const, title: '通知',
      sections: [{
        id: 'notifications', title: '通知',
        hint: 'Agent 等待你回答或任务完成时，即使工作台在后台也能收到提醒。通知只包含 Agent 名称，不包含消息正文。',
        body: <NotificationSettings />,
      }],
    },
    {
      id: 'app', label: '应用', icon: 'window' as const, title: '应用',
      sections: [
        {
          id: 'pwa', title: '主屏幕应用',
          hint: '主屏幕应用可以全屏运行；新版本只在你点「重新加载」后生效，不会打断正在运行的对话。',
          body: <PwaSettings />,
        },
        {
          id: 'wake-lock', title: '屏幕常亮',
          hint: '观看长任务时保持屏幕常亮。只在工作台可见时生效，锁屏或切到后台会自动释放。',
          body: <WakeLockSettings />,
        },
        ...(mobile ? [{
          id: 'input', title: '输入',
          hint: '这个偏好只保存在当前设备，不会同步到桌面或其他手机。',
          body: <InputSettings keepKeyboardOpen={keepKeyboardOpen} onChange={onKeepKeyboardChange} />,
        }] : []),
      ],
    },
    {
      id: 'connection', label: '连接', icon: 'link' as const, title: '连接状态',
      sections: [{
        id: 'connection', title: '连接状态',
        hint: '这里的可用状态来自服务端检测。修改 Agent 的安装或登录状态后，可以重新检测。',
        action: <button type="button" className={`settings-refresh${refreshing ? ' is-busy' : ''}`} disabled={refreshing} onClick={onRefresh}><SettingsGlyph name="refresh" size={12} />{refreshing ? '正在检测' : '重新检测'}</button>,
        body: <div className="settings-card">
          <div className="settings-row is-static">
            <span className="settings-row-copy"><strong>连接</strong></span>
            <span className={`settings-status${connected ? '' : ' is-waiting'}`}><i aria-hidden="true" />{connected ? '已连接' : '正在重连'}</span>
          </div>
          {capabilities.map(capability => <div className="settings-row is-static" key={capability.kind}>
            <span className="settings-row-copy">
              <strong>{capability.name}</strong>
              {!capability.available && capability.reason && <small>{capability.reason}</small>}
            </span>
            <span className={`settings-status${capability.available ? '' : ' is-off'}`}><i aria-hidden="true" />{capability.available ? '可用' : '不可用'}</span>
          </div>)}
          {capabilities.length === 0 && <div className="settings-row is-static settings-empty-row"><EmptyState icon="agents" variant="inline" title="还没有检测到 Agent" detail="确认 Claude Code / Codex CLI 已安装后，点右上角重新检测。" /></div>}
          {runningCount > 0 && <div className="settings-row is-static">
            <span className="settings-row-copy"><strong>正在运行</strong></span>
            <span className="settings-row-value">{runningCount} 个任务</span>
          </div>}
        </div>,
      }],
    },
  ];

  return <div className="settings-page">
    {!mobile && <nav className="settings-nav" aria-label="设置分类">
      {panes.map(pane => <button
        key={pane.id}
        type="button"
        className={`settings-nav-item${active === pane.id ? ' is-active' : ''}`}
        aria-current={active === pane.id ? 'page' : undefined}
        onClick={() => setActive(pane.id)}
      >
        <SettingsGlyph name={pane.icon} />
        <span>{pane.label}</span>
      </button>)}
    </nav>}
    <div className="settings-panes">
      {panes.map(pane => <div
        key={pane.id}
        className="settings-pane"
        data-sections={pane.sections.length}
        hidden={!mobile && active !== pane.id}
      >
        {!mobile && <header className="settings-pane-head"><h2>{pane.title}</h2></header>}
        {pane.sections.map(section => <section key={section.id} className="settings-section" aria-label={section.title || '访问目录'}>
          {section.title && <div className="settings-section-head">
            <h3>{section.title}</h3>
            {'action' in section && section.action}
          </div>}
          {section.hint && <p className="settings-hint">{section.hint}</p>}
          <div className="settings-section-body">{section.body}</div>
        </section>)}
      </div>)}
    </div>
  </div>;
}
