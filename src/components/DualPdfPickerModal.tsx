import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  HardDriveUpload,
  Loader2,
  Paperclip,
  Search,
  X,
} from 'lucide-react';
import type { ZoteroCollection, ZoteroItem } from '../types';

interface DualPdfPickerModalProps {
  currentPaper: ZoteroItem;
  activeAttachmentKey: string;
  currentPaperPdfs: ZoteroItem[];
  collections: ZoteroCollection[];
  items: ZoteroItem[];
  loadingKey: string | null;
  onSelectAttachment: (title: string, attachment: ZoteroItem) => void;
  onImportLocalFile: (file: File) => void;
  onClose: () => void;
}

interface TreeNode {
  col: ZoteroCollection;
  children: TreeNode[];
  descendants: Set<string>;
}

function buildTree(collections: ZoteroCollection[]) {
  const byKey = new Map<string, TreeNode>();
  for (const col of collections) {
    byKey.set(col.key, { col, children: [], descendants: new Set([col.key]) });
  }
  const roots: TreeNode[] = [];
  for (const node of byKey.values()) {
    const parent =
      typeof node.col.parentCollection === 'string' && node.col.parentCollection
        ? node.col.parentCollection
        : null;
    if (parent && byKey.has(parent)) byKey.get(parent)!.children.push(node);
    else roots.push(node);
  }
  const sortRec = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => a.col.name.localeCompare(b.col.name, 'zh-CN'));
    nodes.forEach((n) => sortRec(n.children));
  };
  sortRec(roots);

  const fillDesc = (node: TreeNode): Set<string> => {
    for (const c of node.children) {
      fillDesc(c).forEach((k) => node.descendants.add(k));
    }
    return node.descendants;
  };
  roots.forEach(fillDesc);
  return { roots, byKey };
}

export const DualPdfPickerModal: React.FC<DualPdfPickerModalProps> = ({
  currentPaper,
  activeAttachmentKey,
  currentPaperPdfs,
  collections,
  items,
  loadingKey,
  onSelectAttachment,
  onImportLocalFile,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedCol, setSelectedCol] = useState<string>('ALL');
  const [expandedCols, setExpandedCols] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState('');

  const { roots, byKey } = useMemo(() => buildTree(collections), [collections]);

  // Block 1: Other PDF attachments of the current paper
  const otherCurrentAttachments = useMemo(
    () => currentPaperPdfs.filter((a) => a.key !== activeAttachmentKey),
    [currentPaperPdfs, activeAttachmentKey],
  );

  // Block 2: Other items in the library (filtered by collection tree + search)
  const libraryPdfCandidates = useMemo(() => {
    const q = search.trim().toLowerCase();
    const activeNode = selectedCol !== 'ALL' ? byKey.get(selectedCol) : undefined;
    const itemByKey = new Map(items.map((i) => [i.key, i]));

    const results: Array<{
      paper: ZoteroItem;
      attachment: ZoteroItem;
      title: string;
      subtitle: string;
    }> = [];

    for (const it of items) {
      const isPdf =
        it.contentType === 'application/pdf' ||
        Boolean(it.filename?.toLowerCase().endsWith('.pdf')) ||
        Boolean(it.isLocalOnly);
      if (!isPdf) continue;

      const parent = it.parentItem ? itemByKey.get(it.parentItem) : undefined;
      const ownerPaper = parent || it;

      // Exclude current paper's attachments from Block 2 (they are shown prominently in Block 1)
      if (ownerPaper.key === currentPaper.key) continue;

      if (activeNode) {
        const inCol = ownerPaper.collections.some((ck) => activeNode.descendants.has(ck));
        if (!inCol) continue;
      }

      const title = ownerPaper.titleTranslation
        ? `${ownerPaper.title} · ${ownerPaper.titleTranslation}`
        : ownerPaper.title;
      const subtitle = it.filename || it.title;

      if (q && !title.toLowerCase().includes(q) && !subtitle.toLowerCase().includes(q)) {
        continue;
      }

      results.push({ paper: ownerPaper, attachment: it, title, subtitle });
    }

    return results;
  }, [items, currentPaper.key, selectedCol, search, byKey]);

  const toggleExpand = (key: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderTreeNodes = (nodes: TreeNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const expanded = expandedCols.has(node.col.key);
      const selected = selectedCol === node.col.key;
      return (
        <div key={node.col.key}>
          <div
            onClick={() => setSelectedCol(node.col.key)}
            style={{ paddingLeft: `${depth * 12 + 6}px` }}
            className={`flex cursor-pointer items-center gap-1 rounded-lg pr-2 py-1.5 text-xs transition ${
              selected ? 'bg-blue-50 font-semibold text-blue-700' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {hasChildren ? (
              <button
                onClick={(e) => toggleExpand(node.col.key, e)}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-slate-200/70"
              >
                {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              </button>
            ) : (
              <span className="inline-block w-4 shrink-0" />
            )}
            {selected || expanded ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            )}
            <span className="truncate">{node.col.name}</span>
          </div>
          {hasChildren && expanded && renderTreeNodes(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div>
            <h3 className="text-sm font-bold text-slate-900">选择另一篇 PDF 同屏对照阅读</h3>
            <p className="text-[11px] text-slate-500">
              可选择本条目的其他附件（如补充材料），或按 Zotero 分类目录筛选仓库中的其他文献
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) onImportLocalFile(f);
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <HardDriveUpload className="h-3.5 w-3.5 text-emerald-600" />
              <span>打开本地 PDF</span>
            </button>
            <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Section 1: Other Attachments of Current Paper */}
        <div className="border-b border-slate-200 bg-blue-50/40 px-5 py-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-slate-800">
            <Paperclip className="h-3.5 w-3.5 text-blue-600" />
            <span>一、本条目的其他 PDF 附件 ({otherCurrentAttachments.length})</span>
          </div>
          {otherCurrentAttachments.length === 0 ? (
            <p className="text-xs text-slate-400">
              当前条目《{currentPaper.title.slice(0, 45)}》没有其他 PDF 附件，请从下方文献库选择。
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {otherCurrentAttachments.map((att) => (
                <button
                  key={att.key}
                  onClick={() => onSelectAttachment(att.filename || att.title, att)}
                  disabled={loadingKey === att.key}
                  className="flex items-center gap-2 rounded-xl border border-blue-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 shadow-sm hover:border-blue-400 hover:bg-blue-50"
                >
                  {loadingKey === att.key ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-rose-500" />
                  )}
                  <span className="max-w-[260px] truncate">{att.filename || att.title}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Section 2: Library Other Items with Hierarchical Collection Tree Filter */}
        <div className="flex flex-1 overflow-hidden">
          {/* Left: Collection Tree */}
          <aside className="hidden sm:flex w-56 shrink-0 flex-col border-r border-slate-200 bg-slate-50/60 p-2.5 overflow-y-auto thin-scroll">
            <div className="mb-1.5 px-2 text-[11px] font-semibold text-slate-500">
              二、按分类目录筛选
            </div>
            <button
              onClick={() => setSelectedCol('ALL')}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium mb-1 ${
                selectedCol === 'ALL'
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FolderOpen className="h-3.5 w-3.5 text-blue-500" />
              <span>全部文献</span>
            </button>
            <div className="space-y-0.5">{renderTreeNodes(roots, 0)}</div>
          </aside>

          {/* Right: Search + Filtered Library PDFs */}
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="border-b border-slate-100 px-4 py-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索文献库中其他条目的标题、中文译名或文件名..."
                  className="w-full rounded-xl border border-slate-200 pl-8 pr-3 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto thin-scroll p-3 space-y-1.5">
              {libraryPdfCandidates.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-400">
                  当前分类下暂无其他可选 PDF 文献
                </p>
              ) : (
                libraryPdfCandidates.map((cand) => (
                  <button
                    key={cand.attachment.key}
                    onClick={() =>
                      onSelectAttachment(
                        cand.paper.titleTranslation || cand.paper.title,
                        cand.attachment,
                      )
                    }
                    disabled={loadingKey === cand.attachment.key}
                    className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left hover:border-blue-400 hover:bg-blue-50/40 transition"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-slate-800">
                          {cand.title}
                        </div>
                        <div className="truncate text-[11px] text-slate-400">{cand.subtitle}</div>
                      </div>
                    </div>
                    {loadingKey === cand.attachment.key && (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600" />
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
