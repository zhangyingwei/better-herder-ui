import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Button, FullscreenPage, IconButton } from '../ui';
import { cloneMermaidSvg } from '../mermaid-render';

const MIN_ZOOM = 25;
const MAX_ZOOM = 400;
const ZOOM_STEP = 25;
/** Space kept around the fitted diagram; the bottom clears the zoom pill. */
const EDGE_PAD = 12;
const BOTTOM_PAD = 96;

interface Size { width: number; height: number }
interface Offset { x: number; y: number }

function fitScaleFor(stageWidth: number, stageHeight: number, natural: Size) {
  const availableWidth = Math.max(1, stageWidth - EDGE_PAD * 2);
  const availableHeight = Math.max(1, stageHeight - EDGE_PAD - BOTTOM_PAD);
  return {
    availableWidth,
    availableHeight,
    scale: Math.min(availableWidth / natural.width, availableHeight / natural.height),
  };
}

/**
 * A full-screen / wide-card Mermaid viewer. The diagram is absolutely placed
 * from a computed viewport (no native scrolling or grid centering), so every
 * browser sizes and anchors it the same way. Touch uses native non-passive
 * listeners with `touch-action: none`: pinch and drag never get hijacked as
 * page zoom or scroll on iOS Safari.
 */
export function MermaidPreview({ svg, onClose }: { svg: string; onClose: () => void }) {
  const [svgCopy] = useState(() => cloneMermaidSvg(svg));
  const [zoom, setZoom] = useState(0);
  const [pan, setPan] = useState<Offset>({ x: 0, y: 0 });
  const [natural, setNatural] = useState<Size | null>(null);
  const [stageSize, setStageSize] = useState<Size | null>(null);
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const naturalRef = useRef<Size | null>(null);
  // Touch and wheel events outpace React renders, so they read the latest view here.
  const zoomRef = useRef(0);
  const panRef = useRef<Offset>({ x: 0, y: 0 });
  const drag = useRef<{ id: number; x: number; y: number; pan: Offset } | null>(null);

  function applyView(nextZoom: number, nextPan: Offset) {
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
  }

  useLayoutEffect(() => {
    const svgElement = canvasRef.current?.querySelector('svg');
    if (!svgElement) return;
    const viewBox = svgElement.viewBox.baseVal;
    let width = viewBox?.width ?? 0;
    let height = viewBox?.height ?? 0;
    if (!(width > 0 && height > 0)) {
      const bounds = svgElement.getBBox();
      width = bounds.width;
      height = bounds.height;
    }
    if (width > 0 && height > 0) {
      const measured = { width, height };
      naturalRef.current = measured;
      setNatural(measured);
    }
  }, [svgCopy]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      setStageSize(current => current && current.width === stage.clientWidth && current.height === stage.clientHeight
        ? current
        : { width: stage.clientWidth, height: stage.clientHeight });
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const fit = natural && stageSize ? fitScaleFor(stageSize.width, stageSize.height, natural) : null;
  const scale = natural ? (zoom > 0 ? zoom / 100 : fit?.scale ?? 0) : 0;
  const width = natural ? natural.width * scale : 0;
  const height = natural ? natural.height * scale : 0;
  const centerX = fit ? EDGE_PAD + fit.availableWidth / 2 : 0;
  const centerY = fit ? EDGE_PAD + fit.availableHeight / 2 : 0;

  /** Place the diagram so its normalized point (nx, ny) sits under a stage-space point. */
  function panAround(nextZoom: number, nx: number, ny: number, ax: number, ay: number): Offset {
    const stage = stageRef.current;
    const naturalSize = naturalRef.current;
    if (!stage || !naturalSize) return panRef.current;
    const metrics = fitScaleFor(stage.clientWidth, stage.clientHeight, naturalSize);
    const nextScale = nextZoom > 0 ? nextZoom / 100 : metrics.scale;
    const nextWidth = naturalSize.width * nextScale;
    const nextHeight = naturalSize.height * nextScale;
    const midX = EDGE_PAD + metrics.availableWidth / 2;
    const midY = EDGE_PAD + metrics.availableHeight / 2;
    return { x: ax - nx * nextWidth - (midX - nextWidth / 2), y: ay - ny * nextHeight - (midY - nextHeight / 2) };
  }

  /** Zoom around a client-space point, keeping the diagram point under it fixed. */
  function zoomAround(nextZoom: number, clientX: number, clientY: number) {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas || !naturalRef.current) {
      applyView(nextZoom, nextZoom === 0 ? { x: 0, y: 0 } : panRef.current);
      return;
    }
    if (nextZoom === 0) {
      applyView(0, { x: 0, y: 0 });
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const rect = canvas.getBoundingClientRect();
    const nx = rect.width ? (clientX - rect.left) / rect.width : 0.5;
    const ny = rect.height ? (clientY - rect.top) / rect.height : 0.5;
    applyView(nextZoom, panAround(nextZoom, nx, ny, clientX - stageRect.left, clientY - stageRect.top));
  }

  function zoomToCenter(nextZoom: number) {
    const stage = stageRef.current;
    const naturalSize = naturalRef.current;
    if (!stage || !naturalSize) { applyView(nextZoom, nextZoom === 0 ? { x: 0, y: 0 } : panRef.current); return; }
    const metrics = fitScaleFor(stage.clientWidth, stage.clientHeight, naturalSize);
    const stageRect = stage.getBoundingClientRect();
    const cx = stageRect.left + EDGE_PAD + metrics.availableWidth / 2;
    const cy = stageRect.top + EDGE_PAD + metrics.availableHeight / 2;
    if (nextZoom === 0) { applyView(0, { x: 0, y: 0 }); return; }
    // The available-area centre is the diagram centre while fitted.
    zoomAround(nextZoom, cx, cy);
  }

  function stepZoom(direction: 1 | -1) {
    const stage = stageRef.current;
    const naturalSize = naturalRef.current;
    const currentFit = stage && naturalSize ? fitScaleFor(stage.clientWidth, stage.clientHeight, naturalSize).scale * 100 : 100;
    const current = zoomRef.current || Math.max(MIN_ZOOM, Math.round(currentFit));
    zoomToCenter(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current + direction * ZOOM_STEP)));
  }

  // Touch is handled natively (non-passive) so Safari cannot hijack or cancel a pinch.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let pinch: { distance: number; zoom: number; nx: number; ny: number } | null = null;
    let panTouch: { x: number; y: number; pan: Offset } | null = null;

    const beginPinch = (a: Touch, b: Touch) => {
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (!distance) return;
      const midX = (a.clientX + b.clientX) / 2;
      const midY = (a.clientY + b.clientY) / 2;
      const canvas = canvasRef.current?.getBoundingClientRect();
      const nx = canvas && canvas.width ? (midX - canvas.left) / canvas.width : 0.5;
      const ny = canvas && canvas.height ? (midY - canvas.top) / canvas.height : 0.5;
      const naturalSize = naturalRef.current;
      const fitPercent = naturalSize ? fitScaleFor(stage.clientWidth, stage.clientHeight, naturalSize).scale * 100 : 100;
      pinch = { distance, zoom: zoomRef.current || fitPercent, nx, ny };
      panTouch = null;
    };
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length >= 2) {
        beginPinch(event.touches[0]!, event.touches[1]!);
        return;
      }
      const point = event.touches[0];
      if (!point) return;
      panTouch = { x: point.clientX, y: point.clientY, pan: panRef.current };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
      if (event.touches.length >= 2) {
        if (!pinch) beginPinch(event.touches[0]!, event.touches[1]!);
        if (!pinch) return;
        const a = event.touches[0]!;
        const b = event.touches[1]!;
        const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (!distance) return;
        const naturalSize = naturalRef.current;
        const fitPercent = naturalSize ? fitScaleFor(stage.clientWidth, stage.clientHeight, naturalSize).scale * 100 : 100;
        const next = Math.round(Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, Math.floor(fitPercent)), pinch.zoom * distance / pinch.distance)));
        const midX = (a.clientX + b.clientX) / 2;
        const midY = (a.clientY + b.clientY) / 2;
        const stageRect = stage.getBoundingClientRect();
        applyView(next, panAround(next, pinch.nx, pinch.ny, midX - stageRect.left, midY - stageRect.top));
        return;
      }
      const point = event.touches[0];
      if (!point || !panTouch || !zoomRef.current) return;
      applyView(zoomRef.current, { x: panTouch.pan.x + (point.clientX - panTouch.x), y: panTouch.pan.y + (point.clientY - panTouch.y) });
    };
    const finishTouch = (event: TouchEvent) => {
      if (event.touches.length >= 2) return;
      pinch = null;
      const point = event.touches[0];
      panTouch = point ? { x: point.clientX, y: point.clientY, pan: panRef.current } : null;
    };
    const options: AddEventListenerOptions = { passive: false, capture: true };
    stage.addEventListener('touchstart', onTouchStart, options);
    stage.addEventListener('touchmove', onTouchMove, options);
    stage.addEventListener('touchend', finishTouch, options);
    stage.addEventListener('touchcancel', finishTouch, options);
    return () => {
      stage.removeEventListener('touchstart', onTouchStart, true);
      stage.removeEventListener('touchmove', onTouchMove, true);
      stage.removeEventListener('touchend', finishTouch, true);
      stage.removeEventListener('touchcancel', finishTouch, true);
    };
  }, []);

  // Desktop: wheel zooms around the pointer.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    function onWheel(event: WheelEvent) {
      const naturalSize = naturalRef.current;
      if (!naturalSize) return;
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage!.clientHeight : 1);
      const fitScale = fitScaleFor(stage!.clientWidth, stage!.clientHeight, naturalSize).scale;
      const current = zoomRef.current || fitScale * 100;
      const min = Math.min(MIN_ZOOM, Math.round(fitScale * 100));
      const next = Math.min(MAX_ZOOM, Math.max(min, Math.round(current * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0018)))));
      if (next === Math.round(current)) return;
      zoomAround(next, event.clientX, event.clientY);
    }
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
    // zoomAround reads live state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Desktop: drag the zoomed diagram to pan. Touch is handled above.
  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !zoomRef.current) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, pan: panRef.current };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }
  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    event.preventDefault();
    applyView(zoomRef.current, { x: start.pan.x + (event.clientX - start.x), y: start.pan.y + (event.clientY - start.y) });
  }
  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  const canvasStyle = natural && stageSize && fit
    ? { width, height, left: centerX - width / 2 + pan.x, top: centerY - height / 2 + pan.y }
    : undefined;

  return <FullscreenPage open onClose={onClose} title="图表预览" className="cv-mermaid-preview-page" contentClassName="cv-mermaid-preview-body">
    <div
      className={`cv-mermaid-preview-stage${zoom ? ' is-zoomed' : ''}${dragging ? ' is-dragging' : ''}`}
      ref={stageRef}
      tabIndex={0}
      aria-label="图表预览，可缩放、拖动与滚动"
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div className="cv-mermaid-preview-canvas" ref={canvasRef} style={canvasStyle} dangerouslySetInnerHTML={{ __html: svgCopy }} />
    </div>
    <div className="cv-mermaid-zoom-pill" role="group" aria-label="图表缩放">
      <Button variant="ghost" size="sm" className="cv-mermaid-zoom-button" aria-label="缩小图表" disabled={zoom === 0 || zoom <= MIN_ZOOM} onClick={() => stepZoom(-1)}>−</Button>
      <span aria-live="polite">{zoom ? `${zoom}%` : '适应'}</span>
      <IconButton icon="plus" label="放大图表" size="md" expandedHitArea={false} className="cv-mermaid-zoom-button" disabled={zoom >= MAX_ZOOM} onClick={() => stepZoom(1)} />
      <IconButton icon="fit" label="适应窗口" size="md" expandedHitArea={false} active={zoom === 0} className="cv-mermaid-zoom-button" onClick={() => zoomToCenter(0)} />
    </div>
  </FullscreenPage>;
}
