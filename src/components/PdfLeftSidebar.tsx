import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  ListTree,
  Loader2,
  X,
} from 'lucide-react';
import type { ReadingTheme } from '../types';

interface PdfLeftSidebarProps {
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  theme: ReadingTheme;
  annotatedPages: Set<number>; // 0-based pageIndex
  onJumpToPage: (pageNumber: number) => void;
  onClose: () => void;
}

interface OutlineNode {
  id: string;
  title: string;
  pageNumber: number | null;
  children: OutlineNode[];
}

export const PdfLeftSidebar: React.FC<PdfLeftSidebarProps> = ({
  pdfDoc,
  numPages,
  currentPage,
  theme,
  annotatedPages,
  onJumpToPage,
  onClose,
}) => {
  const [tab, setTab] = useState<'thumbnails' | 'outline'>('thumbnails');
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [loadingOutline, setLoadingOutline] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const thumbScrollRef = useRef<HTMLDivElement>(null);
  const [visibleThumbs, setVisibleThumbs] = useState<Set<number>>(new Set([1, 2, 3, 4, 5, 6]));

  // Extract PDF Outline (Table of Contents) when PDF loads
  useEffect(() => {
    if (!pdfDoc) {
      setOutline([]);
      return;
    }
    let cancelled = false;
    setLoadingOutline(true);

    const resolveDestPage = async (dest: string | unknown[] | null | undefined): Promise<number | null> => {
      if (!dest) return null;
      try {
        const resolved = typeof dest === 'string' ? await pdfDoc.getDestination(dest) : dest;
        if (Array.isArray(resolved) && resolved[0]) {
          const ref = resolved[0];
          if (typeof ref === 'number') return ref + 1;
          const idx = await pdfDoc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
          return idx + 1;
        }
      } catch {
        // ignore unresolvable destinations
      }
      return null;
    };

    const convertNodes = async (
      rawNodes: Array<{ title: string; dest?: string | unknown[] | null; items?: unknown[] }>,
      prefix: string,
    ): Promise<OutlineNode[]> => {
      const out: OutlineNode[] = [];
      for (let i = 0; i < rawNodes.length; i++) {
        const item = rawNodes[i];
        const id = `${prefix}_${i}`;
        const pageNumber = await resolveDestPage(item.dest);
        const children = Array.isArray(item.items) && item.items.length > 0
          ? await convertNodes(
              item.items as Array<{ title: string; dest?: string | unknown[] | null; items?: unknown[] }>,
              id,
            )
          : [];
        out.push({
          id,
          title: item.title || '未命名章节',
          pageNumber,
          children,
        });
      }
      return out;
    };

    pdfDoc
      .getOutline()
      .then(async (raw) => {
        if (cancelled) return;
        if (!raw || raw.length === 0) {
          setOutline([]);
        } else {
          const tree = await convertNodes(raw, 'o');
          if (!cancelled) setOutline(tree);
        }
      })
      .catch(() => {
        if (!cancelled) setOutline([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingOutline(false);
      });

    return () => {
      cancelled = true;
    };
  }, [pdfDoc]);

  // Lazy-render thumbnails inside sidebar scroll container
  useEffect(() => {
    if (tab !== 'thumbnails' || !thumbScrollRef.current || numPages === 0) return;
    const container = thumbScrollRef.current;
    const obs = new IntersectionObserver(
      (entries) => {
        setVisibleThumbs((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.thumbPage || 0);
            if (p && entry.isIntersecting) {
              next.add(p);
              if (p > 1) next.add(p - 1);
              if (p < numPages) next.add(p + 1);
            }
          }
          return next;
        });
      },
      { root: container, rootMargin: '250px 0px', threshold: 0.05 },
    );
    container.querySelectorAll('[data-thumb-page]').forEach((n) => obs.observe(n));
    return () => obs.disconnect();
  }, [tab, numPages]);

  const toggleOutlineCollapse = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderOutline = (nodes: OutlineNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const hasKids = node.children.length > 0;
      const collapsed = collapsedIds.has(node.id);
      const isCurrent = node.pageNumber === currentPage;

      return (
        <div key={node.id}>
          <div
            onClick={() => node.pageNumber && onJumpToPage(node.pageNumber)}
            style={{ paddingLeft: `${depth * 12 + 6}px` }}
            className={`flex cursor-pointer items-center justify-between gap-1 rounded-lg pr-2 py-1.5 text-xs transition ${
              isCurrent
                ? 'bg-blue-50 font-semibold text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="flex min-w-0 items-center gap-1">
              {hasKids ? (
                <button
                  onClick={(e) => toggleOutlineCollapse(node.id, e)}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-slate-200"
                >
                  {collapsed ? (
                    <ChevronRight className="h-3 w-3" />
                  ) : (
                    <ChevronDown className="h-3 w-3" />
                  )}
                </button>
              ) : (
                <span className="inline-block w-4 shrink-0" />
              )}
              <span className="truncate">{node.title}</span>
            </div>
            {node.pageNumber && (
              <span className="shrink-0 font-mono text-[10px] text-slate-400">
                {node.pageNumber}
              </span>
            )}
          </div>
          {hasKids && !collapsed && renderOutline(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <aside className="flex h-full w-56 sm:w-60 shrink-0 flex-col border-r border-slate-200 bg-white z-20">
      {/* Header Tabs */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50/80 px-2 py-1.5">
        <div className="flex flex-1 gap-1">
          <button
            onClick={() => setTab('thumbnails')}
            className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1 text-xs font-medium transition ${
              tab === 'thumbnails'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>缩略图</span>
          </button>
          <button
            onClick={() => setTab('outline')}
            className={`flex flex-1 items-center justify-center gap-1 rounded-lg py-1 text-xs font-medium transition ${
              tab === 'outline'
                ? 'bg-white text-blue-600 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ListTree className="h-3.5 w-3.5" />
            <span>大纲</span>
          </button>
        </div>
        <button
          onClick={onClose}
          className="ml-1 rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          title="收起左侧栏"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Content */}
      {tab === 'thumbnails' ? (
        <div ref={thumbScrollRef} className="flex-1 overflow-y-auto thin-scroll p-2.5 space-y-2.5">
          {pdfDoc &&
            Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => (
              <ThumbnailCard
                key={pageNum}
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                isActive={pageNum === currentPage}
                isVisible={visibleThumbs.has(pageNum)}
                hasAnnotations={annotatedPages.has(pageNum - 1)}
                theme={theme}
                onClick={() => onJumpToPage(pageNum)}
              />
            ))}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto thin-scroll p-2">
          {loadingOutline ? (
            <div className="flex items-center justify-center py-10 gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>解析 PDF 目录大纲...</span>
            </div>
          ) : outline.length === 0 ? (
            <p className="py-10 px-3 text-center text-xs text-slate-400">
              该 PDF 未包含内嵌书签大纲，可切换到「缩略图」快速翻页。
            </p>
          ) : (
            <div className="space-y-0.5">{renderOutline(outline, 0)}</div>
          )}
        </div>
      )}
    </aside>
  );
};

const ThumbnailCard: React.FC<{
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  isActive: boolean;
  isVisible: boolean;
  hasAnnotations: boolean;
  theme: ReadingTheme;
  onClick: () => void;
}> = ({ pdfDoc, pageNumber, isActive, isVisible, hasAnnotations, theme, onClick }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    if (!isVisible || rendered) return;
    let cancelled = false;
    let task: { promise: Promise<void>; cancel: () => void } | null = null;

    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const baseVp = page.getViewport({ scale: 1 });
        const targetScale = 160 / Math.max(1, baseVp.width);
        const vp = page.getViewport({ scale: targetScale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        task = page.render({ canvasContext: ctx, viewport: vp });
        return task.promise;
      })
      .then(() => {
        if (!cancelled) setRendered(true);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      try {
        task?.cancel();
      } catch {
        // ignore
      }
    };
  }, [pdfDoc, pageNumber, isVisible, rendered]);

  return (
    <button
      data-thumb-page={pageNumber}
      onClick={onClick}
      className={`group flex w-full flex-col items-center rounded-xl p-1.5 transition ${
        isActive ? 'bg-blue-50 ring-2 ring-blue-500' : 'hover:bg-slate-100'
      }`}
    >
      <div
        className={`relative w-full overflow-hidden rounded-lg border border-slate-200 shadow-sm min-h-[110px] pdf-paper-${theme}`}
      >
        <canvas
          ref={canvasRef}
          className={`block w-full h-auto pdf-canvas-${theme}`}
        />
        {hasAnnotations && (
          <span
            title="本页含批注或手写"
            className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-white"
          />
        )}
      </div>
      <span
        className={`mt-1 font-mono text-[11px] ${
          isActive ? 'font-bold text-blue-600' : 'text-slate-500'
        }`}
      >
        {pageNumber}
      </span>
    </button>
  );
};
