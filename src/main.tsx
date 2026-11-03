import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { PwaPrompts } from './components/PwaPrompts';
import { Wordmark } from './components/Wordmark';
import { applyStoredTextSizes } from './text-size';
import { installAnimationResume } from './animation-resume';
import './ui/tokens.css';
import './styles.css';

// Apply before the first paint so a stored text size never flashes the default.
applyStoredTextSizes();
// iOS keeps status animations frozen after the app is resumed from the background.
installAnimationResume();
class AppBoundary extends React.Component<{ children: React.ReactNode }, { error: boolean }> {
  state = { error: false };
  static getDerivedStateFromError() { return { error: true }; }
  render() {
    if (this.state.error) return <div className="startup"><Wordmark /><h1 style={{ fontSize: 20 }}>工作台需要重新加载</h1><p>页面版本可能已更新，请重新加载后继续。</p><button className="primary-button" onClick={() => location.reload()}>重新加载工作台</button></div>;
    return this.props.children;
  }
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><AppBoundary><App /><PwaPrompts /></AppBoundary></React.StrictMode>);
