import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import { UiGallery } from './gallery';
import './tokens.css';

createRoot(document.getElementById('gallery')!).render(
  <MotionConfig reducedMotion="user">
    <UiGallery />
  </MotionConfig>,
);
