import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
class AppBoundary extends React.Component<{ children: React.ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  render() {
    if (this.state.error) return <div className="startup"><span className="wordmark">better herdr<span>•</span></span><h1 style={{ fontSize: 20 }}>工作台需要重新加载</h1><p>页面版本可能已更新。会话由 Herdr 管理，工作台没有另存消息。</p><button className="primary-button" onClick={() => location.reload()}>重新加载工作台</button></div>;
    return this.props.children;
  }
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><AppBoundary><App /></AppBoundary></React.StrictMode>);
