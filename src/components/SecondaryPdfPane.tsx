import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Loader2, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { ReadingTheme } from '../types';

interface SecondaryPdfPaneProps {
  title: string;
  pdfData: ArrayBuffer;
  theme: ReadingTheme;
  onClose: () => void;
}

const THEME_BG: Record<ReadingTheme, string> = {
  light: 'bg-slate-200/80',
  sepia: 'bg-[#e8dec8]',
  green: 'bg-[#cde0ce]',
  dark: 'bg-slate-900',
};

export const SecondaryPdfPane: React.FC<SecondaryPdfPaneProps> = ({
  title,
  pdfData,
  theme,
  onClose,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set([1, 2, 3]));

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const task = pdfjsLib.getDocument({ data: pdfData.slice(0) });
    task.promise
      .then((doc) => {
        if (cancelled) {
          doc.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setVisiblePages(new Set([1, 2, 3].filter((p) => p <= doc.numPages)));
        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '副屏 PDF 加载失败');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      task.destroy().catch(() => {});
    };
  }, [pdfData]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || numPages === 0) return;
    const obs = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.secPage || 0);
            if (p && entry.isIntersecting) {
              next.add(p);
              if (p > 1) next.add(p - 1);
              if (p < numPages) next.add(p + 1);
            }
          }
          return next;
        });
      },
      { root: el, rootMargin: '350px 0px', threshold: 0.05 },
    );
    el.querySelectorAll('[data-sec-page]').forEach((n) => obs.observe(n));
    return () => obs.disconnect();
  }, [numPages, scale]);

  return (
    <div className={`flex h-full flex-col border-l border-slate-300 ${THEME_BG[theme]}`}>
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-1.5">
        <div className="min-w-0 flex items-center gap-1.5">
          <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
            同屏副屏
          </span>
          <span className="truncate text-xs font-semibold text-slate-800">{title}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setScale((s) => Math.max(0.55, Number((s - 0.15).toFixed(2))))}
            className="rounded p-1 text-slate-600 hover:bg-slate-100"
            title="缩小"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="text-[11px] font-mono text-slate-600">{Math.round(scale * 100)}%</span>
          <button
            onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
            className="rounded p-1 text-slate-600 hover:bg-slate-100"
            title="放大"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={onClose}
            className="ml-1 rounded-lg p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
            title="关闭同屏对比"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-auto thin-scroll px-2 py-3">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
            <span>正在加载同屏 PDF...</span>
          </div>
        ) : error ? (
          <p className="p-6 text-center text-xs text-rose-600">{error}</p>
        ) : (
          pdfDoc &&
          Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
            <SecondarySimplePage
              key={pageNum}
              pdfDoc={pdfDoc}
              pageNumber={pageNum}
              scale={scale}
              isVisible={visiblePages.has(pageNum)}
              theme={theme}
            />
          ))
        )}
      </div>
    </div>
  );
};

const SecondarySimplePage: React.FC<{
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  isVisible: boolean;
  theme: ReadingTheme;
}> = ({ pdfDoc, pageNumber, scale, isVisible, theme }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: Math.round(595 * scale), height: Math.round(842 * scale) });

  useEffect(() => {
    let cancelled = false;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale });
      setSize({ width: Math.floor(vp.width), height: Math.floor(vp.height) });
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, scale]);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let task: { promise: Promise<void>; cancel: () => void } | null = null;
    pdfDoc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const vp = page.getViewport({ scale });
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      canvas.style.width = `${Math.floor(vp.width)}px`;
      canvas.style.height = `${Math.floor(vp.height)}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      task = page.render({ canvasContext: ctx, viewport: vp });
      return task.promise;
    }).catch(() => {});
    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNumber, scale, isVisible]);

  return (
    <div
      data-sec-page={pageNumber}
      className={`relative mx-auto my-2.5 shadow ring-1 ring-slate-300/60 pdf-paper-${theme}`}
      style={{ width: `${size.width}px`, height: `${size.height}px` }}
    >
      <canvas ref={canvasRef} className={`block w-full h-full pdf-canvas-${theme}`} />
      <div className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-slate-900/55 px-1.5 py-0.5 text-[10px] text-white">
        {pageNumber}
      </div>
    </div>
  );
};
