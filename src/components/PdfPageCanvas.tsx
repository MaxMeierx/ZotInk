import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PageViewport } from 'pdfjs-dist';
import type { PaperAnnotation, PenPressureConfig, ReadingTheme, ToolMode } from '../types';
import {
  buildArrowViewportPaths,
  buildPressureStrokePath,
  buildRectViewportPaths,
  type StrokeSample,
} from '../utils/strokeMath';
import { normalizePdfText } from '../utils/textNormalize';
import {
  constrainColumnSelection,
  prepareTextSelection,
  selectedTextRects,
} from '../utils/pdfTextSelection';
import { mergeLineRects } from '../utils/rectMerge';

export interface SelectionPayload {
  text: string;
  pageIndex: number;
  rects: number[][];
  anchorX: number;
  anchorY: number;
  anchorBottom?: number;
}

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number; // 1-based
  scale: number;
  defaultBaseDims?: { width: number; height: number };
  theme: ReadingTheme;
  isVisible: boolean;
  locateRequest?: { pageNumber: number; rects?: number[][]; nonce: number } | null;
  toolMode: ToolMode;
  penOnlyInk: boolean;
  pressureSensitivity: boolean;
  penConfig: PenPressureConfig;
  inkColor: string;
  inkWidth: number;
  markerColor: string;
  markerWidth: number;
  highlightColor: string;
  noteColor: string;
  textColor: string;
  textFontSize: number;
  annotations: PaperAnnotation[];
  onCreateTextMark: (
    type: 'highlight' | 'underline',
    pageIndex: number,
    text: string,
    rects: number[][],
    color: string,
  ) => void;
  onCreateInk: (
    pageIndex: number,
    pdfPaths: number[][],
    pressures: number[][] | undefined,
    width: number,
    color: string,
    opacity?: number,
    extraParams?: { pressureStrength?: number; taper?: number },
  ) => void;
  onCreateStickyNote: (
    pageIndex: number,
    pdfRect: number[],
    color: string,
    anchorX: number,
    anchorY: number,
  ) => void;
  onCreateFreeText: (
    pageIndex: number,
    pdfRect: number[],
    color: string,
    fontSize: number,
    anchorX: number,
    anchorY: number,
  ) => void;
  onCreateAreaBox: (
    pageIndex: number,
    pdfRect: number[],
    color: string,
    anchorX: number,
    anchorY: number,
    croppedImageUrl?: string,
    yRatio?: number,
    extractedText?: string,
  ) => void;
  onDeleteAnnotation: (annotation: PaperAnnotation) => void;
  onSelectAnnotation: (annotation: PaperAnnotation, anchorX: number, anchorY: number) => void;
  onTextSelected: (payload: SelectionPayload | null) => void;
  onSelectionContextChange?: (ctx: { text: string; pageIndex: number } | null) => void;
  onPenDrawingChange?: (drawing: boolean) => void;
  selectionTranslateDelayMs?: number;
}

function pointToSegmentDist(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

const CANVAS_TOOLS = new Set<ToolMode>([
  'pen',
  'gelPen',
  'marker',
  'rect',
  'arrow',
  'area',
  'note',
  'text',
  'eraser',
]);

// Tools that draw ink/strokes and follow penOnlyInk (手笔分离防误触)
const STYLUS_ONLY_TOOLS = new Set<ToolMode>([
  'pen',
  'gelPen',
  'marker',
  'rect',
  'arrow',
  'eraser',
]);

export const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  scale,
  defaultBaseDims,
  theme,
  isVisible,
  locateRequest,
  toolMode,
  penOnlyInk,
  pressureSensitivity,
  penConfig,
  inkColor,
  inkWidth,
  markerColor,
  markerWidth,
  highlightColor,
  noteColor,
  textColor,
  textFontSize,
  annotations,
  onCreateTextMark,
  onCreateInk,
  onCreateStickyNote,
  onCreateFreeText,
  onCreateAreaBox,
  onDeleteAnnotation,
  onSelectAnnotation,
  onTextSelected,
  onSelectionContextChange,
  onPenDrawingChange,
  selectionTranslateDelayMs = 1000,
}) => {
  const pageIndex = pageNumber - 1;
  const containerRef = useRef<HTMLDivElement>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement>(null);

  const [viewport, setViewport] = useState<PageViewport | null>(null);
  // Store unscaled PDF page size (at scale=1) so dimensions update SYNCHRONOUSLY when `scale` changes,
  // eliminating delayed layout shifts after pinch-to-zoom!
  const [baseDims, setBaseDims] = useState<{ width: number; height: number }>(
    defaultBaseDims || { width: 595, height: 842 },
  );

  // Sync defaultBaseDims before individual page measurement arrives
  const pageMeasuredRef = useRef(false);
  useEffect(() => {
    pageMeasuredRef.current = false;
  }, [pdfDoc, pageNumber]);

  useEffect(() => {
    if (!pageMeasuredRef.current && defaultBaseDims) {
      setBaseDims(defaultBaseDims);
    }
  }, [defaultBaseDims]);

  const dimensions = useMemo(
    () => ({
      width: Math.floor(baseDims.width * scale),
      height: Math.floor(baseDims.height * scale),
    }),
    [baseDims.width, baseDims.height, scale],
  );

  // Drawing & Android stylus palm-rejection refs
  const isDrawingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const isPenActiveRef = useRef(false);
  const penCooldownTimerRef = useRef<number | null>(null);
  const isHardwareEraserRef = useRef(false);
  const hasHardwarePressureRef = useRef(false);
  const currentPointsRef = useRef<StrokeSample[]>([]);
  const lastTimestampRef = useRef<number>(0);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const onPenDrawingChangeRef = useRef(onPenDrawingChange);
  onPenDrawingChangeRef.current = onPenDrawingChange;
  const onSelectionContextChangeRef = useRef(onSelectionContextChange);
  onSelectionContextChangeRef.current = onSelectionContextChange;
  const isPointerSelectingTextRef = useRef(false);
  const endOfContentRef = useRef<HTMLDivElement | null>(null);
  const liveSelSvgRef = useRef<SVGSVGElement | null>(null);
  const prevRangeRef = useRef<Range | null>(null);
  const textSelectStartRef = useRef<{
    x: number;
    y: number;
    pointerType: string;
    target: Node;
  } | null>(null);
  const lastSelectPointerTypeRef = useRef<string>('mouse');
  const selectionIdleTimerRef = useRef<number | null>(null);
  const contextEmitTimerRef = useRef<number | null>(null);
  const viewportRef = useRef<PageViewport | null>(null);
  viewportRef.current = viewport;
  const highlightColorRef = useRef(highlightColor);
  highlightColorRef.current = highlightColor;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const isCanvasActive = CANVAS_TOOLS.has(toolMode);
  const isStylusPreferred = STYLUS_ONLY_TOOLS.has(toolMode);

  const getIdleTouchAction = () => {
    if (!isCanvasActive || toolMode === 'note' || toolMode === 'text') {
      return 'pan-x pan-y';
    }
    if (isStylusPreferred && penOnlyInk) {
      // Allow native finger scrolling & two-finger pinch when no stylus is active
      return 'pan-x pan-y';
    }
    return 'none';
  };

  const lockTouchActionForPen = () => {
    if (penCooldownTimerRef.current !== null) {
      window.clearTimeout(penCooldownTimerRef.current);
      penCooldownTimerRef.current = null;
    }
    isPenActiveRef.current = true;
    const el = drawCanvasRef.current;
    if (el) {
      el.style.touchAction = 'none';
    }
  };

  const scheduleUnlockTouchAction = (delayMs = 360) => {
    if (penCooldownTimerRef.current !== null) {
      window.clearTimeout(penCooldownTimerRef.current);
    }
    penCooldownTimerRef.current = window.setTimeout(() => {
      penCooldownTimerRef.current = null;
      if (!isDrawingRef.current) {
        isPenActiveRef.current = false;
        const el = drawCanvasRef.current;
        if (el) {
          el.style.touchAction = getIdleTouchAction();
        }
      }
    }, delayMs);
  };

  useEffect(() => {
    return () => {
      if (penCooldownTimerRef.current !== null) {
        window.clearTimeout(penCooldownTimerRef.current);
      }
    };
  }, []);

  // Measure unscaled PDF page size once per page (invariant to zoom scale!)
  useEffect(() => {
    let cancelled = false;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const vp1 = page.getViewport({ scale: 1 });
      pageMeasuredRef.current = true;
      setBaseDims((prev) =>
        Math.abs(prev.width - vp1.width) < 0.5 && Math.abs(prev.height - vp1.height) < 0.5
          ? prev
          : { width: vp1.width, height: vp1.height },
      );
      setViewport(page.getViewport({ scale }));
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber]);

  // Keep viewport object & TextLayer CSS scale variables synchronized immediately when scale changes
  useEffect(() => {
    const textDiv = textLayerRef.current;
    if (textDiv) {
      textDiv.style.setProperty('--scale-factor', String(scale));
      textDiv.style.setProperty('--user-unit', '1');
      textDiv.style.setProperty('--total-scale-factor', String(scale));
      textDiv.classList.remove('has-live-sel');
    }
    if (liveSelSvgRef.current) {
      liveSelSvgRef.current.replaceChildren();
    }
    let cancelled = false;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      setViewport(page.getViewport({ scale }));
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, scale]);

  // Render PDF canvas (double-buffered offscreen -> instant blit, zero zoom flicker!) + TextLayer when visible
  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;
    let textLayerInstance: pdfjsLib.TextLayer | null = null;

    const renderPage = async () => {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      const vp1 = page.getViewport({ scale: 1 });
      pageMeasuredRef.current = true;
      setBaseDims((prev) =>
        Math.abs(prev.width - vp1.width) < 0.5 && Math.abs(prev.height - vp1.height) < 0.5
          ? prev
          : { width: vp1.width, height: vp1.height },
      );

      const vp = page.getViewport({ scale });
      setViewport(vp);

      const canvas = pdfCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2.25);
      const targetW = Math.max(1, Math.floor(vp.width * dpr));
      const targetH = Math.max(1, Math.floor(vp.height * dpr));

      // Double-buffer offscreen canvas so existing painted page stays visible while high-res zoom renders
      const offscreen = document.createElement('canvas');
      offscreen.width = targetW;
      offscreen.height = targetH;
      const offCtx = offscreen.getContext('2d', { alpha: false });
      if (!offCtx) return;

      offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderTask = page.render({ canvasContext: offCtx, viewport: vp });
      await renderTask.promise;
      if (cancelled) return;

      canvas.width = targetW;
      canvas.height = targetH;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(offscreen, 0, 0);

      const textDiv = textLayerRef.current;
      if (textDiv) {
        textDiv.innerHTML = '';
        endOfContentRef.current = null;
        textDiv.style.setProperty('--scale-factor', String(vp.scale));
        textDiv.style.setProperty('--user-unit', '1');
        textDiv.style.setProperty('--total-scale-factor', String(vp.scale));
        textDiv.style.setProperty('--scale-round-x', '1px');
        textDiv.style.setProperty('--scale-round-y', '1px');
        // Flat text items (without markedContent paragraph wrappers) prevent Chromium selection
        // hit-testing from jumping to entire paragraphs across whitespace gaps.
        const textContent = await page.getTextContent();
        if (cancelled) return;
        textLayerInstance = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textDiv,
          viewport: vp,
        });
        await textLayerInstance.render();
        if (cancelled) return;
        prepareTextSelection(textDiv);
        // Official PDF.js sentinel dynamically repositioned during selection to prevent jumps
        const endDiv = document.createElement('div');
        endDiv.className = 'endOfContent';
        textDiv.appendChild(endDiv);
        endOfContentRef.current = endDiv;
      }
    };

    renderPage().catch(() => {});

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
      try {
        textLayerInstance?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNumber, scale, isVisible]);

  // Keep drawing canvas crisp
  useEffect(() => {
    const drawCanvas = drawCanvasRef.current;
    if (!drawCanvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    drawCanvas.width = Math.floor(dimensions.width * dpr);
    drawCanvas.height = Math.floor(dimensions.height * dpr);
    drawCanvas.style.width = `${dimensions.width}px`;
    drawCanvas.style.height = `${dimensions.height}px`;
    const ctx = drawCanvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }, [dimensions]);

  // Robust Android Chromium WebView stylus & palm rejection
  // Note: Android Chrome/WebView does NOT populate Touch.touchType ('stylus' is iOS-only),
  // but Chromium fires PointerEvent (pointerType='pen') BEFORE touchstart/touchmove.
  // Combining stylus hover/pointerdown lock + passive:false touchstart/touchmove prevention
  // guarantees stylus strokes never trigger scroll/pointercancel while fingers scroll freely.
  useEffect(() => {
    const el = drawCanvasRef.current;
    if (!el) return;
    const isInkTool = STYLUS_ONLY_TOOLS.has(toolMode);

    const hasStylusTouch = (ev: TouchEvent) => {
      for (let i = 0; i < ev.touches.length; i++) {
        const t = ev.touches[i] as Touch & { touchType?: string };
        if (t.touchType === 'stylus') return true;
      }
      return false;
    };

    const handleTouchStart = (ev: TouchEvent) => {
      if (!CANVAS_TOOLS.has(toolMode)) return;
      if (isInkTool && penOnlyInk) {
        // Block scroll/zoom if stylus is drawing, hovering near canvas, or reported as stylus
        if (isDrawingRef.current || isPenActiveRef.current || hasStylusTouch(ev)) {
          ev.preventDefault();
        }
        return;
      }
      // For area box or finger-ink mode, prevent scroll on single-finger drag (allow 2-finger pinch!)
      if (toolMode !== 'note' && toolMode !== 'text' && ev.touches.length === 1) {
        ev.preventDefault();
      }
    };

    const handleTouchMove = (ev: TouchEvent) => {
      if (!CANVAS_TOOLS.has(toolMode)) return;
      if (isDrawingRef.current) {
        // Never allow palm resting mid-stroke to scroll or cancel the active stroke
        ev.preventDefault();
        return;
      }
      if (isInkTool && penOnlyInk) {
        if (isPenActiveRef.current || hasStylusTouch(ev)) {
          ev.preventDefault();
        }
        return;
      }
      if (toolMode !== 'note' && toolMode !== 'text' && ev.touches.length === 1) {
        ev.preventDefault();
      }
    };

    el.addEventListener('touchstart', handleTouchStart, { passive: false });
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
    };
  }, [toolMode, penOnlyInk]);

  // Use PDF coordinates from locally matched lines, never fuzzy words from model output.
  const [sourceRects, setSourceRects] = useState<number[][]>([]);
  const sourceRef = useRef<SVGRectElement>(null);
  useEffect(() => {
    const rects = locateRequest?.pageNumber === pageNumber ? locateRequest.rects : null;
    if (!rects?.length) { setSourceRects([]); return; }
    setSourceRects(rects);
    const center = window.setTimeout(() => sourceRef.current?.scrollIntoView({block:'center',behavior:'smooth'}), 360);
    const clear = window.setTimeout(() => setSourceRects([]), 4800);
    return () => { window.clearTimeout(center); window.clearTimeout(clear); };
  }, [locateRequest,pageNumber]);

  const clearTempCanvas = () => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dimensions.width, dimensions.height);
  };

  const renderLiveStroke = (points: StrokeSample[]) => {
    const canvas = drawCanvasRef.current;
    if (!canvas || points.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dimensions.width, dimensions.height);

    const isMarker = toolMode === 'marker';
    const isFountainPen = toolMode === 'pen';
    const activeColor = isMarker ? markerColor : inkColor;
    const activeWidth = (isMarker ? markerWidth : inkWidth) * scale;

    ctx.save();
    ctx.globalAlpha = isMarker ? 0.38 : penConfig.opacity ?? 0.95;

    if (isFountainPen && pressureSensitivity) {
      const pathStr = buildPressureStrokePath(points, activeWidth, true, penConfig);
      if (pathStr) {
        const path2d = new Path2D(pathStr);
        ctx.fillStyle = activeColor;
        ctx.fill(path2d);
      }
    } else {
      // Uniform pressure-free stroke for Gel Pen (中性笔), Marker, or Fountain Pen with pressure off
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = activeColor;
      ctx.lineWidth = activeWidth;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length - 1; i++) {
        const midX = (points[i].x + points[i + 1].x) / 2;
        const midY = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
      }
      const last = points[points.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
    ctx.restore();
  };

  const renderLiveShape = (x1: number, y1: number, x2: number, y2: number) => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dimensions.width, dimensions.height);

    ctx.save();
    if (toolMode === 'area') {
      const x = Math.min(x1, x2);
      const y = Math.min(y1, y2);
      const w = Math.abs(x2 - x1);
      const h = Math.abs(y2 - y1);
      ctx.fillStyle = highlightColor;
      ctx.globalAlpha = 0.2;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(x, y, w, h);
    } else {
      const paths =
        toolMode === 'rect'
          ? buildRectViewportPaths(x1, y1, x2, y2)
          : buildArrowViewportPaths(x1, y1, x2, y2);
      ctx.strokeStyle = inkColor;
      ctx.lineWidth = Math.max(1.8, inkWidth * scale);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const poly of paths) {
        if (poly.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(poly[0][0], poly[0][1]);
        for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]);
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  const tryEraseAt = (vx: number, vy: number) => {
    if (!viewport) return;
    const hitThreshold = 14;
    for (const ann of annotations) {
      if (ann.syncStatus === 'pending_delete') continue;
      if (ann.type === 'ink' && ann.position.paths) {
        for (const path of ann.position.paths) {
          for (let i = 0; i + 3 < path.length; i += 2) {
            const [x1, y1] = viewport.convertToViewportPoint(path[i], path[i + 1]);
            const [x2, y2] = viewport.convertToViewportPoint(path[i + 2], path[i + 3]);
            if (pointToSegmentDist(vx, vy, x1, y1, x2, y2) <= hitThreshold) {
              onDeleteAnnotation(ann);
              return;
            }
          }
        }
      } else if (ann.position.rects) {
        for (const r of ann.position.rects) {
          const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
          const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
          const minX = Math.min(vx1, vx2) - 8;
          const maxX = Math.max(vx1, vx2) + 8;
          const minY = Math.min(vy1, vy2) - 8;
          const maxY = Math.max(vy1, vy2) + 8;
          if (vx >= minX && vx <= maxX && vy >= minY && vy <= maxY) {
            onDeleteAnnotation(ann);
            return;
          }
        }
      }
    }
  };

  const canHandlePointer = (e: React.PointerEvent<HTMLCanvasElement>): boolean => {
    if (!CANVAS_TOOLS.has(toolMode)) return false;
    // Ignore secondary touches/palms while an active stroke is already in progress
    if (isDrawingRef.current && activePointerIdRef.current !== e.pointerId) {
      return false;
    }
    if (STYLUS_ONLY_TOOLS.has(toolMode) && penOnlyInk) {
      return e.pointerType === 'pen';
    }
    return true;
  };

  /**
   * Computes realistic pressure:
   * - For stylus: uses hardware e.pressure directly (0.05..1.0) once hardware pressure is detected
   * - For mouse/finger/constant-0.5 stylus: modulates gently by stroke velocity for natural feel
   */
  const computeSamplePressure = (
    evt: PointerEvent,
    x: number,
    y: number,
    prev?: StrokeSample,
  ): number => {
    if (evt.pointerType === 'pen' && evt.pressure > 0) {
      if (evt.pressure !== 0.5) {
        hasHardwarePressureRef.current = true;
      }
      if (hasHardwarePressureRef.current) {
        return Math.max(0.08, Math.min(1, evt.pressure));
      }
    }
    if (!prev) return 0.55;
    const dt = Math.max(4, evt.timeStamp - lastTimestampRef.current);
    const dist = Math.hypot(x - prev.x, y - prev.y);
    const speed = dist / dt; // px per ms
    const velocityPressure = Math.max(0.28, Math.min(0.82, 0.72 - speed * 0.22));
    return velocityPressure;
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen' && isCanvasActive) {
      lockTouchActionForPen();
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen' && !isDrawingRef.current) {
      scheduleUnlockTouchAction(260);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!canHandlePointer(e) || !viewport) return;

    if (e.pointerType === 'pen') {
      lockTouchActionForPen();
    }

    e.preventDefault();
    e.stopPropagation();

    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Hardware stylus tail eraser or side eraser button (W3C PointerEvent: button=5 or buttons&32)
    const isStylusHardwareEraser =
      e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0);

    // Single-tap placement tools: Sticky Note & Inserted Text
    if (toolMode === 'note' && !isStylusHardwareEraser) {
      const [px1, py1] = viewport.convertToPdfPoint(x - 10, y + 10);
      const [px2, py2] = viewport.convertToPdfPoint(x + 10, y - 10);
      onCreateStickyNote(
        pageIndex,
        [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)],
        noteColor,
        e.clientX,
        e.clientY,
      );
      return;
    }

    if (toolMode === 'text' && !isStylusHardwareEraser) {
      const [px1, py1] = viewport.convertToPdfPoint(x, y + 24);
      const [px2, py2] = viewport.convertToPdfPoint(x + 160, y);
      onCreateFreeText(
        pageIndex,
        [Math.min(px1, px2), Math.min(py1, py2), Math.max(px1, px2), Math.max(py1, py2)],
        textColor,
        textFontSize,
        e.clientX,
        e.clientY,
      );
      return;
    }

    if (toolMode === 'eraser' || isStylusHardwareEraser) {
      isDrawingRef.current = true;
      isHardwareEraserRef.current = isStylusHardwareEraser;
      activePointerIdRef.current = e.pointerId;
      onPenDrawingChangeRef.current?.(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      tryEraseAt(x, y);
      return;
    }

    if (toolMode === 'rect' || toolMode === 'arrow' || toolMode === 'area') {
      isDrawingRef.current = true;
      isHardwareEraserRef.current = false;
      activePointerIdRef.current = e.pointerId;
      dragStartRef.current = { x, y };
      onPenDrawingChangeRef.current?.(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      return;
    }

    // Pen, Gel Pen, or Marker freehand
    isDrawingRef.current = true;
    isHardwareEraserRef.current = false;
    activePointerIdRef.current = e.pointerId;
    lastTimestampRef.current = e.timeStamp;
    onPenDrawingChangeRef.current?.(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const p = computeSamplePressure(e.nativeEvent as PointerEvent, x, y);
    currentPointsRef.current = [{ x, y, pressure: p }];
    renderLiveStroke(currentPointsRef.current);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Stylus hover detection (buttons === 0): lock touch-action before tip/palm touches down!
    if (!isDrawingRef.current) {
      if (e.pointerType === 'pen' && isCanvasActive) {
        lockTouchActionForPen();
      }
      return;
    }
    if (activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();

    const rect = e.currentTarget.getBoundingClientRect();
    const nativeEvt = e.nativeEvent as PointerEvent;

    if (!isHardwareEraserRef.current && (toolMode === 'rect' || toolMode === 'arrow' || toolMode === 'area')) {
      if (dragStartRef.current) {
        renderLiveShape(
          dragStartRef.current.x,
          dragStartRef.current.y,
          e.clientX - rect.left,
          e.clientY - rect.top,
        );
      }
      return;
    }

    const coalesced =
      typeof nativeEvt.getCoalescedEvents === 'function'
        ? nativeEvt.getCoalescedEvents()
        : [nativeEvt];
    const eventsToUse = coalesced.length > 0 ? coalesced : [nativeEvt];

    if (toolMode === 'eraser' || isHardwareEraserRef.current) {
      for (const evt of eventsToUse) {
        tryEraseAt(evt.clientX - rect.left, evt.clientY - rect.top);
      }
      return;
    }

    for (const evt of eventsToUse) {
      const x = evt.clientX - rect.left;
      const y = evt.clientY - rect.top;
      const prev = currentPointsRef.current[currentPointsRef.current.length - 1];
      if (!prev || Math.hypot(x - prev.x, y - prev.y) >= 1.4) {
        const pressure = computeSamplePressure(evt, x, y, prev);
        lastTimestampRef.current = evt.timeStamp;
        currentPointsRef.current.push({ x, y, pressure });
      }
    }
    renderLiveStroke(currentPointsRef.current);
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || activePointerIdRef.current !== e.pointerId) return;
    const wasHardwareEraser = isHardwareEraserRef.current;
    isDrawingRef.current = false;
    isHardwareEraserRef.current = false;
    activePointerIdRef.current = null;
    onPenDrawingChangeRef.current?.(false);
    if (e.pointerType === 'pen') {
      scheduleUnlockTouchAction(380);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (toolMode === 'eraser' || wasHardwareEraser || !viewport) {
      clearTempCanvas();
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const endX = e.clientX - rect.left;
    const endY = e.clientY - rect.top;

    if (toolMode === 'rect' || toolMode === 'arrow' || toolMode === 'area') {
      const start = dragStartRef.current;
      dragStartRef.current = null;
      clearTempCanvas();
      if (!start || Math.hypot(endX - start.x, endY - start.y) < 8) return;

      if (toolMode === 'area') {
        const minVx = Math.min(start.x, endX);
        const maxVx = Math.max(start.x, endX);
        const minVy = Math.min(start.y, endY);
        const maxVy = Math.max(start.y, endY);

        const [px1, py1] = viewport.convertToPdfPoint(minVx, maxVy);
        const [px2, py2] = viewport.convertToPdfPoint(maxVx, minVy);

        // Crop exact boxed region from rendered PDF canvas for instant Figure/Table capture!
        let croppedImageUrl: string | undefined;
        const pdfCanvas = pdfCanvasRef.current;
        if (pdfCanvas && dimensions.width > 0 && dimensions.height > 0) {
          try {
            const scaleX = pdfCanvas.width / dimensions.width;
            const scaleY = pdfCanvas.height / dimensions.height;
            const sx = Math.max(0, Math.floor(minVx * scaleX));
            const sy = Math.max(0, Math.floor(minVy * scaleY));
            const sw = Math.max(10, Math.floor((maxVx - minVx) * scaleX));
            const sh = Math.max(10, Math.floor((maxVy - minVy) * scaleY));
            const cropCanvas = document.createElement('canvas');
            cropCanvas.width = sw;
            cropCanvas.height = sh;
            const cctx = cropCanvas.getContext('2d');
            if (cctx) {
              cctx.drawImage(pdfCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
              croppedImageUrl = cropCanvas.toDataURL('image/jpeg', 0.88);
            }
          } catch {
            // ignore crop errors
          }
        }

        const yRatio = Math.max(0, Math.min(1, minVy / Math.max(1, dimensions.height)));
        const normRect = [
          Math.round(Math.min(px1, px2) * 100) / 100,
          Math.round(Math.min(py1, py2) * 100) / 100,
          Math.round(Math.max(px1, px2) * 100) / 100,
          Math.round(Math.max(py1, py2) * 100) / 100,
        ];
        const clientX = e.clientX;
        const clientY = e.clientY;

        // Also extract any PDF text inside the boxed region (sorted in natural reading order)
        // so Screenshot Translation can support both instant plugin translation AND Vision AI OCR!
        void (async () => {
          let extractedText = '';
          try {
            const page = await pdfDoc.getPage(pageNumber);
            const tc = await page.getTextContent();
            const hits: Array<{ x: number; y: number; str: string }> = [];
            const [rx1, ry1, rx2, ry2] = normRect;
            for (const rawItem of tc.items) {
              const item = rawItem as {
                str?: string;
                transform?: number[];
                width?: number;
                height?: number;
              };
              if (!item.str || !item.transform) continue;
              const ix = item.transform[4];
              const iy = item.transform[5];
              const iw = Math.max(1, item.width || 0);
              const ih = Math.max(6, Math.abs(item.height || item.transform[3] || 10));
              const overlapX = ix + iw >= rx1 - 3 && ix <= rx2 + 3;
              const overlapY = iy + ih >= ry1 - 4 && iy - ih * 0.35 <= ry2 + 4;
              if (overlapX && overlapY) {
                hits.push({ x: ix, y: iy, str: item.str });
              }
            }
            // Sort top-to-bottom (higher PDF y first), then left-to-right within same line
            hits.sort((a, b) => {
              if (Math.abs(b.y - a.y) > 4.5) return b.y - a.y;
              return a.x - b.x;
            });
            let merged = '';
            let lastY: number | null = null;
            for (const h of hits) {
              if (lastY !== null && Math.abs(lastY - h.y) > 4.5) {
                merged += '\n';
              } else if (merged && !merged.endsWith(' ') && !h.str.startsWith(' ')) {
                merged += ' ';
              }
              merged += h.str;
              lastY = h.y;
            }
            extractedText = normalizePdfText(merged);
          } catch {
            // Scanned PDF or text extraction error -> leave empty for Vision AI
          }

          onCreateAreaBox(
            pageIndex,
            normRect,
            highlightColor,
            clientX,
            clientY,
            croppedImageUrl,
            yRatio,
            extractedText || undefined,
          );
        })();
        return;
      }

      const vpPaths =
        toolMode === 'rect'
          ? buildRectViewportPaths(start.x, start.y, endX, endY)
          : buildArrowViewportPaths(start.x, start.y, endX, endY);

      const pdfPaths: number[][] = vpPaths.map((poly) => {
        const flat: number[] = [];
        for (const [vx, vy] of poly) {
          const [px, py] = viewport.convertToPdfPoint(vx, vy);
          flat.push(Math.round(px * 100) / 100, Math.round(py * 100) / 100);
        }
        return flat;
      });
      if (pdfPaths.length > 0) {
        onCreateInk(pageIndex, pdfPaths, undefined, inkWidth, inkColor, 0.95);
      }
      return;
    }

    // Pen or Marker freehand completion
    const pts = currentPointsRef.current;
    currentPointsRef.current = [];
    clearTempCanvas();

    if (pts.length < 2) return;

    const flatPdfPath: number[] = [];
    const pressures: number[] = [];
    let lastPx = -9999;
    let lastPy = -9999;
    for (const p of pts) {
      const [pdfX, pdfY] = viewport.convertToPdfPoint(p.x, p.y);
      const rx = Math.round(pdfX * 100) / 100;
      const ry = Math.round(pdfY * 100) / 100;
      if (Math.hypot(rx - lastPx, ry - lastPy) >= 0.75) {
        flatPdfPath.push(rx, ry);
        pressures.push(Math.round(p.pressure * 100) / 100);
        lastPx = rx;
        lastPy = ry;
      }
    }

    if (flatPdfPath.length >= 4) {
      const isMarker = toolMode === 'marker';
      const isFountainPen = toolMode === 'pen';
      const usePressureForStroke = isFountainPen && pressureSensitivity;
      onCreateInk(
        pageIndex,
        [flatPdfPath],
        usePressureForStroke ? [pressures] : undefined,
        isMarker ? markerWidth : inkWidth,
        isMarker ? markerColor : inkColor,
        isMarker ? 0.36 : penConfig.opacity ?? 0.95,
        usePressureForStroke
          ? { pressureStrength: penConfig.pressureStrength, taper: penConfig.taper }
          : undefined,
      );
    }
  };

  const getDirectTextChild = (layer: HTMLElement, node: Node | null): HTMLElement | null => {
    let cur: Node | null = node;
    while (cur && cur.parentNode !== layer) {
      cur = cur.parentNode;
    }
    if (cur && cur instanceof HTMLElement && cur !== endOfContentRef.current) {
      return cur;
    }
    return null;
  };

  const findNearestTextSpan = (
    layer: HTMLElement,
    clientX: number,
    clientY: number,
  ): HTMLElement | null => {
    let best: HTMLElement | null = null;
    let bestDist = 36;
    const children = layer.children;
    for (let i = 0; i < children.length; i++) {
      const el = children[i] as HTMLElement;
      if (el === endOfContentRef.current || el.tagName !== 'SPAN') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      const dist = Math.hypot(dx, dy);
      if (dist < bestDist) {
        bestDist = dist;
        best = el;
        if (dist === 0) break;
      }
    }
    return best;
  };

  const isSelectionBackward = (sel: Selection): boolean => {
    if (!sel.anchorNode || !sel.focusNode) return false;
    if (sel.anchorNode === sel.focusNode) {
      return sel.focusOffset < sel.anchorOffset;
    }
    const pos = sel.anchorNode.compareDocumentPosition(sel.focusNode);
    return (pos & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
  };

  const repositionEndOfContent = (
    layer: HTMLElement,
    targetSpan: HTMLElement | null,
    modifyStart: boolean,
  ) => {
    const endDiv = endOfContentRef.current;
    if (!endDiv || !targetSpan || targetSpan === endDiv || targetSpan.parentNode !== layer) return;
    if (layer.style.width) endDiv.style.width = layer.style.width;
    if (layer.style.height) endDiv.style.height = layer.style.height;
    if (modifyStart) {
      if (targetSpan.previousSibling !== endDiv) {
        layer.insertBefore(endDiv, targetSpan);
      }
    } else if (targetSpan.nextSibling !== endDiv) {
      layer.insertBefore(endDiv, targetSpan.nextSibling);
    }
  };

  const resetEndOfContent = () => {
    const layer = textLayerRef.current;
    const endDiv = endOfContentRef.current;
    prevRangeRef.current = null;
    layer?.classList.remove('selecting');
    if (endDiv) {
      endDiv.style.width = '';
      endDiv.style.height = '';
    }
    if (layer && endDiv && endDiv.parentNode === layer && layer.lastChild !== endDiv) {
      layer.appendChild(endDiv);
    }
  };

  const clearLiveSelectionOverlay = () => {
    const svg = liveSelSvgRef.current;
    if (svg && svg.childNodes.length > 0) {
      svg.replaceChildren();
    }
    textLayerRef.current?.classList.remove('has-live-sel');
  };

  const paintLiveSelectionOverlay = (range: Range, activeTool: ToolMode) => {
    const svg = liveSelSvgRef.current;
    const container = containerRef.current;
    const layer = textLayerRef.current;
    const vp = viewportRef.current;
    if (!svg || !container || !layer || !vp) return;

    const pageRect = container.getBoundingClientRect();
    const clientRects = selectedTextRects(range, layer).filter(
      (r) =>
        r.width > 1.5 &&
        r.height > 1.5 &&
        r.right >= pageRect.left - 2 &&
        r.left <= pageRect.right + 2 &&
        r.bottom >= pageRect.top - 2 &&
        r.top <= pageRect.bottom + 2,
    );
    if (clientRects.length === 0) {
      clearLiveSelectionOverlay();
      return;
    }

    const rawPdfRects: number[][] = [];
    for (const cr of clientRects) {
      const vx1 = cr.left - pageRect.left;
      const vy1 = cr.top - pageRect.top;
      const vx2 = cr.right - pageRect.left;
      const vy2 = cr.bottom - pageRect.top;
      const [px1, py1] = vp.convertToPdfPoint(vx1, vy2);
      const [px2, py2] = vp.convertToPdfPoint(vx2, vy1);
      rawPdfRects.push([
        Math.min(px1, px2),
        Math.min(py1, py2),
        Math.max(px1, px2),
        Math.max(py1, py2),
      ]);
    }

    const merged = mergeLineRects(rawPdfRects);
    if (merged.length === 0) {
      clearLiveSelectionOverlay();
      return;
    }

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(SVG_NS, 'g');
    const color =
      activeTool === 'select'
        ? '#3b82f6'
        : highlightColorRef.current || (activeTool === 'underline' ? '#2ea8e5' : '#ffd400');

    if (activeTool === 'underline') {
      const strokeW = Math.max(1.8, 2.0 * scaleRef.current);
      for (const r of merged) {
        const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
        const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
        const x = Math.min(vx1, vx2);
        const y = Math.min(vy1, vy2);
        const w = Math.abs(vx2 - vx1);
        const h = Math.abs(vy2 - vy1);

        const tint = document.createElementNS(SVG_NS, 'rect');
        tint.setAttribute('x', x.toFixed(1));
        tint.setAttribute('y', y.toFixed(1));
        tint.setAttribute('width', w.toFixed(1));
        tint.setAttribute('height', h.toFixed(1));
        tint.setAttribute('rx', '1.5');
        tint.setAttribute('fill', color);
        tint.setAttribute('fill-opacity', '0.12');
        g.appendChild(tint);

        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', x.toFixed(1));
        line.setAttribute('y1', (y + h).toFixed(1));
        line.setAttribute('x2', (x + w).toFixed(1));
        line.setAttribute('y2', (y + h).toFixed(1));
        line.setAttribute('stroke', color);
        line.setAttribute('stroke-width', strokeW.toFixed(2));
        line.setAttribute('stroke-linecap', 'round');
        g.appendChild(line);
      }
    } else {
      g.setAttribute('opacity', activeTool === 'highlight' ? '0.34' : '0.26');
      g.style.mixBlendMode = 'multiply';
      for (const r of merged) {
        const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
        const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
        const x = Math.min(vx1, vx2);
        const y = Math.min(vy1, vy2);
        const w = Math.abs(vx2 - vx1);
        const h = Math.abs(vy2 - vy1);

        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', x.toFixed(1));
        rect.setAttribute('y', y.toFixed(1));
        rect.setAttribute('width', w.toFixed(1));
        rect.setAttribute('height', h.toFixed(1));
        rect.setAttribute('rx', '1.5');
        rect.setAttribute('fill', color);
        g.appendChild(rect);
      }
    }

    svg.replaceChildren(g);
    layer.classList.add('has-live-sel');
  };

  const extractCurrentSelection = (): SelectionPayload | null => {
    if (!viewport || !containerRef.current) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const layer = textLayerRef.current;
    if (!layer || !layer.contains(sel.getRangeAt(0).commonAncestorContainer)) return null;
    const range = constrainColumnSelection(sel, prevRangeRef.current);

    // Ignore line breaks & rejoin hyphenated words from PDF line wraps
    const text = normalizePdfText(sel.toString());
    if (!text) return null;

    const pageRect = containerRef.current.getBoundingClientRect();
    const clientRects = selectedTextRects(range, layer).filter(
      (r) =>
        r.width > 1.5 &&
        r.height > 1.5 &&
        r.right >= pageRect.left - 2 &&
        r.left <= pageRect.right + 2 &&
        r.bottom >= pageRect.top - 2 &&
        r.top <= pageRect.bottom + 2,
    );
    if (clientRects.length === 0) return null;

    const rawPdfRects: number[][] = [];
    let minTop = Infinity;
    let maxBottom = -Infinity;
    let avgCenterX = 0;

    for (const cr of clientRects) {
      const vx1 = cr.left - pageRect.left;
      const vy1 = cr.top - pageRect.top;
      const vx2 = cr.right - pageRect.left;
      const vy2 = cr.bottom - pageRect.top;

      const [px1, py1] = viewport.convertToPdfPoint(vx1, vy2);
      const [px2, py2] = viewport.convertToPdfPoint(vx2, vy1);

      rawPdfRects.push([
        Math.round(Math.min(px1, px2) * 100) / 100,
        Math.round(Math.min(py1, py2) * 100) / 100,
        Math.round(Math.max(px1, px2) * 100) / 100,
        Math.round(Math.max(py1, py2) * 100) / 100,
      ]);

      minTop = Math.min(minTop, cr.top);
      maxBottom = Math.max(maxBottom, cr.bottom);
      avgCenterX += (cr.left + cr.right) / 2;
    }

    avgCenterX /= clientRects.length;

    const mergedRects = mergeLineRects(rawPdfRects);
    const finalRects = mergedRects.length > 0 ? mergedRects : rawPdfRects;

    return {
      text,
      pageIndex,
      rects: finalRects,
      anchorX: avgCenterX,
      anchorY: minTop,
      anchorBottom: maxBottom,
    };
  };

  // Capture text selection for 划词翻译 (1s idle debounce), 高亮, 下划线, and AI context option
  const scheduleSelectionCommit = (delayMs: number) => {
    if (selectionIdleTimerRef.current !== null) {
      window.clearTimeout(selectionIdleTimerRef.current);
      selectionIdleTimerRef.current = null;
    }
    if (contextEmitTimerRef.current !== null) {
      window.clearTimeout(contextEmitTimerRef.current);
      contextEmitTimerRef.current = null;
    }

    // Promptly sync clean selected excerpt to AI Chat context option (~320ms) without popping up translation
    if (toolMode === 'select') {
      contextEmitTimerRef.current = window.setTimeout(() => {
        contextEmitTimerRef.current = null;
        if (isPointerSelectingTextRef.current) return;
        const payload = extractCurrentSelection();
        if (payload) {
          onSelectionContextChangeRef.current?.({
            text: payload.text,
            pageIndex: payload.pageIndex,
          });
        }
      }, 320);
    }

    selectionIdleTimerRef.current = window.setTimeout(() => {
      selectionIdleTimerRef.current = null;
      if (isPointerSelectingTextRef.current) return;
      if (toolMode !== 'select' && toolMode !== 'highlight' && toolMode !== 'underline') return;

      const payload = extractCurrentSelection();
      if (!payload) return;

      if (toolMode === 'highlight' || toolMode === 'underline') {
        onCreateTextMark(toolMode, pageIndex, payload.text, payload.rects, highlightColor);
        window.getSelection()?.removeAllRanges();
        clearLiveSelectionOverlay();
        resetEndOfContent();
        onTextSelected(null);
        return;
      }

      resetEndOfContent();
      onSelectionContextChangeRef.current?.({
        text: payload.text,
        pageIndex: payload.pageIndex,
      });
      onTextSelected(payload);
    }, delayMs);
  };

  const scheduleSelectionCommitRef = useRef(scheduleSelectionCommit);
  scheduleSelectionCommitRef.current = scheduleSelectionCommit;
  const selectionTranslateDelayRef = useRef(selectionTranslateDelayMs);
  selectionTranslateDelayRef.current = Math.max(150, Math.min(5000, selectionTranslateDelayMs || 1000));

  // Unified text-selection lifecycle across select / highlight / underline modes:
  // 1. Adopts official PDF.js TextLayerBuilder prevRange + endOfContent repositioning for ALL
  //    input types (mouse, stylus, AND Android touch teardrop handles) so dragging across
  //    whitespace gaps never jumps to selecting the entire paragraph/page.
  // 2. Paints a smooth per-line merged live SVG selection overlay (zero React re-renders)
  //    so even LaTeX/academic PDFs highlight continuously across sentences instead of word-by-word.
  // 3. Listens on window pointerup/pointercancel/blur so releasing outside the page still commits.
  useEffect(() => {
    const isTextTool =
      toolMode === 'select' || toolMode === 'highlight' || toolMode === 'underline';
    if (!isVisible || !isTextTool) {
      clearLiveSelectionOverlay();
      return;
    }

    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        clearLiveSelectionOverlay();
        if (selectionIdleTimerRef.current !== null) {
          window.clearTimeout(selectionIdleTimerRef.current);
          selectionIdleTimerRef.current = null;
        }
        if (contextEmitTimerRef.current !== null) {
          window.clearTimeout(contextEmitTimerRef.current);
          contextEmitTimerRef.current = null;
        }
        if (!isPointerSelectingTextRef.current) {
          resetEndOfContent();
        }
        return;
      }

      const layer = textLayerRef.current;
      if (!layer) return;
      try {
        if (!layer.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          clearLiveSelectionOverlay();
          if (!isPointerSelectingTextRef.current) {
            resetEndOfContent();
          }
          return;
        }

        const range = constrainColumnSelection(
          sel, prevRangeRef.current, textSelectStartRef.current?.target,
        );
        // Paint smooth merged per-line live selection preview (hides choppy word-by-word ::selection)
        paintLiveSelectionOverlay(range, toolMode);

        // Official PDF.js Chromium anti-jump logic using prevRange boundary comparison
        // (works for mouse drag, stylus drag, AND Android dual teardrop selection handles!)
        layer.classList.add('selecting');
        const prev = prevRangeRef.current;
        let modifyStart = false;
        if (prev) {
          try {
            modifyStart =
              range.compareBoundaryPoints(Range.END_TO_END, prev) === 0 ||
              range.compareBoundaryPoints(Range.START_TO_END, prev) === 0;
          } catch {
            modifyStart = isSelectionBackward(sel);
          }
        } else {
          modifyStart = isSelectionBackward(sel);
        }

        const boundaryNode = modifyStart ? range.startContainer : range.endContainer;
        const anchorSpan = getDirectTextChild(layer, boundaryNode);
        if (anchorSpan) {
          repositionEndOfContent(layer, anchorSpan, modifyStart);
        }
        prevRangeRef.current = range.cloneRange();

        if (isPointerSelectingTextRef.current && lastSelectPointerTypeRef.current !== 'touch') {
          return;
        }

        // Not actively mouse/stylus dragging -> Android teardrop selection handles adjusting
        if (toolMode === 'select') {
          scheduleSelectionCommitRef.current(selectionTranslateDelayRef.current);
        } else {
          scheduleSelectionCommitRef.current(850);
        }
      } catch {
        // ignore
      }
    };

    const finishTextPointer = (ev: PointerEvent, cancelled: boolean) => {
      if (!isPointerSelectingTextRef.current) return;
      isPointerSelectingTextRef.current = false;
      resetEndOfContent();

      const start = textSelectStartRef.current;
      textSelectStartRef.current = null;
      const pointerType = ev.pointerType || start?.pointerType || lastSelectPointerTypeRef.current;
      const dragDist = start ? Math.hypot(ev.clientX - start.x, ev.clientY - start.y) : 0;

      if (cancelled) {
        // On Android WebView, long-press word selection may fire pointercancel once OS handles appear
        const sel = window.getSelection();
        const layer = textLayerRef.current;
        if (sel && !sel.isCollapsed && sel.rangeCount > 0 && layer) {
          try {
            if (layer.contains(sel.getRangeAt(0).commonAncestorContainer)) {
              paintLiveSelectionOverlay(constrainColumnSelection(sel, null, start?.target), toolMode);
              scheduleSelectionCommitRef.current(
                toolMode === 'select' ? selectionTranslateDelayRef.current : 850,
              );
            }
          } catch {
            // ignore
          }
        }
        return;
      }

      if (toolMode === 'select') {
        scheduleSelectionCommitRef.current(selectionTranslateDelayRef.current);
        return;
      }

      // Highlight / Underline: commit immediately for mouse or dragged stylus;
      // allow comfortable handle-adjustment time on touch or in-place long-press
      const isDirectDrag =
        pointerType === 'mouse' || (pointerType === 'pen' && dragDist >= 8);
      scheduleSelectionCommitRef.current(isDirectDrag ? 120 : 850);
    };

    const onWindowPointerUp = (ev: PointerEvent) => finishTextPointer(ev, false);
    const onWindowPointerCancel = (ev: PointerEvent) => finishTextPointer(ev, true);
    const onWindowBlur = () => {
      isPointerSelectingTextRef.current = false;
      textSelectStartRef.current = null;
      resetEndOfContent();
    };

    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerCancel);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
      isPointerSelectingTextRef.current = false;
      textSelectStartRef.current = null;
      clearLiveSelectionOverlay();
      resetEndOfContent();
      if (selectionIdleTimerRef.current !== null) {
        window.clearTimeout(selectionIdleTimerRef.current);
        selectionIdleTimerRef.current = null;
      }
      if (contextEmitTimerRef.current !== null) {
        window.clearTimeout(contextEmitTimerRef.current);
        contextEmitTimerRef.current = null;
      }
    };
  }, [isVisible, toolMode]);

  // Allow tapping existing highlight/underline annotations even while TextLayer sits on top in select mode
  const handleTextLayerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!viewport) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const vx = e.clientX - rect.left;
    const vy = e.clientY - rect.top;

    for (const ann of activeAnnotations) {
      if (ann.type !== 'highlight' && ann.type !== 'underline') continue;
      if (!ann.position.rects) continue;
      for (const r of mergeLineRects(ann.position.rects)) {
        const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
        const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
        const minX = Math.min(vx1, vx2) - 4;
        const maxX = Math.max(vx1, vx2) + 4;
        const minY = Math.min(vy1, vy2) - 4;
        const maxY = Math.max(vy1, vy2) + 4;
        if (vx >= minX && vx <= maxX && vy >= minY && vy <= maxY) {
          e.stopPropagation();
          onSelectAnnotation(ann, e.clientX, e.clientY);
          return;
        }
      }
    }
  };

  const activeAnnotations = annotations.filter((a) => a.syncStatus !== 'pending_delete');

  const getCursorClass = (): string => {
    if (!isCanvasActive) return 'pointer-events-none';
    if (toolMode === 'eraser' || toolMode === 'rect' || toolMode === 'arrow' || toolMode === 'area') {
      return 'pointer-events-auto cursor-crosshair';
    }
    if (toolMode === 'text') return 'pointer-events-auto cursor-text';
    if (toolMode === 'note') return 'pointer-events-auto cursor-cell';
    return 'pointer-events-auto cursor-default';
  };

  return (
    <div
      ref={containerRef}
      data-page-number={pageNumber}
      className={`relative mx-auto my-3 shadow-md ring-1 ring-slate-300/70 ${
        isCanvasActive ? 'select-none' : ''
      } pdf-paper-${theme}`}
      style={{
        width: `${dimensions.width}px`,
        height: `${dimensions.height}px`,
      }}
    >
      {/* 1. Base PDF Canvas (blends directly into paper tint for genuine sepia/green paper!) */}
      <canvas ref={pdfCanvasRef} className={`block w-full h-full select-none pdf-canvas-${theme}`} />

      {/* 2. Saved Annotations SVG Layer (Highlights, Underlines, Pressure Ink, Marker, Area, Notes, Text) */}
      {viewport && (
        <svg
          className="absolute inset-0 z-[1] w-full h-full pointer-events-none select-none"
          width={dimensions.width}
          height={dimensions.height}
          viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
        >
          {sourceRects.map((rect,i) => {
            const [x,y,x2,y2]=viewport.convertToViewportRectangle(rect);
            return <rect key={i} ref={i===0?sourceRef:undefined} x={Math.min(x,x2)} y={Math.min(y,y2)}
              width={Math.abs(x-x2)} height={Math.abs(y-y2)} fill="#facc15" fillOpacity={0.32} stroke="#eab308" />;
          })}
          {activeAnnotations.map((ann) => {
            if (ann.type === 'ink' && ann.position.paths) {
              const strokeOpacity = ann.position.opacity ?? 0.94;
              const isTranslucentMarker = strokeOpacity < 0.7;
              const baseW = (ann.position.width || 2) * scale;

              return (
                <g
                  key={ann.id}
                  opacity={strokeOpacity}
                  style={isTranslucentMarker ? { mixBlendMode: 'multiply' } : undefined}
                >
                  {ann.position.paths.map((flat, idx) => {
                    if (flat.length < 4) return null;
                    const pressureArr = ann.position.pressures?.[idx];

                    // Render variable-width calligraphic path when pressure samples exist
                    if (pressureArr && pressureArr.length * 2 === flat.length) {
                      const samples: StrokeSample[] = [];
                      for (let i = 0; i + 1 < flat.length; i += 2) {
                        const [vx, vy] = viewport.convertToViewportPoint(flat[i], flat[i + 1]);
                        samples.push({ x: vx, y: vy, pressure: pressureArr[i / 2] ?? 0.5 });
                      }
                      const d = buildPressureStrokePath(samples, baseW, true, {
                        pressureStrength: ann.position.pressureStrength ?? 1.0,
                        taper: ann.position.taper ?? 0.55,
                      });
                      return <path key={idx} d={d} fill={ann.color || '#dc2626'} />;
                    }

                    const pts: string[] = [];
                    for (let i = 0; i + 1 < flat.length; i += 2) {
                      const [vx, vy] = viewport.convertToViewportPoint(flat[i], flat[i + 1]);
                      pts.push(`${vx.toFixed(1)},${vy.toFixed(1)}`);
                    }
                    return (
                      <polyline
                        key={idx}
                        points={pts.join(' ')}
                        fill="none"
                        stroke={ann.color || '#dc2626'}
                        strokeWidth={baseW}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    );
                  })}
                </g>
              );
            }

            if (ann.type === 'image' && ann.position.rects?.[0]) {
              const r = ann.position.rects[0];
              const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
              const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
              const x = Math.min(vx1, vx2);
              const y = Math.min(vy1, vy2);
              const w = Math.abs(vx2 - vx1);
              const h = Math.abs(vy2 - vy1);
              return (
                <g
                  key={ann.id}
                  className="pointer-events-auto cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(ann, ev.clientX, ev.clientY);
                  }}
                >
                  <rect
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    rx={3}
                    fill={ann.color || '#ffd400'}
                    fillOpacity={0.14}
                    stroke={ann.color || '#ffd400'}
                    strokeWidth={2}
                  />
                </g>
              );
            }

            if (ann.type === 'note' && ann.position.rects?.[0]) {
              const r = ann.position.rects[0];
              const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
              const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
              const cx = (vx1 + vx2) / 2;
              const cy = (vy1 + vy2) / 2;
              return (
                <g
                  key={ann.id}
                  transform={`translate(${cx - 12}, ${cy - 12})`}
                  className="pointer-events-auto cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(ann, ev.clientX, ev.clientY);
                  }}
                >
                  {/* Generous transparent touch target for tablet fingers/stylus */}
                  <rect x={-7} y={-7} width={38} height={38} rx={10} fill="transparent" />
                  <rect
                    width={24}
                    height={24}
                    rx={6}
                    fill={ann.color || '#ffd400'}
                    stroke="#ffffff"
                    strokeWidth={2}
                    filter="drop-shadow(0 2px 3px rgba(0,0,0,0.22))"
                  />
                  <line x1={6} y1={9} x2={18} y2={9} stroke="#1e293b" strokeWidth={1.6} strokeLinecap="round" />
                  <line x1={6} y1={13} x2={18} y2={13} stroke="#1e293b" strokeWidth={1.6} strokeLinecap="round" />
                  <line x1={6} y1={17} x2={13} y2={17} stroke="#1e293b" strokeWidth={1.6} strokeLinecap="round" />
                </g>
              );
            }

            if (ann.type === 'text' && ann.position.rects?.[0]) {
              const r = ann.position.rects[0];
              const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
              const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
              const x = Math.min(vx1, vx2);
              const y = Math.min(vy1, vy2);
              const fontSize = (ann.position.fontSize || 12) * scale;
              const lines = (ann.text || ann.comment || '点击编辑文本').split('\n');
              return (
                <g
                  key={ann.id}
                  className="pointer-events-auto cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(ann, ev.clientX, ev.clientY);
                  }}
                >
                  <text
                    x={x}
                    y={y + fontSize}
                    fill={ann.color || '#dc2626'}
                    fontSize={fontSize}
                    fontWeight={500}
                    style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
                  >
                    {lines.map((line, i) => (
                      <tspan key={i} x={x} dy={i === 0 ? 0 : fontSize * 1.35}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            }

            if (ann.position.rects && ann.position.rects.length > 0) {
              const displayRects = mergeLineRects(ann.position.rects);
              if (ann.type === 'underline') {
                return (
                  <g key={ann.id} className="pointer-events-auto cursor-pointer">
                    {displayRects.map((r, idx) => {
                      const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
                      const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
                      const x = Math.min(vx1, vx2);
                      const y = Math.min(vy1, vy2);
                      const w = Math.abs(vx2 - vx1);
                      const h = Math.abs(vy2 - vy1);
                      return (
                        <g
                          key={idx}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onSelectAnnotation(ann, ev.clientX, ev.clientY);
                          }}
                        >
                          <rect x={x} y={y} width={w} height={h} fill="transparent" />
                          <line
                            x1={x}
                            y1={y + h}
                            x2={x + w}
                            y2={y + h}
                            stroke={ann.color || '#2ea8e5'}
                            strokeWidth={Math.max(1.8, 2.0 * scale)}
                            strokeLinecap="round"
                          />
                        </g>
                      );
                    })}
                  </g>
                );
              }
              return (
                <g
                  key={ann.id}
                  className="pointer-events-auto cursor-pointer"
                  opacity={0.34}
                  style={{ mixBlendMode: 'multiply' }}
                >
                  {displayRects.map((r, idx) => {
                    const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
                    const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
                    const x = Math.min(vx1, vx2);
                    const y = Math.min(vy1, vy2);
                    const w = Math.abs(vx2 - vx1);
                    const h = Math.abs(vy2 - vy1);
                    return (
                      <rect
                        key={idx}
                        x={x}
                        y={y}
                        width={w}
                        height={h}
                        rx={1.5}
                        fill={ann.color || '#ffd400'}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onSelectAnnotation(ann, ev.clientX, ev.clientY);
                        }}
                      />
                    );
                  })}
                </g>
              );
            }

            return null;
          })}
        </svg>
      )}

      {/* 2.5 Live Merged Text-Selection Preview Overlay (zero React re-renders, eliminates word-by-word gaps!) */}
      <svg
        ref={liveSelSvgRef}
        className="absolute inset-0 z-[1] w-full h-full pointer-events-none select-none"
        width={dimensions.width}
        height={dimensions.height}
        viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
      />

      {/* 3. PDF.js Selectable TextLayer (z-index: 2, with dynamic .endOfContent anti-jump sentinel) */}
      <div
        ref={textLayerRef}
        className={`zotink-text-layer ${isCanvasActive ? 'pointer-events-none' : 'pointer-events-auto'}`}
        onClick={handleTextLayerClick}
        onPointerDown={(e) => {
          const pointerType = e.pointerType || 'mouse';
          lastSelectPointerTypeRef.current = pointerType;
          prevRangeRef.current = null;
          textSelectStartRef.current = {
            x: e.clientX, y: e.clientY, pointerType, target: e.target as Node,
          };
          isPointerSelectingTextRef.current = true;
          if (selectionIdleTimerRef.current !== null) {
            window.clearTimeout(selectionIdleTimerRef.current);
            selectionIdleTimerRef.current = null;
          }
          if (contextEmitTimerRef.current !== null) {
            window.clearTimeout(contextEmitTimerRef.current);
            contextEmitTimerRef.current = null;
          }
          const layer = textLayerRef.current;
          if (layer && pointerType !== 'touch' && e.detail < 2) {
            const targetSpan =
              getDirectTextChild(layer, e.target as Node) ||
              findNearestTextSpan(layer, e.clientX, e.clientY);
            if (targetSpan) {
              repositionEndOfContent(layer, targetSpan, false);
            }
            layer.classList.add('selecting');
          }
        }}
      />

      {/* 3.5 Interactive Sticky Notes / Free Text / Area Boxes overlay so they remain tappable above TextLayer */}
      {viewport && !isCanvasActive && (
        <svg
          className="absolute inset-0 z-[3] w-full h-full pointer-events-none select-none"
          width={dimensions.width}
          height={dimensions.height}
          viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}
        >
          {activeAnnotations.map((ann) => {
            if (ann.type === 'note' && ann.position.rects?.[0]) {
              const r = ann.position.rects[0];
              const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
              const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
              const cx = (vx1 + vx2) / 2;
              const cy = (vy1 + vy2) / 2;
              return (
                <rect
                  key={`hit_${ann.id}`}
                  x={cx - 18}
                  y={cy - 18}
                  width={36}
                  height={36}
                  rx={10}
                  fill="transparent"
                  className="pointer-events-auto cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(ann, ev.clientX, ev.clientY);
                  }}
                />
              );
            }
            if (ann.type === 'text' && ann.position.rects?.[0]) {
              const r = ann.position.rects[0];
              const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
              const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
              const x = Math.min(vx1, vx2);
              const y = Math.min(vy1, vy2);
              const w = Math.max(24, Math.abs(vx2 - vx1));
              const h = Math.max(18, Math.abs(vy2 - vy1));
              return (
                <rect
                  key={`hit_${ann.id}`}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  fill="transparent"
                  className="pointer-events-auto cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(ann, ev.clientX, ev.clientY);
                  }}
                />
              );
            }
            if (ann.type === 'image' && ann.position.rects?.[0]) {
              const r = ann.position.rects[0];
              const [vx1, vy1] = viewport.convertToViewportPoint(r[0], r[1]);
              const [vx2, vy2] = viewport.convertToViewportPoint(r[2], r[3]);
              const x = Math.min(vx1, vx2);
              const y = Math.min(vy1, vy2);
              const w = Math.max(24, Math.abs(vx2 - vx1));
              const h = Math.max(18, Math.abs(vy2 - vy1));
              return (
                <rect
                  key={`hit_${ann.id}`}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  className="pointer-events-auto cursor-pointer"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(ann, ev.clientX, ev.clientY);
                  }}
                />
              );
            }
            return null;
          })}
        </svg>
      )}

      {/* 4. Live Stylus / Shape / Note / Text Interaction Canvas */}
      <canvas
        ref={drawCanvasRef}
        className={`absolute inset-0 z-[4] select-none ${getCursorClass()}`}
        style={{
          touchAction: getIdleTouchAction(),
          WebkitTouchCallout: 'none',
          WebkitUserSelect: 'none',
          userSelect: 'none',
        }}
        onContextMenu={(e) => e.preventDefault()}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
      />

      {/* Subtle page badge */}
      <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-slate-900/55 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
        {pageNumber}
      </div>
    </div>
  );
};
