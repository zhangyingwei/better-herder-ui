import type { CSSProperties } from 'react';
import { Wordmark } from './Wordmark';
import './startup.css';

/** A calm waveform in the accent green: waiting should read as "working", not as a spinner. */
const bars = [
  { height: 11, delay: -0.1, duration: 1.5 },
  { height: 19, delay: -0.32, duration: 1.7 },
  { height: 14, delay: -0.5, duration: 1.4 },
  { height: 24, delay: -0.18, duration: 1.9 },
  { height: 16, delay: -0.62, duration: 1.6 },
  { height: 21, delay: -0.26, duration: 1.45 },
  { height: 10, delay: -0.44, duration: 1.75 },
];

export function Startup({ label = '正在连接本地工作台…' }: { label?: string }) {
  return <div className="startup startup-loading">
    <div className="startup-stage">
      <div className="startup-mark"><Wordmark /></div>
      <div className="startup-wave" aria-hidden="true">
        {bars.map((bar, index) => <i key={index} style={{ '--h': `${bar.height}px`, '--delay': `${bar.delay}s`, '--dur': `${bar.duration}s` } as CSSProperties} />)}
      </div>
      <p className="startup-label" role="status">{label}</p>
    </div>
  </div>;
}

export default Startup;
