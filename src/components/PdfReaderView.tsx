import type { ReadingImage } from '../types';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ArrowLeft,
  ArrowUpRight,
  BoxSelect,
  Camera,
  Check,
  CloudUpload,
  Columns2,
  Copy,
  Download,
  Eraser,
  Eye,
  Feather,
  GripHorizontal,
  Hand,
  HelpCircle,
  Highlighter,
  ImagePlus,
  Languages,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  MousePointer2,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  PenLine,
  PenTool,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Type,
  Underline,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  INK_COLORS,
  ZOTERO_COLORS,
  type AppSettings,
  type FigureKind,
  type PaperAnnotation,
  type PaperNote,
  type PdfFigureItem,
  type ReadingTheme,
  type ToolMode,
  type ZoteroItem,
} from '../types';
import {
  deleteAnnotationLocal,
  getAnnotationsByAttachment,
  putAnnotation,
  putCustomFigure,
} from '../services/db';
import { pushPendingAnnotations } from '../services/zotero';
import { TRANSLATOR_ENGINES, translateWithPlugin } from '../services/translator';
import { getVerifiedVisionModels, translateScreenshotWithAiStream } from '../services/ai';
import { exportAnnotatedPdf, exportOriginalPdf } from '../services/pdfExport';
import { buildPressureStrokePath } from '../utils/strokeMath';
import { PdfPageCanvas, type SelectionPayload } from './PdfPageCanvas';
import { PdfLeftSidebar } from './PdfLeftSidebar';
import type { SettingsTab } from './SettingsModal';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfReaderViewProps {
  paper: ZoteroItem;
  attachmentKey: string;
  pdfAttachments: ZoteroItem[];
  pdfData: ArrayBuffer;
  initialPage?: number;
  jumpToPageRequest?: { pageNumber: number; rects?: number[][]; nonce: number } | null;
  onAskImage: (image: ReadingImage) => void;
  captureAiNonce: number;
  captureFigureRequestNonce?: number;
  captureNoteScreenshotNonce?: number;
  captureScreenshotTranslateNonce?: number;
  createTextMarkRequest?: {
    type: 'highlight' | 'underline';
    pageIndex: number;
    text: string;
    rects: number[][];
    color: string;
    nonce: number;
  } | null;
  translateTabDocked?: boolean;
  onDockedSelection?: (req: { text: string; pageIndex: number; rects: number[][] }) => void;
  onDockedScreenshot?: (req: { pageNumber: number; imageUrl: string; extractedText: string }) => void;
  onDockTranslateTab?: () => void;
  onOpenSettings?: (initialTab?: SettingsTab) => void;
  paperNotes: PaperNote[];
  activeNoteId: string | null;
  onSelectActiveNote: (noteId: string) => void;
  onOpenNotesTab: () => void;
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
  onSwitchAttachment: (att: ZoteroItem) => void;
  onOpenSplitPicker: () => void;
  splitActive: boolean;
  onBack: () => void;
  rightPanelOpen: boolean;
  onToggleRightPanel: () => void;
  onAskAiWithQuote: (quote: string, pageIndex: number, promptPrefix?: string) => void;
  onSelectionContextChange?: (ctx: { text: string; pageIndex: number } | null) => void;
  onAppendToNote: (markdownSnippet: string) => void;
  onCustomFigureAdded: (fig: PdfFigureItem) => void;
  onPdfDocReady: (doc: PDFDocumentProxy) => void;
  onCurrentPageChange: (pageIndex: number) => void;
  onProgressChange: (currentPage: number, totalPages: number) => void;
}

const READING_THEMES: Array<{ id: ReadingTheme; label: string; dotClass: string; viewportBg: string }> = [
  { id: 'light', label: '白', dotClass: 'bg-white border-slate-300', viewportBg: 'bg-slate-200/80' },
  { id: 'sepia', label: '暖', dotClass: 'bg-[#f4ecd8] border-amber-300', viewportBg: 'bg-[#e8dec8]' },
  { id: 'green', label: '绿', dotClass: 'bg-[#d9ecd9] border-emerald-300', viewportBg: 'bg-[#cde0ce]' },
  { id: 'dark', label: '夜', dotClass: 'bg-slate-800 border-slate-600', viewportBg: 'bg-slate-900' },
];

const TOOL_ITEMS: Array<{ mode: ToolMode; label: string; icon: React.ReactNode; activeClass: string }> = [
  { mode: 'select', label: '划词 / 浏览', icon: <MousePointer2 className="h-4 w-4" />, activeClass: 'bg-white text-blue-600 shadow-sm' },
  { mode: 'highlight', label: '高亮标注', icon: <Highlighter className="h-4 w-4" />, activeClass: 'bg-white text-amber-600 shadow-sm' },
  { mode: 'underline', label: '下划线标注', icon: <Underline className="h-4 w-4" />, activeClass: 'bg-white text-sky-600 shadow-sm' },
  { mode: 'pen', label: '钢笔（压感）', icon: <PenTool className="h-4 w-4" />, activeClass: 'bg-white text-rose-600 shadow-sm' },
  { mode: 'gelPen', label: '中性笔（无压感）', icon: <PenLine className="h-4 w-4" />, activeClass: 'bg-white text-blue-700 shadow-sm' },
  { mode: 'marker', label: '手绘荧光笔', icon: <Feather className="h-4 w-4" />, activeClass: 'bg-white text-yellow-600 shadow-sm' },
  { mode: 'note', label: '便签批注', icon: <StickyNote className="h-4 w-4" />, activeClass: 'bg-white text-amber-700 shadow-sm' },
  { mode: 'text', label: '插入文本', icon: <Type className="h-4 w-4" />, activeClass: 'bg-white text-indigo-600 shadow-sm' },
  { mode: 'rect', label: '矩形框', icon: <Square className="h-4 w-4" />, activeClass: 'bg-white text-emerald-600 shadow-sm' },
  { mode: 'arrow', label: '箭头标注', icon: <ArrowUpRight className="h-4 w-4" />, activeClass: 'bg-white text-emerald-600 shadow-sm' },
  { mode: 'area', label: '区域框选', icon: <BoxSelect className="h-4 w-4" />, activeClass: 'bg-white text-violet-600 shadow-sm' },
  { mode: 'eraser', label: '橡皮擦', icon: <Eraser className="h-4 w-4" />, activeClass: 'bg-white text-slate-900 shadow-sm' },
];

const PALETTE_SWATCHES = [
  '#0f172a',
  '#475569',
  '#b91c1c',
  '#ea580c',
  '#d97706',
  '#15803d',
  '#0f766e',
  '#0369a1',
  '#1d4ed8',
  '#6d28d9',
  '#be185d',
  '#92400e',
];

const PREVIEW_SAMPLES = [
  { x: 10, y: 20, pressure: 0.2 },
  { x: 32, y: 12, pressure: 0.55 },
  { x: 64, y: 10, pressure: 0.92 },
  { x: 96, y: 22, pressure: 0.72 },
  { x: 132, y: 24, pressure: 0.45 },
  { x: 164, y: 14, pressure: 0.18 },
];

export const PdfReaderView: React.FC<PdfReaderViewProps> = ({
  paper,
  attachmentKey,
  pdfAttachments,
  pdfData,
  initialPage,
  jumpToPageRequest,
  onAskImage, captureAiNonce,
  captureFigureRequestNonce,
  captureNoteScreenshotNonce,
  captureScreenshotTranslateNonce,
  createTextMarkRequest,
  translateTabDocked,
  onDockedSelection,
  onDockedScreenshot,
  onDockTranslateTab,
  onOpenSettings,
  paperNotes,
  activeNoteId,
  onSelectActiveNote,
  onOpenNotesTab,
  settings,
  onUpdateSettings,
  onSwitchAttachment,
  onOpenSplitPicker,
  splitActive,
  onBack,
  rightPanelOpen,
  onToggleRightPanel,
  onAskAiWithQuote,
  onSelectionContextChange,
  onAppendToNote,
  onCustomFigureAdded,
  onPdfDocReady,
  onCurrentPageChange,
  onProgressChange,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pagesWrapperRef = useRef<HTMLDivElement>(null);
  const penDrawingRef = useRef(false);
  const scaleRef = useRef(settings.reader.defaultScale || 1.25);
  const lastSelectionKeyRef = useRef<string>('');
  const pendingZoomAnchorRef = useRef<{
    pageNumber: number;
    relX: number;
    relY: number;
    focalViewportX: number;
    focalViewportY: number;
  } | null>(null);
  const progressCbRef = useRef(onProgressChange);
  progressCbRef.current = onProgressChange;
  const pageChangeCbRef = useRef(onCurrentPageChange);
  pageChangeCbRef.current = onCurrentPageChange;

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [defaultBaseDims, setDefaultBaseDims] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInputOpen, setPageInputOpen] = useState(false);
  const [pageInputVal, setPageInputVal] = useState('');
  const [focusMode, setFocusMode] = useState(false);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingMsg, setExportingMsg] = useState<string | null>(null);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set([1, 2, 3]));
  const [scale, setScale] = useState(settings.reader.defaultScale || 1.25);
  const [pinchZoomPercent, setPinchZoomPercent] = useState<number | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(true);

  scaleRef.current = scale;

  // Capture exact page-relative coordinate under a screen focal point before scale changes
  const captureZoomAnchor = useCallback((focalClientX: number, focalClientY: number) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const cRect = container.getBoundingClientRect();
    const pageNodes = Array.from(container.querySelectorAll<HTMLElement>('[data-page-number]'));
    if (pageNodes.length === 0) return;

    let bestEl: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const el of pageNodes) {
      const r = el.getBoundingClientRect();
      if (focalClientY >= r.top && focalClientY <= r.bottom) {
        bestEl = el;
        break;
      }
      const dist = Math.min(Math.abs(focalClientY - r.top), Math.abs(focalClientY - r.bottom));
      if (dist < bestDist) {
        bestDist = dist;
        bestEl = el;
      }
    }
    if (!bestEl) return;

    const pageNum = Number(bestEl.dataset.pageNumber || 1);
    const pRect = bestEl.getBoundingClientRect();
    pendingZoomAnchorRef.current = {
      pageNumber: pageNum,
      relX: (focalClientX - pRect.left) / Math.max(1, pRect.width),
      relY: (focalClientY - pRect.top) / Math.max(1, pRect.height),
      focalViewportX: focalClientX - cRect.left,
      focalViewportY: focalClientY - cRect.top,
    };
  }, []);

  const applyScalePreservingView = useCallback(
    (nextScale: number) => {
      const container = scrollContainerRef.current;
      if (container) {
        const r = container.getBoundingClientRect();
        captureZoomAnchor(r.left + r.width / 2, r.top + r.height * 0.42);
      }
      setScale(Math.max(0.55, Math.min(2.8, Number(nextScale.toFixed(2)))));
    },
    [captureZoomAnchor],
  );

  // Synchronously restore exact focal page position on the exact frame `scale` commits
  // (zero async drift, zero margin drift, zero flicker!)
  useLayoutEffect(() => {
    const wrapper = pagesWrapperRef.current;
    if (wrapper) {
      wrapper.style.transform = '';
    }
    const anchor = pendingZoomAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    pendingZoomAnchorRef.current = null;

    const pageEl = container.querySelector<HTMLElement>(
      `[data-page-number="${anchor.pageNumber}"]`,
    );
    if (!pageEl) return;

    const cRect = container.getBoundingClientRect();
    const pRect = pageEl.getBoundingClientRect();
    const targetClientX = pRect.left + anchor.relX * pRect.width;
    const targetClientY = pRect.top + anchor.relY * pRect.height;
    const desiredClientX = cRect.left + anchor.focalViewportX;
    const desiredClientY = cRect.top + anchor.focalViewportY;

    container.scrollLeft = Math.max(0, container.scrollLeft + (targetClientX - desiredClientX));
    container.scrollTop = Math.max(0, container.scrollTop + (targetClientY - desiredClientY));
  }, [scale]);

  // Smooth two-finger pinch-to-zoom on Android tablets (focal-point anchored, zero shift on release!)
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let pinching = false;
    let waitAllFingersUp = false;
    let startDist = 0;
    let startScale = 1;
    let pendingScale = 1;
    let focalClientX = 0;
    let focalClientY = 0;

    const getTouchDist = (t1: Touch, t2: Touch) =>
      Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

    const onTouchStart = (ev: TouchEvent) => {
      if (penDrawingRef.current) return;
      if (ev.touches.length === 2) {
        const d = getTouchDist(ev.touches[0], ev.touches[1]);
        if (d < 24) return;
        pinching = true;
        waitAllFingersUp = false;
        startDist = d;
        startScale = scaleRef.current;
        pendingScale = startScale;
        focalClientX = (ev.touches[0].clientX + ev.touches[1].clientX) / 2;
        focalClientY = (ev.touches[0].clientY + ev.touches[1].clientY) / 2;
        captureZoomAnchor(focalClientX, focalClientY);

        const wrapper = pagesWrapperRef.current;
        if (wrapper) {
          const wRect = wrapper.getBoundingClientRect();
          const originX = focalClientX - wRect.left;
          const originY = focalClientY - wRect.top;
          wrapper.style.transformOrigin = `${originX.toFixed(1)}px ${originY.toFixed(1)}px`;
        }
      }
    };

    const onTouchMove = (ev: TouchEvent) => {
      if (waitAllFingersUp) {
        // Prevent residual single-finger drag right after lifting 1 of 2 pinch fingers from flinging the page!
        ev.preventDefault();
        return;
      }
      if (!pinching) return;
      if (penDrawingRef.current || ev.touches.length !== 2) {
        return;
      }
      ev.preventDefault();
      const d = getTouchDist(ev.touches[0], ev.touches[1]);
      if (startDist <= 0) return;
      const rawNext = startScale * (d / startDist);
      pendingScale = Math.max(0.55, Math.min(2.8, rawNext));
      const ratio = pendingScale / startScale;
      const wrapper = pagesWrapperRef.current;
      if (wrapper) {
        wrapper.style.transform = `scale(${ratio.toFixed(4)})`;
      }
      setPinchZoomPercent(Math.round(pendingScale * 100));
    };

    const finishPinch = (ev: TouchEvent) => {
      if (pinching && ev.touches.length < 2) {
        pinching = false;
        waitAllFingersUp = ev.touches.length > 0;
        setPinchZoomPercent(null);

        const nextScale = Number(pendingScale.toFixed(2));
        if (Math.abs(nextScale - startScale) >= 0.03) {
          // Keep CSS transform until useLayoutEffect swaps dimensions + scroll atomically!
          setScale(nextScale);
        } else {
          pendingZoomAnchorRef.current = null;
          const wrapper = pagesWrapperRef.current;
          if (wrapper) {
            wrapper.style.transform = '';
          }
        }
      } else if (waitAllFingersUp && ev.touches.length === 0) {
        waitAllFingersUp = false;
      }
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', finishPinch, { passive: true });
    container.addEventListener('touchcancel', finishPinch, { passive: true });
    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', finishPinch);
      container.removeEventListener('touchcancel', finishPinch);
    };
  }, [captureZoomAnchor]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [capturePurpose, setCapturePurpose] = useState<
    'none' | 'ai' | 'figure' | 'note_screenshot' | 'translate_screenshot'
  >('none');
  // Screenshot Translation modal state
  const [screenshotTrans, setScreenshotTrans] = useState<{
    pageNumber: number;
    imageUrl: string;
    extractedText: string;
    mode: 'plugin' | 'vision';
    result: string;
    loading: boolean;
    error: string | null;
    engineLabel: string;
    providerId: string;
    model: string;
  } | null>(null);
  const screenshotTransAbortRef = useRef<AbortController | null>(null);
  // Quick preferences bubble + Resizable & Draggable floating selection popover state
  const [quickPrefsOpen, setQuickPrefsOpen] = useState(false);
  const [selPopoverSize, setSelPopoverSize] = useState<{ width: number; bodyMaxHeight: number }>({
    width: 360,
    bodyMaxHeight: 208,
  });
  const [selPopoverPos, setSelPopoverPos] = useState<{ left: number; top: number } | null>(null);
  const selMoveDragRef = useRef<{
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
  } | null>(null);
  const selResizeDragRef = useRef<{
    startX: number;
    startY: number;
    startWidth: number;
    startBodyH: number;
  } | null>(null);

  // Draggable offset for Screenshot Translation modal
  const [screenshotTransOffset, setScreenshotTransOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const screenshotTransDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const translationFontSize = Math.max(
    11,
    Math.min(24, Math.round(settings.translator.resultFontSize ?? 13)),
  );
  const adjustTranslationFontSize = useCallback(
    (delta: number) => {
      const nextSize = Math.max(11, Math.min(24, translationFontSize + delta));
      if (nextSize === translationFontSize) return;
      onUpdateSettings({
        ...settings,
        translator: {
          ...settings.translator,
          resultFontSize: nextSize,
        },
      });
    },
    [onUpdateSettings, settings, translationFontSize],
  );

  const verifiedVlModels = useMemo(() => getVerifiedVisionModels(settings.ai), [settings.ai]);

  // Popovers for custom color palette (up to 3 custom colors), custom stroke width, and pen pressure params
  const [colorPickerSlot, setColorPickerSlot] = useState<{ index: number; hex: string } | null>(null);
  const [customWidthPopoverOpen, setCustomWidthPopoverOpen] = useState(false);
  const [penParamsOpen, setPenParamsOpen] = useState(false);
  const [figureDraft, setFigureDraft] = useState<{
    pageNumber: number;
    yRatio: number;
    imageUrl: string;
    kinds: FigureKind[];
    label: string;
    caption: string;
  } | null>(null);
  const [latestAreaCrop, setLatestAreaCrop] = useState<{
    pageNumber: number;
    yRatio: number;
    imageUrl: string;
    extractedText?: string;
  } | null>(null);
  const [annotations, setAnnotations] = useState<PaperAnnotation[]>([]);
  const [syncingAnns, setSyncingAnns] = useState(false);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  // Floating selection popover & translation plugin state
  const [selection, setSelection] = useState<SelectionPayload | null>(null);
  const [wordTransText, setWordTransText] = useState<string>('');
  const [wordTransEngineLabel, setWordTransEngineLabel] = useState<string>('');
  const [wordTranslating, setWordTranslating] = useState(false);
  const [wordTransError, setWordTransError] = useState<string | null>(null);
  const transAbortRef = useRef<AbortController | null>(null);

  // Annotation inspector/editor popover (highlights, sticky notes, free text, area boxes)
  const [activeAnn, setActiveAnn] = useState<{
    ann: PaperAnnotation;
    x: number;
    y: number;
  } | null>(null);
  const [annTextDraft, setAnnTextDraft] = useState('');
  const [annCommentDraft, setAnnCommentDraft] = useState('');
  const [annColorDraft, setAnnColorDraft] = useState('#ffd400');

  const showToast = useCallback((msg: string) => {
    setSyncToast(msg);
    window.setTimeout(() => {
      setSyncToast((cur) => (cur === msg ? null : cur));
    }, 3000);
  }, []);

  // Load PDF document from ArrayBuffer
  useEffect(() => {
    let cancelled = false;
    setLoadingPdf(true);
    setLoadError(null);

    const copy = pdfData.slice(0);
    const loadingTask = pdfjsLib.getDocument({ data: copy });
    loadingTask.promise
      .then(async (doc) => {
        if (cancelled) {
          doc.destroy();
          return;
        }
        try {
          const p1 = await doc.getPage(1);
          if (!cancelled) {
            const vp1 = p1.getViewport({ scale: 1 });
            setDefaultBaseDims({ width: vp1.width, height: vp1.height });
          }
        } catch {
          // keep default A4 dims
        }
        if (cancelled) return;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        const startPage =
          initialPage && initialPage > 1 && initialPage <= doc.numPages ? initialPage : 1;
        setCurrentPage(startPage);
        setVisiblePages(
          new Set(
            [startPage - 1, startPage, startPage + 1, startPage + 2].filter(
              (p) => p >= 1 && p <= doc.numPages,
            ),
          ),
        );
        setLoadingPdf(false);
        onPdfDocReady(doc);
        progressCbRef.current(startPage, doc.numPages);

        if (startPage > 1) {
          window.setTimeout(() => {
            const el = scrollContainerRef.current?.querySelector(
              `[data-page-number="${startPage}"]`,
            );
            el?.scrollIntoView({ behavior: 'auto', block: 'start' });
            showToast(`已恢复上次阅读进度：第 ${startPage} / ${doc.numPages} 页`);
          }, 160);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'PDF 加载失败');
          setLoadingPdf(false);
        }
      });

    return () => {
      cancelled = true;
      loadingTask.destroy().catch(() => {});
    };
  }, [pdfData, onPdfDocReady]);

  // Load annotations for this attachment
  useEffect(() => {
    getAnnotationsByAttachment(attachmentKey).then((list) => {
      setAnnotations(list);
    });
  }, [attachmentKey]);

  useEffect(() => {
    if (!captureAiNonce) return;
    setToolMode('area');
    setCapturePurpose('ai');
    showToast('拖动框选图表、公式或文字，作为提问附件');
  }, [captureAiNonce, showToast]);

  // Activate manual figure box-capture mode when requested from the Figures tab
  useEffect(() => {
    if (captureFigureRequestNonce) {
      setToolMode('area');
      setCapturePurpose('figure');
      showToast('请在 PDF 页面上拖动框选 Figure / Table / 文段区域');
    }
  }, [captureFigureRequestNonce, showToast]);

  // Activate PDF screenshot-to-note box-capture mode when requested from Notes tab
  useEffect(() => {
    if (captureNoteScreenshotNonce) {
      setToolMode('area');
      setCapturePurpose('note_screenshot');
      showToast('请在 PDF 页面上拖动框选要插入笔记的截图区域');
    }
  }, [captureNoteScreenshotNonce, showToast]);

  // Activate PDF screenshot-translate mode when requested from the docked Translate tab
  useEffect(() => {
    if (captureScreenshotTranslateNonce) {
      setToolMode('area');
      setCapturePurpose('translate_screenshot');
      showToast('请在 PDF 页面上拖动框选要翻译的区域');
    }
  }, [captureScreenshotTranslateNonce, showToast]);

  // Dismiss floating selection popover automatically if user switches to docked Translate tab
  useEffect(() => {
    if (translateTabDocked && selection) {
      setSelection(null);
    }
  }, [translateTabDocked, selection]);

  // Track visible pages via IntersectionObserver + accurate scroll-based current-page & progress tracking
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || numPages === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.pageNumber || 0);
            if (!p) continue;
            if (entry.isIntersecting) {
              next.add(p);
              if (p > 1) next.add(p - 1);
              if (p < numPages) next.add(p + 1);
            }
          }
          return next;
        });
      },
      {
        root: container,
        rootMargin: '420px 0px',
        threshold: [0.02, 0.25],
      },
    );

    const nodes = container.querySelectorAll('[data-page-number]');
    nodes.forEach((n) => observer.observe(n));

    let rafId = 0;
    const detectCurrentPageFromScroll = () => {
      rafId = 0;
      const cRect = container.getBoundingClientRect();
      const targetLine = cRect.top + cRect.height * 0.32;
      let closestPage = 1;
      let minDist = Infinity;

      const pageNodes = container.querySelectorAll('[data-page-number]');
      pageNodes.forEach((el) => {
        const r = el.getBoundingClientRect();
        const p = Number((el as HTMLElement).dataset.pageNumber || 1);
        if (r.top <= targetLine && r.bottom >= targetLine) {
          closestPage = p;
          minDist = 0;
          return;
        }
        const dist = Math.min(Math.abs(r.top - targetLine), Math.abs(r.bottom - targetLine));
        if (dist < minDist) {
          minDist = dist;
          closestPage = p;
        }
      });

      setCurrentPage((prev) => {
        if (prev !== closestPage) {
          pageChangeCbRef.current(closestPage - 1);
          progressCbRef.current(closestPage, numPages);
        }
        return closestPage;
      });
    };

    const onScroll = () => {
      if (!rafId) {
        rafId = window.requestAnimationFrame(detectCurrentPageFromScroll);
      }
    };

    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      observer.disconnect();
      container.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [numPages, scale]);

  const pendingSyncCount = useMemo(
    () =>
      annotations.filter(
        (a) => a.syncStatus !== 'synced' && !a.attachmentKey.startsWith('local_'),
      ).length,
    [annotations],
  );

  const handleSyncAnnotations = useCallback(async () => {
    if (attachmentKey.startsWith('local_')) {
      showToast('本地导入的 PDF 批注已保存在本机');
      return;
    }
    if (!settings.zotero.apiKey || !settings.zotero.userId) {
      showToast('请先在设置中登录 Zotero');
      return;
    }
    setSyncingAnns(true);
    try {
      const res = await pushPendingAnnotations(settings, attachmentKey);
      const updatedList = await getAnnotationsByAttachment(attachmentKey);
      setAnnotations(updatedList);
      if (res.errors.length > 0) {
        showToast(`部分同步失败：${res.errors[0]}`);
      } else {
        showToast(`已回传 Zotero（新增 ${res.created} · 更新 ${res.updated} · 删除 ${res.deleted}）`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '回传 Zotero 失败');
    } finally {
      setSyncingAnns(false);
    }
  }, [attachmentKey, settings, showToast]);

  const maybeAutoSync = useCallback(async () => {
    if (
      (settings.zotero.syncMode === 'auto' || settings.reader.autoSyncAnnotations) &&
      settings.zotero.apiKey &&
      settings.zotero.userId &&
      !attachmentKey.startsWith('local_')
    ) {
      try {
        await pushPendingAnnotations(settings, attachmentKey);
        const refreshed = await getAnnotationsByAttachment(attachmentKey);
        setAnnotations(refreshed);
      } catch {
        // Keep pending locally
      }
    }
  }, [attachmentKey, settings]);

  const openAnnotationEditor = useCallback((ann: PaperAnnotation, x: number, y: number) => {
    setActiveAnn({ ann, x, y });
    setAnnTextDraft(ann.text || '');
    setAnnCommentDraft(ann.comment || '');
    setAnnColorDraft(ann.color || '#ffd400');
  }, []);

  const handleCreateTextMark = useCallback(
    async (
      type: 'highlight' | 'underline',
      pageIndex: number,
      text: string,
      rects: number[][],
      color: string,
    ) => {
      const ann: PaperAnnotation = {
        id: `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        attachmentKey,
        type,
        color,
        text,
        comment: '',
        pageIndex,
        pageLabel: String(pageIndex + 1),
        position: { pageIndex, rects },
        syncStatus: 'pending_create',
        updatedAt: Date.now(),
      };
      await putAnnotation(ann);
      setAnnotations((prev) => [...prev, ann]);
      void maybeAutoSync();
    },
    [attachmentKey, maybeAutoSync],
  );

  const handleCreateInk = useCallback(
    async (
      pageIndex: number,
      pdfPaths: number[][],
      pressures: number[][] | undefined,
      width: number,
      color: string,
      opacity = 0.95,
      extraParams?: { pressureStrength?: number; taper?: number },
    ) => {
      const ann: PaperAnnotation = {
        id: `ink_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        attachmentKey,
        type: 'ink',
        color,
        pageIndex,
        pageLabel: String(pageIndex + 1),
        position: {
          pageIndex,
          paths: pdfPaths,
          ...(pressures ? { pressures } : {}),
          ...(extraParams?.pressureStrength !== undefined
            ? { pressureStrength: extraParams.pressureStrength }
            : {}),
          ...(extraParams?.taper !== undefined ? { taper: extraParams.taper } : {}),
          width,
          opacity,
        },
        syncStatus: 'pending_create',
        updatedAt: Date.now(),
      };
      await putAnnotation(ann);
      setAnnotations((prev) => [...prev, ann]);
      void maybeAutoSync();
    },
    [attachmentKey, maybeAutoSync],
  );

  const handleCreateStickyNote = useCallback(
    async (
      pageIndex: number,
      pdfRect: number[],
      color: string,
      anchorX: number,
      anchorY: number,
    ) => {
      const ann: PaperAnnotation = {
        id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        attachmentKey,
        type: 'note',
        color,
        comment: '',
        pageIndex,
        pageLabel: String(pageIndex + 1),
        position: { pageIndex, rects: [pdfRect] },
        syncStatus: 'pending_create',
        updatedAt: Date.now(),
      };
      await putAnnotation(ann);
      setAnnotations((prev) => [...prev, ann]);
      openAnnotationEditor(ann, anchorX, anchorY);
    },
    [attachmentKey, openAnnotationEditor],
  );

  const handleCreateFreeText = useCallback(
    async (
      pageIndex: number,
      pdfRect: number[],
      color: string,
      fontSize: number,
      anchorX: number,
      anchorY: number,
    ) => {
      const ann: PaperAnnotation = {
        id: `text_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        attachmentKey,
        type: 'text',
        color,
        text: '在此输入批注文本',
        comment: '',
        pageIndex,
        pageLabel: String(pageIndex + 1),
        position: { pageIndex, rects: [pdfRect], fontSize },
        syncStatus: 'pending_create',
        updatedAt: Date.now(),
      };
      await putAnnotation(ann);
      setAnnotations((prev) => [...prev, ann]);
      openAnnotationEditor(ann, anchorX, anchorY);
    },
    [attachmentKey, openAnnotationEditor],
  );

  const runScreenshotTranslation = useCallback(
    async (
      target: {
        pageNumber: number;
        imageUrl: string;
        extractedText: string;
        providerId: string;
        model: string;
      },
      mode: 'plugin' | 'vision',
    ) => {
      screenshotTransAbortRef.current?.abort();
      const ctrl = new AbortController();
      screenshotTransAbortRef.current = ctrl;

      if (mode === 'plugin') {
        const cleanText = target.extractedText.trim();
        const eng = settings.translator.engine || 'bing';
        const meta = TRANSLATOR_ENGINES.find((e) => e.id === eng);
        const engineLabel = `${meta?.name.split('（')[0] || eng} · 框内文本`;
        if (!cleanText) {
          setScreenshotTrans({
            ...target,
            mode: 'plugin',
            result: '',
            loading: false,
            error:
              '截图区域内未检测到可选文字（可能是扫描版 PDF、图表或纯公式图片），请点击上方「AI 视觉识图」直接识别图片翻译。',
            engineLabel,
          });
          return;
        }
        setScreenshotTrans({
          ...target,
          mode: 'plugin',
          result: '',
          loading: true,
          error: null,
          engineLabel,
        });
        try {
          let acc = '';
          await translateWithPlugin(settings, cleanText, {
            paperTitle: paper.title,
            mode: cleanText.length < 180 ? 'word' : 'paragraph',
            onDelta: (chunk) => {
              acc += chunk;
              setScreenshotTrans((cur) => (cur ? { ...cur, result: acc } : null));
            },
            signal: ctrl.signal,
          });
        } catch (err) {
          if ((err as Error).name !== 'AbortError') {
            setScreenshotTrans((cur) =>
              cur ? { ...cur, error: err instanceof Error ? err.message : '截图文本翻译失败' } : null,
            );
          }
        } finally {
          setScreenshotTrans((cur) => (cur ? { ...cur, loading: false } : null));
        }
        return;
      }

      // Strict VL-only Vision AI OCR + translation mode
      const vlList = getVerifiedVisionModels(settings.ai);
      if (vlList.length === 0) {
        setScreenshotTrans({
          ...target,
          mode: 'vision',
          result: '',
          loading: false,
          error:
            '未检测到已启用 VL（视觉识图）能力的模型。OCR 仅允许使用经过 VL 测试并保存的模型，请前往「设置 → AI 模型」获取模型并完成 VL 检测。',
          engineLabel: 'VL 视觉 OCR（未就绪）',
        });
        return;
      }

      const matched =
        vlList.find(
          (e) =>
            (!target.providerId || e.provider.id === target.providerId) &&
            (!target.model || e.model === target.model),
        ) || vlList[0];

      const label = `VL OCR · ${matched.provider.name} / ${matched.model}`;
      setScreenshotTrans({
        ...target,
        providerId: matched.provider.id,
        model: matched.model,
        mode: 'vision',
        result: '',
        loading: true,
        error: null,
        engineLabel: label,
      });
      try {
        let acc = '';
        await translateScreenshotWithAiStream(
          settings.ai,
          target.imageUrl,
          {
            paperTitle: paper.title,
            extractedTextHint: target.extractedText,
            providerId: matched.provider.id,
            model: matched.model,
          },
          (chunk) => {
            acc += chunk;
            setScreenshotTrans((cur) => (cur ? { ...cur, result: acc } : null));
          },
          ctrl.signal,
        );
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setScreenshotTrans((cur) =>
            cur ? { ...cur, error: err instanceof Error ? err.message : 'VL 识图翻译失败' } : null,
          );
        }
      } finally {
        setScreenshotTrans((cur) => (cur ? { ...cur, loading: false } : null));
      }
    },
    [settings, paper.title],
  );

  const openScreenshotTranslator = useCallback(
    (pageNumber: number, imageUrl: string, extractedText = '') => {
      // If right-side Translate tab is currently displayed, route ONLY there without modal popup
      if (translateTabDocked) {
        onDockedScreenshot?.({ pageNumber, imageUrl, extractedText });
        showToast(`第 ${pageNumber} 页截图已发送至右侧「翻译」栏`);
        return;
      }
      setScreenshotTransOffset({ x: 0, y: 0 });

      const vlList = getVerifiedVisionModels(settings.ai);
      const firstVl = vlList[0];
      const providerId = firstVl?.provider.id || '';
      const model = firstVl?.model || '';
      const defaultMode: 'plugin' | 'vision' =
        !extractedText.trim() ? 'vision' : firstVl ? 'plugin' : 'plugin';

      void runScreenshotTranslation(
        { pageNumber, imageUrl, extractedText, providerId, model },
        defaultMode,
      );
    },
    [settings.ai, runScreenshotTranslation, onDockedScreenshot, translateTabDocked, showToast],
  );

  const handleCreateAreaBox = useCallback(
    async (
      pageIndex: number,
      pdfRect: number[],
      color: string,
      anchorX: number,
      anchorY: number,
      croppedImageUrl?: string,
      yRatio = 0.3,
      extractedText?: string,
    ) => {
      if (capturePurpose === 'ai') {
        setCapturePurpose('none');
        setToolMode('select');
        if (croppedImageUrl) onAskImage({page:pageIndex+1, label:'第 '+(pageIndex+1)+' 页框选', url:croppedImageUrl, rect:pdfRect});
        else showToast('没有截取到图片，请重新框选');
        return;
      }
      if (capturePurpose === 'translate_screenshot' && croppedImageUrl) {
        setCapturePurpose('none');
        setToolMode('select');
        openScreenshotTranslator(pageIndex + 1, croppedImageUrl, extractedText || '');
        return;
      }

      if (capturePurpose === 'note_screenshot' && croppedImageUrl) {
        setCapturePurpose('none');
        setToolMode('select');
        onAppendToNote(`\n![PDF 第 ${pageIndex + 1} 页截图](${croppedImageUrl})\n`);
        showToast(`已将第 ${pageIndex + 1} 页截图插入当前活跃笔记`);
        return;
      }

      if (capturePurpose === 'figure' && croppedImageUrl) {
        setCapturePurpose('none');
        setToolMode('select');
        setFigureDraft({
          pageNumber: pageIndex + 1,
          yRatio,
          imageUrl: croppedImageUrl,
          kinds: ['custom'],
          label: `自选摘录 (p.${pageIndex + 1})`,
          caption: '',
        });
        return;
      }

      const ann: PaperAnnotation = {
        id: `area_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        attachmentKey,
        type: 'image',
        color,
        comment: '',
        pageIndex,
        pageLabel: String(pageIndex + 1),
        position: { pageIndex, rects: [pdfRect] },
        syncStatus: 'pending_create',
        updatedAt: Date.now(),
      };
      await putAnnotation(ann);
      setAnnotations((prev) => [...prev, ann]);
      if (croppedImageUrl) {
        setLatestAreaCrop({
          pageNumber: pageIndex + 1,
          yRatio,
          imageUrl: croppedImageUrl,
          extractedText,
        });
      }
      openAnnotationEditor(ann, anchorX, anchorY);
    },
    [
      attachmentKey,
      capturePurpose,
      onAskImage,
      onAppendToNote,
      openAnnotationEditor,
      openScreenshotTranslator,
      showToast,
    ],
  );

  const handleSaveManualFigure = async () => {
    if (!figureDraft) return;
    const kinds: FigureKind[] =
      figureDraft.kinds.length > 0 ? figureDraft.kinds : ['custom'];
    const primaryKind = kinds[0];
    const defaultLabelMap: Record<FigureKind, string> = {
      figure: `Fig. (p.${figureDraft.pageNumber})`,
      table: `Table (p.${figureDraft.pageNumber})`,
      excerpt: `关键文段 (p.${figureDraft.pageNumber})`,
      custom: `自选摘录 (p.${figureDraft.pageNumber})`,
    };
    const item: PdfFigureItem = {
      id: `manual_fig_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      attachmentKey,
      kind: primaryKind,
      kinds,
      label: figureDraft.label.trim() || defaultLabelMap[primaryKind],
      caption: figureDraft.caption.trim() || `第 ${figureDraft.pageNumber} 页手动框选`,
      pageNumber: figureDraft.pageNumber,
      yRatio: figureDraft.yRatio,
      previewDataUrl: figureDraft.imageUrl,
      isManual: true,
      createdAt: Date.now(),
    };
    await putCustomFigure(item);
    onCustomFigureAdded(item);
    setFigureDraft(null);
    showToast(`已将 ${item.label} 计入图表/自选列表`);
  };

  const handleExportOriginal = async () => {
    setExportMenuOpen(false);
    try {
      const msg = await exportOriginalPdf(pdfData, paper.title || 'paper');
      showToast(msg);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出原版 PDF 失败');
    }
  };

  const handleExportAnnotated = async () => {
    if (!pdfDoc) return;
    setExportMenuOpen(false);
    setExportingMsg('准备合成带批注 PDF...');
    try {
      const msg = await exportAnnotatedPdf(pdfDoc, annotations, paper.title || 'paper', (p, t) => {
        setExportingMsg(`正在合成带批注 PDF（第 ${p} / ${t} 页）...`);
      });
      showToast(msg);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出带批注 PDF 失败');
    } finally {
      setExportingMsg(null);
    }
  };

  const handleDeleteAnnotation = useCallback(
    async (ann: PaperAnnotation) => {
      if (ann.zoteroKey && !attachmentKey.startsWith('local_')) {
        const marked: PaperAnnotation = {
          ...ann,
          syncStatus: 'pending_delete',
          deleteUserId: settings.zotero.userId,
          updatedAt: Date.now(),
        };
        await putAnnotation(marked);
        setAnnotations((prev) => prev.map((x) => (x.id === ann.id ? marked : x)));
        void maybeAutoSync();
      } else {
        await deleteAnnotationLocal(ann.id);
        setAnnotations((prev) => prev.filter((x) => x.id !== ann.id));
      }
      setActiveAnn(null);
    },
    [attachmentKey, maybeAutoSync, settings.zotero.userId],
  );

  const handleUndoLastAnnotation = useCallback(async () => {
    const visible = annotations
      .filter((a) => a.syncStatus !== 'pending_delete')
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (visible.length > 0) {
      await handleDeleteAnnotation(visible[0]);
      showToast('已撤销上一条批注');
    }
  }, [annotations, handleDeleteAnnotation, showToast]);

  const handleSaveAnnotationEdits = async () => {
    if (!activeAnn) return;
    const isFreeText = activeAnn.ann.type === 'text';
    const updated: PaperAnnotation = {
      ...activeAnn.ann,
      text: isFreeText ? annTextDraft : activeAnn.ann.text,
      comment: isFreeText ? annTextDraft : annCommentDraft,
      color: annColorDraft,
      syncStatus: activeAnn.ann.zoteroKey ? 'pending_update' : 'pending_create',
      updatedAt: Date.now(),
    };
    await putAnnotation(updated);
    setAnnotations((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    setActiveAnn(null);
    showToast('批注已保存');
    void maybeAutoSync();
  };

  // Run Zotero-Translate-compatible plugin engine (or AI LLM when requested)
  const runSelectionTranslate = useCallback(
    async (payload: SelectionPayload, forceAi = false) => {
      transAbortRef.current?.abort();
      const ctrl = new AbortController();
      transAbortRef.current = ctrl;

      const engine = forceAi ? 'ai' : settings.translator.engine || 'bing';
      const meta = TRANSLATOR_ENGINES.find((e) => e.id === engine);
      setWordTransEngineLabel(meta?.name.split('（')[0] || engine);
      setWordTransText('');
      setWordTransError(null);
      setWordTranslating(true);

      try {
        await translateWithPlugin(settings, payload.text, {
          paperTitle: paper.title,
          mode: payload.text.length < 180 ? 'word' : 'paragraph',
          overrideEngine: engine,
          onDelta: (chunk) => setWordTransText((prev) => prev + chunk),
          signal: ctrl.signal,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setWordTransError(err instanceof Error ? err.message : '翻译失败');
        }
      } finally {
        setWordTranslating(false);
      }
    },
    [settings, paper.title],
  );

  // Handle text-mark creation requested from the docked Translate tab
  useEffect(() => {
    if (!createTextMarkRequest) return;
    void handleCreateTextMark(
      createTextMarkRequest.type,
      createTextMarkRequest.pageIndex,
      createTextMarkRequest.text,
      createTextMarkRequest.rects,
      createTextMarkRequest.color,
    );
  }, [createTextMarkRequest, handleCreateTextMark]);

  // Auto-trigger translation plugin after 1s idle selection:
  // - If right-side Translate tab is currently displayed (`translateTabDocked`), send directly there & suppress popup!
  // - If 划词翻译 switch is OFF, suppress popup completely (still syncs context to AI chat & Translate tab).
  const handleTextSelected = useCallback(
    (payload: SelectionPayload | null) => {
      if (!payload) {
        lastSelectionKeyRef.current = '';
        setSelection(null);
        return;
      }
      onSelectionContextChange?.({ text: payload.text, pageIndex: payload.pageIndex });
      onDockedSelection?.({
        text: payload.text,
        pageIndex: payload.pageIndex,
        rects: payload.rects,
      });

      // Docked Translate tab is active -> never pop up floating overlay!
      if (translateTabDocked) {
        setSelection(null);
        return;
      }

      if (!settings.translator.autoTranslateOnSelect) {
        // Switch is OFF: suppress translation popup completely
        setSelection(null);
        return;
      }

      const key = `${payload.pageIndex}::${payload.text}`;
      const isSameText = key === lastSelectionKeyRef.current;
      lastSelectionKeyRef.current = key;
      setSelection(payload);
      if (isSameText) return;

      setSelPopoverPos(null);
      setWordTransText('');
      setWordTransError(null);
      void runSelectionTranslate(payload, false);
    },
    [
      settings.translator.autoTranslateOnSelect,
      runSelectionTranslate,
      onSelectionContextChange,
      onDockedSelection,
      translateTabDocked,
    ],
  );

  const clearSelectionPopup = () => {
    transAbortRef.current?.abort();
    lastSelectionKeyRef.current = '';
    setSelection(null);
    setSelPopoverPos(null);
    setWordTransText('');
    setWordTransError(null);
    setWordTranslating(false);
    window.getSelection()?.removeAllRanges();
  };

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PaperAnnotation[]>();
    for (const a of annotations) {
      const list = map.get(a.pageIndex) || [];
      list.push(a);
      map.set(a.pageIndex, list);
    }
    return map;
  }, [annotations]);

  const annotatedPageSet = useMemo(() => {
    const set = new Set<number>();
    for (const a of annotations) {
      if (a.syncStatus !== 'pending_delete') set.add(a.pageIndex);
    }
    return set;
  }, [annotations]);

  const jumpTimer = useRef<number | undefined>(undefined);
  const jumpToPage = useCallback(
    (target: number) => {
      const clamped = Math.max(1, Math.min(numPages, target));
      setVisiblePages((prev) => {
        const next = new Set(prev);
        next.add(clamped);
        if (clamped > 1) next.add(clamped - 1);
        if (clamped < numPages) next.add(clamped + 1);
        return next;
      });
      window.clearTimeout(jumpTimer.current);
      jumpTimer.current = window.setTimeout(() => {
        const el = scrollContainerRef.current?.querySelector(`[data-page-number="${clamped}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 30);
    },
    [numPages],
  );

  const [returnView, setReturnView] = useState<{top:number; left:number; zoom:number} | null>(null);
  useEffect(() => {
    setReturnView(null);
    return () => window.clearTimeout(jumpTimer.current);
  }, [attachmentKey]);
  // Respond to external jump requests (e.g. clicking a Figure/Table card)
  useEffect(() => {
    if (jumpToPageRequest && numPages > 0) {
      const el = scrollContainerRef.current;
      if (el) setReturnView({top:el.scrollTop, left:el.scrollLeft, zoom:scaleRef.current});
      jumpToPage(jumpToPageRequest.pageNumber);
    }
  }, [jumpToPageRequest, numPages, jumpToPage]);

  const currentTheme: ReadingTheme = settings.reader.theme || 'light';
  const currentThemeMeta = READING_THEMES.find((t) => t.id === currentTheme) || READING_THEMES[0];

  const fitWidth = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const avail = container.clientWidth - 36;
    const targetScale = Math.max(
      0.55,
      Math.min(2.8, Number((avail / Math.max(200, defaultBaseDims.width)).toFixed(2))),
    );
    applyScalePreservingView(targetScale);
  };

  const isInkLike =
    toolMode === 'pen' ||
    toolMode === 'gelPen' ||
    toolMode === 'marker' ||
    toolMode === 'rect' ||
    toolMode === 'arrow' ||
    toolMode === 'eraser';
  const customInkColors = settings.reader.customInkColors || [];
  const customInkWidth = settings.reader.customInkWidth || 3.0;
  const presetWidths = [1.4, 2.2, 3.6, 5.2];

  const handleSaveCustomColor = (slotIndex: number, hex: string) => {
    const cleanHex = /^#[0-9a-fA-F]{6}$/.test(hex.trim()) ? hex.trim() : '#0f766e';
    const next = [...customInkColors];
    if (slotIndex < next.length) {
      next[slotIndex] = cleanHex;
    } else if (next.length < 3) {
      next.push(cleanHex);
    }
    onUpdateSettings({
      ...settings,
      reader: {
        ...settings.reader,
        customInkColors: next.slice(0, 3),
        inkColor: cleanHex,
      },
    });
    setColorPickerSlot(null);
  };

  const handleRemoveCustomColor = (slotIndex: number) => {
    const next = customInkColors.filter((_, i) => i !== slotIndex);
    onUpdateSettings({
      ...settings,
      reader: {
        ...settings.reader,
        customInkColors: next,
      },
    });
    setColorPickerSlot(null);
  };

  return (
    <div className={`flex h-full flex-col ${currentThemeMeta.viewportBg} relative transition-colors`}>
      {/* Row 1: Header Bar (Back + Left Sidebar + Title + Multi-Attachment + Themes + Export + Sync) */}
      <header className="flex items-center justify-between gap-1.5 sm:gap-2 border-b border-slate-200 bg-white px-2.5 sm:px-3 py-1.5 z-20 safe-top">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            onClick={onBack}
            className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">文献库</span>
          </button>
          <button
            onClick={() => setLeftSidebarOpen((v) => !v)}
            className={`shrink-0 rounded-lg border p-1.5 transition ${
              leftSidebarOpen
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
            }`}
            title={leftSidebarOpen ? '收起缩略图与大纲栏' : '展开缩略图与大纲栏'}
          >
            {leftSidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
          <div className="h-4 w-px bg-slate-200 hidden sm:block" />
          <div className="min-w-0">
            <h2 className="truncate max-w-[160px] sm:max-w-[280px] md:max-w-[360px] text-xs font-semibold text-slate-800">
              {paper.titleTranslation || paper.title}
            </h2>
          </div>

          {/* Multi-Attachment Switcher when a paper has >1 PDF */}
          {pdfAttachments.length > 1 && (
            <div className="hidden sm:flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px]">
              <Paperclip className="h-3 w-3 text-slate-400" />
              <select
                value={attachmentKey}
                onChange={(e) => {
                  const found = pdfAttachments.find((a) => a.key === e.target.value);
                  if (found) onSwitchAttachment(found);
                }}
                className="max-w-[150px] truncate bg-transparent text-slate-700 focus:outline-none"
              >
                {pdfAttachments.map((att) => (
                  <option key={att.key} value={att.key}>
                    {att.filename || att.title}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Reading Background Theme Switcher (always visible on tablet!) */}
          <div
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-1"
            title="切换 PDF 纸张与阅读背景护眼色"
          >
            {READING_THEMES.map((t) => (
              <button
                key={t.id}
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    reader: { ...settings.reader, theme: t.id },
                  })
                }
                title={`PDF 纸张背景：${t.label}`}
                className={`h-4 w-4 rounded-full border transition ${t.dotClass} ${
                  currentTheme === t.id ? 'ring-2 ring-blue-500 scale-110' : 'opacity-75 hover:opacity-100'
                }`}
              />
            ))}
          </div>

          {/* Export PDF Menu (Original / With Annotations) */}
          <div className="relative">
            <button
              onClick={() => setExportMenuOpen((v) => !v)}
              disabled={Boolean(exportingMsg)}
              title="导出 PDF 到本地（原版 / 带批注版）"
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
            >
              {exportingMsg ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              <span className="hidden xl:inline">导出</span>
            </button>
            {exportMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-10 z-50 w-48 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl text-xs"
              >
                <button
                  onClick={() => void handleExportOriginal()}
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-slate-100"
                >
                  <Download className="h-3.5 w-3.5 text-slate-500" />
                  <div>
                    <div className="font-medium">导出原版 PDF</div>
                    <div className="text-[10px] text-slate-400">原始未修改文件</div>
                  </div>
                </button>
                <button
                  onClick={() => void handleExportAnnotated()}
                  className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                >
                  <PenTool className="h-3.5 w-3.5 text-blue-600" />
                  <div>
                    <div className="font-medium">导出带批注 PDF</div>
                    <div className="text-[10px] text-slate-400">合成高亮/手写/便签/文本</div>
                  </div>
                </button>
              </div>
            )}
          </div>

          {/* Dual-PDF Split-Screen Comparison Button */}
          <button
            onClick={onOpenSplitPicker}
            title="打开另一篇 PDF 同屏对照阅读"
            className={`flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
              splitActive
                ? 'border-indigo-300 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">{splitActive ? '切换副屏' : '同屏对比'}</span>
          </button>

          <div className="hidden sm:flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-1 py-0.5 text-xs">
            <button
              onClick={() => applyScalePreservingView(scale - 0.15)}
              className="rounded p-1 hover:bg-slate-100"
              title="缩小"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button onClick={fitWidth} className="px-1.5 font-medium text-slate-700 hover:text-blue-600">
              {Math.round(scale * 100)}%
            </button>
            <button
              onClick={() => applyScalePreservingView(scale + 0.15)}
              className="rounded p-1 hover:bg-slate-100"
              title="放大"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>

          {returnView && <button className="shrink-0 rounded-lg bg-blue-50 px-2 py-1 text-xs text-blue-700"
            onClick={() => {
              window.clearTimeout(jumpTimer.current);
              setScale(returnView.zoom);
              requestAnimationFrame(()=>scrollContainerRef.current?.scrollTo({top:returnView.top,left:returnView.left,behavior:'instant'}));
              setReturnView(null);
            }}>回到刚才</button>}
          <button
            onClick={handleSyncAnnotations}
            disabled={syncingAnns}
            className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
              pendingSyncCount > 0
                ? 'bg-blue-600 text-white hover:bg-blue-700'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {syncingAnns ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CloudUpload className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">回传批注</span>
            {pendingSyncCount > 0 && (
              <span className="rounded-full bg-white/25 px-1.5 text-[10px]">{pendingSyncCount}</span>
            )}
          </button>

          <button
            onClick={() => setFocusMode((v) => !v)}
            className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100"
            title={focusMode ? '退出专注阅读（显示批注栏）' : '专注阅读模式（收起工具栏）'}
          >
            {focusMode ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>

          <button
            onClick={onToggleRightPanel}
            className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-100"
            title={rightPanelOpen ? '收起侧栏' : '展开侧栏'}
          >
            {rightPanelOpen ? (
              <PanelRightClose className="h-4 w-4" />
            ) : (
              <PanelRightOpen className="h-4 w-4" />
            )}
          </button>
        </div>
      </header>

      {/* Live Reading Progress Bar right below header */}
      {numPages > 0 && (
        <div className="h-[3px] w-full bg-slate-200/80 z-20">
          <div
            className="h-full bg-blue-600 transition-all duration-200"
            style={{ width: `${Math.min(100, Math.round((currentPage / numPages) * 100))}%` }}
          />
        </div>
      )}

      {/* Row 2: Unified Single-Row Icon-Only PDF Editing Bar + Compact Active Note + Quick Prefs Bubble */}
      {!focusMode && (
      <div className="relative border-b border-slate-200 bg-slate-50/95 px-2 py-1.5 z-20">
        <div className="w-full overflow-x-auto thin-scroll">
          <div className="mx-auto flex w-max items-center gap-2">
            {/* Compact Icon-Only Editing Tools + Labeled Special Actions (截图翻译 / 截图记笔记 / 撤销) */}
            <div className="flex items-center gap-0.5 rounded-xl bg-slate-200/75 p-0.5 shadow-inner">
              {TOOL_ITEMS.map((item) => (
                <button
                  key={item.mode}
                  onClick={() => {
                    setToolMode(item.mode);
                    if (item.mode !== 'area') setCapturePurpose('none');
                  }}
                  title={item.label}
                  aria-label={item.label}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                    toolMode === item.mode
                      ? item.activeClass
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                  }`}
                >
                  {item.icon}
                </button>
              ))}

              <div className="mx-0.5 h-4 w-px bg-slate-300/80" />

              {/* Keep text labels ONLY for 截图翻译, 截图记笔记, and 撤销 */}
              <button
                onClick={() => {
                  setToolMode('area');
                  setCapturePurpose('translate_screenshot');
                  showToast('请在 PDF 上拖动框选要翻译的区域');
                }}
                title="框选 PDF 任意区域进行截图翻译（支持插件文本 + VL 视觉 OCR）"
                className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition whitespace-nowrap ${
                  capturePurpose === 'translate_screenshot'
                    ? 'bg-sky-600 text-white shadow-sm'
                    : 'text-sky-700 hover:bg-sky-100/80'
                }`}
              >
                <Languages className="h-3.5 w-3.5 shrink-0" />
                <span>截图翻译</span>
              </button>

              <button
                onClick={() => {
                  setToolMode('area');
                  setCapturePurpose('note_screenshot');
                  showToast('请在 PDF 上拖动框选要插入当前活跃笔记的截图');
                }}
                title="框选 PDF 区域截图并直接插入当前活跃笔记"
                className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition whitespace-nowrap ${
                  capturePurpose === 'note_screenshot'
                    ? 'bg-violet-600 text-white shadow-sm'
                    : 'text-violet-700 hover:bg-violet-100/80'
                }`}
              >
                <Camera className="h-3.5 w-3.5 shrink-0" />
                <span>截图记笔记</span>
              </button>

              <button
                onClick={handleUndoLastAnnotation}
                title="撤销上一条批注"
                className="flex items-center gap-0.5 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-white/70 hover:text-slate-900 whitespace-nowrap"
              >
                <Undo2 className="h-3.5 w-3.5 shrink-0" />
                <span>撤销</span>
              </button>
            </div>

            {/* Right-Adjacent Compact Active Note Pill + Collapsible Preferences Bubble (Zero Empty Gap!) */}
            <div className="flex items-center gap-1.5">
              <div
                className="flex items-center gap-1 rounded-xl border border-amber-200/90 bg-amber-50/90 px-2 py-1 text-[11px]"
                title="划词摘录、截图记笔记与 AI 导入将写入此处选中的活跃笔记"
              >
                <NotebookPen className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                {paperNotes.length === 0 ? (
                  <button
                    onClick={onOpenNotesTab}
                    className="font-semibold text-slate-500 hover:text-blue-600 whitespace-nowrap"
                    title="当前论文暂无笔记，点击前往新建"
                  >
                    无笔记
                  </button>
                ) : (
                  <select
                    value={activeNoteId || paperNotes[0]?.id || ''}
                    onChange={(e) => onSelectActiveNote(e.target.value)}
                    className="max-w-[110px] sm:max-w-[140px] truncate bg-transparent text-[11px] font-semibold text-slate-800 focus:outline-none cursor-pointer"
                  >
                    {paperNotes.map((n) => (
                      <option key={n.id} value={n.id}>
                        [{n.authorType === 'ai' ? 'AI' : '我'}] {n.title}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Collapsible Quick Preferences Bubble Button (Houses 划词翻译开关 / 防误触 / 压感 / 帮助) */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setQuickPrefsOpen((v) => !v);
                  setExportMenuOpen(false);
                  setColorPickerSlot(null);
                  setCustomWidthPopoverOpen(false);
                  setPenParamsOpen(false);
                }}
                title="快捷阅读偏好（划词翻译开关、手笔防误触、压感与图标帮助）"
                className={`flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition ${
                  quickPrefsOpen
                    ? 'border-blue-500 bg-blue-50 text-blue-700 shadow-sm'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>偏好</span>
                <span className="flex items-center gap-0.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      translateTabDocked
                        ? 'bg-sky-500'
                        : settings.translator.autoTranslateOnSelect
                          ? 'bg-blue-500'
                          : 'bg-slate-300'
                    }`}
                  />
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      settings.reader.penOnlyInk ? 'bg-emerald-500' : 'bg-amber-400'
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Floating Quick Preferences Bubble Popover */}
        {quickPrefsOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-2 sm:right-4 top-11 z-50 w-72 max-w-[92vw] rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl space-y-2.5 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <span className="font-bold text-slate-800">阅读与手写快捷偏好</span>
              <button
                onClick={() => setQuickPrefsOpen(false)}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* 1. Word Translate Toggle */}
            <label className="flex items-center justify-between gap-2 cursor-pointer rounded-xl bg-slate-50 px-2.5 py-2">
              <div>
                <div className="font-medium text-slate-800 flex items-center gap-1">
                  <Languages className="h-3.5 w-3.5 text-sky-600" />
                  <span>划词翻译弹窗</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {translateTabDocked
                    ? '当前右侧「翻译」栏已打开，默认免弹窗'
                    : `开启后划词静置 ${((settings.translator.selectionTranslateDelayMs ?? 1000) / 1000).toFixed(1)} 秒弹窗翻译`}
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.translator.autoTranslateOnSelect}
                onChange={(e) => {
                  const nextEnabled = e.target.checked;
                  onUpdateSettings({
                    ...settings,
                    translator: {
                      ...settings.translator,
                      autoTranslateOnSelect: nextEnabled,
                    },
                  });
                  if (!nextEnabled) clearSelectionPopup();
                }}
                className="rounded border-slate-300 text-sky-600"
              />
            </label>

            {/* 2. Stylus Palm Rejection Toggle */}
            <label className="flex items-center justify-between gap-2 cursor-pointer rounded-xl bg-slate-50 px-2.5 py-2">
              <div>
                <div className="font-medium text-slate-800 flex items-center gap-1">
                  <Hand className="h-3.5 w-3.5 text-emerald-600" />
                  <span>仅触控笔防误触</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  开启后手指仅翻页缩放，绝不误写笔迹
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.reader.penOnlyInk}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    reader: { ...settings.reader, penOnlyInk: e.target.checked },
                  })
                }
                className="rounded border-slate-300 text-emerald-600"
              />
            </label>

            {/* 3. Fountain Pen Pressure Toggle */}
            <label className="flex items-center justify-between gap-2 cursor-pointer rounded-xl bg-slate-50 px-2.5 py-2">
              <div>
                <div className="font-medium text-slate-800 flex items-center gap-1">
                  <PenTool className="h-3.5 w-3.5 text-rose-600" />
                  <span>钢笔压感动态笔锋</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  中性笔固定恒定无压感
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.reader.pressureSensitivity}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    reader: { ...settings.reader, pressureSensitivity: e.target.checked },
                  })
                }
                className="rounded border-slate-300 text-rose-600"
              />
            </label>

            {/* Quick Links: Dock Translate Tab & Icon Legend Help */}
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
              {onDockTranslateTab && (
                <button
                  onClick={() => {
                    onDockTranslateTab();
                    setQuickPrefsOpen(false);
                  }}
                  className="flex-1 rounded-xl bg-sky-50 px-2.5 py-1.5 text-[11px] font-medium text-sky-700 hover:bg-sky-100"
                >
                  停靠右侧翻译栏
                </button>
              )}
              {onOpenSettings && (
                <button
                  onClick={() => {
                    onOpenSettings('help');
                    setQuickPrefsOpen(false);
                  }}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  <HelpCircle className="h-3.5 w-3.5 text-blue-600" />
                  <span>图标帮助</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      )}

      {/* Row 3: Contextual Sub-Options Bar for Active PDF Tool (includes 1-tap 仅笔防误触 when drawing) */}
      {!focusMode && toolMode !== 'select' && (
        <div className="flex flex-wrap items-center justify-center gap-3 border-b border-slate-200/80 bg-white px-3 py-1.5 text-[11px] z-10">
          {isInkLike && (
            <button
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  reader: { ...settings.reader, penOnlyInk: !settings.reader.penOnlyInk },
                })
              }
              title="开启时仅响应手写笔，手指可自由滑动防误触"
              className={`flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                settings.reader.penOnlyInk
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
              }`}
            >
              <Hand className="h-3 w-3" />
              <span>{settings.reader.penOnlyInk ? '仅笔防误触' : '手/鼠可写'}</span>
            </button>
          )}
          {toolMode === 'eraser' && (
            <span className="text-slate-400">划过手写笔迹或批注即可擦除（亦支持触控笔侧键/尾端擦除）</span>
          )}
          {(toolMode === 'highlight' || toolMode === 'underline' || toolMode === 'area') && (
            <>
              <span className="text-slate-500">颜色：</span>
              <div className="flex items-center gap-1.5">
                {ZOTERO_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, highlightColor: c.hex },
                      })
                    }
                    className={`h-5 w-5 rounded-full border-2 transition ${
                      settings.reader.highlightColor === c.hex
                        ? 'border-slate-900 scale-110'
                        : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: c.hex }}
                    title={c.name}
                  />
                ))}
              </div>
              <span className="text-slate-400">
                {toolMode === 'area' ? '在公式或图表上拖动框选区域批注' : '划选文字自动添加批注'}
              </span>
            </>
          )}

          {(toolMode === 'pen' || toolMode === 'gelPen' || toolMode === 'rect' || toolMode === 'arrow') && (
            <>
              {/* Preset Colors + up to 3 Custom Palette Colors */}
              <div className="flex flex-wrap items-center gap-1.5 relative">
                <span className="text-slate-500">颜色：</span>
                {INK_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, inkColor: c.hex },
                      })
                    }
                    className={`h-5 w-5 rounded-full border-2 transition ${
                      settings.reader.inkColor === c.hex
                        ? 'border-slate-900 scale-110'
                        : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: c.hex }}
                    title={c.name}
                  />
                ))}

                <div className="mx-0.5 h-4 w-px bg-slate-200" />

                {/* Up to 3 Custom Ink Color Slots */}
                {[0, 1, 2].map((slotIdx) => {
                  const savedHex = customInkColors[slotIdx];
                  if (savedHex) {
                    const active = settings.reader.inkColor.toLowerCase() === savedHex.toLowerCase();
                    return (
                      <div key={slotIdx} className="relative group flex items-center">
                        <button
                          onClick={() => {
                            if (active) {
                              setColorPickerSlot({ index: slotIdx, hex: savedHex });
                              setCustomWidthPopoverOpen(false);
                              setPenParamsOpen(false);
                            } else {
                              onUpdateSettings({
                                ...settings,
                                reader: { ...settings.reader, inkColor: savedHex },
                              });
                            }
                          }}
                          title={`自定义色 ${slotIdx + 1}（${savedHex}），选中后再次点击可调色或删除`}
                          className={`h-5 w-5 rounded-full border-2 transition ${
                            active
                              ? 'border-slate-900 scale-110 ring-2 ring-blue-300'
                              : 'border-white shadow-sm ring-1 ring-slate-300'
                          }`}
                          style={{ backgroundColor: savedHex }}
                        />
                      </div>
                    );
                  }
                  if (slotIdx === customInkColors.length) {
                    return (
                      <button
                        key={slotIdx}
                        onClick={() => {
                          setColorPickerSlot({ index: slotIdx, hex: '#0f766e' });
                          setCustomWidthPopoverOpen(false);
                          setPenParamsOpen(false);
                        }}
                        title={`添加自定义颜色（最多 3 个，当前 ${customInkColors.length}/3）`}
                        className="flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-slate-400 bg-slate-50 text-slate-500 hover:border-blue-500 hover:text-blue-600"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    );
                  }
                  return null;
                })}

                {/* Color Picker Palette Popover */}
                {colorPickerSlot && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute left-0 top-8 z-50 w-60 rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">
                        自定义颜色 {colorPickerSlot.index + 1}/3
                      </span>
                      <button
                        onClick={() => setColorPickerSlot(null)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={colorPickerSlot.hex}
                        onChange={(e) =>
                          setColorPickerSlot({ ...colorPickerSlot, hex: e.target.value })
                        }
                        className="h-9 w-12 cursor-pointer rounded-lg border border-slate-200 p-0.5"
                      />
                      <input
                        type="text"
                        value={colorPickerSlot.hex}
                        onChange={(e) =>
                          setColorPickerSlot({ ...colorPickerSlot, hex: e.target.value })
                        }
                        className="flex-1 rounded-lg border border-slate-200 px-2 py-1.5 font-mono text-xs uppercase"
                        placeholder="#0F766E"
                      />
                    </div>
                    <div className="grid grid-cols-6 gap-1.5">
                      {PALETTE_SWATCHES.map((sw) => (
                        <button
                          key={sw}
                          onClick={() => setColorPickerSlot({ ...colorPickerSlot, hex: sw })}
                          className={`h-6 w-6 rounded-full border-2 ${
                            colorPickerSlot.hex.toLowerCase() === sw
                              ? 'border-slate-900 scale-110'
                              : 'border-white shadow-sm'
                          }`}
                          style={{ backgroundColor: sw }}
                        />
                      ))}
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      {colorPickerSlot.index < customInkColors.length ? (
                        <button
                          onClick={() => handleRemoveCustomColor(colorPickerSlot.index)}
                          className="text-rose-600 hover:underline"
                        >
                          删除颜色
                        </button>
                      ) : (
                        <span />
                      )}
                      <button
                        onClick={() =>
                          handleSaveCustomColor(colorPickerSlot.index, colorPickerSlot.hex)
                        }
                        className="rounded-lg bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700"
                      >
                        确定应用
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Preset Widths + 1 Custom Width Slot (unit: px at 100% / PDF pt) */}
              <div className="flex items-center gap-1 relative">
                <span
                  className="text-slate-500"
                  title="单位为 100% 缩放下的等效像素 px（即 PDF 点 pt），随页面缩放等比缩放"
                >
                  粗细(px)：
                </span>
                {presetWidths.map((w) => (
                  <button
                    key={w}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, inkWidth: w },
                      })
                    }
                    title={`${w} px（100% 缩放 / PDF pt）`}
                    className={`flex h-6 items-center gap-1 rounded-md border px-1.5 ${
                      settings.reader.inkWidth === w
                        ? 'border-blue-500 bg-blue-50 font-semibold text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    <span
                      className="rounded-full bg-slate-800 shrink-0"
                      style={{ width: `${Math.min(10, w * 1.9)}px`, height: `${Math.min(10, w * 1.9)}px` }}
                    />
                    <span className="font-mono text-[10px]">{w}</span>
                  </button>
                ))}

                {/* Custom Width Slot */}
                <button
                  onClick={() => {
                    onUpdateSettings({
                      ...settings,
                      reader: { ...settings.reader, inkWidth: customInkWidth },
                    });
                    setCustomWidthPopoverOpen((v) => !v);
                    setColorPickerSlot(null);
                    setPenParamsOpen(false);
                  }}
                  title="自定义手写笔粗细（点击调整数值）"
                  className={`flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[10px] ${
                    !presetWidths.includes(settings.reader.inkWidth)
                      ? 'border-blue-500 bg-blue-50 font-semibold text-blue-700'
                      : 'border-dashed border-slate-300 bg-slate-50 text-slate-600 hover:border-blue-400'
                  }`}
                >
                  <span>自定 {customInkWidth.toFixed(1)}px</span>
                </button>

                {customWidthPopoverOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-0 top-8 z-50 w-64 rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">自定义笔迹粗细</span>
                      <button
                        onClick={() => setCustomWidthPopoverOpen(false)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="range"
                        min={0.5}
                        max={12}
                        step={0.1}
                        value={customInkWidth}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          onUpdateSettings({
                            ...settings,
                            reader: { ...settings.reader, customInkWidth: v, inkWidth: v },
                          });
                        }}
                        className="flex-1 accent-blue-600"
                      />
                      <input
                        type="number"
                        min={0.5}
                        max={15}
                        step={0.1}
                        value={customInkWidth}
                        onChange={(e) => {
                          const v = Math.max(0.5, Math.min(15, Number(e.target.value) || 0.5));
                          onUpdateSettings({
                            ...settings,
                            reader: { ...settings.reader, customInkWidth: v, inkWidth: v },
                          });
                        }}
                        className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-center font-mono text-xs"
                      />
                      <span className="text-slate-500">px</span>
                    </div>
                    <p className="text-[10px] text-slate-400">
                      单位为 100% 缩放下的等效像素 px（对应 PDF 标准点 pt），放大/缩小页面时笔迹会等比缩放。
                    </p>
                  </div>
                )}
              </div>

              {/* Fountain Pen / Gel Pen Detailed Parameters Popover */}
              {(toolMode === 'pen' || toolMode === 'gelPen') && (
                <div className="relative">
                  <button
                    onClick={() => {
                      setPenParamsOpen((v) => !v);
                      setColorPickerSlot(null);
                      setCustomWidthPopoverOpen(false);
                    }}
                    className={`flex items-center gap-1 rounded-lg border px-2 py-1 font-medium transition ${
                      penParamsOpen
                        ? 'border-blue-500 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>{toolMode === 'pen' ? '钢笔参数' : '中性笔参数'}</span>
                  </button>

                  {penParamsOpen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-0 top-8 z-50 w-72 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xl space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800">
                          {toolMode === 'pen' ? '钢笔压感与笔触参数' : '中性笔参数（恒定无压感）'}
                        </span>
                        <button
                          onClick={() => setPenParamsOpen(false)}
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-100"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {/* Live SVG Stroke Preview */}
                      <div className="rounded-xl border border-slate-100 bg-slate-50 p-1.5">
                        <svg viewBox="0 0 180 34" className="w-full h-9">
                          {toolMode === 'pen' && settings.reader.pressureSensitivity ? (
                            <path
                              d={buildPressureStrokePath(
                                PREVIEW_SAMPLES,
                                Math.min(10, settings.reader.inkWidth * 1.4),
                                true,
                                settings.reader.penConfig,
                              )}
                              fill={settings.reader.inkColor}
                              opacity={settings.reader.penConfig.opacity}
                            />
                          ) : (
                            <path
                              d="M 10 20 Q 50 6 96 20 T 166 14"
                              fill="none"
                              stroke={settings.reader.inkColor}
                              strokeWidth={Math.min(10, settings.reader.inkWidth * 1.4)}
                              strokeLinecap="round"
                              opacity={settings.reader.penConfig.opacity}
                            />
                          )}
                        </svg>
                      </div>

                      {toolMode === 'pen' && (
                        <>
                          <label className="flex items-center justify-between text-xs text-slate-700 cursor-pointer">
                            <span>启用压感动态粗细</span>
                            <input
                              type="checkbox"
                              checked={settings.reader.pressureSensitivity}
                              onChange={(e) =>
                                onUpdateSettings({
                                  ...settings,
                                  reader: {
                                    ...settings.reader,
                                    pressureSensitivity: e.target.checked,
                                  },
                                })
                              }
                              className="rounded border-slate-300 text-blue-600"
                            />
                          </label>

                          <div>
                            <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                              <span>压感力度（轻重粗细反差）</span>
                              <span className="font-mono">
                                {Math.round(settings.reader.penConfig.pressureStrength * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.2}
                              max={1.8}
                              step={0.05}
                              disabled={!settings.reader.pressureSensitivity}
                              value={settings.reader.penConfig.pressureStrength}
                              onChange={(e) =>
                                onUpdateSettings({
                                  ...settings,
                                  reader: {
                                    ...settings.reader,
                                    penConfig: {
                                      ...settings.reader.penConfig,
                                      pressureStrength: Number(e.target.value),
                                    },
                                  },
                                })
                              }
                              className="w-full accent-blue-600 disabled:opacity-40"
                            />
                          </div>

                          <div>
                            <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                              <span>起笔/收笔出锋</span>
                              <span className="font-mono">
                                {Math.round(settings.reader.penConfig.taper * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              disabled={!settings.reader.pressureSensitivity}
                              value={settings.reader.penConfig.taper}
                              onChange={(e) =>
                                onUpdateSettings({
                                  ...settings,
                                  reader: {
                                    ...settings.reader,
                                    penConfig: {
                                      ...settings.reader.penConfig,
                                      taper: Number(e.target.value),
                                    },
                                  },
                                })
                              }
                              className="w-full accent-blue-600 disabled:opacity-40"
                            />
                          </div>
                        </>
                      )}

                      <div>
                        <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                          <span>防手抖平滑度</span>
                          <span className="font-mono">
                            {Math.round(settings.reader.penConfig.smoothing * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={0.9}
                          step={0.05}
                          value={settings.reader.penConfig.smoothing}
                          onChange={(e) =>
                            onUpdateSettings({
                              ...settings,
                              reader: {
                                ...settings.reader,
                                penConfig: {
                                  ...settings.reader.penConfig,
                                  smoothing: Number(e.target.value),
                                },
                              },
                            })
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>

                      <div>
                        <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                          <span>墨水不透明度</span>
                          <span className="font-mono">
                            {Math.round(settings.reader.penConfig.opacity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.3}
                          max={1}
                          step={0.05}
                          value={settings.reader.penConfig.opacity}
                          onChange={(e) =>
                            onUpdateSettings({
                              ...settings,
                              reader: {
                                ...settings.reader,
                                penConfig: {
                                  ...settings.reader.penConfig,
                                  opacity: Number(e.target.value),
                                },
                              },
                            })
                          }
                          className="w-full accent-blue-600"
                        />
                      </div>

                      <div className="flex justify-end">
                        <button
                          onClick={() =>
                            onUpdateSettings({
                              ...settings,
                              reader: {
                                ...settings.reader,
                                pressureSensitivity: true,
                                penConfig: {
                                  pressureStrength: 1.0,
                                  smoothing: 0.45,
                                  taper: 0.55,
                                  opacity: 0.95,
                                },
                              },
                            })
                          }
                          className="text-[11px] text-blue-600 hover:underline"
                        >
                          恢复默认参数
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {toolMode === 'marker' && (
            <>
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">荧光笔色：</span>
                {ZOTERO_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, markerColor: c.hex },
                      })
                    }
                    className={`h-5 w-5 rounded-full border-2 transition ${
                      settings.reader.markerColor === c.hex
                        ? 'border-slate-900 scale-110'
                        : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
              <div className="flex items-center gap-1">
                <span className="text-slate-500">宽窄：</span>
                {[8, 12, 18].map((w) => (
                  <button
                    key={w}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, markerWidth: w },
                      })
                    }
                    className={`rounded-md border px-2 py-0.5 ${
                      settings.reader.markerWidth === w
                        ? 'border-blue-500 bg-blue-50 font-semibold text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {w}pt
                  </button>
                ))}
              </div>
            </>
          )}

          {toolMode === 'note' && (
            <>
              <span className="text-slate-500">便签颜色：</span>
              <div className="flex items-center gap-1.5">
                {ZOTERO_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, noteColor: c.hex },
                      })
                    }
                    className={`h-5 w-5 rounded-full border-2 ${
                      settings.reader.noteColor === c.hex ? 'border-slate-900 scale-110' : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
              <span className="text-slate-400">轻点 PDF 任意位置放置便签（同步 Zotero 原生便签）</span>
            </>
          )}

          {toolMode === 'text' && (
            <>
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500">字色：</span>
                {INK_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, textColor: c.hex },
                      })
                    }
                    className={`h-5 w-5 rounded-full border-2 ${
                      settings.reader.textColor === c.hex ? 'border-slate-900 scale-110' : 'border-white shadow-sm'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
              <div className="flex items-center gap-1">
                <span className="text-slate-500">字号：</span>
                {[10, 12, 15, 18].map((sz) => (
                  <button
                    key={sz}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        reader: { ...settings.reader, textFontSize: sz },
                      })
                    }
                    className={`rounded-md border px-2 py-0.5 ${
                      settings.reader.textFontSize === sz
                        ? 'border-blue-500 bg-blue-50 font-semibold text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <span className="text-slate-400">点击页面空白处插入文字批注</span>
            </>
          )}
        </div>
      )}

      {/* Body: Collapsible Left Sidebar (Thumbnails + Outline) + Main Scrollable PDF Viewport */}
      <div className="flex flex-1 overflow-hidden relative">
        {leftSidebarOpen && (
          <PdfLeftSidebar
            pdfDoc={pdfDoc}
            numPages={numPages}
            currentPage={currentPage}
            theme={currentTheme}
            annotatedPages={annotatedPageSet}
            onJumpToPage={jumpToPage}
            onClose={() => setLeftSidebarOpen(false)}
          />
        )}

        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-auto thin-scroll px-2 sm:px-4 py-3"
          onClick={() => {
            if (activeAnn) setActiveAnn(null);
            if (exportMenuOpen) setExportMenuOpen(false);
            if (colorPickerSlot) setColorPickerSlot(null);
            if (customWidthPopoverOpen) setCustomWidthPopoverOpen(false);
            if (penParamsOpen) setPenParamsOpen(false);
            if (quickPrefsOpen) setQuickPrefsOpen(false);
          }}
        >
          {loadingPdf ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
              <p className="text-sm">正在渲染 PDF 页面...</p>
            </div>
          ) : loadError ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-rose-600 p-6">
              <p className="font-medium">PDF 打开失败</p>
              <p className="text-xs text-slate-600">{loadError}</p>
            </div>
          ) : (
            pdfDoc && (
              <div ref={pagesWrapperRef} className="min-w-full w-max pb-20 will-change-transform">
                {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
                  <PdfPageCanvas
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    scale={scale}
                    defaultBaseDims={defaultBaseDims}
                    theme={currentTheme}
                    isVisible={visiblePages.has(pageNum)}
                    locateRequest={returnView ? jumpToPageRequest : null}
                    toolMode={toolMode}
                    penOnlyInk={settings.reader.penOnlyInk}
                    pressureSensitivity={settings.reader.pressureSensitivity}
                    penConfig={settings.reader.penConfig}
                    inkColor={settings.reader.inkColor}
                    inkWidth={settings.reader.inkWidth}
                    markerColor={settings.reader.markerColor}
                    markerWidth={settings.reader.markerWidth}
                    highlightColor={settings.reader.highlightColor}
                    noteColor={settings.reader.noteColor}
                    textColor={settings.reader.textColor}
                    textFontSize={settings.reader.textFontSize}
                    annotations={annotationsByPage.get(pageNum - 1) || []}
                    onCreateTextMark={handleCreateTextMark}
                    onCreateInk={handleCreateInk}
                    onCreateStickyNote={handleCreateStickyNote}
                    onCreateFreeText={handleCreateFreeText}
                    onCreateAreaBox={handleCreateAreaBox}
                    onDeleteAnnotation={handleDeleteAnnotation}
                    onSelectAnnotation={openAnnotationEditor}
                    onTextSelected={handleTextSelected}
                    onSelectionContextChange={onSelectionContextChange}
                    selectionTranslateDelayMs={settings.translator.selectionTranslateDelayMs ?? 1000}
                    onPenDrawingChange={(drawing) => {
                      penDrawingRef.current = drawing;
                    }}
                  />
                ))}
              </div>
            )
          )}
        </div>
      </div>

      {/* Live Pinch-to-Zoom Percentage Pill */}
      {pinchZoomPercent !== null && (
        <div className="pointer-events-none fixed left-1/2 top-28 z-50 -translate-x-1/2 rounded-full bg-slate-900/85 px-4 py-1.5 font-mono text-sm font-semibold text-white shadow-xl backdrop-blur">
          {pinchZoomPercent}%
        </div>
      )}

      {/* Bottom Floating Page Indicator + Direct Page Jump Input + Progress % */}
      {numPages > 0 && (
        <div className="pointer-events-auto absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full bg-slate-900/85 px-3.5 py-1.5 text-xs text-white shadow-lg backdrop-blur">
          <button
            onClick={() => jumpToPage(currentPage - 1)}
            disabled={currentPage <= 1}
            className="px-1 disabled:opacity-40"
          >
            上一页
          </button>
          {pageInputOpen ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const target = parseInt(pageInputVal, 10);
                if (!Number.isNaN(target)) jumpToPage(target);
                setPageInputOpen(false);
              }}
              className="flex items-center gap-1"
            >
              <input
                type="number"
                min={1}
                max={numPages}
                value={pageInputVal}
                onChange={(e) => setPageInputVal(e.target.value)}
                onBlur={() => setPageInputOpen(false)}
                autoFocus
                className="w-12 rounded bg-white/20 px-1.5 py-0.5 text-center font-mono text-xs text-white focus:outline-none"
              />
              <span className="font-mono text-white/70">/ {numPages}</span>
            </form>
          ) : (
            <button
              onClick={() => {
                setPageInputVal(String(currentPage));
                setPageInputOpen(true);
              }}
              title="点击输入页码快速跳转"
              className="font-mono hover:text-amber-300 transition"
            >
              {currentPage} / {numPages} · {Math.round((currentPage / numPages) * 100)}%
            </button>
          )}
          <button
            onClick={() => jumpToPage(currentPage + 1)}
            disabled={currentPage >= numPages}
            className="px-1 disabled:opacity-40"
          >
            下一页
          </button>
        </div>
      )}

      {/* Toast & Export Progress Notification */}
      {(syncToast || exportingMsg) && (
        <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-medium text-white shadow-xl">
          {exportingMsg && <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />}
          <span>{exportingMsg || syncToast}</span>
        </div>
      )}

      {/* Resizable & Draggable Floating Selection Popover */}
      {selection && (() => {
        const clampedWidth = Math.max(260, Math.min(window.innerWidth - 20, selPopoverSize.width));
        const belowTop = (selection.anchorBottom ?? selection.anchorY + 24) + 14;
        const estimatedHeight = selPopoverSize.bodyMaxHeight + 135;
        const canPlaceBelow = belowTop + estimatedHeight < window.innerHeight;
        const defaultTop = canPlaceBelow
          ? Math.max(64, belowTop)
          : Math.max(64, Math.min(window.innerHeight - estimatedHeight - 12, selection.anchorY - 120));
        const defaultLeft = Math.max(
          10,
          Math.min(window.innerWidth - clampedWidth - 10, Math.round(selection.anchorX - clampedWidth / 2)),
        );
        const popoverLeft = selPopoverPos
          ? Math.max(8, Math.min(window.innerWidth - clampedWidth - 8, selPopoverPos.left))
          : defaultLeft;
        const popoverTop = selPopoverPos
          ? Math.max(8, Math.min(window.innerHeight - 90, selPopoverPos.top))
          : defaultTop;

        return (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed z-40 rounded-2xl border border-slate-200 bg-white p-2.5 pt-1.5 shadow-2xl"
          style={{
            width: `${clampedWidth}px`,
            maxWidth: '94vw',
            left: `${popoverLeft}px`,
            top: `${popoverTop}px`,
          }}
        >
          {/* Top Drag Handle Bar (Touch / Stylus / Mouse friendly) */}
          <div
            title="按住拖动弹窗位置"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              selMoveDragRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                startLeft: popoverLeft,
                startTop: popoverTop,
              };
            }}
            onPointerMove={(e) => {
              const drag = selMoveDragRef.current;
              if (!drag) return;
              e.stopPropagation();
              const nextLeft = Math.max(
                8,
                Math.min(window.innerWidth - clampedWidth - 8, Math.round(drag.startLeft + (e.clientX - drag.startX))),
              );
              const nextTop = Math.max(
                8,
                Math.min(window.innerHeight - 90, Math.round(drag.startTop + (e.clientY - drag.startY))),
              );
              setSelPopoverPos({ left: nextLeft, top: nextTop });
            }}
            onPointerUp={(e) => {
              selMoveDragRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }}
            onPointerCancel={() => {
              selMoveDragRef.current = null;
            }}
            style={{ touchAction: 'none' }}
            className="mb-1.5 -mx-1 flex cursor-grab active:cursor-grabbing items-center justify-center rounded-lg py-0.5 text-slate-300 hover:bg-slate-100/80 hover:text-slate-500 select-none"
          >
            <GripHorizontal className="h-3.5 w-4" />
          </div>
          <div className="flex items-center justify-between gap-1.5 flex-wrap">
            <div className="flex items-center gap-1">
              {ZOTERO_COLORS.map((c) => (
                <button
                  key={c.hex}
                  onClick={() => {
                    void handleCreateTextMark(
                      'highlight',
                      selection.pageIndex,
                      selection.text,
                      selection.rects,
                      c.hex,
                    );
                    clearSelectionPopup();
                  }}
                  className="h-5 w-5 rounded-full border border-slate-200 hover:scale-110 transition"
                  style={{ backgroundColor: c.hex }}
                  title={`高亮（${c.name}）`}
                />
              ))}
              <button
                onClick={() => {
                  void handleCreateTextMark(
                    'underline',
                    selection.pageIndex,
                    selection.text,
                    selection.rects,
                    '#2ea8e5',
                  );
                  clearSelectionPopup();
                }}
                className="ml-1 rounded-md border border-slate-200 px-1.5 py-0.5 text-[11px] text-sky-700 hover:bg-sky-50"
                title="添加下划线"
              >
                <Underline className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-1">
              {onDockTranslateTab && (
                <button
                  onClick={() => {
                    onDockTranslateTab();
                    setSelection(null);
                  }}
                  title="停靠到右侧「翻译」栏（切换后不再弹窗）"
                  className="flex items-center gap-0.5 rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 hover:bg-sky-100"
                >
                  <PanelRightOpen className="h-3 w-3" />
                  <span>停靠右栏</span>
                </button>
              )}
              <button
                onClick={clearSelectionPopup}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              onClick={() => void runSelectionTranslate(selection, false)}
              className="flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
            >
              <Languages className="h-3.5 w-3.5" />
              <span>插件翻译</span>
            </button>
            <button
              onClick={() => void runSelectionTranslate(selection, true)}
              className="flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI 精译</span>
            </button>
            <button
              onClick={() => {
                onAskAiWithQuote(selection.text, selection.pageIndex,'解释这段话中的概念');
                clearSelectionPopup();
              }}
              className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-xs font-medium text-violet-700"
            >解释</button>
            <button
              onClick={() => {
                onAskAiWithQuote(selection.text, selection.pageIndex);
                clearSelectionPopup();
              }}
              className="flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-violet-700"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>问 AI</span>
            </button>
            <button
              onClick={() => {
                onAppendToNote(
                  `\n> "${selection.text}" (p.${selection.pageIndex + 1})\n${
                    wordTransText ? `\n**译文**：${wordTransText}\n` : '\n'
                  }`,
                );
                showToast('已摘录到笔记');
                clearSelectionPopup();
              }}
              className="flex items-center gap-1 rounded-lg bg-amber-100 px-2 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-200"
            >
              <NotebookPen className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(selection.text);
                showToast('已复制');
                clearSelectionPopup();
              }}
              className="flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-200"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Instant Translation Plugin Result (Height dynamically controlled by bottom-right resize grip) */}
          {(wordTranslating || wordTransText || wordTransError) && (
            <div
              className="mt-2.5 overflow-y-auto thin-scroll rounded-xl bg-slate-50 p-2.5 text-xs leading-relaxed text-slate-800 border border-slate-200/80"
              style={{ maxHeight: `${selPopoverSize.bodyMaxHeight}px` }}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate">引擎：{wordTransEngineLabel}</span>
                  {wordTranslating && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-600" />}
                </div>
                <div
                  className="inline-flex shrink-0 items-center rounded-md border border-slate-200 bg-white px-0.5 py-0.5 text-[10px] text-slate-600"
                  title="调整译文字号（侧边栏与弹窗同步）"
                >
                  <button
                    type="button"
                    disabled={translationFontSize <= 11}
                    onClick={() => adjustTranslationFontSize(-1)}
                    className="rounded px-1 font-semibold hover:bg-slate-100 disabled:opacity-35"
                    title="缩小译文字号"
                  >
                    A-
                  </button>
                  <span className="px-1 font-mono text-[10px] text-slate-400">
                    {translationFontSize}
                  </span>
                  <button
                    type="button"
                    disabled={translationFontSize >= 24}
                    onClick={() => adjustTranslationFontSize(1)}
                    className="rounded px-1 font-semibold hover:bg-slate-100 disabled:opacity-35"
                    title="放大译文字号"
                  >
                    A+
                  </button>
                </div>
              </div>
              {wordTransError && <p className="text-rose-600">{wordTransError}</p>}
              {wordTransText && (
                <div
                  className="select-text whitespace-pre-wrap"
                  style={{ fontSize: `${translationFontSize}px`, lineHeight: 1.65 }}
                >
                  {wordTransText}
                </div>
              )}
              {wordTransText && !wordTranslating && (
                <div className="mt-2 flex justify-end gap-2 border-t border-slate-200 pt-1.5 pr-4">
                  <button
                    onClick={() => {
                      onAppendToNote(
                        `\n> ${selection.text}\n\n**译文**：${wordTransText}\n`,
                      );
                      showToast('译文已写入笔记');
                    }}
                    className="text-[11px] font-medium text-blue-600 hover:underline"
                  >
                    存入笔记
                  </button>
                  <button
                    onClick={() => {
                      onAskAiWithQuote(
                        selection.text,
                        selection.pageIndex,
                        '请结合这篇论文上下文深入解释上面这段话的含义与逻辑：',
                      );
                      clearSelectionPopup();
                    }}
                    className="text-[11px] font-medium text-violet-600 hover:underline"
                  >
                    追问 AI
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Bottom-right Pointer Resize Handle (Touch / Stylus / Mouse friendly) */}
          <div
            title="按住拖动调整划词翻译弹窗大小"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              selResizeDragRef.current = {
                startX: e.clientX,
                startY: e.clientY,
                startWidth: clampedWidth,
                startBodyH: selPopoverSize.bodyMaxHeight,
              };
            }}
            onPointerMove={(e) => {
              const drag = selResizeDragRef.current;
              if (!drag) return;
              e.stopPropagation();
              const dx = e.clientX - drag.startX;
              const dy = e.clientY - drag.startY;
              setSelPopoverSize({
                width: Math.max(260, Math.min(window.innerWidth - 20, Math.round(drag.startWidth + dx * 1.4))),
                bodyMaxHeight: Math.max(
                  100,
                  Math.min(window.innerHeight - 200, Math.round(drag.startBodyH + dy)),
                ),
              });
            }}
            onPointerUp={(e) => {
              selResizeDragRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
            }}
            onPointerCancel={() => {
              selResizeDragRef.current = null;
            }}
            style={{ touchAction: 'none' }}
            className="absolute bottom-1 right-1 flex h-6 w-6 cursor-nwse-resize items-end justify-end p-1 text-slate-400 hover:text-blue-600"
          >
            <svg viewBox="0 0 12 12" className="h-3.5 w-3.5">
              <path
                d="M10 2L2 10M10 6L6 10M10 10L10 10"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </div>
        </div>
        );
      })()}

      {/* Annotation Editor Popover (Highlights, Underlines, Sticky Notes, Free Text, Area Boxes) */}
      {activeAnn && (
        <div
          className="fixed z-40 w-80 max-w-[92vw] rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xl"
          style={{
            left: `${Math.max(16, Math.min(window.innerWidth - 336, activeAnn.x - 160))}px`,
            top: `${Math.max(72, Math.min(window.innerHeight - 260, activeAnn.y + 12))}px`,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">
              第 {activeAnn.ann.pageIndex + 1} 页 ·{' '}
              {activeAnn.ann.type === 'note'
                ? '便签'
                : activeAnn.ann.type === 'text'
                  ? '插入文本'
                  : activeAnn.ann.type === 'image'
                    ? '区域框选'
                    : activeAnn.ann.type === 'underline'
                      ? '下划线批注'
                      : '高亮批注'}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => void handleDeleteAnnotation(activeAnn.ann)}
                className="rounded p-1 text-rose-500 hover:bg-rose-50"
                title="删除"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setActiveAnn(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-2 flex items-center gap-1.5">
            {(activeAnn.ann.type === 'text' ? INK_COLORS : ZOTERO_COLORS).map((c) => (
              <button
                key={c.hex}
                onClick={() => setAnnColorDraft(c.hex)}
                className={`h-4 w-4 rounded-full border-2 ${
                  annColorDraft === c.hex ? 'border-slate-900 scale-110' : 'border-white shadow-sm'
                }`}
                style={{ backgroundColor: c.hex }}
              />
            ))}
          </div>

          {activeAnn.ann.type !== 'text' && activeAnn.ann.text && (
            <p className="mt-2 line-clamp-3 rounded bg-amber-50 p-1.5 text-[11px] text-slate-700">
              “{activeAnn.ann.text}”
            </p>
          )}

          {activeAnn.ann.type === 'text' ? (
            <textarea
              value={annTextDraft}
              onChange={(e) => setAnnTextDraft(e.target.value)}
              placeholder="输入要显示在 PDF 页面上的文字..."
              rows={3}
              autoFocus
              className="mt-2 w-full rounded-lg border border-slate-200 p-2 text-xs focus:border-blue-500 focus:outline-none"
            />
          ) : (
            <textarea
              value={annCommentDraft}
              onChange={(e) => setAnnCommentDraft(e.target.value)}
              placeholder="输入便签/批注内容（将同步回 Zotero）..."
              rows={3}
              autoFocus
              className="mt-2 w-full rounded-lg border border-slate-200 p-2 text-xs focus:border-blue-500 focus:outline-none"
            />
          )}

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {activeAnn.ann.type === 'image' && latestAreaCrop ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  onClick={() => {
                    openScreenshotTranslator(
                      latestAreaCrop.pageNumber,
                      latestAreaCrop.imageUrl,
                      latestAreaCrop.extractedText || '',
                    );
                    setActiveAnn(null);
                  }}
                  className="flex items-center gap-1 rounded-lg bg-sky-50 px-2 py-1 text-[11px] font-medium text-sky-700 hover:bg-sky-100"
                >
                  <Languages className="h-3.5 w-3.5" />
                  <span>截图翻译</span>
                </button>
                <button
                  onClick={() => {
                    setFigureDraft({
                      pageNumber: latestAreaCrop.pageNumber,
                      yRatio: latestAreaCrop.yRatio,
                      imageUrl: latestAreaCrop.imageUrl,
                      kinds: ['custom'],
                      label: `自选摘录 (p.${latestAreaCrop.pageNumber})`,
                      caption: annCommentDraft,
                    });
                    setActiveAnn(null);
                  }}
                  className="flex items-center gap-1 rounded-lg bg-violet-50 px-2 py-1 text-[11px] font-medium text-violet-700 hover:bg-violet-100"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>计入图表</span>
                </button>
                <button
                  onClick={() => {
                    onAppendToNote(
                      `\n![PDF 第 ${latestAreaCrop.pageNumber} 页截图](${latestAreaCrop.imageUrl})\n${
                        annCommentDraft ? `${annCommentDraft}\n` : ''
                      }`,
                    );
                    showToast('已将框选截图插入当前活跃笔记');
                    setActiveAnn(null);
                  }}
                  className="flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>插入笔记</span>
                </button>
              </div>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={() => setActiveAnn(null)}
                className="rounded-lg px-2.5 py-1 text-xs text-slate-500 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={() => void handleSaveAnnotationEdits()}
                className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
              >
                <Check className="h-3.5 w-3.5" />
                <span>保存</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Screenshot Translation Modal (Draggable header + Shared translation font size) */}
      {screenshotTrans && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
          onClick={() => {
            screenshotTransAbortRef.current?.abort();
            setScreenshotTrans(null);
            setScreenshotTransOffset({ x: 0, y: 0 });
          }}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
            style={{
              transform: `translate3d(${screenshotTransOffset.x}px, ${screenshotTransOffset.y}px, 0)`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              title="按住标题栏可拖动弹窗位置"
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest('button')) return;
                e.stopPropagation();
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                screenshotTransDragRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: screenshotTransOffset.x,
                  origY: screenshotTransOffset.y,
                };
              }}
              onPointerMove={(e) => {
                const drag = screenshotTransDragRef.current;
                if (!drag) return;
                e.stopPropagation();
                const maxX = Math.max(80, Math.round(window.innerWidth * 0.42));
                const maxY = Math.max(80, Math.round(window.innerHeight * 0.38));
                setScreenshotTransOffset({
                  x: Math.max(-maxX, Math.min(maxX, Math.round(drag.origX + (e.clientX - drag.startX)))),
                  y: Math.max(-maxY, Math.min(maxY, Math.round(drag.origY + (e.clientY - drag.startY)))),
                });
              }}
              onPointerUp={(e) => {
                screenshotTransDragRef.current = null;
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
              }}
              onPointerCancel={() => {
                screenshotTransDragRef.current = null;
              }}
              style={{ touchAction: 'none' }}
              className="flex cursor-grab active:cursor-grabbing items-center justify-between border-b border-slate-200 px-4 py-3 select-none"
            >
              <div className="flex items-center gap-2">
                <GripHorizontal className="h-4 w-4 text-slate-300" />
                <Languages className="h-4 w-4 text-sky-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  截图翻译（第 {screenshotTrans.pageNumber} 页）
                </h3>
              </div>
              <button
                onClick={() => {
                  screenshotTransAbortRef.current?.abort();
                  setScreenshotTrans(null);
                  setScreenshotTransOffset({ x: 0, y: 0 });
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-3">
              {/* Cropped Image Preview */}
              <div className="rounded-xl border border-slate-200 bg-slate-100 p-2">
                <img
                  src={screenshotTrans.imageUrl}
                  alt="PDF 截图"
                  className="mx-auto max-h-40 rounded bg-white object-contain shadow-sm"
                />
              </div>

              {/* Mode Switcher: Plugin Box-Text vs Strictly VL-Only Vision AI OCR */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-0.5 text-xs">
                  <button
                    onClick={() => void runScreenshotTranslation(screenshotTrans, 'plugin')}
                    className={`rounded-lg px-2.5 py-1 font-medium transition ${
                      screenshotTrans.mode === 'plugin'
                        ? 'bg-white text-sky-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    插件翻译(框内文本)
                  </button>
                  <button
                    onClick={() => void runScreenshotTranslation(screenshotTrans, 'vision')}
                    className={`flex items-center gap-1 rounded-lg px-2.5 py-1 font-medium transition ${
                      screenshotTrans.mode === 'vision'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    <span>VL 视觉 OCR</span>
                  </button>
                </div>

                {/* Strict VL-Only Model Picker when in Vision mode */}
                {screenshotTrans.mode === 'vision' && verifiedVlModels.length > 0 && (
                  <select
                    value={`${screenshotTrans.providerId}::${screenshotTrans.model}`}
                    onChange={(e) => {
                      const [pid, ...rest] = e.target.value.split('::');
                      const m = rest.join('::');
                      void runScreenshotTranslation(
                        { ...screenshotTrans, providerId: pid, model: m },
                        'vision',
                      );
                    }}
                    className="max-w-[195px] truncate rounded-lg border border-emerald-200 bg-emerald-50/70 px-2 py-1 text-[11px] font-medium text-emerald-900 focus:outline-none"
                    title="仅展示已验证具备 VL 视觉能力的模型"
                  >
                    {verifiedVlModels.map((entry) => {
                      const k = `${entry.provider.id}::${entry.model}`;
                      return (
                        <option key={k} value={k}>
                          [VL] {entry.model} ({entry.provider.name})
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>

              {/* Actionable prompt when user selects VL OCR without any verified VL model */}
              {screenshotTrans.mode === 'vision' && verifiedVlModels.length === 0 && onOpenSettings && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  <span>OCR 识图仅限已验证 <strong>VL</strong> 能力的模型使用。</span>
                  <button
                    onClick={() => {
                      setScreenshotTrans(null);
                      onOpenSettings('ai');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700"
                  >
                    <Eye className="h-3 w-3" />
                    <span>前往测试 VL 模型</span>
                  </button>
                </div>
              )}

              {/* Extracted Text Preview (collapsible / subtle) */}
              {screenshotTrans.extractedText && (
                <details className="rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
                  <summary className="cursor-pointer font-medium text-slate-500">
                    查看框内提取原文（已自动忽略换行符）
                  </summary>
                  <p className="mt-1.5 select-text whitespace-pre-wrap leading-relaxed text-slate-700">
                    {screenshotTrans.extractedText}
                  </p>
                </details>
              )}

              {/* Translation Result Box */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-800 min-h-[96px]">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate">引擎：{screenshotTrans.engineLabel}</span>
                    {screenshotTrans.loading && (
                      <span className="flex shrink-0 items-center gap-1 text-sky-600">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>翻译中...</span>
                      </span>
                    )}
                  </div>
                  <div
                    className="inline-flex shrink-0 items-center rounded-md border border-slate-200 bg-white px-0.5 py-0.5 text-[10px] text-slate-600"
                    title="调整译文字号（侧边栏与弹窗同步）"
                  >
                    <button
                      type="button"
                      disabled={translationFontSize <= 11}
                      onClick={() => adjustTranslationFontSize(-1)}
                      className="rounded px-1 font-semibold hover:bg-slate-100 disabled:opacity-35"
                      title="缩小译文字号"
                    >
                      A-
                    </button>
                    <span className="px-1 font-mono text-[10px] text-slate-400">
                      {translationFontSize}
                    </span>
                    <button
                      type="button"
                      disabled={translationFontSize >= 24}
                      onClick={() => adjustTranslationFontSize(1)}
                      className="rounded px-1 font-semibold hover:bg-slate-100 disabled:opacity-35"
                      title="放大译文字号"
                    >
                      A+
                    </button>
                  </div>
                </div>
                {screenshotTrans.error && (
                  <p className="whitespace-pre-wrap text-rose-600">{screenshotTrans.error}</p>
                )}
                {screenshotTrans.result && (
                  <div
                    className="select-text whitespace-pre-wrap"
                    style={{ fontSize: `${translationFontSize}px`, lineHeight: 1.65 }}
                  >
                    {screenshotTrans.result}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs">
              <div className="flex items-center gap-1.5">
                {screenshotTrans.result && (
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(screenshotTrans.result);
                      showToast('已复制截图译文');
                    }}
                    className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700 hover:bg-slate-100"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>复制译文</span>
                  </button>
                )}
                <button
                  onClick={() => {
                    const md = `\n![PDF 第 ${screenshotTrans.pageNumber} 页截图](${screenshotTrans.imageUrl})\n${
                      screenshotTrans.result ? `\n**截图译文**：\n${screenshotTrans.result}\n` : ''
                    }`;
                    onAppendToNote(md);
                    showToast('已将截图与译文存入当前活跃笔记');
                    setScreenshotTrans(null);
                  }}
                  className="flex items-center gap-1 rounded-xl bg-amber-100 px-2.5 py-1.5 font-medium text-amber-900 hover:bg-amber-200"
                >
                  <NotebookPen className="h-3.5 w-3.5" />
                  <span>存入笔记</span>
                </button>
                {screenshotTrans.imageUrl && (
                  <button
                    onClick={() => {
                      onAskImage({page:screenshotTrans.pageNumber,url:screenshotTrans.imageUrl,label:'第 '+screenshotTrans.pageNumber+' 页截图'});
                      setScreenshotTrans(null);
                    }}
                    className="flex items-center gap-1 rounded-xl bg-violet-600 px-2.5 py-1.5 font-medium text-white hover:bg-violet-700"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    <span>追问 AI</span>
                  </button>
                )}
              </div>
              <button
                onClick={() => {
                  screenshotTransAbortRef.current?.abort();
                  setScreenshotTrans(null);
                }}
                className="rounded-xl px-3 py-1.5 text-slate-600 hover:bg-slate-200"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Figure / Table Box Capture Confirm Modal */}
      {figureDraft && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
          onClick={() => setFigureDraft(null)}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-3xl bg-white p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                手动框选计入图表列表（第 {figureDraft.pageNumber} 页）
              </h3>
              <button
                onClick={() => setFigureDraft(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 rounded-xl bg-slate-100 p-2">
              <img
                src={figureDraft.imageUrl}
                alt="框选预览"
                className="mx-auto max-h-52 object-contain rounded bg-white shadow-sm"
              />
            </div>

            <div className="mt-3">
              <div className="mb-1.5 text-[11px] text-slate-500">
                分类（可多选，默认归入「自选」）：
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-xs">
                {(
                  [
                    { id: 'custom', label: '自选', active: 'border-violet-500 bg-violet-50 text-violet-700' },
                    { id: 'figure', label: 'Figure 图', active: 'border-blue-500 bg-blue-50 text-blue-700' },
                    { id: 'table', label: 'Table 表', active: 'border-emerald-500 bg-emerald-50 text-emerald-700' },
                    { id: 'excerpt', label: '文段', active: 'border-amber-500 bg-amber-50 text-amber-800' },
                  ] as const
                ).map((opt) => {
                  const selected = figureDraft.kinds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        let nextKinds = selected
                          ? figureDraft.kinds.filter((k) => k !== opt.id)
                          : [...figureDraft.kinds, opt.id];
                        if (nextKinds.length === 0) nextKinds = ['custom'];
                        const first = nextKinds[0];
                        const prefixMap: Record<FigureKind, string> = {
                          custom: `自选摘录 (p.${figureDraft.pageNumber})`,
                          figure: `Fig. (p.${figureDraft.pageNumber})`,
                          table: `Table (p.${figureDraft.pageNumber})`,
                          excerpt: `关键文段 (p.${figureDraft.pageNumber})`,
                        };
                        setFigureDraft({
                          ...figureDraft,
                          kinds: nextKinds,
                          label: prefixMap[first],
                        });
                      }}
                      className={`flex items-center justify-center gap-1 rounded-xl py-1.5 px-2 font-medium border transition ${
                        selected ? opt.active : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {selected && <Check className="h-3 w-3 shrink-0" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-2.5 space-y-2 text-xs">
              <input
                type="text"
                value={figureDraft.label}
                onChange={(e) => setFigureDraft({ ...figureDraft, label: e.target.value })}
                placeholder="编号名称，如 Fig. 2 或 Table 1"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
              />
              <textarea
                value={figureDraft.caption}
                onChange={(e) => setFigureDraft({ ...figureDraft, caption: e.target.value })}
                placeholder="可选：填写图注或关键说明..."
                rows={2}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="mt-3 flex justify-end gap-2">
              <button
                onClick={() => setFigureDraft(null)}
                className="rounded-xl px-4 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={() => void handleSaveManualFigure()}
                className="rounded-xl bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                保存至图表列表
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
