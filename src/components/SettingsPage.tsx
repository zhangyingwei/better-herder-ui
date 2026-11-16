import { useState } from 'react';
import { useIsMobile } from '../modal';
import { Icon, ListRow, type IconName } from '../ui';
import type { AgentCapability } from '../../shared/types';
import { PreviewScopeSettings } from './PreviewScopeSettings';
import { AccessSettings } from './AccessSettings';
import { CertificateSettings } from './CertificateSettings';
import { EmptyState } from './EmptyState';
import { NotificationSettings } from './NotificationSettings';
import { PwaSettings } from './PwaSettings';
import { WakeLockSettings } from './WakeLockSettings';
import { InputSettings } from './InputSettings';
import { TextSizeSettings } from './TextSizeSettings';
import './settings.css';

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
      id: 'appearance', label: '外观', icon: 'type' as IconName, title: '外观',
      sections: [{
        id: 'appearance', title: '文字大小',
        hint: '分别调整对话与工作台的文字大小，修改后立即生效。',
        body: <TextSizeSettings />,
      }],
    },
    {
      id: 'files', label: '文件与访问', icon: 'file' as IconName, title: '文件与访问',
      sections: [
        {
          id: 'preview', title: '文件预览',
          hint: '控制对话中点击文件路径时的预览范围，修改后立即生效。',
          body: <PreviewScopeSettings />,
        },
        {
          id: 'access', title: '访问目录', hint: '', body: <AccessSettings />,
        },
        {
          id: 'certificate', title: 'HTTPS 证书',
          hint: '新设备第一次通过 HTTPS 访问时，需要先安装并信任根证书。下载后按对应平台的步骤操作。',
          body: <CertificateSettings />,
        },
      ],
    },
    {
      id: 'notifications', label: '通知', icon: 'bell' as IconName, title: '通知',
      sections: [{
        id: 'notifications', title: '通知',
        hint: 'Agent 等待你回答或任务完成时，即使工作台在后台也能收到提醒。通知只包含 Agent 名称，不包含消息正文。',
        body: <NotificationSettings />,
      }],
    },
    {
      id: 'app', label: '应用', icon: 'window' as IconName, title: '应用',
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
        {
          id: 'font', title: '字体',
          hint: '桌面端界面使用小米 MiSans 字体，让 macOS 与 Windows 显示同一份字形。MiSans 免费商用，许可协议随安装包附带。',
          body: <div className="settings-card">
            <ListRow as="div" className="settings-row is-static" title="MiSans VF" detail="Xiaomi · 可变字重 150–700" trailing={<a className="settings-inline-action" href="/licenses/MiSans.txt" target="_blank" rel="noreferrer">查看许可</a>} />
          </div>,
        },
        {
          id: 'terminal', title: '终端',
          hint: '终端分屏由 Ghostty 的 libghostty-vt 在浏览器中直接渲染。西文使用内置的 Maple Mono 等宽字体（OFL），中文与对话正文同族（桌面 MiSans，手机 PingFang），并按 Canvas 渲染校准字重。输入会发回 Herdr 的原生终端。',
          body: <div className="settings-card">
            <ListRow as="div" className="settings-row is-static" title="Maple Mono" detail="OFL · 终端西文与符号子集" trailing={<a className="settings-inline-action" href="/licenses/Maple-Mono.txt" target="_blank" rel="noreferrer">查看许可</a>} />
            <ListRow as="div" className="settings-row is-static" title="MiSans Terminal" detail="终端中文字重 250/450 · 2x 超采样 · 输入法跟随" trailing={<a className="settings-inline-action" href="/licenses/MiSans.txt" target="_blank" rel="noreferrer">查看许可</a>} />
            <ListRow as="div" className="settings-row is-static" title="Ghostty VT" detail="MIT · WebAssembly 终端渲染" trailing={<a className="settings-inline-action" href="/licenses/Ghostty-WASM.txt" target="_blank" rel="noreferrer">查看许可</a>} />
          </div>,
        },
        ...(mobile ? [{
          id: 'input', title: '输入',
          hint: '这个偏好只保存在当前设备，不会同步到桌面或其他手机。',
          body: <InputSettings keepKeyboardOpen={keepKeyboardOpen} onChange={onKeepKeyboardChange} />,
        }] : []),
      ],
    },
    {
      id: 'connection', label: '连接', icon: 'link' as IconName, title: '连接状态',
      sections: [{
        id: 'connection', title: '连接状态',
        hint: '这里的可用状态来自服务端检测。修改 Agent 的安装或登录状态后，可以重新检测。',
        action: <button type="button" className={`settings-refresh${refreshing ? ' is-busy' : ''}`} disabled={refreshing} onClick={onRefresh}><Icon name="refresh" size={12} />{refreshing ? '正在检测' : '重新检测'}</button>,
        body: <div className="settings-card">
          <ListRow as="div" className="settings-row is-static" title="连接" trailing={<span className={`settings-status${connected ? '' : ' is-waiting'}`}><i aria-hidden="true" />{connected ? '已连接' : '正在重连'}</span>} />
          {capabilities.map(capability => <ListRow as="div" className="settings-row is-static" key={capability.kind} title={capability.name} detail={!capability.available && capability.reason ? capability.reason : undefined} trailing={<span className={`settings-status${capability.available ? '' : ' is-off'}`}><i aria-hidden="true" />{capability.available ? '可用' : '不可用'}</span>} />)}
          {capabilities.length === 0 && <div className="settings-row is-static settings-empty-row"><EmptyState icon="agents" variant="inline" title="还没有检测到 Agent" detail="确认 Claude Code / Codex CLI 已安装后，点右上角重新检测。" /></div>}
          {runningCount > 0 && <ListRow as="div" className="settings-row is-static" title="正在运行" trailing={<span className="settings-row-value">{runningCount} 个任务</span>} />}
        </div>,
      }],
    },
  ];

  return <div className="settings-page">
    {!mobile && <nav className="settings-nav" aria-label="设置分类">
      {panes.map(pane => <ListRow
        key={pane.id}
        size="sm"
        minHeight={30}
        className={`settings-nav-item${active === pane.id ? ' is-active' : ''}`}
        aria-current={active === pane.id ? 'page' : undefined}
        leading={<Icon name={pane.icon} size={16} strokeWidth={1.5} />}
        title={pane.label}
        onClick={() => setActive(pane.id)}
      />)}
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
