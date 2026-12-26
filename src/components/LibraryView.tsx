import React, { useMemo, useRef, useState } from 'react';
import {
  Award,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CloudDownload,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  HardDriveUpload,
  Info,
  Languages,
  Loader2,
  Menu,
  Moon,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Sun,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  ITEM_TYPE_LABELS,
  type AppSettings,
  type JournalBadge,
  type JournalRankInfo,
  type ReadingProgress,
  type ReadingStatus,
  type UiThemeMode,
  type ZoteroCollection,
  type ZoteroItem,
} from '../types';
import { translateWithPlugin } from '../services/translator';
import {
  extractJournalBadges,
  extractReadingStatusFromTags,
  formatDisplayTag,
  parseReadingProgressFromExtra,
} from '../services/zotero';
import { EASYSCHOLAR_FIELD_LABELS, normalizePublicationName } from '../services/easyscholar';
import { APP_VERSION_NAME } from '../version';
import { isHarmonyApp } from '../services/http';
import type { SettingsTab } from './SettingsModal';

interface LibraryViewProps {
  settings: AppSettings;
  collections: ZoteroCollection[];
  items: ZoteroItem[];
  cachedPdfKeys: Set<string>;
  progressMap: Map<string, ReadingProgress>;
  journalRankMap: Map<string, JournalRankInfo>;
  queryingRanks: boolean;
  syncing: boolean;
  syncProgress: string;
  openingAttachmentKey: string | null;
  errorBanner: string | null;
  onSync: (forceFull?: boolean) => void;
  onToggleSyncMode: () => void;
  onCycleUiTheme: () => void;
  onQueryJournalRanks: (singlePublication?: string) => void;
  onOpenAttachment: (paper: ZoteroItem, attachment: ZoteroItem) => void;
  onOpenMarkdownAttachment: (paper: ZoteroItem, attachment: ZoteroItem) => void;
  onDeleteCachedPdf: (attachmentKey: string) => void;
  onImportLocalPdf: (file: File) => void;
  onUpdateTitleTranslation: (paper: ZoteroItem, translatedTitle: string) => Promise<void>;
  onUpdatePaperMetadata: (
    paper: ZoteroItem,
    patch: { tags?: string[]; collections?: string[]; readingStatus?: ReadingStatus },
  ) => Promise<void>;
  onOpenSettings: (initialTab?: SettingsTab) => void;
}

interface CollectionTreeNode {
  collection: ZoteroCollection;
  children: CollectionTreeNode[];
  descendantKeys: Set<string>;
}

function buildCollectionTree(collections: ZoteroCollection[]): {
  roots: CollectionTreeNode[];
  byKey: Map<string, CollectionTreeNode>;
  pathLabelMap: Map<string, string>;
} {
  const byKey = new Map<string, CollectionTreeNode>();
  for (const col of collections) {
    byKey.set(col.key, {
      collection: col,
      children: [],
      descendantKeys: new Set([col.key]),
    });
  }

  const roots: CollectionTreeNode[] = [];
  for (const node of byKey.values()) {
    const parentKey =
      typeof node.collection.parentCollection === 'string' && node.collection.parentCollection
        ? node.collection.parentCollection
        : null;
    if (parentKey && byKey.has(parentKey)) {
      byKey.get(parentKey)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (nodes: CollectionTreeNode[]) => {
    nodes.sort((a, b) => a.collection.name.localeCompare(b.collection.name, 'zh-CN'));
    for (const n of nodes) sortNodes(n.children);
  };
  sortNodes(roots);

  const computeDescendants = (node: CollectionTreeNode): Set<string> => {
    for (const child of node.children) {
      const childSet = computeDescendants(child);
      childSet.forEach((k) => node.descendantKeys.add(k));
    }
    return node.descendantKeys;
  };
  roots.forEach(computeDescendants);

  const pathLabelMap = new Map<string, string>();
  const buildPaths = (node: CollectionTreeNode, prefix: string) => {
    const label = prefix ? `${prefix} / ${node.collection.name}` : node.collection.name;
    pathLabelMap.set(node.collection.key, label);
    for (const child of node.children) buildPaths(child, label);
  };
  roots.forEach((r) => buildPaths(r, ''));

  return { roots, byKey, pathLabelMap };
}

function formatAuthors(item: ZoteroItem): string {
  if (!item.creators || item.creators.length === 0) return '未知作者';
  return (
    item.creators
      .slice(0, 3)
      .map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(' '))
      .filter(Boolean)
      .join(', ') + (item.creators.length > 3 ? ' 等' : '')
  );
}

function isPdfAttachment(att: ZoteroItem): boolean {
  return (
    att.contentType === 'application/pdf' ||
    Boolean(att.filename?.toLowerCase().endsWith('.pdf')) ||
    Boolean(att.isLocalOnly)
  );
}

function isMarkdownAttachment(att: ZoteroItem): boolean {
  return (
    att.contentType === 'text/markdown' ||
    Boolean(att.filename?.toLowerCase().endsWith('.md')) ||
    Boolean(att.filename?.toLowerCase().endsWith('.markdown'))
  );
}

function badgeClass(kind: JournalBadge['kind']): string {
  switch (kind) {
    case 'cas':
      return 'bg-rose-50 text-rose-700 border border-rose-200/80';
    case 'ccf':
      return 'bg-purple-50 text-purple-700 border border-purple-200/80';
    case 'jcr':
      return 'bg-emerald-50 text-emerald-700 border border-emerald-200/80';
    case 'if':
      return 'bg-sky-50 text-sky-700 border border-sky-200/80 font-mono';
    case 'index':
      return 'bg-amber-50 text-amber-800 border border-amber-200/80';
  }
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  settings,
  collections,
  items,
  cachedPdfKeys,
  progressMap,
  journalRankMap,
  queryingRanks,
  syncing,
  syncProgress,
  openingAttachmentKey,
  errorBanner,
  onSync,
  onToggleSyncMode,
  onCycleUiTheme,
  onQueryJournalRanks,
  onOpenAttachment,
  onOpenMarkdownAttachment,
  onDeleteCachedPdf,
  onImportLocalPdf,
  onUpdateTitleTranslation,
  onUpdatePaperMetadata,
  onOpenSettings,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedCollection, setSelectedCollection] = useState<string>('ALL');
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [readingFilter, setReadingFilter] = useState<'all' | ReadingStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedCols, setExpandedCols] = useState<Set<string>>(() => new Set());
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [selectedPaperKey, setSelectedPaperKey] = useState<string | null>(null);
  const [expandedPaperAttachments, setExpandedPaperAttachments] = useState<Set<string>>(
    () => new Set(),
  );

  const [translatingTitleKey, setTranslatingTitleKey] = useState<string | null>(null);
  const [translatedAbstractMap, setTranslatedAbstractMap] = useState<Record<string, string>>({});
  const [newTagDraft, setNewTagDraft] = useState('');
  const [editingCollections, setEditingCollections] = useState(false);
  const [savingMetaKey, setSavingMetaKey] = useState<string | null>(null);
  const [metaToast, setMetaToast] = useState<string | null>(null);
  const [translatingAbstractKey, setTranslatingAbstractKey] = useState<string | null>(null);

  // Group all child attachments under parent paper
  const attachmentsByParent = useMemo(() => {
    const map = new Map<string, ZoteroItem[]>();
    for (const it of items) {
      if (it.itemType === 'attachment' && it.parentItem) {
        const list = map.get(it.parentItem) || [];
        list.push(it);
        map.set(it.parentItem, list);
      }
    }
    for (const [, list] of map) {
      list.sort((a, b) => {
        const score = (x: ZoteroItem) => (isPdfAttachment(x) ? 0 : isMarkdownAttachment(x) ? 1 : 2);
        const diff = score(a) - score(b);
        if (diff !== 0) return diff;
        return (a.filename || a.title).localeCompare(b.filename || b.title, 'zh-CN');
      });
    }
    return map;
  }, [items]);

  // Top-level papers
  const papers = useMemo(() => {
    return items
      .filter((it) => {
        if (it.itemType === 'note' || it.itemType === 'annotation') return false;
        if (it.itemType === 'attachment' && it.parentItem) return false;
        return true;
      })
      .sort((a, b) => (b.dateModified || '').localeCompare(a.dateModified || ''));
  }, [items]);

  // Pre-compute journal IF/partition badges for every paper (Zotero metadata + EasyScholar cache)
  const journalBadgesByPaper = useMemo(() => {
    const map = new Map<
      string,
      { badges: JournalBadge[]; matchedRawTags: Set<string>; rankDetails: Record<string, string> }
    >();
    for (const p of papers) {
      const cachedRank = p.publicationTitle
        ? journalRankMap.get(normalizePublicationName(p.publicationTitle))
        : undefined;
      map.set(p.key, extractJournalBadges(p, cachedRank));
    }
    return map;
  }, [papers, journalRankMap]);

  const { roots: collectionRoots, byKey: collectionNodeMap, pathLabelMap } = useMemo(
    () => buildCollectionTree(collections),
    [collections],
  );

  const collectionPaperCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [colKey, node] of collectionNodeMap.entries()) {
      let c = 0;
      for (const p of papers) {
        if (p.collections.some((ck) => node.descendantKeys.has(ck))) c++;
      }
      counts.set(colKey, c);
    }
    return counts;
  }, [collectionNodeMap, papers]);

  // Tags grouped by cleaned display label (no leading `#`)
  const allTags = useMemo(() => {
    const map = new Map<string, { display: string; rawTag: string; count: number }>();
    for (const p of papers) {
      for (const raw of p.tags) {
        const display = formatDisplayTag(raw);
        if (!display) continue;
        const cur = map.get(display);
        if (cur) cur.count++;
        else map.set(display, { display, rawTag: raw, count: 1 });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.display.localeCompare(b.display, 'zh-CN'),
    );
  }, [papers]);

  const getPaperAttachments = (paper: ZoteroItem): ZoteroItem[] => {
    if (paper.isLocalOnly || paper.itemType === 'attachment') return [paper];
    return attachmentsByParent.get(paper.key) || [];
  };

  const getBestPaperProgress = (paper: ZoteroItem): ReadingProgress | undefined => {
    const atts = getPaperAttachments(paper);
    let best: ReadingProgress | undefined;
    for (const att of atts) {
      const prog = progressMap.get(att.key);
      if (prog && (!best || prog.updatedAt > best.updatedAt)) {
        best = prog;
      }
    }
    return best;
  };

  const resolvePaperReadingStatus = (
    paper: ZoteroItem,
    progress?: ReadingProgress,
  ): ReadingStatus => {
    if (progress?.status) return progress.status;
    if (progress && progress.percent >= 98) return 'read';
    if (
      progress &&
      (progress.totalPages > 0 || progress.currentPage > 0 || (progress.annotationCount ?? 0) > 0)
    ) {
      return 'reading';
    }
    const extraStatus = parseReadingProgressFromExtra(paper.extra).status;
    if (extraStatus) return extraStatus;
    const tagStatus = extractReadingStatusFromTags(paper.tags);
    if (tagStatus) return tagStatus;
    return 'unread';
  };

  const handleSaveMetadataPatch = async (
    paper: ZoteroItem,
    patch: { tags?: string[]; collections?: string[]; readingStatus?: ReadingStatus },
    successText: string,
  ) => {
    setSavingMetaKey(paper.key);
    setMetaToast(null);
    try {
      await onUpdatePaperMetadata(paper, patch);
      setMetaToast(successText);
      window.setTimeout(() => setMetaToast((cur) => (cur === successText ? null : cur)), 2400);
    } catch (err) {
      setMetaToast(err instanceof Error ? err.message : '回写 Zotero 失败');
    } finally {
      setSavingMetaKey(null);
    }
  };

  const filteredPapers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const activeColNode =
      selectedCollection !== 'ALL' && selectedCollection !== 'LOCAL'
        ? collectionNodeMap.get(selectedCollection)
        : undefined;

    return papers.filter((p) => {
      if (selectedCollection === 'LOCAL' && !p.isLocalOnly) return false;
      if (activeColNode) {
        if (!p.collections.some((ck) => activeColNode.descendantKeys.has(ck))) return false;
      }
      if (selectedTag) {
        const hasTag = p.tags.some((t) => formatDisplayTag(t) === selectedTag);
        if (!hasTag) return false;
      }
      if (readingFilter !== 'all') {
        const st = resolvePaperReadingStatus(p, getBestPaperProgress(p));
        if (st !== readingFilter) return false;
      }
      if (!q) return true;
      const badges = journalBadgesByPaper.get(p.key)?.badges || [];
      return (
        p.title.toLowerCase().includes(q) ||
        (p.titleTranslation || '').toLowerCase().includes(q) ||
        p.publicationTitle.toLowerCase().includes(q) ||
        formatAuthors(p).toLowerCase().includes(q) ||
        p.tags.some((t) => formatDisplayTag(t).toLowerCase().includes(q)) ||
        badges.some((b) => b.label.toLowerCase().includes(q)) ||
        (p.extra || '').toLowerCase().includes(q)
      );
    });
  }, [
    papers,
    selectedCollection,
    selectedTag,
    readingFilter,
    searchQuery,
    collectionNodeMap,
    journalBadgesByPaper,
    progressMap,
    attachmentsByParent,
  ]);

  const selectedPaper = useMemo(
    () => papers.find((p) => p.key === selectedPaperKey) || null,
    [papers, selectedPaperKey],
  );

  const toggleExpandCollection = (key: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleExpandPaperAttachments = (paperKey: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedPaperAttachments((prev) => {
      const next = new Set(prev);
      if (next.has(paperKey)) next.delete(paperKey);
      else next.add(paperKey);
      return next;
    });
  };

  const handleToggleAllAttachments = () => {
    if (expandedPaperAttachments.size > 0) {
      setExpandedPaperAttachments(new Set());
    } else {
      const keys = filteredPapers
        .filter((p) => getPaperAttachments(p).length > 0)
        .map((p) => p.key);
      setExpandedPaperAttachments(new Set(keys));
    }
  };

  const handleTranslatePaperTitle = async (paper: ZoteroItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setTranslatingTitleKey(paper.key);
    try {
      const { translation } = await translateWithPlugin(settings, paper.title, { mode: 'word' });
      if (translation.trim()) {
        await onUpdateTitleTranslation(paper, translation.trim());
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : '翻译标题失败');
    } finally {
      setTranslatingTitleKey(null);
    }
  };

  const handleTranslateAbstract = async (paper: ZoteroItem) => {
    if (!paper.abstractNote) return;
    setTranslatingAbstractKey(paper.key);
    try {
      const { translation } = await translateWithPlugin(settings, paper.abstractNote, {
        paperTitle: paper.title,
        mode: 'paragraph',
      });
      setTranslatedAbstractMap((prev) => ({ ...prev, [paper.key]: translation }));
    } catch (err) {
      alert(err instanceof Error ? err.message : '翻译摘要失败');
    } finally {
      setTranslatingAbstractKey(null);
    }
  };

  const renderCollectionNodes = (nodes: CollectionTreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      const col = node.collection;
      const hasChildren = node.children.length > 0;
      const isExpanded = expandedCols.has(col.key);
      const isSelected = selectedCollection === col.key;
      const count = collectionPaperCounts.get(col.key) || 0;

      return (
        <div key={col.key}>
          <div
            onClick={() => {
              setSelectedCollection(col.key);
              setMobileSidebarOpen(false);
            }}
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
            className={`group flex cursor-pointer items-center justify-between rounded-xl pr-2.5 py-1.5 text-xs transition ${
              isSelected
                ? 'bg-blue-50 font-semibold text-blue-700'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <div className="flex min-w-0 items-center gap-1">
              {hasChildren ? (
                <button
                  onClick={(e) => toggleExpandCollection(col.key, e)}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded hover:bg-slate-200/70"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : (
                <span className="inline-block w-5 shrink-0" />
              )}
              {isSelected || isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
              <span className="truncate ml-1">{col.name}</span>
            </div>
            <span className="ml-1 shrink-0 text-[10px] opacity-65 font-mono">{count}</span>
          </div>

          {hasChildren && isExpanded && (
            <div className="mt-0.5">{renderCollectionNodes(node.children, depth + 1)}</div>
          )}
        </div>
      );
    });
  };

  const sidebarContent = (
    <div className="flex h-full flex-col overflow-y-auto thin-scroll p-3">
      <div className="mb-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        文库视图
      </div>
      <button
        onClick={() => {
          setSelectedCollection('ALL');
          setSelectedTag(null);
          setMobileSidebarOpen(false);
        }}
        className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition ${
          selectedCollection === 'ALL' && !selectedTag
            ? 'bg-blue-50 text-blue-700'
            : 'text-slate-700 hover:bg-slate-100'
        }`}
      >
        <span className="flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-blue-500" />
          全部文献
        </span>
        <span className="text-[11px] opacity-70">{papers.length}</span>
      </button>
      <button
        onClick={() => {
          setSelectedCollection('LOCAL');
          setSelectedTag(null);
          setMobileSidebarOpen(false);
        }}
        className={`mt-0.5 flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition ${
          selectedCollection === 'LOCAL'
            ? 'bg-blue-50 text-blue-700'
            : 'text-slate-700 hover:bg-slate-100'
        }`}
      >
        <span className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-emerald-600" />
          本机导入 PDF
        </span>
        <span className="text-[11px] opacity-70">
          {papers.filter((p) => p.isLocalOnly).length}
        </span>
      </button>

      {collectionRoots.length > 0 && (
        <>
          <div className="mt-4 mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Zotero 分类树 ({collections.length})
            </span>
            <button
              onClick={() => {
                if (expandedCols.size > 0) setExpandedCols(new Set());
                else setExpandedCols(new Set(collections.map((c) => c.key)));
              }}
              className="text-[10px] text-blue-600 hover:underline"
            >
              {expandedCols.size > 0 ? '全部折叠' : '全部展开'}
            </button>
          </div>
          <div className="space-y-0.5">{renderCollectionNodes(collectionRoots, 0)}</div>
        </>
      )}

      {/* Clean Tag Cloud (no leading `#`) */}
      {allTags.length > 0 && (
        <>
          <div className="mt-5 mb-2 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              标签筛选 ({allTags.length})
            </span>
            {selectedTag && (
              <button
                onClick={() => setSelectedTag(null)}
                className="text-[10px] text-rose-600 hover:underline"
              >
                清除
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5 px-1 pb-4">
            {allTags.slice(0, 60).map((t) => (
              <button
                key={t.display}
                onClick={() => {
                  setSelectedTag((cur) => (cur === t.display ? null : t.display));
                  setMobileSidebarOpen(false);
                }}
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition ${
                  selectedTag === t.display
                    ? 'bg-indigo-600 text-white font-medium'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <span className="max-w-[130px] truncate">{t.display}</span>
                <span className="opacity-60 text-[10px]">{t.count}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="flex h-full flex-col bg-slate-50">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-white px-3 sm:px-4 py-2.5 shadow-sm safe-top">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setMobileSidebarOpen(true)}
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden"
            title="分类目录与标签"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white shadow">
            <BookOpen className="h-5 w-5" />
          </div>
          <div>
            <h1 className="flex items-center gap-1.5 text-base font-bold text-slate-900 leading-tight">
              <span>ZotInk</span>
              <button
                type="button"
                onClick={() => onOpenSettings('help')}
                title="查看当前版本与使用帮助"
                className="rounded-full bg-blue-50 border border-blue-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-700 hover:bg-blue-100 transition"
              >
                {APP_VERSION_NAME}
              </button>
              <span className="text-xs font-normal text-slate-500 hidden sm:inline">
                {isHarmonyApp() ? '鸿蒙测试版' : '文献手写与 AI 阅读器'}
              </span>
            </h1>
            <p className="text-[11px] text-slate-500">
              {isHarmonyApp() ? '建议先导入本地 PDF 测试手写，联网功能受跨域限制' : settings.zotero.username
                ? `Zotero：${settings.zotero.username}${settings.webdav.enabled ? ' · WebDAV' : ''}`
                : '支持 Zotero 同步 · WebDAV · 影响因子分区 · 压感手写与双屏阅读'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportLocalPdf(f);
              e.target.value = '';
            }}
          />

          {/* UI Theme Quick Switcher (Light / Warm / Dark) */}
          <button
            onClick={onCycleUiTheme}
            title="一键切换界面主题（浅色 / 暖纸护眼 / 深邃暗夜）"
            className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {settings.reader.uiTheme === 'dark' ? (
              <Moon className="h-4 w-4 text-indigo-400" />
            ) : (
              <Sun className="h-4 w-4 text-amber-500" />
            )}
            <span className="hidden lg:inline">
              {settings.reader.uiTheme === 'dark'
                ? '暗夜'
                : settings.reader.uiTheme === 'warm'
                  ? '暖纸'
                  : '浅色'}
            </span>
          </button>

          {/* Batch Query EasyScholar Journal Ranks */}
          {settings.easyscholar.secretKey && (
            <button
              onClick={() => onQueryJournalRanks()}
              disabled={queryingRanks}
              title="使用 EasyScholar 批量更新文献库期刊的影响因子与中科院/JCR分区"
              className="hidden md:flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60"
            >
              {queryingRanks ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Award className="h-3.5 w-3.5" />
              )}
              <span>更新分区</span>
            </button>
          )}

          {/* Sync Mode Quick Toggle Pill */}
          <button
            onClick={onToggleSyncMode}
            title="点击切换自动同步 / 手动同步模式"
            className={`hidden sm:flex items-center gap-1 rounded-xl border px-2.5 py-2 text-xs font-medium transition ${
              settings.zotero.syncMode === 'auto'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                settings.zotero.syncMode === 'auto' ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            <span>{settings.zotero.syncMode === 'auto' ? '自动同步' : '手动同步'}</span>
          </button>

          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <HardDriveUpload className="h-4 w-4 text-emerald-600" />
            <span className="hidden sm:inline">导入 PDF</span>
          </button>

          <button
            onClick={() => onSync(false)}
            disabled={syncing}
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2 text-xs font-medium text-white shadow-sm hover:bg-blue-700 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? '同步中...' : '同步'}</span>
          </button>

          <button
            onClick={() => onSync(true)}
            disabled={syncing}
            title="全量重新同步所有元数据、影响因子标签与附件"
            className="hidden md:flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50"
          >
            全量刷新
          </button>

          <button
            onClick={() => onOpenSettings()}
            className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 sm:px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">设置</span>
          </button>
        </div>
      </header>

      {/* Sync Progress / Error Bar */}
      {(syncing || errorBanner) && (
        <div
          className={`flex items-center justify-between px-4 py-2 text-xs ${
            errorBanner
              ? 'bg-rose-50 text-rose-700 border-b border-rose-200'
              : 'bg-blue-50 text-blue-700 border-b border-blue-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {syncing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{errorBanner || syncProgress}</span>
          </div>
          {errorBanner && (
            <button onClick={() => onOpenSettings()} className="font-semibold underline">
              检查配置
            </button>
          )}
        </div>
      )}

      {/* Three-Pane Tablet Layout */}
      <div className="flex flex-1 overflow-hidden relative">
        <aside className="hidden md:flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
          {sidebarContent}
        </aside>

        {mobileSidebarOpen && (
          <div
            className="fixed inset-0 z-40 flex bg-slate-900/40 md:hidden"
            onClick={() => setMobileSidebarOpen(false)}
          >
            <div
              className="w-72 max-w-[82vw] h-full bg-white shadow-2xl flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <span className="text-sm font-bold text-slate-800">目录与标签</span>
                <button
                  onClick={() => setMobileSidebarOpen(false)}
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-hidden">{sidebarContent}</div>
            </div>
          </div>
        )}

        {/* Center Paper List */}
        <main className="flex-1 flex flex-col overflow-hidden min-w-0">
          <div className="border-b border-slate-200/80 bg-white/80 px-4 py-2 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索标题、译名、作者、期刊、影响因子、分区、标签..."
                className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
              />
            </div>

            {selectedCollection !== 'ALL' && selectedCollection !== 'LOCAL' && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700">
                <Folder className="h-3 w-3" />
                {pathLabelMap.get(selectedCollection) || '当前目录'}
                <button onClick={() => setSelectedCollection('ALL')} className="ml-0.5 hover:text-blue-900">
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {selectedTag && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700">
                <Tag className="h-3 w-3" />
                {selectedTag}
                <button onClick={() => setSelectedTag(null)} className="ml-0.5 hover:text-indigo-900">
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}

            {/* Reading Status Quick Filter */}
            <div className="flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'unread', label: '未读' },
                  { id: 'reading', label: '在读' },
                  { id: 'read', label: '已读' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setReadingFilter(opt.id)}
                  className={`rounded-lg px-2 py-0.5 font-medium transition ${
                    readingFilter === opt.id
                      ? 'bg-white text-blue-700 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={handleToggleAllAttachments}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100"
                title="展开或折叠全部条目的附件列表"
              >
                {expandedPaperAttachments.size > 0 ? (
                  <>
                    <ChevronsDownUp className="h-3.5 w-3.5" />
                    <span>折叠附件</span>
                  </>
                ) : (
                  <>
                    <ChevronsUpDown className="h-3.5 w-3.5" />
                    <span>展开附件</span>
                  </>
                )}
              </button>
              <span className="text-xs text-slate-500">共 {filteredPapers.length} 篇</span>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto thin-scroll p-3 sm:p-4 space-y-2">
            {filteredPapers.length === 0 ? (
              <div className="mx-auto mt-10 max-w-md rounded-3xl border border-dashed border-slate-300 bg-white p-8 text-center shadow-sm">
                <Sparkles className="mx-auto h-10 w-10 text-blue-500" />
                <h2 className="mt-3 text-base font-bold text-slate-900">暂无匹配文献</h2>
                <p className="mt-2 text-xs leading-relaxed text-slate-500">
                  {isHarmonyApp() ? '选择设备中的 PDF，试试翻页、缩放和手写批注。' :
                    <>点击上方<strong>“同步”</strong>拉取你的 Zotero 文献库，或先<strong>“导入 PDF”</strong>体验手写与 AI 阅读。</>}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700"
                  >
                    导入一篇本地 PDF
                  </button>
                  <button
                    onClick={() => onOpenSettings()}
                    className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    配置 Zotero / WebDAV / 翻译插件
                  </button>
                </div>
              </div>
            ) : (
              filteredPapers.map((paper) => {
                const attachments = getPaperAttachments(paper);
                const pdfAttachments = attachments.filter(isPdfAttachment);
                const primaryPdf = pdfAttachments[0];
                const isSelected = selectedPaperKey === paper.key;
                const isExpanded = expandedPaperAttachments.has(paper.key);
                const typeLabel = ITEM_TYPE_LABELS[paper.itemType] || paper.itemType;
                const journalInfo = journalBadgesByPaper.get(paper.key) || {
                  badges: [],
                  matchedRawTags: new Set<string>(),
                  rankDetails: {},
                };
                const normalTags = paper.tags
                  .filter((raw) => !journalInfo.matchedRawTags.has(raw))
                  .map(formatDisplayTag)
                  .filter(Boolean);
                const progress = getBestPaperProgress(paper);

                return (
                  <div
                    key={paper.key}
                    onClick={() => setSelectedPaperKey(paper.key)}
                    className={`rounded-2xl border bg-white p-3 transition shadow-sm cursor-pointer ${
                      isSelected
                        ? 'border-blue-500 ring-2 ring-blue-100'
                        : 'border-slate-200 hover:border-blue-300'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {/* Zotero-style Expand/Collapse Attachments Chevron */}
                      <button
                        onClick={(e) => toggleExpandPaperAttachments(paper.key, e)}
                        disabled={attachments.length === 0}
                        title={
                          attachments.length > 0
                            ? isExpanded
                              ? '折叠附件列表'
                              : `展开 ${attachments.length} 个附件`
                            : '无附件'
                        }
                        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition ${
                          attachments.length > 0
                            ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                            : 'text-slate-200 cursor-default'
                        }`}
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </button>

                      {/* Main Paper Info */}
                      <div className="min-w-0 flex-1">
                        {/* Publication + Journal IF / Partition Badges Row (期刊标签列) */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {typeLabel}
                          </span>
                          {paper.publicationTitle && (
                            <span className="truncate max-w-[230px] rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                              {paper.journalAbbreviation || paper.publicationTitle}
                            </span>
                          )}
                          {journalInfo.badges.map((b) => (
                            <span
                              key={b.label}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass(b.kind)}`}
                            >
                              {b.label}
                            </span>
                          ))}
                          {paper.date && (
                            <span className="text-[11px] font-mono text-slate-400">
                              {paper.date.slice(0, 10)}
                            </span>
                          )}
                        </div>

                        <h3 className="mt-1 text-sm font-semibold text-slate-900 leading-snug">
                          {paper.title}
                        </h3>

                        {paper.titleTranslation ? (
                          <p className="mt-0.5 text-xs font-medium text-blue-700/90 leading-snug">
                            {paper.titleTranslation}
                          </p>
                        ) : (
                          <button
                            onClick={(e) => void handleTranslatePaperTitle(paper, e)}
                            disabled={translatingTitleKey === paper.key}
                            className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-blue-600"
                          >
                            {translatingTitleKey === paper.key ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Languages className="h-3 w-3" />
                            )}
                            <span>翻译标题</span>
                          </button>
                        )}

                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs text-slate-500 truncate max-w-[380px]">
                            {formatAuthors(paper)}
                          </p>

                          {/* Prominent Reading Progress Indicator (supports Zotero Extra, Read_Status & Annotations!) */}
                          {(() => {
                            const status = resolvePaperReadingStatus(paper, progress);
                            if (status !== 'unread' && progress && progress.totalPages > 0) {
                              return (
                                <div
                                  className={`flex items-center gap-2 rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${
                                    status === 'read'
                                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                      : 'bg-blue-50/80 border-blue-200/70 text-blue-700'
                                  }`}
                                >
                                  <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-200/80">
                                    <div
                                      className={`h-full rounded-full transition-all ${
                                        status === 'read' ? 'bg-emerald-600' : 'bg-blue-600'
                                      }`}
                                      style={{ width: `${progress.percent}%` }}
                                    />
                                  </div>
                                  <span className="font-mono">
                                    {status === 'read' ? '已读' : '在读'} {progress.percent}% · {progress.currentPage}/{progress.totalPages}页
                                  </span>
                                </div>
                              );
                            }
                            if (status === 'read') {
                              return (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                                  <CheckCircle2 className="h-3 w-3" />
                                  已读
                                </span>
                              );
                            }
                            if (
                              progress &&
                              progress.source === 'annotations' &&
                              (progress.annotationCount ?? 0) > 0
                            ) {
                              return (
                                <span
                                  title="根据 Zotero 同步下来的 PDF 高亮/批注自动识别"
                                  className="inline-flex items-center gap-1 rounded-full border border-amber-200/80 bg-amber-50 px-2.5 py-0.5 text-[10px] font-medium text-amber-800"
                                >
                                  在读 · 批注至第 {progress.currentPage} 页 ({progress.annotationCount}条)
                                </span>
                              );
                            }
                            if (status === 'reading') {
                              return (
                                <span className="rounded-full border border-blue-200/80 bg-blue-50 px-2.5 py-0.5 text-[10px] font-medium text-blue-700">
                                  在读
                                </span>
                              );
                            }
                            return primaryPdf ? (
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-400">
                                未读
                              </span>
                            ) : null;
                          })()}
                        </div>

                        {/* Clean Tags (NO `#` prefix displayed!) */}
                        {normalTags.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {normalTags.map((tag) => (
                              <button
                                key={tag}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedTag((cur) => (cur === tag ? null : tag));
                                }}
                                className={`rounded-md px-1.5 py-0.5 text-[11px] transition ${
                                  selectedTag === tag
                                    ? 'bg-indigo-600 text-white'
                                    : 'bg-indigo-50/80 text-indigo-700 hover:bg-indigo-100'
                                }`}
                              >
                                {tag}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Right Quick Actions */}
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        {primaryPdf && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenAttachment(paper, primaryPdf);
                            }}
                            disabled={openingAttachmentKey === primaryPdf.key}
                            className="flex items-center gap-1 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
                          >
                            {openingAttachmentKey === primaryPdf.key ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <BookOpen className="h-3.5 w-3.5" />
                            )}
                            <span>阅读</span>
                          </button>
                        )}

                        {attachments.length > 0 && (
                          <button
                            onClick={(e) => toggleExpandPaperAttachments(paper.key, e)}
                            className="flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-200"
                          >
                            <Paperclip className="h-3 w-3" />
                            <span>{attachments.length} 附件</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Collapsible Child Attachments List (Zotero-style) */}
                    {attachments.length > 0 && isExpanded && (
                      <div className="mt-2.5 ml-8 space-y-1 border-t border-slate-100 pt-2">
                        {attachments.map((att) => {
                          const isPdf = isPdfAttachment(att);
                          const isMd = isMarkdownAttachment(att);
                          const isCached = cachedPdfKeys.has(att.key);
                          const isOpening = openingAttachmentKey === att.key;
                          const displayName = att.filename || att.title || '未命名附件';
                          const attProg = progressMap.get(att.key);

                          return (
                            <div
                              key={att.key}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isPdf) {
                                  onOpenAttachment(paper, att);
                                } else if (isMd) {
                                  onOpenMarkdownAttachment(paper, att);
                                } else {
                                  setSelectedPaperKey(paper.key);
                                }
                              }}
                              className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs transition ${
                                isPdf || isMd
                                  ? 'bg-slate-50 hover:bg-blue-50 text-slate-700 cursor-pointer'
                                  : 'bg-slate-50/60 text-slate-500'
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                {isPdf ? (
                                  <FileText className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                                ) : isMd ? (
                                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                                ) : (
                                  <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                )}
                                <span className="truncate font-medium">{displayName}</span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {attProg && attProg.totalPages > 0 && (
                                  <span className="text-[10px] font-mono text-emerald-700">
                                    {attProg.percent}%
                                  </span>
                                )}
                                {isOpening ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                                ) : isPdf ? (
                                  isCached ? (
                                    <div className="flex items-center gap-1">
                                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                                        <CheckCircle2 className="h-3 w-3" />
                                        已离线
                                      </span>
                                      {!att.isLocalOnly && (
                                        <button
                                          onClick={(ev) => {
                                            ev.stopPropagation();
                                            onDeleteCachedPdf(att.key);
                                          }}
                                          title="删除该 PDF 的本地离线缓存（不影响 Zotero 云端）"
                                          className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="inline-flex items-center gap-0.5 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700">
                                      <CloudDownload className="h-3 w-3" />
                                      PDF
                                    </span>
                                  )
                                ) : isMd ? (
                                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-700">
                                    MD 渲染阅读
                                  </span>
                                ) : (
                                  <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px]">
                                    {att.contentType?.split('/')[1] || '附件'}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </main>

        {/* Right Zotero Item Metadata & Attachments Inspector */}
        {selectedPaper && (
          <aside className="fixed inset-y-0 right-0 z-30 w-[90vw] max-w-[380px] border-l border-slate-200 bg-white shadow-2xl lg:static lg:z-auto lg:w-[350px] xl:w-[390px] lg:shadow-none flex flex-col shrink-0">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 bg-slate-50/70">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <Info className="h-4 w-4 text-blue-600" />
                <span>Zotero 条目详情</span>
              </div>
              <button
                onClick={() => setSelectedPaperKey(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-4 text-xs">
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                    {ITEM_TYPE_LABELS[selectedPaper.itemType] || selectedPaper.itemType}
                  </span>
                  {(journalBadgesByPaper.get(selectedPaper.key)?.badges || []).map((b) => (
                    <span
                      key={b.label}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${badgeClass(b.kind)}`}
                    >
                      {b.label}
                    </span>
                  ))}
                </div>
                <h2 className="mt-1.5 text-sm font-bold text-slate-900 leading-snug">
                  {selectedPaper.title}
                </h2>
                {selectedPaper.titleTranslation && (
                  <p className="mt-1 text-xs font-medium text-blue-700 leading-relaxed">
                    {selectedPaper.titleTranslation}
                  </p>
                )}
                <button
                  onClick={() => void handleTranslatePaperTitle(selectedPaper)}
                  disabled={translatingTitleKey === selectedPaper.key}
                  className="mt-1.5 inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/60 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                >
                  {translatingTitleKey === selectedPaper.key ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Languages className="h-3 w-3" />
                  )}
                  <span>{selectedPaper.titleTranslation ? '重新翻译标题' : '翻译标题并回写 Zotero'}</span>
                </button>
              </div>

              {/* Attachments in Inspector */}
              <div>
                <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                  全部附件 ({getPaperAttachments(selectedPaper).length})
                </div>
                {getPaperAttachments(selectedPaper).length === 0 ? (
                  <p className="text-slate-400">该条目暂无附件</p>
                ) : (
                  <div className="space-y-1.5">
                    {getPaperAttachments(selectedPaper).map((att) => {
                      const isPdf = isPdfAttachment(att);
                      const isMd = isMarkdownAttachment(att);
                      const isCached = cachedPdfKeys.has(att.key);
                      const isOpening = openingAttachmentKey === att.key;
                      return (
                        <div
                          key={att.key}
                          className="flex w-full items-center justify-between gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"
                        >
                          <button
                            onClick={() => {
                              if (isPdf) onOpenAttachment(selectedPaper, att);
                              else if (isMd) onOpenMarkdownAttachment(selectedPaper, att);
                            }}
                            disabled={(!isPdf && !isMd) || isOpening}
                            className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left hover:text-blue-700 disabled:cursor-default"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              {isPdf ? (
                                <FileText className="h-4 w-4 shrink-0 text-rose-500" />
                              ) : isMd ? (
                                <FileCode2 className="h-4 w-4 shrink-0 text-indigo-500" />
                              ) : (
                                <Paperclip className="h-4 w-4 shrink-0 text-slate-400" />
                              )}
                              <span className="truncate font-medium text-slate-800">
                                {att.filename || att.title}
                              </span>
                            </div>
                            {isOpening ? (
                              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                            ) : isPdf ? (
                              <span className="shrink-0 text-[10px] font-semibold text-blue-600">
                                {isCached ? '离线打开' : '下载阅读'}
                              </span>
                            ) : isMd ? (
                              <span className="shrink-0 text-[10px] font-semibold text-indigo-600">
                                查看 / 编辑
                              </span>
                            ) : (
                              <span className="shrink-0 text-[10px] text-slate-400">其他</span>
                            )}
                          </button>
                          {isPdf && isCached && !att.isLocalOnly && (
                            <button
                              onClick={() => onDeleteCachedPdf(att.key)}
                              title="删除本机缓存"
                              className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Reading Progress & Quick Reading Status Write-Back Card */}
              {(() => {
                const prog = getBestPaperProgress(selectedPaper);
                const curStatus = resolvePaperReadingStatus(selectedPaper, prog);
                const isSavingThis = savingMetaKey === selectedPaper.key;
                return (
                  <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-900">
                      <span>阅读状态与进度</span>
                      <div className="flex items-center gap-1 rounded-lg bg-white/80 p-0.5 border border-emerald-200/70">
                        {(
                          [
                            { id: 'unread', label: '未读' },
                            { id: 'reading', label: '在读' },
                            { id: 'read', label: '已读' },
                          ] as const
                        ).map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            disabled={isSavingThis}
                            onClick={() =>
                              void handleSaveMetadataPatch(
                                selectedPaper,
                                { readingStatus: st.id },
                                selectedPaper.isLocalOnly
                                  ? `已标记为「${st.label}」`
                                  : `已标记为「${st.label}」并回写 Zotero`,
                              )
                            }
                            className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
                              curStatus === st.id
                                ? st.id === 'read'
                                  ? 'bg-emerald-600 text-white'
                                  : st.id === 'reading'
                                    ? 'bg-blue-600 text-white'
                                    : 'bg-slate-600 text-white'
                                : 'text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {st.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {prog && prog.totalPages > 0 ? (
                      <>
                        <div className="flex items-center justify-between text-[10px] text-emerald-800">
                          <span>
                            {prog.source === 'zotero_extra' ? '来自 Zotero Extra 同步' : '本地阅读记录'}
                          </span>
                          <span className="font-mono">
                            {prog.percent}% · 第 {prog.currentPage} / {prog.totalPages} 页
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-emerald-200/70">
                          <div
                            className="h-full rounded-full bg-emerald-600 transition-all"
                            style={{ width: `${prog.percent}%` }}
                          />
                        </div>
                      </>
                    ) : prog && prog.source === 'annotations' && (prog.annotationCount ?? 0) > 0 ? (
                      <p className="text-[11px] text-amber-800">
                        已从 Zotero 同步 {prog.annotationCount} 条 PDF 批注（最远至第 {prog.currentPage} 页），打开 PDF 将自动定位至此页。
                      </p>
                    ) : null}

                    {metaToast && (
                      <p className="text-[11px] font-medium text-blue-700">{metaToast}</p>
                    )}
                  </div>
                );
              })()}

              {/* Publication Tags (EasyScholar / Journal Metrics Detail Card) */}
              {selectedPaper.publicationTitle && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-700">
                      Publication Tags · {selectedPaper.publicationTitle}
                    </span>
                    <button
                      onClick={() =>
                        settings.easyscholar.secretKey
                          ? onQueryJournalRanks(selectedPaper.publicationTitle)
                          : onOpenSettings()
                      }
                      disabled={queryingRanks}
                      className="text-[10px] font-medium text-blue-600 hover:underline"
                    >
                      {settings.easyscholar.secretKey ? '刷新分区/IF' : '配置 EasyScholar Key'}
                    </button>
                  </div>
                  {(() => {
                    const details = journalBadgesByPaper.get(selectedPaper.key)?.rankDetails || {};
                    const entries = Object.entries(details);
                    if (entries.length === 0) {
                      return (
                        <p className="text-[11px] text-slate-400">
                          暂未获取到该期刊的影响因子/分区（可在设置中填入 EasyScholar SecretKey 自动获取）。
                        </p>
                      );
                    }
                    const labelMap = new Map(
                      EASYSCHOLAR_FIELD_LABELS.map((x) => [x.key.toLowerCase(), x.label]),
                    );
                    return (
                      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                        {entries.map(([k, v]) => (
                          <div
                            key={k}
                            className="rounded-lg bg-white px-2 py-1 border border-slate-200/70"
                          >
                            <div className="text-[10px] text-slate-400">
                              {labelMap.get(k.toLowerCase()) || k}
                            </div>
                            <div className="font-semibold text-slate-800 break-words">{v}</div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Structured Metadata Table */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400 shrink-0">作者</span>
                  <span className="text-right text-slate-800">{formatAuthors(selectedPaper)}</span>
                </div>
                {selectedPaper.publicationTitle && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400 shrink-0">出版物</span>
                    <span className="text-right text-slate-800 font-medium">
                      {selectedPaper.publicationTitle}
                    </span>
                  </div>
                )}
                {(selectedPaper.volume || selectedPaper.issue || selectedPaper.pages) && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400 shrink-0">卷/期/页</span>
                    <span className="text-right text-slate-800 font-mono">
                      {[selectedPaper.volume, selectedPaper.issue ? `(${selectedPaper.issue})` : '', selectedPaper.pages]
                        .filter(Boolean)
                        .join(' ')}
                    </span>
                  </div>
                )}
                {selectedPaper.date && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400 shrink-0">发表日期</span>
                    <span className="text-right text-slate-800 font-mono">{selectedPaper.date}</span>
                  </div>
                )}
                {selectedPaper.doi && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400 shrink-0">DOI</span>
                    <a
                      href={`https://doi.org/${selectedPaper.doi}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-right text-blue-600 hover:underline truncate"
                    >
                      <span className="truncate">{selectedPaper.doi}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  </div>
                )}
                {/* Collections (Editable & Synced Back to Zotero) */}
                {!selectedPaper.isLocalOnly && (
                  <div className="pt-1 border-t border-slate-200/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400 shrink-0">所属分类</span>
                      <button
                        type="button"
                        onClick={() => setEditingCollections((v) => !v)}
                        className="text-[10px] font-semibold text-blue-600 hover:underline"
                      >
                        {editingCollections ? '收起' : '编辑分类'}
                      </button>
                    </div>
                    {!editingCollections ? (
                      selectedPaper.collections.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {selectedPaper.collections.map((ck) => (
                            <span
                              key={ck}
                              className="rounded-md bg-white border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700"
                            >
                              {pathLabelMap.get(ck) || ck}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">未归类</span>
                      )
                    ) : (
                      <div className="max-h-40 overflow-y-auto thin-scroll rounded-xl border border-slate-200 bg-white p-2 space-y-1">
                        {collections.length === 0 ? (
                          <p className="text-[11px] text-slate-400">暂无 Zotero 分类目录</p>
                        ) : (
                          Array.from(pathLabelMap.entries())
                            .sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'))
                            .map(([colKey, label]) => {
                              const checked = selectedPaper.collections.includes(colKey);
                              return (
                                <label
                                  key={colKey}
                                  className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    disabled={savingMetaKey === selectedPaper.key}
                                    checked={checked}
                                    onChange={(e) => {
                                      const nextCols = e.target.checked
                                        ? Array.from(new Set([...selectedPaper.collections, colKey]))
                                        : selectedPaper.collections.filter((c) => c !== colKey);
                                      void handleSaveMetadataPatch(
                                        selectedPaper,
                                        { collections: nextCols },
                                        '分类目录已同步回 Zotero',
                                      );
                                    }}
                                    className="rounded border-slate-300 text-blue-600"
                                  />
                                  <span className="truncate">{label}</span>
                                </label>
                              );
                            })
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Editable Tags (Add / Remove & Sync Back to Zotero!) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-500">
                    标签（点击删除或新增，自动回写 Zotero）
                  </span>
                </div>
                {selectedPaper.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedPaper.tags.map((raw) => {
                      const clean = formatDisplayTag(raw);
                      if (!clean) return null;
                      return (
                        <span
                          key={raw}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 pl-2 pr-1 py-0.5 text-[11px] font-medium text-indigo-700"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedTag((cur) => (cur === clean ? null : clean))}
                            className="hover:underline"
                          >
                            {clean}
                          </button>
                          <button
                            type="button"
                            disabled={savingMetaKey === selectedPaper.key}
                            onClick={() => {
                              const nextTags = selectedPaper.tags.filter((t) => t !== raw);
                              void handleSaveMetadataPatch(
                                selectedPaper,
                                { tags: nextTags },
                                `已移除标签「${clean}」`,
                              );
                            }}
                            title={`移除标签 ${clean}`}
                            className="rounded p-0.5 text-indigo-400 hover:bg-indigo-200/70 hover:text-indigo-800"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newTagDraft}
                    onChange={(e) => setNewTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newTagDraft.trim()) {
                        const tag = newTagDraft.trim();
                        setNewTagDraft('');
                        if (!selectedPaper.tags.includes(tag)) {
                          void handleSaveMetadataPatch(
                            selectedPaper,
                            { tags: [...selectedPaper.tags, tag] },
                            `已添加标签「${tag}」`,
                          );
                        }
                      }
                    }}
                    placeholder="输入新标签，回车添加..."
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!newTagDraft.trim() || savingMetaKey === selectedPaper.key}
                    onClick={() => {
                      const tag = newTagDraft.trim();
                      if (!tag) return;
                      setNewTagDraft('');
                      if (!selectedPaper.tags.includes(tag)) {
                        void handleSaveMetadataPatch(
                          selectedPaper,
                          { tags: [...selectedPaper.tags, tag] },
                          `已添加标签「${tag}」`,
                        );
                      }
                    }}
                    className="inline-flex items-center gap-0.5 rounded-xl bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
                  >
                    <Plus className="h-3 w-3" />
                    <span>添加</span>
                  </button>
                </div>
              </div>

              {/* Abstract */}
              {selectedPaper.abstractNote && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-500">摘要</span>
                    <button
                      onClick={() => void handleTranslateAbstract(selectedPaper)}
                      disabled={translatingAbstractKey === selectedPaper.key}
                      className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:underline"
                    >
                      {translatingAbstractKey === selectedPaper.key ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Languages className="h-3 w-3" />
                      )}
                      <span>翻译摘要</span>
                    </button>
                  </div>
                  <p className="rounded-xl bg-slate-50 p-3 leading-relaxed text-slate-700">
                    {selectedPaper.abstractNote}
                  </p>
                  {translatedAbstractMap[selectedPaper.key] && (
                    <p className="mt-2 rounded-xl bg-blue-50/70 p-3 leading-relaxed text-slate-800 border border-blue-100">
                      {translatedAbstractMap[selectedPaper.key]}
                    </p>
                  )}
                </div>
              )}

              {selectedPaper.extra && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold text-slate-500">
                    其他 / Extra（含插件字段）
                  </div>
                  <pre className="whitespace-pre-wrap rounded-xl bg-slate-100 p-2.5 font-mono text-[11px] text-slate-700">
                    {selectedPaper.extra}
                  </pre>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
