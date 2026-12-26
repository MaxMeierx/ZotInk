import ReadingImageAttachment from './ReadingImageAttachment';
import { isFormulaQuestion } from '../services/figureCaptions';
import { ReadingIndex, documentVersion } from '../services/readingIndex';
import {
  DEEP_READ,
  cleanAiContentForNote,
  runReadingAgent,
  verifyAnswer,
} from '../services/readingAgent';
import type { ReadingScope, ReadingImage } from '../types';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  AlertTriangle,
  Bot,
  Brain,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileCode2,
  FilePlus2,
  FileText,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Info,
  Languages,
  ListChecks,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  NotebookPen,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Underline,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  ITEM_TYPE_LABELS,
  ZOTERO_COLORS,
  type AppSettings,
  type ChatMessage,
  type ChatSession,
  type FigureKind,
  type JournalBadge,
  type JournalRankInfo,
  type NoteSyncConflict,
  type PaperNote,
  type PdfFigureItem,
  type ReadingProgress,
  type ReasoningEffort,
  type ZoteroItem,
} from '../types';
import {
  createEmptyChatSession,
  deleteCustomFigure,
  deriveSessionTitle,
  getAnnotationsByAttachment,
  getChatHistory,
  getChatSessions,
  getCustomFiguresByAttachment,
  getNotesByParent,
  putNote,
  mergeNoteReceipt,
  updateStoredNote,
  saveChatSessions,
} from '../services/db';
import { LiveMarkdownEditor } from './LiveMarkdownEditor';
import {
  NoteConflictError,
  fetchRemoteNoteFromZotero,
  extractJournalBadges,
  formatDisplayTag,
  syncNoteToZotero,
  uploadMarkdownNoteAsAttachment,
} from '../services/zotero';
import { renderMarkdownWithMath } from '../utils/markdown';
import { EASYSCHOLAR_FIELD_LABELS } from '../services/easyscholar';
import {
  REASONING_EFFORT_OPTIONS,
  getVerifiedVisionModels,
  resolveAiEndpoint,
  translateScreenshotWithAiStream,
} from '../services/ai';
import { TRANSLATOR_ENGINES, translateWithPlugin } from '../services/translator';
import type { SettingsTab } from './SettingsModal';
import {
  extractDocumentFiguresAndTables,
  renderFigureSnapshot,
} from '../services/pdfExtract';

export type DrawerTab = 'ai' | 'translate' | 'figures' | 'notes' | 'info';

export interface DockedSelectionRequest {
  text: string;
  pageIndex: number;
  rects: number[][];
  nonce: number;
}

export interface DockedScreenshotRequest {
  pageNumber: number;
  imageUrl: string;
  extractedText: string;
  nonce: number;
}

interface RightAssistantDrawerProps {
  paper: ZoteroItem;
  allAttachments: ZoteroItem[];
  activeAttachmentKey: string;
  journalRank?: JournalRankInfo;
  readingProgress?: ReadingProgress;
  latestCustomFigure?: PdfFigureItem | null;
  paperNotes: PaperNote[];
  activeNoteId: string | null;
  onSelectActiveNote: (id: string | null) => void;
  onNotesChange: React.Dispatch<React.SetStateAction<PaperNote[]>>;
  onDeleteNote: (
    note: PaperNote,
    options?: { deleteRemote?: boolean; deleteLinkedAttachment?: boolean },
  ) => Promise<string | void>;
  onLibraryMutated?: () => void;
  onAppendToActiveNote: (markdownSnippet: string) => Promise<string>;
  onSwitchAttachment: (att: ZoteroItem) => void;
  onOpenMarkdownAttachment: (att: ZoteroItem) => void;
  onUpdateTitleTranslation: (paper: ZoteroItem, translatedTitle: string) => Promise<void>;
  onRequestManualFigureCapture: () => void;
  onRequestNoteScreenshot: () => void;
  onRequestScreenshotTranslate: () => void;
  onCreateTextMarkFromTranslate?: (
    type: 'highlight' | 'underline',
    pageIndex: number,
    text: string,
    rects: number[][],
    color: string,
  ) => void;
  onRequestAiCapture: () => void;
  pendingImage: ReadingImage | null;
  onClearImage: () => void;
  onJumpToPage: (pageNumber: number, rects?: number[][]) => void;
  pdfDoc: PDFDocumentProxy | null;
  settings: AppSettings;
  onUpdateSettings?: (next: AppSettings) => void;
  activeTab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  pendingQuote: { text: string; pageIndex: number; promptPrefix?: string; nonce: number } | null;
  onClearPendingQuote: () => void;
  latestSelectionQuote?: { text: string; pageIndex: number } | null;
  onClearLatestSelectionQuote?: () => void;
  dockedSelection?: DockedSelectionRequest | null;
  onClearDockedSelection?: () => void;
  dockedScreenshot?: DockedScreenshotRequest | null;
  onClearDockedScreenshot?: () => void;
  onOpenSettings: (initialTab?: SettingsTab) => void;
}

const READING_SCOPES: [ReadingScope, string][] = [
  ['auto', '按需'],
  ['selection', '仅选区'],
  ['page', '当前页'],
  ['full', '全文'],
];

interface AiNoteDirective {
  action: 'create' | 'append' | 'replace';
  title?: string;
  content: string;
}

function parseAiNoteDirective(rawText: string): {
  cleanDisplay: string;
  directive: AiNoteDirective | null;
} {
  const regex = /```zotink-note\s*\r?\n([\s\S]*?)```/i;
  const match = rawText.match(regex);
  if (!match) return { cleanDisplay: rawText, directive: null };
  try {
    const parsed = JSON.parse(match[1].trim()) as Partial<AiNoteDirective>;
    if (typeof parsed.content === 'string' && parsed.content.trim().length > 0) {
      const action =
        parsed.action === 'create' || parsed.action === 'replace' ? parsed.action : 'append';
      const cleanDisplay = rawText.replace(regex, '').trim();
      return {
        cleanDisplay: cleanDisplay || '已按你的要求整理并写入 AI 自建笔记。',
        directive: {
          action,
          title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
          content: parsed.content.trim(),
        },
      };
    }
  } catch {
    // ignore malformed block
  }
  return { cleanDisplay: rawText, directive: null };
}

function formatSessionTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function renderSafeMarkdown(md: string): string {
  return renderMarkdownWithMath(md || '', { enablePageLinks: false });
}

function DeepReading({ content, onAsk }: { content: string; onAsk: (section: string) => void }) {
  const parts = content.split(/^##\s+/m);
  return (
    <>
      <div className="md-prose" dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(parts[0]) }} />
      {parts.slice(1).map((part, i) => {
        const [title, ...body] = part.split('\n');
        return (
          <details key={i} open={i === 0} className="mt-2 border-t border-slate-200 pt-2">
            <summary className="cursor-pointer font-semibold">{title}</summary>
            <div
              className="md-prose"
              dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(body.join('\n')) }}
            />
            <button className="py-1 text-blue-600" onClick={() => onAsk(title)}>
              追问本节
            </button>
          </details>
        );
      })}
    </>
  );
}

function journalBadgeStyle(kind: JournalBadge['kind']): string {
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

function figureBadgeInfo(kind: FigureKind): { label: string; cls: string } {
  switch (kind) {
    case 'figure':
      return { label: 'Figure', cls: 'bg-blue-50 text-blue-700' };
    case 'table':
      return { label: 'Table', cls: 'bg-emerald-50 text-emerald-700' };
    case 'excerpt':
      return { label: '文段', cls: 'bg-amber-50 text-amber-800' };
    case 'custom':
      return { label: '自选', cls: 'bg-violet-50 text-violet-700' };
  }
}

export const RightAssistantDrawer: React.FC<RightAssistantDrawerProps> = ({
  paper,
  allAttachments,
  activeAttachmentKey,
  journalRank,
  readingProgress,
  latestCustomFigure,
  paperNotes: notes,
  activeNoteId,
  onSelectActiveNote,
  onNotesChange,
  onDeleteNote,
  onLibraryMutated,
  onAppendToActiveNote,
  onSwitchAttachment,
  onOpenMarkdownAttachment,
  onUpdateTitleTranslation,
  onRequestManualFigureCapture,
  onRequestNoteScreenshot,
  onRequestScreenshotTranslate,
  onCreateTextMarkFromTranslate,
  onJumpToPage, onRequestAiCapture, pendingImage, onClearImage,
  pdfDoc,
  settings,
  onUpdateSettings,
  activeTab,
  onTabChange,
  pendingQuote,
  onClearPendingQuote,
  latestSelectionQuote,
  onClearLatestSelectionQuote,
  dockedSelection,
  onClearDockedSelection,
  dockedScreenshot,
  onClearDockedScreenshot,
  onOpenSettings,
}) => {
  // === 1. AI Chat State (Multi-Session, Multi-Provider, Multi-Model, Thinking Effort, Source Trace) ===
  const [sessions, setSessions] = useState<ChatSession[]>(() => [createEmptyChatSession('新对话')]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [aiMenuOpen, setAiMenuOpen] = useState<'none' | 'sessions' | 'model' | 'more'>('none');
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameSessionDraft, setRenameSessionDraft] = useState('');
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || sessions[0] || null,
    [sessions, activeSessionId],
  );
  const messages = activeSession?.messages || [];
  const [chatInput, setChatInput] = useState('');
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const [attachedQuote, setAttachedQuote] = useState<{ text: string; pageIndex: number } | null>(null);
  const [includeSelectionContext, setIncludeSelectionContext] = useState(false);
  const [scope, setScope] = useState<ReadingScope>('auto');
  const [image, setImage] = useState<ReadingImage>();
  const [quickExplain, setQuickExplain] = useState(false);
  const [progress, setProgress] = useState('');
  const [legacyChat, setLegacyChat] = useState<ChatMessage[]>([]);
  const [historyReady, setHistoryReady] = useState(false);
  const index = useMemo(
    () => (pdfDoc ? new ReadingIndex(pdfDoc, activeAttachmentKey) : null),
    [pdfDoc, activeAttachmentKey],
  );
  const historyKey = index ? [paper.key, activeAttachmentKey, documentVersion(index.doc)].join(':') : '';
  const attachImage = (img: ReadingImage) => {
    setImage(img);
    setIncludeSelectionContext(false);
    setScope('auto');
    onTabChange('ai');
  };
  useEffect(() => {
    if (pendingImage) {
      attachImage(pendingImage);
      onClearImage();
    }
  }, [pendingImage]);
  const [sourceTraceEnabled, setSourceTraceEnabled] = useState(true);
  const [allowAiNotes, setAllowAiNotes] = useState(true);

  const [selectedProviderId, setSelectedProviderId] = useState<string>(
    settings.ai.defaultProviderId || settings.ai.providers[0]?.id || '',
  );
  const [selectedModel, setSelectedModel] = useState<string>(
    settings.ai.defaultModel || settings.ai.providers[0]?.models[0] || '',
  );
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    settings.ai.reasoningEffort || 'off',
  );
  const [expandedReasoningIds, setExpandedReasoningIds] = useState<Set<string>>(() => new Set());

  const [streamingChat, setStreamingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const stopChatRef = useRef<(() => void) | null>(null);
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const lastHandledSelectionNonceRef = useRef<number>(0);
  const lastHandledShotNonceRef = useRef<number>(0);

  // Sync default AI selection when settings change
  useEffect(() => {
    const resolved = resolveAiEndpoint(settings.ai);
    if (!resolved) {
      setSelectedProviderId('');
      setSelectedModel('');
      return;
    }
    const curExists = settings.ai.providers.some(
      (p) => p.id === selectedProviderId && p.models.includes(selectedModel),
    );
    if (!curExists) {
      setSelectedProviderId(resolved.provider.id);
      setSelectedModel(resolved.model);
    }
  }, [settings.ai, selectedProviderId, selectedModel]);

  // === 1.5 Docked Translation Tab State (Word + Screenshot VL OCR) ===
  const verifiedVlModels = useMemo(() => getVerifiedVisionModels(settings.ai), [settings.ai]);
  const translationFontSize = Math.max(
    11,
    Math.min(24, Math.round(settings.translator.resultFontSize ?? 13)),
  );
  const adjustTranslationFontSize = (delta: number) => {
    if (!onUpdateSettings) return;
    const nextSize = Math.max(11, Math.min(24, translationFontSize + delta));
    if (nextSize === translationFontSize) return;
    onUpdateSettings({
      ...settings,
      translator: {
        ...settings.translator,
        resultFontSize: nextSize,
      },
    });
  };
  const [transSourceText, setTransSourceText] = useState('');
  const [transSourcePage, setTransSourcePage] = useState<number | null>(null);
  const [transSourceRects, setTransSourceRects] = useState<number[][]>([]);
  const [transResult, setTransResult] = useState('');
  const [transEngineLabel, setTransEngineLabel] = useState('');
  const [transLoading, setTransLoading] = useState(false);
  const [transError, setTransError] = useState<string | null>(null);
  const dockedTransAbortRef = useRef<AbortController | null>(null);

  const [dockedShotState, setDockedShotState] = useState<{
    pageNumber: number;
    imageUrl: string;
    extractedText: string;
    mode: 'plugin' | 'vision';
    vlKey: string;
    result: string;
    loading: boolean;
    error: string | null;
    engineLabel: string;
  } | null>(null);
  const dockedShotAbortRef = useRef<AbortController | null>(null);
  const [transToast, setTransToast] = useState<string | null>(null);

  const showTransToast = (msg: string) => {
    setTransToast(msg);
    window.setTimeout(() => setTransToast((cur) => (cur === msg ? null : cur)), 2400);
  };

  const runDockedWordTranslate = async (text: string, forceAi = false) => {
    const clean = text.trim();
    if (!clean) return;
    dockedTransAbortRef.current?.abort();
    const ctrl = new AbortController();
    dockedTransAbortRef.current = ctrl;

    const engine = forceAi ? 'ai' : settings.translator.engine || 'bing';
    const meta = TRANSLATOR_ENGINES.find((e) => e.id === engine);
    setTransEngineLabel(meta?.name.split('（')[0] || engine);
    setTransResult('');
    setTransError(null);
    setTransLoading(true);
    try {
      await translateWithPlugin(settings, clean, {
        paperTitle: paper.title,
        mode: clean.length < 180 ? 'word' : 'paragraph',
        overrideEngine: engine,
        onDelta: (chunk) => setTransResult((prev) => prev + chunk),
        signal: ctrl.signal,
      });
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setTransError(err instanceof Error ? err.message : '翻译失败');
      }
    } finally {
      setTransLoading(false);
    }
  };

  const runDockedScreenshotTranslate = async (
    shot: { pageNumber: number; imageUrl: string; extractedText: string; vlKey: string },
    mode: 'plugin' | 'vision',
  ) => {
    dockedShotAbortRef.current?.abort();
    const ctrl = new AbortController();
    dockedShotAbortRef.current = ctrl;

    if (mode === 'plugin') {
      const clean = shot.extractedText.trim();
      const eng = settings.translator.engine || 'bing';
      const meta = TRANSLATOR_ENGINES.find((e) => e.id === eng);
      const engineLabel = `${meta?.name.split('（')[0] || eng} · 框内文本`;
      if (!clean) {
        setDockedShotState({
          ...shot,
          mode: 'plugin',
          result: '',
          loading: false,
          error:
            '框内未提取到文本层文字（可能为扫描件或纯图公式），请切换「VL 视觉 OCR」识图翻译。',
          engineLabel,
        });
        return;
      }
      setDockedShotState({
        ...shot,
        mode: 'plugin',
        result: '',
        loading: true,
        error: null,
        engineLabel,
      });
      try {
        let acc = '';
        await translateWithPlugin(settings, clean, {
          paperTitle: paper.title,
          mode: clean.length < 180 ? 'word' : 'paragraph',
          onDelta: (chunk) => {
            acc += chunk;
            setDockedShotState((cur) => (cur ? { ...cur, result: acc } : null));
          },
          signal: ctrl.signal,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setDockedShotState((cur) =>
            cur ? { ...cur, error: err instanceof Error ? err.message : '翻译失败' } : null,
          );
        }
      } finally {
        setDockedShotState((cur) => (cur ? { ...cur, loading: false } : null));
      }
      return;
    }

    // Strict VL-only Vision OCR mode
    const vlList = getVerifiedVisionModels(settings.ai);
    if (vlList.length === 0) {
      setDockedShotState({
        ...shot,
        mode: 'vision',
        result: '',
        loading: false,
        error:
          '未检测到已启用 VL 能力的模型。OCR 识图翻译仅允许使用已测试保存的 VL 模型，请前往「设置 → AI 模型」获取模型并完成 VL 检测。',
        engineLabel: 'VL 视觉 OCR（未就绪）',
      });
      return;
    }

    const [pid, ...rest] = (shot.vlKey || '').split('::');
    const mod = rest.join('::');
    const picked =
      vlList.find((e) => e.provider.id === pid && e.model === mod) || vlList[0];
    const resolvedVlKey = `${picked.provider.id}::${picked.model}`;
    const label = `VL OCR · ${picked.provider.name} / ${picked.model}`;

    setDockedShotState({
      ...shot,
      vlKey: resolvedVlKey,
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
        shot.imageUrl,
        {
          paperTitle: paper.title,
          extractedTextHint: shot.extractedText,
          providerId: picked.provider.id,
          model: picked.model,
        },
        (chunk) => {
          acc += chunk;
          setDockedShotState((cur) => (cur ? { ...cur, result: acc } : null));
        },
        ctrl.signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setDockedShotState((cur) =>
          cur ? { ...cur, error: err instanceof Error ? err.message : 'VL 识图翻译失败' } : null,
        );
      }
    } finally {
      setDockedShotState((cur) => (cur ? { ...cur, loading: false } : null));
    }
  };

  // Sync incoming PDF text selection into the docked Translate tab (consume once per nonce)
  useEffect(() => {
    if (!dockedSelection || dockedSelection.nonce === lastHandledSelectionNonceRef.current) return;
    lastHandledSelectionNonceRef.current = dockedSelection.nonce;
    onClearDockedSelection?.();
    setTransSourceText(dockedSelection.text);
    setTransSourcePage(dockedSelection.pageIndex);
    setTransSourceRects(dockedSelection.rects);
    if (activeTab === 'translate') {
      void runDockedWordTranslate(dockedSelection.text, false);
    }
  }, [dockedSelection, activeTab, onClearDockedSelection]);

  // Sync incoming PDF screenshot capture into the docked Translate tab (consume once per nonce)
  useEffect(() => {
    if (!dockedScreenshot || dockedScreenshot.nonce === lastHandledShotNonceRef.current) return;
    lastHandledShotNonceRef.current = dockedScreenshot.nonce;
    onClearDockedScreenshot?.();
    if (activeTab !== 'translate') return;
    const vlList = getVerifiedVisionModels(settings.ai);
    const defaultVlKey = vlList[0] ? `${vlList[0].provider.id}::${vlList[0].model}` : '';
    const defaultMode: 'plugin' | 'vision' =
      vlList.length > 0 && !dockedScreenshot.extractedText.trim()
        ? 'vision'
        : dockedScreenshot.extractedText.trim()
          ? 'plugin'
          : 'vision';
    void runDockedScreenshotTranslate(
      {
        pageNumber: dockedScreenshot.pageNumber,
        imageUrl: dockedScreenshot.imageUrl,
        extractedText: dockedScreenshot.extractedText,
        vlKey: defaultVlKey,
      },
      defaultMode,
    );
  }, [dockedScreenshot, activeTab, onClearDockedScreenshot]);

  // === 2. Figures / Tables / Excerpts / Custom Clips State ===
  const [autoFigures, setAutoFigures] = useState<PdfFigureItem[]>([]);
  const [manualFigures, setManualFigures] = useState<PdfFigureItem[]>([]);
  const [loadingFigures, setLoadingFigures] = useState(false);
  const [figureFilter, setFigureFilter] = useState<'all' | 'figure' | 'table' | 'excerpt' | 'custom'>('all');
  const [zoomedFigure, setZoomedFigure] = useState<PdfFigureItem | null>(null);

  // === 3. Zotero Notes UI State ===
  const [noteEditing, setNoteEditing] = useState(false);
  const [newNoteMenuOpen, setNewNoteMenuOpen] = useState(false);
  const [moreNoteMenuOpen, setMoreNoteMenuOpen] = useState(false);
  const [syncingNote, setSyncingNote] = useState(false);
  const [uploadingMd, setUploadingMd] = useState(false);
  const [summarizingAnns, setSummarizingAnns] = useState(false);
  const [noteStatusMsg, setNoteStatusMsg] = useState<string | null>(null);
  const [chatToast, setChatToast] = useState<string | null>(null);
  // Explicit note rename
  const [renamingNote, setRenamingNote] = useState(false);
  const [renameNoteDraft, setRenameNoteDraft] = useState('');
  // Delete note confirmation modal
  const [deleteNoteTarget, setDeleteNoteTarget] = useState<PaperNote | null>(null);
  const [deleteLinkedAttChecked, setDeleteLinkedAttChecked] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  // HTTP 412 conflict resolution modal
  const [noteConflict, setNoteConflict] = useState<NoteSyncConflict | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  // === 4. Item Info Tab State ===
  const [translatingTitle, setTranslatingTitle] = useState(false);
  const [translatedAbstract, setTranslatedAbstract] = useState('');
  const [translatingAbstract, setTranslatingAbstract] = useState(false);

  const journalInfo = useMemo(
    () => extractJournalBadges(paper, journalRank),
    [paper, journalRank],
  );

  const figures = useMemo(() => [...manualFigures, ...autoFigures], [manualFigures, autoFigures]);

  const filteredFigures = useMemo(() => {
    return figures.filter((item) => {
      if (figureFilter === 'all') return true;
      const itemKinds = item.kinds && item.kinds.length > 0 ? item.kinds : [item.kind];
      if (figureFilter === 'custom') {
        return Boolean(item.isManual) || itemKinds.includes('custom');
      }
      return itemKinds.includes(figureFilter);
    });
  }, [figures, figureFilter]);

  const applySessionMessages = (
    targetSessionId: string,
    nextMessages: ChatMessage[],
    persist: boolean,
  ) => {
    setSessions((prev) => {
      const now = Date.now();
      const updated = prev.map((s) => {
        if (s.id !== targetSessionId) return s;
        const shouldAutoTitle =
          (s.title === '新对话' || s.title === '默认对话') &&
          nextMessages.some((m) => m.role === 'user');
        return {
          ...s,
          title: shouldAutoTitle ? deriveSessionTitle(nextMessages, s.title) : s.title,
          messages: nextMessages,
          updatedAt: now,
        };
      });
      if (persist && historyKey) {
        void saveChatSessions(historyKey, updated, targetSessionId).catch(() => {
          setChatError('回答已生成，但本地保存失败。');
        });
      }
      return updated;
    });
  };

  const handleCreateSession = () => {
    if (streamingChat || !historyReady) return;
    // Reuse current session if it is already empty
    if (activeSession && activeSession.messages.length === 0) {
      setAiMenuOpen('none');
      setChatError(null);
      setScope('auto');
      chatInputRef.current?.focus();
      return;
    }
    const fresh = createEmptyChatSession('新对话');
    const nextSessions = [fresh, ...sessions];
    setSessions(nextSessions);
    setActiveSessionId(fresh.id);
    setAiMenuOpen('none');
    setRenamingSessionId(null);
    setChatError(null);
    setScope('auto');
    setImage(undefined);
    setIncludeSelectionContext(false);
    if (historyKey) {
      void saveChatSessions(historyKey, nextSessions, fresh.id).catch(() => {});
    }
    window.setTimeout(() => chatInputRef.current?.focus(), 0);
  };

  const handleSelectSession = (sessionId: string) => {
    if (streamingChat || sessionId === activeSession?.id) {
      setAiMenuOpen('none');
      return;
    }
    setActiveSessionId(sessionId);
    setAiMenuOpen('none');
    setRenamingSessionId(null);
    setChatError(null);
    setScope('auto');
    if (historyKey) {
      void saveChatSessions(historyKey, sessions, sessionId).catch(() => {});
    }
  };

  const handleCommitRenameSession = (sessionId: string) => {
    const trimmed = renameSessionDraft.trim();
    setRenamingSessionId(null);
    if (!trimmed) return;
    const nextSessions = sessions.map((s) =>
      s.id === sessionId ? { ...s, title: trimmed.slice(0, 32) } : s,
    );
    setSessions(nextSessions);
    if (historyKey) {
      void saveChatSessions(historyKey, nextSessions, activeSession?.id || sessionId).catch(
        () => {},
      );
    }
  };

  const handleDeleteSession = (sessionId: string) => {
    if (streamingChat) return;
    const remaining = sessions.filter((s) => s.id !== sessionId);
    const nextSessions = remaining.length > 0 ? remaining : [createEmptyChatSession('新对话')];
    const nextActiveId =
      activeSession?.id === sessionId ? nextSessions[0].id : activeSession?.id || nextSessions[0].id;
    setSessions(nextSessions);
    setActiveSessionId(nextActiveId);
    setRenamingSessionId(null);
    setChatError(null);
    if (historyKey) {
      void saveChatSessions(historyKey, nextSessions, nextActiveId).catch(() => {});
    }
  };

  const handleClearCurrentSession = () => {
    if (streamingChat || !activeSession) return;
    setAiMenuOpen('none');
    const nextSessions = sessions.map((s) =>
      s.id === activeSession.id
        ? { ...s, title: '新对话', messages: [], updatedAt: Date.now() }
        : s,
    );
    setSessions(nextSessions);
    setChatError(null);
    setScope('auto');
    if (historyKey) {
      void saveChatSessions(historyKey, nextSessions, activeSession.id).catch(() => {});
    }
  };

  const handleStopChat = () => {
    if (stopChatRef.current) {
      stopChatRef.current();
      return;
    }
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    setProgress('');
    setStreamingChat(false);
    setChatError('已停止生成');
  };

  useEffect(() => {
    if (!index) return;
    let active = true;
    const controller = new AbortController();
    setHistoryReady(false);
    setAiMenuOpen('none');
    setRenamingSessionId(null);
    const placeholder = createEmptyChatSession('新对话');
    setSessions([placeholder]);
    setActiveSessionId(placeholder.id);
    void getChatHistory(paper.key)
      .then((h) => {
        if (active) setLegacyChat(h);
      })
      .catch(() => {});
    getChatSessions(historyKey)
      .then((data) => {
        if (active) {
          setSessions(data.sessions);
          setActiveSessionId(data.activeSessionId);
          setHistoryReady(true);
        }
      })
      .catch(() => {
        if (active) setChatError('读取聊天记录失败，请重新打开文档。');
      });
    const timer = window.setTimeout(() => {
      void index.all(controller.signal).catch(() => {});
    }, 750);
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
      stopChatRef.current = null;
      setStreamingChat(false);
      setProgress('');
    };
  }, [index, historyKey]);

  // Handle explicit "问 AI" button click from PDF selection or screenshot translator
  useEffect(() => {
    if (!pendingQuote) return;
    setImage(undefined);
    setAttachedQuote({ text: pendingQuote.text, pageIndex: pendingQuote.pageIndex });
    setIncludeSelectionContext(true);
    if (pendingQuote.promptPrefix) {
      setChatInput(pendingQuote.promptPrefix);
      if (pendingQuote.promptPrefix==='解释这段话中的概念' && !streamingChat) {
        setScope('auto');
        setQuickExplain(true);
      }
    }
    onTabChange('ai');
    onClearPendingQuote();
  }, [pendingQuote, onTabChange, onClearPendingQuote]);

  // Auto-surface latest PDF selected excerpt as an opt-in context checkbox in AI chat
  useEffect(() => {
    if (!latestSelectionQuote || includeSelectionContext || image || pendingQuote) return;
    setAttachedQuote({
      text: latestSelectionQuote.text,
      pageIndex: latestSelectionQuote.pageIndex,
    });
  }, [latestSelectionQuote]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingChat]);

  // Load persisted manually-captured clips for this PDF attachment
  useEffect(() => {
    getCustomFiguresByAttachment(activeAttachmentKey).then((list) => {
      setManualFigures(list.sort((a, b) => a.pageNumber - b.pageNumber));
    });
  }, [activeAttachmentKey]);

  useEffect(() => {
    if (latestCustomFigure && latestCustomFigure.attachmentKey === activeAttachmentKey) {
      setManualFigures((prev) => {
        if (prev.some((x) => x.id === latestCustomFigure.id)) return prev;
        return [latestCustomFigure, ...prev];
      });
    }
  }, [latestCustomFigure, activeAttachmentKey]);

  // Auto-extract Figures & Tables when switching to Figures tab
  useEffect(() => {
    setAutoFigures([]);
  }, [pdfDoc]);

  useEffect(() => {
    if (activeTab !== 'figures' || !pdfDoc || autoFigures.length > 0) return;
    let cancelled = false;
    setLoadingFigures(true);

    const run = async () => {
      const list = await extractDocumentFiguresAndTables(pdfDoc);
      if (cancelled) return;
      setAutoFigures(list);
      setLoadingFigures(false);

      for (const item of list) {
        if (cancelled) break;
        try {
          const url = await renderFigureSnapshot(pdfDoc, item);
          if (cancelled || !url) continue;
          setAutoFigures((prev) =>
            prev.map((x) => (x.id === item.id ? { ...x, previewDataUrl: url } : x)),
          );
        } catch {
          // ignore snapshot error
        }
      }
    };

    run().catch(() => {
      if (!cancelled) setLoadingFigures(false);
    });

    return () => {
      cancelled = true;
    };
  }, [activeTab, pdfDoc]);

  /**
   * STRICT SANDBOXED AI NOTE WRITER:
   * AI may ONLY create/append/replace notes with `authorType === 'ai'`.
   * User-authored notes (`authorType === 'user'`) are structurally unreachable.
   */
  const executeSandboxedAiNoteDirective = async (
    directive: AiNoteDirective,
  ): Promise<string> => {
    const currentNotes = await getNotesByParent(paper.key);
    const aiOwnedNotes = currentNotes
      .filter((n) => n.authorType === 'ai' && n.syncStatus !== 'pending_delete')
      .sort((a, b) => b.updatedAt - a.updatedAt);

    let target: PaperNote | undefined;
    if (directive.action !== 'create') {
      if (directive.title) {
        target = aiOwnedNotes.find((n) => n.title === directive.title);
      }
      if (!directive.title) target = aiOwnedNotes[0];
    }

    const cleanedDirectiveContent = cleanAiContentForNote(directive.content);
    let savedNote: PaperNote;
    let verb = '';
    if (!target || directive.action === 'create') {
      const title = directive.title || `AI 精读笔记 · ${paper.title.slice(0, 22)}`;
      savedNote = {
        id: `ai_note_${Date.now()}`,
        parentItemKey: paper.key,
        title,
        markdown: `# ${title}\n\n${cleanedDirectiveContent}`,
        html: '',
        authorType: 'ai',
        syncStatus: 'pending_create',
        updatedAt: Date.now(),
      };
      verb = '已新建 AI 自建笔记';
    } else if (directive.action === 'replace') {
      savedNote = {
        ...target,
        authorType: 'ai',
        title: directive.title || target.title,
        markdown: cleanedDirectiveContent,
        syncStatus: target.zoteroKey ? 'pending_update' : 'pending_create',
        updatedAt: Date.now(),
      };
      verb = '已更新 AI 自建笔记';
    } else {
      savedNote = {
        ...target,
        authorType: 'ai',
        markdown: `${target.markdown.trimEnd()}\n\n${cleanedDirectiveContent}`,
        syncStatus: target.zoteroKey ? 'pending_update' : 'pending_create',
        updatedAt: Date.now(),
      };
      verb = '已追加写入 AI 自建笔记';
    }

    await putNote(savedNote);
    onNotesChange(prev => prev.some(x => x.id === savedNote.id)
      ? prev.map(x => x.id === savedNote.id ? savedNote : x)
      : [savedNote, ...prev]);
    onSelectActiveNote(savedNote.id);
    return `${verb}《${savedNote.title}》`;
  };

  const handleSendChat = async (overridePrompt?: string, forceScope?: ReadingScope) => {
    if (!index || !historyReady || chatAbortRef.current || !activeSession) return;
    const question = (overridePrompt ?? chatInput).trim();
    const activeQuote = !overridePrompt && includeSelectionContext ? attachedQuote : null;
    const attachment = overridePrompt ? undefined : image;
    if (!question && !activeQuote && !attachment) return;
    const targetSessionId = activeSession.id;
    const baseMessages = activeSession.messages;
    if (
      (forceScope || scope) === 'full' &&
      question === DEEP_READ &&
      baseMessages.some((m) => m.deepRead) &&
      !window.confirm('当前会话已有精读记录。重新生成会再次发送论文，继续吗？')
    )
      return;
    setAiMenuOpen('none');
    const id = Date.now();
    const user: ChatMessage = {
      id: 'u' + id,
      createdAt: id,
      role: 'user',
      image: attachment,
      content: question || (attachment ? '请解读这张图片或公式' : '请解释选中内容'),
      quote: activeQuote?.text,
      pageIndex: activeQuote?.pageIndex,
    };
    const ctrl = new AbortController();
    chatAbortRef.current = ctrl;
    const draft: ChatMessage = { id: 'a' + id, role: 'assistant', content: '', createdAt: id };
    const update = (persist = false) => {
      if (!ctrl.signal.aborted && chatAbortRef.current === ctrl) {
        applySessionMessages(targetSessionId, [...baseMessages, user, { ...draft }], persist);
      }
    };
    stopChatRef.current = () => {
      if (chatAbortRef.current !== ctrl) return;
      chatAbortRef.current = null;
      stopChatRef.current = null;
      ctrl.abort();
      setProgress('');
      setStreamingChat(false);
      const partial = draft.content.trim();
      if (partial) {
        const cleanedPartial = draft.content.replace(/\[\[[^\]\n]*$/, '').trimEnd();
        const stoppedDraft: ChatMessage = {
          ...draft,
          content: cleanedPartial || partial,
          materials: '已手动停止生成',
        };
        applySessionMessages(targetSessionId, [...baseMessages, user, stoppedDraft], true);
        if (!overridePrompt) {
          setChatInput('');
          setImage(undefined);
          setIncludeSelectionContext(false);
        }
        setScope('auto');
        setChatError(null);
      } else {
        applySessionMessages(targetSessionId, baseMessages, false);
        setChatError('已停止生成');
      }
    };
    update();
    setChatError(null);
    setProgress('正在选择阅读材料');
    setStreamingChat(true);
    const writeNote =
      allowAiNotes &&
      /(?:写|整理|存|记入|追加|更新|生成|创建|替换|记录).*笔记|笔记.*(?:补充|追加|更新|写入|替换)/.test(
        question,
      );
    const noteNames = writeNote
      ? notes
          .filter((n) => n.authorType === 'ai' && n.syncStatus !== 'pending_delete')
          .slice(0, 6)
          .map((n) => n.title.slice(0, 50))
      : [];
    try {
      const result = await runReadingAgent({
        index,
        settings: settings.ai,
        model: selectedModel,
        providerId: selectedProviderId,
        title: paper.title,
        scope: forceScope || scope,
        page: readingProgress?.currentPage || 1,
        user,
        history: baseMessages,
        reasoningEffort,
        trace: sourceTraceEnabled,
        notesInstruction: writeNote
          ? '回答末尾用 zotink-note 代码块输出 JSON，字段 action (create/append/replace)、title、content。可用 AI 笔记：' +
            noteNames.join('、')
          : '',
        signal: ctrl.signal,
        progress: (s) => {
          if (!ctrl.signal.aborted && chatAbortRef.current === ctrl) setProgress(s);
        },
        confirm: (msg) => window.confirm(msg),
        delta: (chunk) => {
          draft.content += chunk;
          update();
        },
        reasoning: (chunk) => {
          draft.reasoning = (draft.reasoning || '') + chunk;
          update();
        },
      });
      ctrl.signal.throwIfAborted();
      if (chatAbortRef.current !== ctrl) return;
      const parsed = writeNote
        ? parseAiNoteDirective(result.result.content)
        : { cleanDisplay: result.result.content, directive: null };
      const checked = verifyAnswer(parsed.cleanDisplay, result.used, result.pages, result.image);
      if (writeNote && parsed.directive) {
        draft.aiNoteActionSummary = await executeSandboxedAiNoteDirective(parsed.directive);
      }
      ctrl.signal.throwIfAborted();
      if (chatAbortRef.current !== ctrl) return;
      if (result.image) user.image = result.image;
      Object.assign(draft, checked, {
        modelLabel: result.modelLabel,
        topic: result.topic,
        materials: result.materials,
        deepRead: result.deepRead,
      });
      update(true);
      if (!overridePrompt) {
        setChatInput('');
        setImage(undefined);
        setIncludeSelectionContext(false);
      }
      setScope('auto');
    } catch (err) {
      if (chatAbortRef.current === ctrl) {
        applySessionMessages(targetSessionId, baseMessages, false);
        setChatError(
          ctrl.signal.aborted ? '已停止生成' : err instanceof Error ? err.message : '问答失败',
        );
      }
    } finally {
      if (chatAbortRef.current === ctrl) {
        chatAbortRef.current = null;
        stopChatRef.current = null;
        setProgress('');
        setStreamingChat(false);
      }
    }
  };

  useEffect(() => {
    if (!quickExplain || !historyReady || !includeSelectionContext || !attachedQuote) return;
    setQuickExplain(false);
    void handleSendChat();
  }, [quickExplain, historyReady, includeSelectionContext, attachedQuote]);

  // === Notes Actions ===
  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeNoteId) || null,
    [notes, activeNoteId],
  );

  const handleCreateNote = async (authorType: 'user' | 'ai' = 'user') => {
    setNewNoteMenuOpen(false);
    const newNote: PaperNote = {
      id: `${authorType === 'ai' ? 'ai_note' : 'note'}_${Date.now()}`,
      parentItemKey: paper.key,
      title:
        authorType === 'ai'
          ? `AI 精读笔记 · ${paper.title.slice(0, 22)}`
          : `${paper.title.slice(0, 28)} · 我的笔记`,
      markdown:
        authorType === 'ai'
          ? `# AI 精读笔记 · ${paper.title}\n\n`
          : `# ${paper.title}\n\n## 核心要点\n- \n\n## 个人思考\n`,
      html: '',
      authorType,
      syncStatus: 'pending_create',
      updatedAt: Date.now(),
    };
    await putNote(newNote);
    onNotesChange(prev => [newNote, ...prev]);
    onSelectActiveNote(newNote.id);
    setNoteEditing(true);
  };

  const saveNoteEdit = async (base: PaperNote, title: string, markdown: string) => {
    const updatedAt = Date.now();
    const edit = (note: PaperNote): PaperNote => ({
      ...note, title, markdown, updatedAt,
      syncStatus: note.zoteroKey ? 'pending_update' : 'pending_create',
    });
    onNotesChange(prev => prev.map(n => n.id === base.id ? edit(n) : n));
    // A save receipt may have assigned keys between the input event and this write.
    await updateStoredNote(base.id, current => {
      if (!current || current.syncStatus === 'pending_delete') return undefined;
      if (current.syncStatus === 'synced' && current.markdown !== base.markdown &&
          current.zoteroVersion !== base.zoteroVersion) return edit(base);
      return edit(current);
    });
  };

  const handleUpdateNoteMarkdown = async (md: string) => {
    if (!activeNote) return;
    const firstLine = md.split('\n').find((l) => l.trim() && !l.trim().startsWith('![')) || activeNote.title || '阅读笔记';
    await saveNoteEdit(activeNote, firstLine.replace(/^#+\s*/, '').slice(0, 50), md);
  };

  const handleRenameNote = async () => {
    if (!activeNote) return;
    const cleanTitle = renameNoteDraft.trim().slice(0, 60);
    setRenamingNote(false);
    if (!cleanTitle || cleanTitle === activeNote.title) return;

    // Synchronize the first heading line in Markdown so Zotero native notes display the new name too
    const lines = activeNote.markdown.replace(/\r\n/g, '\n').split('\n');
    const firstTextIdx = lines.findIndex((l) => l.trim().length > 0 && !l.trim().startsWith('!['));
    if (firstTextIdx >= 0 && /^#+\s*/.test(lines[firstTextIdx])) {
      lines[firstTextIdx] = `# ${cleanTitle}`;
    } else {
      lines.unshift(`# ${cleanTitle}`, '');
    }
    const nextMd = lines.join('\n');
    await saveNoteEdit(activeNote, cleanTitle, nextMd);
    setNoteStatusMsg(
      activeNote.zoteroKey || activeNote.attachmentKey
        ? `已重命名为《${cleanTitle}》，点击「保存到 Zotero」或更新 .md 附件即可同步远端`
        : `已重命名为《${cleanTitle}》`,
    );
  };

  const compareRemoteNote = async () => {
    if (!activeNote?.zoteroKey) return;
    setSyncingNote(true);
    setNoteStatusMsg(null);
    try {
      const remote = await fetchRemoteNoteFromZotero(settings, activeNote.zoteroKey);
      setNoteConflict({
        note: activeNote, remoteKey: remote.key, remoteVersion: remote.version, remoteHtml: remote.html,
        remoteMarkdown: remote.markdown, remoteTitle: remote.title, remoteDateModified: remote.dateModified,
        remoteGroupId: remote.groupId, remoteContinuations: remote.continuations,
      });
    } catch (error) {
      setNoteStatusMsg(error instanceof Error ? error.message : '读取远端笔记失败');
    } finally {
      setSyncingNote(false);
    }
  };

  const handleSyncNoteToZotero = async () => {
    if (!activeNote) return;
    setSyncingNote(true);
    setNoteStatusMsg(null);
    try {
      const res = await syncNoteToZotero(settings, activeNote);
      onNotesChange(prev => prev.map(n => n.id === res.note.id ? mergeNoteReceipt(n, activeNote, res.note) : n));
      if (res.note.syncStatus !== 'synced') {
        setNoteStatusMsg('已上传保存时的版本，后续编辑仍保留在本机，请再次保存。');
      } else if (res.splitCount > 1) {
        setNoteStatusMsg(
          `内容超过 Zotero 单条 250KB 上限，已自动拆分为 ${res.splitCount} 篇关联子笔记同步（在本应用内自动合并显示）${
            res.compressedImages > 0 ? `，并压缩了 ${res.compressedImages} 张截图` : ''
          }`,
        );
      } else if (res.compressedImages > 0) {
        setNoteStatusMsg(
          `已自动压缩 ${res.compressedImages} 张截图并保存到 Zotero（本地原图未受影响）`,
        );
      } else {
        setNoteStatusMsg('已保存到 Zotero（可在电脑端 Zotero 条目下直接查看与编辑）');
      }
    } catch (err) {
      if (err instanceof NoteConflictError) {
        setNoteConflict(err.conflict);
      } else {
        setNoteStatusMsg(err instanceof Error ? err.message : '同步失败');
      }
    } finally {
      setSyncingNote(false);
    }
  };

  const handleResolveNoteConflict = async (action: 'pull_remote' | 'overwrite_remote' | 'save_as_new') => {
    if (!noteConflict) return;
    setResolvingConflict(true);
    setNoteStatusMsg(null);
    const acceptRemote = async () => {
      const base = noteConflict.note;
      const accepted = await updateStoredNote(base.id, current => {
        if (!current || current.syncStatus === 'pending_delete' || current.title !== base.title ||
            current.markdown !== base.markdown || current.zoteroVersion !== base.zoteroVersion) return undefined;
        if (noteConflict.attachmentFilename) {
          if (current.attachmentKey !== noteConflict.remoteKey ||
              current.attachmentVersion !== base.attachmentVersion) return undefined;
          return {
            ...current, attachmentVersion: noteConflict.remoteVersion,
            attachmentFilename: noteConflict.attachmentFilename, attachmentNeedsReview: false,
            title: noteConflict.remoteTitle, markdown: noteConflict.remoteMarkdown,
            syncStatus: current.zoteroKey ? 'pending_update' : 'pending_create', updatedAt: Date.now(),
          };
        }
        return {
          ...current,
          zoteroKey: noteConflict.remoteKey,
          zoteroVersion: noteConflict.remoteVersion,
          continuationKeys: noteConflict.remoteContinuations,
          splitGroupId: noteConflict.remoteGroupId,
          deleteConflict: undefined,
          title: noteConflict.remoteTitle,
          markdown: noteConflict.remoteMarkdown,
          html: noteConflict.remoteHtml,
          syncStatus: 'synced',
          updatedAt: Date.now(),
        };
      });
      if (!accepted) throw new Error('本地笔记已变化，已保留最新内容，请重新核对');
      onNotesChange(prev => prev.map(n => n.id === accepted.id && n.markdown === base.markdown &&
        n.title === base.title ? accepted : n));
    };
    try {
      if (noteConflict.attachmentFilename) {
        if (action === 'pull_remote') {
          await acceptRemote();
          setNoteStatusMsg('已将核对过的附件内容载入本机笔记');
        } else {
          setNoteConflict(null);
          await handleUploadNoteAsMdAttachment(action === 'save_as_new', noteConflict);
          return;
        }
        setNoteConflict(null);
      } else if (action === 'pull_remote') {
        await acceptRemote();
        setNoteConflict(null);
        setNoteStatusMsg('已拉取 Zotero 远端最新版本覆盖本地笔记');
      } else if (action === 'overwrite_remote') {
        const res = await syncNoteToZotero(settings, {
          ...noteConflict.note,
          continuationKeys: noteConflict.remoteContinuations,
          splitGroupId: noteConflict.remoteGroupId,
        }, { remoteVersion: noteConflict.remoteVersion });
        onNotesChange(prev => prev.map(n => n.id === res.note.id
          ? mergeNoteReceipt(n, noteConflict.note, res.note) : n));
        setNoteConflict(null);
        setNoteStatusMsg(
          res.splitCount > 1
            ? `已用本地内容覆盖 Zotero 远端（自动拆分为 ${res.splitCount} 篇关联子笔记）`
            : '已用本地内容强制覆盖 Zotero 远端版本',
        );
      } else {
        // Save local edits as a brand-new Zotero note, AND preserve remote version as its own local note!
        const localCopyNote: PaperNote = {
          ...noteConflict.note,
          title: `${noteConflict.note.title} (本机副本)`.slice(0, 60),
          deleteConflict: undefined,
          attachmentKey: undefined,
          attachmentFilename: undefined,
          attachmentVersion: undefined,
          zoteroKey: undefined,
          zoteroVersion: undefined,
          continuationKeys: undefined,
          splitGroupId: undefined,
        };
        const res = await syncNoteToZotero(settings, localCopyNote, { saveAsNew: true });
        onNotesChange(prev => [res.note, ...prev]);
        await acceptRemote();
        onSelectActiveNote(res.note.id);
        setNoteConflict(null);
        setNoteStatusMsg(`已将本地改动另存为新 Zotero 笔记《${res.note.title}》，远端原笔记已完整保留`);
      }
    } catch (err) {
      if (err instanceof NoteConflictError) setNoteConflict(err.conflict);
      else {
        setNoteConflict(null);
        setNoteStatusMsg(err instanceof Error ? err.message : '冲突处理失败');
      }
    } finally {
      setResolvingConflict(false);
    }
  };

  const handleUploadNoteAsMdAttachment = async (forceCreateNew = false, reviewed?: NoteSyncConflict) => {
    if (!activeNote) return;
    if (reviewed && (activeNote.id !== reviewed.note.id || activeNote.markdown !== reviewed.note.markdown ||
        activeNote.title !== reviewed.note.title || activeNote.attachmentKey !== reviewed.remoteKey)) {
      setNoteStatusMsg('本地内容已变化，请重新核对附件');
      return;
    }
    setMoreNoteMenuOpen(false);
    setUploadingMd(true);
    setNoteStatusMsg(null);
    try {
      const existingAtt =
        !forceCreateNew && activeNote.attachmentKey
          ? { key: activeNote.attachmentKey, version: reviewed?.remoteVersion ?? activeNote.attachmentVersion,
              note: activeNote, originalContent: reviewed?.remoteMarkdown }
          : undefined;
      const res = await uploadMarkdownNoteAsAttachment(
        settings,
        paper.key,
        activeNote.title,
        activeNote.markdown,
        existingAtt,
      );
      const link = {
        attachmentKey: res.attachmentKey,
        attachmentVersion: res.attachmentVersion,
        attachmentFilename: res.filename,
        attachmentNeedsReview: false,
      };
      const updatedNote = await updateStoredNote(activeNote.id, current =>
        current && current.syncStatus !== 'pending_delete' ? { ...current, ...link } : undefined);
      if (!updatedNote) throw new Error('附件已上传，本地笔记已删除');
      onNotesChange(prev => prev.map(n => n.id === updatedNote.id ? { ...n, ...link } : n));
      onLibraryMutated?.();
      setNoteStatusMsg(
        res.updatedInPlace
          ? `已原地覆盖更新 .md 附件（${res.filename}）并同步至 Zotero / WebDAV`
          : `已创建 .md 文件附件（${res.filename}）并关联当前笔记（后续可直接原地覆盖更新）`,
      );
    } catch (err) {
      if (err instanceof NoteConflictError) setNoteConflict(err.conflict);
      else setNoteStatusMsg(err instanceof Error ? err.message : '上传附件失败');
    } finally {
      setUploadingMd(false);
    }
  };

  const handleSummarizeAnnotationsToNote = async () => {
    setMoreNoteMenuOpen(false);
    setSummarizingAnns(true);
    setNoteStatusMsg(null);
    try {
      const allAnns = await getAnnotationsByAttachment(activeAttachmentKey);
      const valid = allAnns
        .filter((a) => a.syncStatus !== 'pending_delete')
        .filter((a) => Boolean(a.text?.trim() || a.comment?.trim() || a.type === 'image'))
        .sort((a, b) => a.pageIndex - b.pageIndex || a.updatedAt - b.updatedAt);

      if (valid.length === 0) {
        setNoteStatusMsg('当前 PDF 暂无可汇总的高亮、下划线或文字批注');
        return;
      }

      const typeLabel: Record<string, string> = {
        highlight: '高亮',
        underline: '下划线',
        note: '便签',
        text: '文字',
        image: '区域框选',
        ink: '手写备注',
      };

      const grouped = new Map<number, typeof valid>();
      for (const a of valid) {
        const p = (a.pageIndex ?? 0) + 1;
        const arr = grouped.get(p) || [];
        arr.push(a);
        grouped.set(p, arr);
      }

      const sections: string[] = [
        `## 高亮与批注汇总（共 ${valid.length} 条）`,
        '',
      ];

      for (const [pageNum, list] of Array.from(grouped.entries()).sort((a, b) => a[0] - b[0])) {
        sections.push(`### [第 ${pageNum} 页](#page=${pageNum})`);
        for (const a of list) {
          const kind = typeLabel[a.type] || '批注';
          const textClean = (a.text || '').replace(/\s+/g, ' ').trim();
          const commentClean = (a.comment || '').trim();
          if (textClean) {
            sections.push(`> ${textClean} — [${kind} · p.${pageNum}](#page=${pageNum})`);
          } else {
            sections.push(`- **[${kind} · p.${pageNum}](#page=${pageNum})**`);
          }
          if (commentClean) {
            sections.push(`  - **批注**：${commentClean}`);
          }
        }
        sections.push('');
      }

      const snippet = sections.join('\n').trim();
      const targetTitle = await onAppendToActiveNote(snippet);
      setNoteStatusMsg(`已汇总 ${valid.length} 条批注至《${targetTitle}》（点击蓝底页码可直接跳回 PDF 原页）`);
    } catch (err) {
      setNoteStatusMsg(err instanceof Error ? err.message : '汇总批注失败');
    } finally {
      setSummarizingAnns(false);
    }
  };

  const handleConfirmDeleteNote = async (deleteRemote: boolean) => {
    if (!deleteNoteTarget) return;
    setDeletingNote(true);
    try {
      const msg = await onDeleteNote(deleteNoteTarget, {
        deleteRemote,
        deleteLinkedAttachment: deleteRemote && deleteLinkedAttChecked,
      });
      setDeleteNoteTarget(null);
      setDeleteLinkedAttChecked(false);
      setNoteStatusMsg(
        msg || (deleteRemote ? '已从本地与 Zotero 同步删除该笔记' : '已删除该本地笔记'),
      );
    } catch (err) {
      setNoteStatusMsg(err instanceof Error ? err.message : '删除笔记失败');
    } finally {
      setDeletingNote(false);
    }
  };

  const handleDownloadNoteMd = () => {
    if (!activeNote) return;
    setMoreNoteMenuOpen(false);
    const blob = new Blob([activeNote.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeNote.title.replace(/[\\/:*?"<>|]/g, '_')}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    setNoteStatusMsg('已下载 .md 文件到本机');
  };

  const toggleReasoningExpand = (id: string) => {
    setExpandedReasoningIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <aside className="flex h-full flex-col border-l border-slate-200 bg-white safe-top safe-bottom">
      {/* 5 Clean Drawer Tabs (AI / 翻译 / 图表 / 笔记 / 条目) */}
      <div className="flex items-center border-b border-slate-200 bg-slate-50/80 px-1 pt-2">
        <button
          onClick={() => onTabChange('ai')}
          className={`flex flex-1 items-center justify-center gap-1 border-b-2 pb-2.5 pt-1 text-xs font-semibold transition whitespace-nowrap ${
            activeTab === 'ai'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Bot className="h-3.5 w-3.5 shrink-0" />
          <span>AI</span>
        </button>
        <button
          onClick={() => onTabChange('translate')}
          className={`flex flex-1 items-center justify-center gap-1 border-b-2 pb-2.5 pt-1 text-xs font-semibold transition whitespace-nowrap ${
            activeTab === 'translate'
              ? 'border-sky-600 text-sky-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
          title="划词翻译与截图 OCR 翻译（选中展示此页签时，划词默认不再弹窗）"
        >
          <Languages className="h-3.5 w-3.5 shrink-0" />
          <span>翻译</span>
        </button>
        <button
          onClick={() => onTabChange('figures')}
          className={`flex flex-1 items-center justify-center gap-1 border-b-2 pb-2.5 pt-1 text-xs font-semibold transition whitespace-nowrap ${
            activeTab === 'figures'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <ImageIcon className="h-3.5 w-3.5 shrink-0" />
          <span>图表</span>
        </button>
        <button
          onClick={() => onTabChange('notes')}
          className={`flex flex-1 items-center justify-center gap-1 border-b-2 pb-2.5 pt-1 text-xs font-semibold transition whitespace-nowrap ${
            activeTab === 'notes'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <NotebookPen className="h-3.5 w-3.5 shrink-0" />
          <span>笔记</span>
        </button>
        <button
          onClick={() => onTabChange('info')}
          className={`flex flex-1 items-center justify-center gap-1 border-b-2 pb-2.5 pt-1 text-xs font-semibold transition whitespace-nowrap ${
            activeTab === 'info'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          <Info className="h-3.5 w-3.5 shrink-0" />
          <span>条目</span>
        </button>
      </div>

      {/* === TAB 1: AI CHAT (Multi-Session, Multi-Model, Thinking Effort, Source Trace, AI Notes) === */}
      {activeTab === 'ai' && (
        <div
          className="flex flex-1 flex-col overflow-hidden"
          onClick={() => {
            if (aiMenuOpen !== 'none') {
              setAiMenuOpen('none');
              setRenamingSessionId(null);
            }
          }}
        >
          {/* Row 1: Compact Session Switcher + New Session + More Preferences */}
          <div className="relative flex items-center gap-1.5 border-b border-slate-100 bg-slate-50/80 px-2.5 py-1.5 text-[11px]">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setAiMenuOpen((cur) => (cur === 'sessions' ? 'none' : 'sessions'));
                setRenamingSessionId(null);
              }}
              className={`flex flex-1 min-w-0 items-center justify-between gap-1.5 rounded-lg border px-2 py-1 text-left transition ${
                aiMenuOpen === 'sessions'
                  ? 'border-blue-400 bg-blue-50/70 text-blue-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
              title="切换或管理本篇论文的 AI 对话会话"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                <span className="truncate font-medium">{activeSession?.title || '新对话'}</span>
                {messages.length > 0 && (
                  <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.2 text-[10px] text-slate-500">
                    {Math.ceil(messages.length / 2)}
                  </span>
                )}
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${
                  aiMenuOpen === 'sessions' ? 'rotate-180 text-blue-600' : ''
                }`}
              />
            </button>

            <button
              type="button"
              disabled={streamingChat || !historyReady}
              onClick={(e) => {
                e.stopPropagation();
                handleCreateSession();
              }}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50/60 hover:text-blue-700 disabled:opacity-45"
              title="开启全新对话会话（独立上下文、节省 Token）"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新会话</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setAiMenuOpen((cur) => (cur === 'more' ? 'none' : 'more'));
              }}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition ${
                aiMenuOpen === 'more'
                  ? 'border-blue-400 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
              title="更多选项（原文追溯、AI 笔记权限、清理会话）"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {/* Popover A: Session List Manager */}
            {aiMenuOpen === 'sessions' && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-2 right-2 top-full z-40 mt-1 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl"
              >
                <div className="mb-1.5 flex items-center justify-between px-1.5">
                  <span className="text-[11px] font-semibold text-slate-600">
                    本篇对话会话（{sessions.length}）
                  </span>
                  <button
                    type="button"
                    disabled={streamingChat || !historyReady}
                    onClick={handleCreateSession}
                    className="inline-flex items-center gap-0.5 rounded-lg bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-40"
                  >
                    <Plus className="h-3 w-3" />
                    <span>新建</span>
                  </button>
                </div>

                {streamingChat && (
                  <div className="mb-1.5 rounded-lg bg-amber-50 px-2 py-1 text-[10px] text-amber-800">
                    正在生成回答，停止后可切换或删除会话
                  </div>
                )}

                <div className="max-h-64 space-y-1 overflow-y-auto thin-scroll">
                  {[...sessions]
                    .sort((a, b) => b.updatedAt - a.updatedAt)
                    .map((sess) => {
                      const isCurrent = sess.id === activeSession?.id;
                      const isRenaming = renamingSessionId === sess.id;
                      const hasDeepRead = sess.messages.some((m) => m.deepRead);
                      const turnCount = Math.ceil(sess.messages.length / 2);

                      return (
                        <div
                          key={sess.id}
                          className={`group flex items-center gap-1.5 rounded-xl border px-2 py-1.5 transition ${
                            isCurrent
                              ? 'border-blue-200 bg-blue-50/70'
                              : 'border-transparent hover:border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {isRenaming ? (
                            <form
                              className="flex flex-1 min-w-0 items-center gap-1"
                              onSubmit={(e) => {
                                e.preventDefault();
                                handleCommitRenameSession(sess.id);
                              }}
                            >
                              <input
                                autoFocus
                                value={renameSessionDraft}
                                onChange={(e) => setRenameSessionDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') setRenamingSessionId(null);
                                }}
                                maxLength={32}
                                className="flex-1 min-w-0 rounded-lg border border-blue-300 bg-white px-2 py-0.5 text-[11px] text-slate-800 focus:outline-none"
                              />
                              <button
                                type="submit"
                                className="rounded-md bg-blue-600 p-1 text-white hover:bg-blue-700"
                                title="保存名称"
                              >
                                <Check className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingSessionId(null)}
                                className="rounded-md p-1 text-slate-400 hover:bg-slate-200"
                                title="取消"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={streamingChat}
                                onClick={() => handleSelectSession(sess.id)}
                                className="flex flex-1 min-w-0 flex-col text-left disabled:opacity-60"
                              >
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`truncate text-xs ${
                                      isCurrent
                                        ? 'font-semibold text-blue-800'
                                        : 'font-medium text-slate-700'
                                    }`}
                                  >
                                    {sess.title}
                                  </span>
                                  {hasDeepRead && (
                                    <span className="shrink-0 rounded bg-violet-100 px-1 py-0.2 text-[9px] font-medium text-violet-700">
                                      精读
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-400">
                                  <span>{turnCount > 0 ? `${turnCount} 轮对话` : '空对话'}</span>
                                  <span>·</span>
                                  <span>{formatSessionTime(sess.updatedAt)}</span>
                                </div>
                              </button>

                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  disabled={streamingChat}
                                  onClick={() => {
                                    setRenamingSessionId(sess.id);
                                    setRenameSessionDraft(sess.title);
                                  }}
                                  className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 disabled:opacity-30"
                                  title="重命名会话"
                                >
                                  <Edit3 className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  disabled={streamingChat}
                                  onClick={() => handleDeleteSession(sess.id)}
                                  className="rounded-md p-1 text-slate-400 hover:bg-rose-100 hover:text-rose-600 disabled:opacity-30"
                                  title={sessions.length > 1 ? '删除会话' : '清空会话'}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {/* Popover B: Low-frequency AI Preferences & Session Actions */}
            {aiMenuOpen === 'more' && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-2 top-full z-40 mt-1 w-60 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl space-y-1.5 text-xs"
              >
                <label className="flex items-start justify-between gap-2 rounded-xl px-2 py-1.5 hover:bg-slate-50 cursor-pointer">
                  <div>
                    <div className="font-medium text-amber-800">原文追溯</div>
                    <div className="text-[10px] text-slate-400">
                      附带原文出处卡片与定位按钮
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={sourceTraceEnabled}
                    onChange={(e) => setSourceTraceEnabled(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-amber-600"
                  />
                </label>

                <label className="flex items-start justify-between gap-2 rounded-xl px-2 py-1.5 hover:bg-slate-50 cursor-pointer">
                  <div>
                    <div className="font-medium text-violet-800">可写 AI 笔记</div>
                    <div className="text-[10px] text-slate-400">
                      仅允许写入 AI 自建笔记，不改用户笔记
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={allowAiNotes}
                    onChange={(e) => setAllowAiNotes(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-violet-600"
                  />
                </label>

                <div className="border-t border-slate-100 pt-1 space-y-0.5">
                  <button
                    type="button"
                    disabled={messages.length === 0 || streamingChat}
                    onClick={handleClearCurrentSession}
                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-slate-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>清空当前会话消息</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAiMenuOpen('none');
                      onOpenSettings('ai');
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-blue-600 hover:bg-blue-50"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>管理 AI 供应商与模型</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Row 2: High-frequency Actions + Compact Model & Thinking Capsule */}
          <div className="relative flex items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/40 px-2.5 py-1.5 text-[11px]">
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={streamingChat || !historyReady}
                onClick={() => void handleSendChat(DEEP_READ, 'full')}
                className="rounded-lg bg-blue-600 px-2.5 py-1 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                精读本文
              </button>
              <button
                type="button"
                disabled={streamingChat}
                onClick={onRequestAiCapture}
                className="rounded-lg border border-violet-200 bg-violet-50 px-2 py-1 font-medium text-violet-700 hover:bg-violet-100 disabled:opacity-50"
              >
                框选问 AI
              </button>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setAiMenuOpen((cur) => (cur === 'model' ? 'none' : 'model'));
              }}
              className={`flex min-w-0 max-w-[52%] items-center gap-1 rounded-lg border px-2 py-1 transition ${
                aiMenuOpen === 'model'
                  ? 'border-blue-400 bg-blue-50 text-blue-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
              }`}
              title={`切换模型或思考强度（当前：${selectedModel || '未配置'}）`}
            >
              {reasoningEffort !== 'off' && (
                <Brain className="h-3 w-3 shrink-0 text-violet-600" />
              )}
              <span className="truncate font-medium">
                {selectedModel || '未配置模型'}
              </span>
              {reasoningEffort !== 'off' && (
                <span className="shrink-0 rounded bg-violet-100 px-1 text-[9px] font-semibold text-violet-700">
                  {reasoningEffort === 'low' ? '低' : reasoningEffort === 'medium' ? '中' : '高'}
                </span>
              )}
              <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
            </button>

            {/* Popover C: Model & Reasoning Picker */}
            {aiMenuOpen === 'model' && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-2 top-full z-40 mt-1 w-72 max-w-[calc(100%-1rem)] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl space-y-3 text-xs"
              >
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-slate-600">对话模型</label>
                  <select
                    value={
                      selectedProviderId && selectedModel
                        ? `${selectedProviderId}::${selectedModel}`
                        : ''
                    }
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const [pid, ...rest] = e.target.value.split('::');
                      setSelectedProviderId(pid);
                      setSelectedModel(rest.join('::'));
                    }}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700"
                  >
                    {settings.ai.providers.every((p) => p.models.length === 0) ? (
                      <option value="">未配置 AI 模型（请点下方管理模型）</option>
                    ) : (
                      settings.ai.providers.map((p) =>
                        p.models.length > 0 ? (
                          <optgroup key={p.id} label={p.name}>
                            {p.models.map((m) => (
                              <option key={`${p.id}::${m}`} value={`${p.id}::${m}`}>
                                {m} ({p.name})
                              </option>
                            ))}
                          </optgroup>
                        ) : null,
                      )
                    )}
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                    <Brain className="h-3.5 w-3.5 text-violet-600" />
                    <span>思考强度</span>
                  </div>
                  <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
                    {REASONING_EFFORT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setReasoningEffort(opt.id)}
                        className={`rounded-lg py-1 text-[11px] font-medium transition ${
                          reasoningEffort === opt.id
                            ? 'bg-violet-600 text-white shadow-sm'
                            : 'text-slate-600 hover:bg-white'
                        }`}
                        title={opt.desc}
                      >
                        {opt.id === 'off' ? '关闭' : opt.label.replace('强度', '')}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAiMenuOpen('none');
                      onOpenSettings('ai');
                    }}
                    className="text-[11px] font-medium text-blue-600 hover:underline"
                  >
                    管理供应商与模型 →
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiMenuOpen('none')}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] text-slate-600 hover:bg-slate-200"
                  >
                    完成
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Message List */}
          <div className="flex-1 overflow-y-auto thin-scroll p-3 space-y-3">
            {legacyChat.length>0 && <details className="mb-2 rounded-lg border p-2 text-xs text-slate-600">
              <summary>旧版条目对话 · 仅供查看，不随提问发送</summary>
              {legacyChat.map(m=><p key={m.id} className="my-2 whitespace-pre-wrap break-words">{m.role==='user'?'问':'答'} · {m.content}</p>)}
            </details>}
            {messages.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-center">
                <Sparkles className="mx-auto h-6 w-6 text-violet-500" />
                <p className="mt-2 text-xs font-semibold text-slate-700">
                  划选术语、框选图表或直接提问
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  名词解释默认只用必要的上下文。要分析整篇论文，请先点「全文」再提问。
                </p>
                <div className="mt-3">
                  <button
                    disabled={!historyReady}
                    onClick={() => void handleSendChat('解释当前页', 'page')}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 hover:border-blue-300 hover:bg-blue-50"
                  >
                    解释当前页
                  </button>
                </div>
              </div>
            )}

            {messages.map((msg, msgIdx) => {
              const citations = msg.sources || [];
              const reasoningExpanded = expandedReasoningIds.has(msg.id);
              const prevUserMsg =
                msg.role === 'assistant' && msgIdx > 0 && messages[msgIdx - 1]?.role === 'user'
                  ? messages[msgIdx - 1]
                  : null;

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[95%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    {msg.image && <details className="mb-1">
                      <summary>已附图 · {msg.image.label}{msg.image.matchedFigure && ' · ' + msg.image.matchedFigure}</summary>
                      <img className="mt-1 max-w-full rounded" src={msg.image.url} alt={msg.image.label} />
                    </details>}
                    {msg.quote && (
                      <div
                        className={`mb-2 rounded-lg border-l-2 px-2 py-1 text-[11px] ${
                          msg.role === 'user'
                            ? 'border-blue-200 bg-blue-700/60 text-blue-50'
                            : 'border-amber-400 bg-amber-50 text-slate-600'
                        }`}
                      >
                        <div className="font-semibold opacity-80">
                          引用第 {(msg.pageIndex ?? 0) + 1} 页：
                        </div>
                        <div className="line-clamp-3">{msg.quote}</div>
                      </div>
                    )}

                    {/* Collapsible Thinking / Reasoning Trace */}
                    {msg.role === 'assistant' && msg.reasoning && (
                      <div className="mb-2 rounded-xl border border-violet-200/80 bg-violet-50/50 overflow-hidden">
                        <button
                          onClick={() => toggleReasoningExpand(msg.id)}
                          className="flex w-full items-center justify-between px-2.5 py-1.5 text-[11px] font-medium text-violet-700"
                        >
                          <span className="flex items-center gap-1">
                            <Brain className="h-3 w-3" />
                            <span>思考过程</span>
                          </span>
                          {reasoningExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {reasoningExpanded && (
                          <div className="border-t border-violet-200/60 px-2.5 py-2 text-[11px] text-slate-600 whitespace-pre-wrap max-h-48 overflow-y-auto thin-scroll">
                            {msg.reasoning}
                          </div>
                        )}
                      </div>
                    )}

                    {msg.role === 'assistant' && msg.deepRead ? <DeepReading content={msg.content}
                      onAsk={section => {
                        setChatInput('请进一步解释刚才精读中的「'+section+'」');
                        setImage(undefined);
                        setIncludeSelectionContext(false);
                        setScope('auto');
                      }} /> : msg.role === 'assistant' ? (
                      <div
                        className="md-prose"
                        dangerouslySetInnerHTML={{
                          __html: renderSafeMarkdown(msg.content || '...'),
                        }}
                      />
                    ) : (
                      <div className="whitespace-pre-wrap">{msg.content}</div>
                    )}

                    {msg.materials && <div className="mt-2 border-t border-slate-200 pt-2 text-[11px] text-slate-500">{msg.materials}</div>}
                    {citations.map((cit,i)=>
                      <details key={i} className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                        <summary className="cursor-pointer">〔{i+1}〕第 {cit.page} 页 · {cit.image?'图像依据':cit.rects?.length?'引文匹配':'引文匹配，按页查看'}
                          {cit.caution && <span className="block font-medium text-rose-700">{cit.caution}</span>}
                        </summary>
                        <div className="my-1 select-text">{cit.quote}</div>
                        {cit.image && prevUserMsg?.image && <img alt={cit.quote} src={prevUserMsg.image.url} className="max-w-full"/>}
                        <button onClick={()=>onJumpToPage(cit.page,cit.rect?[cit.rect]:cit.rects)}
                          className="flex items-center gap-1 py-1 text-blue-700"><MapPin className="h-3 w-3"/>定位原文</button>
                      </details>)}
                  </div>

                  {msg.aiNoteActionSummary && (
                    <div className="mt-1.5 flex items-center justify-between gap-2 rounded-xl border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] text-violet-800 max-w-[95%]">
                      <span>✨ {msg.aiNoteActionSummary}</span>
                      <button
                        onClick={() => {
                          setNoteEditing(false);
                          onTabChange('notes');
                        }}
                        className="shrink-0 font-semibold text-violet-700 underline"
                      >
                        查看笔记
                      </button>
                    </div>
                  )}

                  {msg.role === 'assistant' && msg.content && !streamingChat && (
                    <div className="mt-1 flex flex-wrap items-center gap-3 px-1 text-[10px] text-slate-400">
                      {msg.modelLabel && <span>{msg.modelLabel}</span>}
                      {prevUserMsg && <button className="text-blue-600" onClick={()=>{
                        setChatInput(prevUserMsg.content);
                        setImage(prevUserMsg.image);
                        setAttachedQuote(prevUserMsg.quote ? {text:prevUserMsg.quote,pageIndex:prevUserMsg.pageIndex||0} : null);
                        setIncludeSelectionContext(Boolean(prevUserMsg.quote));
                        setScope('auto');
                      }}>换范围重问</button>}
                      <button
                        type="button"
                        onClick={async () => {
                          const cleanedAnswer = cleanAiContentForNote(msg.content);
                          const qaBlock = prevUserMsg
                            ? `\n### AI 问答：${prevUserMsg.content.slice(0, 48)}\n${
                                prevUserMsg.quote ? `> ${prevUserMsg.quote}\n\n` : ''
                              }${cleanedAnswer}\n`
                            : `\n### AI 解答摘录\n${cleanedAnswer}\n`;
                          const targetTitle = await onAppendToActiveNote(qaBlock);
                          setChatToast(`已导入至活跃笔记《${targetTitle}》`);
                          window.setTimeout(() => setChatToast(null), 2600);
                        }}
                        className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline"
                        title={
                          activeNote
                            ? `将此条 AI 问答导入当前活跃笔记《${activeNote.title}》`
                            : '导入到笔记（当前无笔记将自动新建）'
                        }
                      >
                        <NotebookPen className="h-3 w-3" />
                        <span>
                          导入到笔记{activeNote ? `(${activeNote.title.slice(0, 10)})` : ''}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {progress && (
              <div className="flex items-center gap-2 text-xs text-blue-600">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{progress}</span>
              </div>
            )}

            {chatToast && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-700">
                ✓ {chatToast}
              </div>
            )}

            {chatError && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
                {chatError}
              </div>
            )}
            <div ref={chatBottomRef} />
          </div>

          {/* Input Box */}
          <div className="border-t border-slate-200 bg-white p-2.5">
            <div role="group" aria-label="阅读范围" className="mb-2 grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
              {READING_SCOPES.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  disabled={streamingChat || (value === 'selection' && !image && !(attachedQuote && includeSelectionContext))}
                  onClick={() => setScope(scope === value ? 'auto' : value)}
                  className={'min-h-9 rounded-lg text-xs font-medium disabled:opacity-40 ' +
                    (scope === value ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-white')}
                >
                  {label}
                </button>
              ))}
            </div>
            {scope !== 'auto' && (
              <div className="mb-2 text-[11px] text-slate-500" aria-live="polite">
                {scope === 'full' ? '本次发送全文，可能消耗较多 Token' :
                  scope === 'page' ? '本次只读第 ' + (readingProgress?.currentPage || 1) + ' 页' : '本次只读选中的材料'}
              </div>
            )}
            {image && (
              <ReadingImageAttachment
                image={image} index={index} scope={scope} disabled={streamingChat}
                formula={isFormulaQuestion(chatInput)}
                onChange={setImage} onImageOnly={() => setScope('selection')}
                onRemove={() => { setImage(undefined); setScope('auto'); }}
              />
            )}
            {attachedQuote && !image && (
              <div
                className={`mb-2 flex items-start justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] transition ${
                  includeSelectionContext
                    ? 'border-violet-300 bg-violet-50 text-violet-900'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                <label className="flex flex-1 min-w-0 items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={streamingChat}
                    checked={includeSelectionContext}
                    onChange={(e) => {setIncludeSelectionContext(e.target.checked);if (!e.target.checked && scope==='selection') setScope('auto');}}
                    className="mt-0.5 rounded border-violet-300 text-violet-600 focus:ring-violet-500"
                  />
                  <div className="min-w-0">
                    <span className="font-semibold">
                      {includeSelectionContext
                        ? `已勾选带入划词上下文（第 ${attachedQuote.pageIndex + 1} 页）：`
                        : `带入划词上下文（第 ${attachedQuote.pageIndex + 1} 页 · 勾选后针对此段对话）：`}
                    </span>
                    <p
                      className={`line-clamp-2 ${
                        includeSelectionContext ? 'text-violet-700' : 'text-slate-500'
                      }`}
                    >
                      {attachedQuote.text}
                    </p>
                  </div>
                </label>
                <button
                  onClick={() => {
                    if (scope==='selection') setScope('auto');
                    setAttachedQuote(null);
                    setIncludeSelectionContext(false);
                    onClearLatestSelectionQuote?.();
                  }}
                  title="清除此划词上下文"
                  className="shrink-0 rounded p-0.5 hover:bg-slate-200/70"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <textarea
                ref={chatInputRef}
                disabled={streamingChat}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendChat();
                  }
                }}
                placeholder={
                  includeSelectionContext && attachedQuote
                    ? '针对上面勾选的划词段落提问...'
                    : image ? '想问这张图什么？' : '直接提问，例如「图 3 说明了什么？」'
                }
                rows={2}
                className="flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs focus:border-blue-500 focus:bg-white focus:outline-none"
              />
              {streamingChat ? (
                <button
                  type="button"
                  onClick={handleStopChat}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-700 active:scale-95 transition"
                  title="停止生成"
                  aria-label="停止生成"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSendChat()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white hover:bg-blue-700 active:scale-95 transition"
                  disabled={!historyReady}
                  title="发送"
                  aria-label="发送"
                >
                  <Send className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* === TAB 1.5: DOCKED TRANSLATION (WORD TRANSLATE + SCREENSHOT VL OCR) === */}
      {activeTab === 'translate' && (
        <div className="flex flex-1 flex-col overflow-y-auto thin-scroll p-3 space-y-3 text-xs">
          {/* Status Tip + Shared Translation Font Size + 1-tap Screenshot Translate Trigger */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200/80 bg-sky-50/70 px-3 py-2">
            <span className="text-[11px] text-sky-900">
              停靠翻译模式：在 PDF 划词将直接在此翻译，<strong>不再弹窗遮挡</strong>。
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {onUpdateSettings && (
                <div
                  className="inline-flex items-center rounded-lg border border-sky-200 bg-white px-1 py-0.5 text-[11px] text-slate-700"
                  title="调整译文字号（仅影响翻译结果文本，侧边栏与弹窗同步）"
                >
                  <button
                    type="button"
                    disabled={translationFontSize <= 11}
                    onClick={() => adjustTranslationFontSize(-1)}
                    className="rounded px-1.5 py-0.5 font-semibold hover:bg-slate-100 disabled:opacity-35"
                    title="缩小译文字号"
                  >
                    A-
                  </button>
                  <span className="px-1 font-mono text-[10px] text-slate-500">
                    {translationFontSize}
                  </span>
                  <button
                    type="button"
                    disabled={translationFontSize >= 24}
                    onClick={() => adjustTranslationFontSize(1)}
                    className="rounded px-1.5 py-0.5 font-semibold hover:bg-slate-100 disabled:opacity-35"
                    title="放大译文字号"
                  >
                    A+
                  </button>
                </div>
              )}
              <button
                onClick={onRequestScreenshotTranslate}
                className="flex shrink-0 items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-700"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>截图翻译</span>
              </button>
            </div>
          </div>

          {transToast && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] text-emerald-700">
              ✓ {transToast}
            </div>
          )}

          {/* Section 1: Word / Paragraph Translation */}
          <section className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-slate-800">
                <Languages className="h-3.5 w-3.5 text-sky-600" />
                <span>划词 / 文本翻译</span>
                {transSourcePage !== null && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-500">
                    p.{transSourcePage + 1}
                  </span>
                )}
              </div>
              {transSourceText && (
                <button
                  onClick={() => {
                    setTransSourceText('');
                    setTransResult('');
                    setTransError(null);
                    setTransSourcePage(null);
                    setTransSourceRects([]);
                  }}
                  className="text-[11px] text-slate-400 hover:text-slate-700"
                >
                  清空
                </button>
              )}
            </div>

            <textarea
              value={transSourceText}
              onChange={(e) => setTransSourceText(e.target.value)}
              rows={3}
              placeholder="在左侧 PDF 划选文本（静置 1 秒自动同步至此），或直接粘贴英文段落..."
              className="w-full resize-y rounded-xl border border-slate-200 bg-slate-50 p-2 text-xs leading-relaxed text-slate-800 focus:border-sky-500 focus:bg-white focus:outline-none"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => void runDockedWordTranslate(transSourceText, false)}
                disabled={!transSourceText.trim() || transLoading}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-700 disabled:opacity-50"
              >
                <Languages className="h-3 w-3" />
                <span>插件翻译</span>
              </button>
              <button
                onClick={() => void runDockedWordTranslate(transSourceText, true)}
                disabled={!transSourceText.trim() || transLoading}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" />
                <span>AI 精译</span>
              </button>

              {transSourcePage !== null && transSourceRects.length > 0 && onCreateTextMarkFromTranslate && (
                <>
                  <button
                    onClick={() => {
                      onCreateTextMarkFromTranslate(
                        'highlight',
                        transSourcePage,
                        transSourceText,
                        transSourceRects,
                        settings.reader.highlightColor || ZOTERO_COLORS[0].hex,
                      );
                      showTransToast('已添加高亮批注');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 hover:bg-amber-100"
                    title="高亮当前划选原文"
                  >
                    <Highlighter className="h-3 w-3" />
                    <span>高亮</span>
                  </button>
                  <button
                    onClick={() => {
                      onCreateTextMarkFromTranslate(
                        'underline',
                        transSourcePage,
                        transSourceText,
                        transSourceRects,
                        '#2ea8e5',
                      );
                      showTransToast('已添加下划线批注');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] text-sky-700 hover:bg-sky-100"
                    title="下划线标记当前划选原文"
                  >
                    <Underline className="h-3 w-3" />
                  </button>
                </>
              )}
            </div>

            {(transLoading || transResult || transError) && (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50 p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>引擎：{transEngineLabel || settings.translator.engine}</span>
                  {transLoading && <Loader2 className="h-3 w-3 animate-spin text-sky-600" />}
                </div>
                {transError && <p className="text-rose-600">{transError}</p>}
                {transResult && (
                  <div
                    className="select-text whitespace-pre-wrap text-slate-800"
                    style={{ fontSize: `${translationFontSize}px`, lineHeight: 1.65 }}
                  >
                    {transResult}
                  </div>
                )}
                {transResult && !transLoading && (
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-1.5 text-[11px]">
                    <button
                      onClick={() => {
                        navigator.clipboard?.writeText(transResult);
                        showTransToast('已复制译文');
                      }}
                      className="inline-flex items-center gap-0.5 text-slate-600 hover:text-slate-900"
                    >
                      <Copy className="h-3 w-3" />
                      <span>复制</span>
                    </button>
                    <button
                      onClick={async () => {
                        const target = await onAppendToActiveNote(
                          `\n> ${transSourceText}\n\n**译文**：${transResult}\n`,
                        );
                        showTransToast(`已存入笔记《${target}》`);
                      }}
                      className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline"
                    >
                      <NotebookPen className="h-3 w-3" />
                      <span>存入笔记</span>
                    </button>
                    <button
                      onClick={() => {
                        setAttachedQuote({
                          text: transSourceText,
                          pageIndex: transSourcePage ?? 0,
                        });
                        setIncludeSelectionContext(true);
                        setChatInput('请结合这篇论文上下文深入解释上面这段内容：');
                        onTabChange('ai');
                      }}
                      className="inline-flex items-center gap-0.5 font-medium text-violet-600 hover:underline"
                    >
                      <MessageSquarePlus className="h-3 w-3" />
                      <span>追问 AI</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Section 2: Screenshot OCR Translation (Strictly VL-only for Vision OCR) */}
          <section className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-slate-800">
                <Eye className="h-3.5 w-3.5 text-indigo-600" />
                <span>截图翻译 / VL OCR</span>
              </div>
              <span className="text-[10px] text-slate-400">
                可用 VL 模型：{verifiedVlModels.length} 个
              </span>
            </div>

            {!dockedShotState ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-center space-y-2">
                <p className="text-[11px] text-slate-500">
                  点击上方「截图翻译」或 PDF 工具栏「截图翻译」，框选公式、图表、表格或扫描件即可在此识别翻译。
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    onClick={onRequestScreenshotTranslate}
                    className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-sky-700"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>立即框选截图</span>
                  </button>
                  {verifiedVlModels.length === 0 && (
                    <button
                      onClick={() => onOpenSettings('ai')}
                      className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>配置 VL 视觉模型</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="rounded-xl border border-slate-200 bg-slate-100 p-1.5">
                  <img
                    src={dockedShotState.imageUrl}
                    alt="PDF 截图"
                    className="mx-auto max-h-36 rounded bg-white object-contain shadow-sm"
                  />
                </div>

                {/* Mode Switcher */}
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-0.5 text-[11px]">
                    <button
                      onClick={() => void runDockedScreenshotTranslate(dockedShotState, 'plugin')}
                      className={`rounded-lg px-2 py-1 font-medium transition ${
                        dockedShotState.mode === 'plugin'
                          ? 'bg-white text-sky-700 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      插件(框内文本)
                    </button>
                    <button
                      onClick={() => void runDockedScreenshotTranslate(dockedShotState, 'vision')}
                      className={`flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition ${
                        dockedShotState.mode === 'vision'
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      <Eye className="h-3 w-3" />
                      <span>VL 视觉 OCR</span>
                    </button>
                  </div>

                  {dockedShotState.mode === 'vision' && verifiedVlModels.length > 0 && (
                    <select
                      value={dockedShotState.vlKey}
                      onChange={(e) => {
                        void runDockedScreenshotTranslate(
                          { ...dockedShotState, vlKey: e.target.value },
                          'vision',
                        );
                      }}
                      className="max-w-[165px] truncate rounded-lg border border-emerald-200 bg-emerald-50/60 px-2 py-1 text-[11px] font-medium text-emerald-900 focus:outline-none"
                      title="仅展示已验证具备 VL 能力的模型"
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

                {/* Strict VL-only prompt when no VL model verified */}
                {dockedShotState.mode === 'vision' && verifiedVlModels.length === 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900 space-y-1.5">
                    <p>
                      OCR 识图仅允许使用已验证 <strong>VL</strong> 能力的模型。当前尚未保存任何 VL 模型。
                    </p>
                    <button
                      onClick={() => onOpenSettings('ai')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700"
                    >
                      <Eye className="h-3 w-3" />
                      <span>前往「设置 → AI 模型」测试并保存 VL 模型</span>
                    </button>
                  </div>
                )}

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 space-y-1.5 min-h-[76px]">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>{dockedShotState.engineLabel}</span>
                    {dockedShotState.loading && (
                      <Loader2 className="h-3 w-3 animate-spin text-sky-600" />
                    )}
                  </div>
                  {dockedShotState.error && (
                    <p className="whitespace-pre-wrap text-rose-600">{dockedShotState.error}</p>
                  )}
                  {dockedShotState.result && (
                    <div
                      className="select-text whitespace-pre-wrap text-slate-800"
                      style={{ fontSize: `${translationFontSize}px`, lineHeight: 1.65 }}
                    >
                      {dockedShotState.result}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 text-[11px]">
                  {dockedShotState.result && (
                    <button
                      onClick={() => {
                        navigator.clipboard?.writeText(dockedShotState.result);
                        showTransToast('已复制截图译文');
                      }}
                      className="inline-flex items-center gap-0.5 text-slate-600 hover:text-slate-900"
                    >
                      <Copy className="h-3 w-3" />
                      <span>复制</span>
                    </button>
                  )}
                  <button
                    onClick={async () => {
                      const md = `\n![PDF 第 ${dockedShotState.pageNumber} 页截图](${dockedShotState.imageUrl})\n${
                        dockedShotState.result ? `\n**截图译文**：\n${dockedShotState.result}\n` : ''
                      }`;
                      const target = await onAppendToActiveNote(md);
                      showTransToast(`已存入笔记《${target}》`);
                    }}
                    className="inline-flex items-center gap-0.5 font-medium text-blue-600 hover:underline"
                  >
                    <NotebookPen className="h-3 w-3" />
                    <span>截图+译文入笔记</span>
                  </button>
                  {dockedShotState.imageUrl && (
                    <button
                      onClick={() => attachImage({page:dockedShotState.pageNumber, url:dockedShotState.imageUrl, label:'第 '+dockedShotState.pageNumber+' 页截图'})}
                      className="inline-flex items-center gap-0.5 font-medium text-violet-600 hover:underline"
                    >
                      <MessageSquarePlus className="h-3 w-3" />
                      <span>追问 AI</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* === TAB 2: FIGURES / TABLES / EXCERPTS / CUSTOM CLIPS === */}
      {activeTab === 'figures' && (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-200 bg-slate-50/70 px-2.5 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'all', label: `全部(${figures.length})` },
                  { id: 'figure', label: 'Fig' },
                  { id: 'table', label: 'Table' },
                  { id: 'excerpt', label: '文段' },
                  { id: 'custom', label: '自选' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFigureFilter(f.id)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                    figureFilter === f.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <button
              onClick={onRequestManualFigureCapture}
              className="flex items-center gap-1 rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-700"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              <span>手动框选</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto thin-scroll p-3 space-y-3">
            {loadingFigures && figures.length === 0 ? (
              <div className="flex items-center justify-center py-10 gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                <span>正在扫描全文 Figure 与 Table...</span>
              </div>
            ) : filteredFigures.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center">
                <p className="text-xs text-slate-500">当前分类下暂无内容</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  点下方按钮可直接在左侧 PDF 框选插图、表格、公式或关键文段计入列表（分类可选）。
                </p>
                <button
                  onClick={onRequestManualFigureCapture}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-700"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>在 PDF 上手动框选</span>
                </button>
              </div>
            ) : (
              filteredFigures.map((fig) => {
                const itemKinds = fig.kinds && fig.kinds.length > 0 ? fig.kinds : [fig.kind];
                return (
                  <div
                    key={fig.id}
                    className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-100 bg-slate-50/70 px-3 py-1.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1 min-w-0">
                        <span
                          className={`rounded px-1.5 py-0.5 font-semibold shrink-0 ${
                            figureBadgeInfo(itemKinds[0]).cls
                          }`}
                        >
                          {fig.label}
                        </span>
                        {itemKinds.map((k) => {
                          const info = figureBadgeInfo(k);
                          return (
                            <span
                              key={k}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${info.cls}`}
                            >
                              {info.label}
                            </span>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button onClick={() => {
                          if (fig.isManual && fig.previewDataUrl) attachImage({page:fig.pageNumber,label:fig.label,url:fig.previewDataUrl});
                          else {setChatInput('请解读 '+fig.label);setImage(undefined);setIncludeSelectionContext(false);setScope('auto');onTabChange('ai');}
                        }} className="font-medium text-violet-700">问 AI</button>
                        {fig.previewDataUrl && (
                          <button
                            onClick={async () => {
                              await onAppendToActiveNote(
                                `\n#### ${fig.label} (p.${fig.pageNumber})\n![${fig.label}](${fig.previewDataUrl})\n${fig.caption}\n`,
                              );
                              onTabChange('notes');
                            }}
                            title="将此图表截图插入当前活跃笔记"
                            className="inline-flex items-center gap-0.5 text-amber-700 hover:underline font-medium"
                          >
                            <Camera className="h-3 w-3" />
                            <span>入笔记</span>
                          </button>
                        )}
                        {fig.previewDataUrl && (
                          <button
                            onClick={() => setZoomedFigure(fig)}
                            className="inline-flex items-center gap-0.5 text-slate-500 hover:text-blue-600"
                          >
                            <ZoomIn className="h-3 w-3" />
                            <span>大图</span>
                          </button>
                        )}
                        <button
                          onClick={() => onJumpToPage(fig.pageNumber)}
                          className="font-medium text-blue-600 hover:underline"
                        >
                          p.{fig.pageNumber}
                        </button>
                        {fig.isManual && (
                          <button
                            onClick={async () => {
                              await deleteCustomFigure(fig.id);
                              setManualFigures((prev) => prev.filter((x) => x.id !== fig.id));
                            }}
                            title="移除该自选条目"
                            className="text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    {fig.previewDataUrl && (
                      <div
                        onClick={() => setZoomedFigure(fig)}
                        className="cursor-zoom-in bg-slate-100 p-1.5"
                      >
                        <img
                          src={fig.previewDataUrl}
                          alt={fig.label}
                          className="w-full max-h-48 object-contain rounded bg-white"
                        />
                      </div>
                    )}

                    <p
                      onClick={() => onJumpToPage(fig.pageNumber)}
                      className="cursor-pointer p-2.5 text-[11px] leading-relaxed text-slate-700 hover:text-blue-700"
                    >
                      {fig.caption}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* === TAB 3: ZOTERO NOTES (Live Rendered Edit + Clean Sync UX) === */}
      {activeTab === 'notes' && (
        <div
          className="flex flex-1 flex-col overflow-hidden"
          onClick={() => {
            if (newNoteMenuOpen) setNewNoteMenuOpen(false);
            if (moreNoteMenuOpen) setMoreNoteMenuOpen(false);
          }}
        >
          {/* Clean Top Bar: Note Selector + Explicit Rename + New Menu + Edit Mode Toggle */}
          <div className="flex items-center justify-between gap-1.5 border-b border-slate-200 bg-slate-50/80 px-2.5 py-2">
            {renamingNote && activeNote ? (
              <div className="flex flex-1 min-w-0 items-center gap-1">
                <input
                  type="text"
                  value={renameNoteDraft}
                  onChange={(e) => setRenameNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRenameNote();
                    if (e.key === 'Escape') setRenamingNote(false);
                  }}
                  autoFocus
                  placeholder="输入新笔记名称"
                  className="flex-1 min-w-0 rounded-xl border border-blue-400 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleRenameNote()}
                  title="确认重命名"
                  className="shrink-0 rounded-xl bg-blue-600 p-1.5 text-white hover:bg-blue-700"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRenamingNote(false)}
                  title="取消"
                  className="shrink-0 rounded-xl border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <>
                <select
                  value={activeNoteId || ''}
                  onChange={(e) => onSelectActiveNote(e.target.value)}
                  className="flex-1 min-w-0 truncate rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                >
                  {notes.length === 0 ? (
                    <option value="">暂无笔记（点击新建）</option>
                  ) : (
                    notes.map((n) => (
                      <option key={n.id} value={n.id}>
                        [{n.authorType === 'ai' ? 'AI' : '我'}] {n.title}{' '}
                        {n.syncStatus === 'synced' ? '✓' : '●'}
                      </option>
                    ))
                  )}
                </select>

                {activeNote && (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameNoteDraft(activeNote.title);
                      setRenamingNote(true);
                    }}
                    title="重命名当前笔记"
                    className="shrink-0 rounded-xl border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}

            {/* + 新建 Dropdown */}
            <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
              <button
                onClick={() => setNewNoteMenuOpen((v) => !v)}
                className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建</span>
              </button>
              {newNoteMenuOpen && (
                <div className="absolute right-0 top-9 z-40 w-44 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl text-xs">
                  <button
                    onClick={() => void handleCreateNote('user')}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100"
                  >
                    <Lock className="h-3.5 w-3.5 text-slate-500" />
                    <div>
                      <div className="font-medium">我的笔记</div>
                      <div className="text-[10px] text-slate-400">受保护，AI 不可改动</div>
                    </div>
                  </button>
                  <button
                    onClick={() => void handleCreateNote('ai')}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-violet-700 hover:bg-violet-50"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-violet-600" />
                    <div>
                      <div className="font-medium">AI 自建笔记</div>
                      <div className="text-[10px] text-slate-400">可由 AI 按指令更新</div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            {activeNote && (
              <button
                onClick={() => setNoteEditing((v) => !v)}
                className={`flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
                  noteEditing
                    ? 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700'
                    : 'bg-blue-600 text-white shadow-sm hover:bg-blue-700'
                }`}
              >
                {noteEditing ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>完成</span>
                  </>
                ) : (
                  <>
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>编辑</span>
                  </>
                )}
              </button>
            )}
          </div>

          {activeNote ? (
            <>
              {/* Subtle Note Ownership + Linked Attachment + Sync State Strip */}
              <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-100 px-3 py-1 text-[11px]">
                <div className="flex items-center gap-2 min-w-0">
                  {activeNote.authorType === 'ai' ? (
                    <span className="inline-flex items-center gap-1 font-medium text-violet-700 shrink-0">
                      <Sparkles className="h-3 w-3" />
                      AI 自建笔记
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-medium text-slate-600 shrink-0">
                      <Lock className="h-3 w-3" />
                      我的笔记
                    </span>
                  )}
                  {activeNote.attachmentKey && (
                    <span
                      title={`已关联 Zotero .md 附件：${activeNote.attachmentFilename || activeNote.attachmentKey}`}
                      className="inline-flex items-center gap-0.5 truncate max-w-[140px] rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700"
                    >
                      <Paperclip className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">{activeNote.attachmentFilename || '.md 附件'}</span>
                    </span>
                  )}
                  {activeNote.continuationKeys && activeNote.continuationKeys.length > 0 && (
                    <span
                      title="此超长笔记在 Zotero 中已自动分卷同步，本应用内无缝合并"
                      className="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 shrink-0"
                    >
                      {activeNote.continuationKeys.length + 1} 卷同步
                    </span>
                  )}
                </div>
                <span
                  className={
                    activeNote.syncStatus === 'synced' ? 'text-emerald-600 shrink-0' : 'text-amber-600 shrink-0'
                  }
                >
                  {activeNote.syncStatus === 'synced' ? '已同步 Zotero' : '本地有修改'}
                </span>
              </div>

              {activeNote.deleteConflict && (
                <p className="px-3 text-xs text-amber-700">
                  已暂停之前的删除请求。请核对当前账号和内容，需要删除时请重新确认。
                  {activeNote.zoteroKey && (
                    <button type="button" disabled={syncingNote} className="ml-1 font-semibold underline"
                      onClick={() => void compareRemoteNote()}>核对远端笔记</button>
                  )}
                </p>
              )}
              {/* Live Block-Rendered Editor (KaTeX + Clickable Page-Jump + Screenshot Support!) */}
              <LiveMarkdownEditor
                markdown={activeNote.markdown}
                editing={noteEditing}
                onChange={(md) => void handleUpdateNoteMarkdown(md)}
                onRequestPdfScreenshot={onRequestNoteScreenshot}
                onJumpToPage={(pageNum) => onJumpToPage(pageNum)}
              />

              {noteStatusMsg && (
                <div className="mx-3 mb-2 rounded-xl bg-slate-100 px-3 py-1.5 text-[11px] text-slate-700">
                  {noteStatusMsg}
                </div>
              )}

              {/* User-Friendly Bottom Bar: Sync + Summarize + Screenshot + More Menu */}
              <div className="flex items-center gap-1.5 border-t border-slate-200 bg-slate-50 p-2.5">
                <button
                  onClick={() => void handleSyncNoteToZotero()}
                  disabled={syncingNote}
                  title="保存为 Zotero 条目下的原生笔记（超 250KB 时自动压缩图片并无缝分卷同步）"
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-2.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {syncingNote ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CloudUpload className="h-3.5 w-3.5" />
                  )}
                  <span>保存到 Zotero</span>
                </button>

                <button
                  onClick={() => void handleSummarizeAnnotationsToNote()}
                  disabled={summarizingAnns}
                  title="一键汇总当前 PDF 的高亮、下划线和批注到笔记（附可点击回跳页码）"
                  className="flex items-center gap-1 rounded-xl border border-amber-200 bg-amber-50 px-2 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                >
                  {summarizingAnns ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ListChecks className="h-3.5 w-3.5" />
                  )}
                  <span>汇总批注</span>
                </button>

                <button
                  onClick={onRequestNoteScreenshot}
                  title="框选左侧 PDF 截图直接插入此笔记"
                  className="flex items-center gap-1 rounded-xl border border-violet-200 bg-violet-50 px-2 py-2 text-xs font-medium text-violet-700 hover:bg-violet-100"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>截PDF</span>
                </button>

                <div className="relative" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => setMoreNoteMenuOpen((v) => !v)}
                    disabled={uploadingMd}
                    title="更多笔记操作"
                    className="flex items-center justify-center rounded-xl border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-100"
                  >
                    {uploadingMd ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <MoreHorizontal className="h-4 w-4" />
                    )}
                  </button>

                  {moreNoteMenuOpen && (
                    <div className="absolute bottom-11 right-0 z-40 w-64 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl text-xs">
                      {activeNote.attachmentKey ? (
                        <>
                          <button
                            onClick={() => void handleUploadNoteAsMdAttachment(false)}
                            className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100"
                          >
                            <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                            <div>
                              <div className="font-medium">覆盖更新已关联 .md 附件</div>
                              <div className="text-[10px] text-slate-400">
                                原地更新内容并同步改名为《{activeNote.title}.md》
                              </div>
                            </div>
                          </button>
                          <button
                            onClick={() => void handleUploadNoteAsMdAttachment(true)}
                            className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100"
                          >
                            <Paperclip className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600" />
                            <div>
                              <div className="font-medium">另存为新的 .md 附件副本</div>
                              <div className="text-[10px] text-slate-400">
                                不影响原附件，新建一份 .md 上传至 WebDAV
                              </div>
                            </div>
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => void handleUploadNoteAsMdAttachment(false)}
                          className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100"
                        >
                          <Paperclip className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                          <div>
                            <div className="font-medium">保存为 .md 文件附件</div>
                            <div className="text-[10px] text-slate-400">
                              上传至 WebDAV（无 250KB 限制），后续支持原地更新与改名
                            </div>
                          </div>
                        </button>
                      )}

                      <button
                        onClick={handleDownloadNoteMd}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-slate-700 hover:bg-slate-100"
                      >
                        <Download className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                        <span>下载 .md 到本机</span>
                      </button>

                      <div className="my-1 h-px bg-slate-100" />

                      <button
                        onClick={() => {
                          setMoreNoteMenuOpen(false);
                          setDeleteLinkedAttChecked(false);
                          setDeleteNoteTarget(activeNote);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" />
                        <span>删除当前笔记...</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <FilePlus2 className="h-8 w-8 text-slate-300" />
              <p className="text-xs text-slate-500">
                当前论文暂无笔记。支持 KaTeX 公式、实时渲染编辑、一键汇总批注、插入 PDF 截图，以及同步 Zotero。
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  onClick={() => void handleCreateNote('user')}
                  className="rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700"
                >
                  新建我的笔记
                </button>
                <button
                  onClick={() => void handleCreateNote('ai')}
                  className="rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-700"
                >
                  新建 AI 笔记
                </button>
                <button
                  onClick={() => void handleSummarizeAnnotationsToNote()}
                  disabled={summarizingAnns}
                  className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100"
                >
                  从高亮批注生成笔记
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* === TAB 4: ZOTERO ITEM INFO & PUBLICATION TAGS === */}
      {activeTab === 'info' && (
        <div className="flex-1 overflow-y-auto thin-scroll p-3.5 space-y-4 text-xs">
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                {ITEM_TYPE_LABELS[paper.itemType] || paper.itemType}
              </span>
              {journalInfo.badges.map((b) => (
                <span
                  key={b.label}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${journalBadgeStyle(b.kind)}`}
                >
                  {b.label}
                </span>
              ))}
            </div>
            <h3 className="mt-1.5 text-sm font-bold text-slate-900 leading-snug">{paper.title}</h3>
            {paper.titleTranslation && (
              <p className="mt-1 text-xs font-medium text-blue-700 leading-relaxed">
                {paper.titleTranslation}
              </p>
            )}
            <button
              onClick={async () => {
                setTranslatingTitle(true);
                try {
                  const { translation } = await translateWithPlugin(settings, paper.title, {
                    mode: 'word',
                  });
                  if (translation.trim()) {
                    await onUpdateTitleTranslation(paper, translation.trim());
                  }
                } finally {
                  setTranslatingTitle(false);
                }
              }}
              disabled={translatingTitle}
              className="mt-1.5 inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50/60 px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
            >
              {translatingTitle ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Languages className="h-3 w-3" />
              )}
              <span>{paper.titleTranslation ? '重新翻译标题' : '翻译标题并回写 Zotero'}</span>
            </button>
          </div>

          {readingProgress && readingProgress.totalPages > 0 && (
            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/60 p-3">
              <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-800">
                <span>当前阅读进度</span>
                <span className="font-mono">
                  {readingProgress.percent}%（第 {readingProgress.currentPage} / {readingProgress.totalPages} 页）
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-emerald-200/70">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all"
                  style={{ width: `${readingProgress.percent}%` }}
                />
              </div>
            </div>
          )}

          <div>
            <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
              条目附件 ({allAttachments.length})
            </div>
            <div className="space-y-1.5">
              {allAttachments.map((att) => {
                const isPdf =
                  att.contentType === 'application/pdf' ||
                  Boolean(att.filename?.toLowerCase().endsWith('.pdf')) ||
                  Boolean(att.isLocalOnly);
                const isMd =
                  att.contentType === 'text/markdown' ||
                  Boolean(att.filename?.toLowerCase().endsWith('.md')) ||
                  Boolean(att.filename?.toLowerCase().endsWith('.markdown'));
                const isActive = att.key === activeAttachmentKey;
                return (
                  <button
                    key={att.key}
                    onClick={() => {
                      if (isPdf && !isActive) onSwitchAttachment(att);
                      else if (isMd) onOpenMarkdownAttachment(att);
                    }}
                    disabled={!isPdf && !isMd}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                      isActive
                        ? 'border-blue-500 bg-blue-50 text-blue-800'
                        : isPdf || isMd
                          ? 'border-slate-200 bg-white hover:border-blue-300 text-slate-700'
                          : 'border-slate-100 bg-slate-50 text-slate-400 cursor-default'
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
                      <span className="truncate font-medium">{att.filename || att.title}</span>
                    </div>
                    {isActive ? (
                      <span className="shrink-0 rounded bg-blue-600 px-1.5 py-0.5 text-[10px] text-white">
                        阅读中
                      </span>
                    ) : isMd ? (
                      <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] text-indigo-700">
                        MD 渲染
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {Object.keys(journalInfo.rankDetails).length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="mb-1.5 text-[11px] font-bold text-slate-700">
                Publication Tags · {paper.publicationTitle}
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {Object.entries(journalInfo.rankDetails).map(([k, v]) => {
                  const found = EASYSCHOLAR_FIELD_LABELS.find(
                    (f) => f.key.toLowerCase() === k.toLowerCase(),
                  );
                  return (
                    <div key={k} className="rounded-lg bg-white px-2 py-1 border border-slate-200/70">
                      <div className="text-[10px] text-slate-400">{found?.label || k}</div>
                      <div className="font-semibold text-slate-800 break-words">{v}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
            <div className="flex justify-between gap-2">
              <span className="text-slate-400 shrink-0">作者</span>
              <span className="text-right text-slate-800">
                {paper.creators
                  .map((c) => c.name || [c.firstName, c.lastName].filter(Boolean).join(' '))
                  .filter(Boolean)
                  .join(', ') || '未知'}
              </span>
            </div>
            {paper.publicationTitle && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-400 shrink-0">出版物</span>
                <span className="text-right font-medium text-slate-800">{paper.publicationTitle}</span>
              </div>
            )}
            {(paper.volume || paper.issue || paper.pages) && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-400 shrink-0">卷/期/页</span>
                <span className="text-right font-mono text-slate-800">
                  {[paper.volume, paper.issue ? `(${paper.issue})` : '', paper.pages]
                    .filter(Boolean)
                    .join(' ')}
                </span>
              </div>
            )}
            {paper.date && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-400 shrink-0">日期</span>
                <span className="text-right font-mono text-slate-800">{paper.date}</span>
              </div>
            )}
            {paper.doi && (
              <div className="flex justify-between gap-2">
                <span className="text-slate-400 shrink-0">DOI</span>
                <a
                  href={`https://doi.org/${paper.doi}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-right text-blue-600 hover:underline truncate"
                >
                  <span className="truncate">{paper.doi}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </div>
            )}
          </div>

          {paper.tags.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500">标签</div>
              <div className="flex flex-wrap gap-1.5">
                {paper.tags.map((t) => {
                  const clean = formatDisplayTag(t);
                  if (!clean) return null;
                  return (
                    <span
                      key={t}
                      className="rounded-lg bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700"
                    >
                      {clean}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {paper.abstractNote && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-500">摘要</span>
                <button
                  onClick={async () => {
                    setTranslatingAbstract(true);
                    try {
                      const { translation } = await translateWithPlugin(settings, paper.abstractNote, {
                        paperTitle: paper.title,
                        mode: 'paragraph',
                      });
                      setTranslatedAbstract(translation);
                    } finally {
                      setTranslatingAbstract(false);
                    }
                  }}
                  disabled={translatingAbstract}
                  className="inline-flex items-center gap-1 text-[11px] text-blue-600 hover:underline"
                >
                  {translatingAbstract ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Languages className="h-3 w-3" />
                  )}
                  <span>翻译摘要</span>
                </button>
              </div>
              <p className="rounded-xl bg-slate-50 p-2.5 leading-relaxed text-slate-700">
                {paper.abstractNote}
              </p>
              {translatedAbstract && (
                <p className="mt-2 rounded-xl bg-blue-50/70 p-2.5 leading-relaxed text-slate-800 border border-blue-100">
                  {translatedAbstract}
                </p>
              )}
            </div>
          )}

          {paper.extra && (
            <div>
              <div className="mb-1 text-[11px] font-semibold text-slate-500">Extra（插件元数据）</div>
              <pre className="whitespace-pre-wrap rounded-xl bg-slate-100 p-2.5 font-mono text-[11px] text-slate-700">
                {paper.extra}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Delete Note Confirmation Modal */}
      {deleteNoteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
          onClick={() => !deletingNote && setDeleteNoteTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                <Trash2 className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">确认删除笔记？</h3>
                <p className="mt-1 text-slate-600 leading-relaxed">
                  即将删除笔记「<span className="font-semibold text-slate-800">{deleteNoteTarget.title}</span>」。
                </p>
                {deleteNoteTarget.zoteroKey ? (
                  <p className="mt-1 text-[11px] text-amber-700">
                    此笔记已同步至 Zotero：若仅删除本地，下次全量同步或远端修改时可能会重新拉回；选择「同时删除 Zotero 端」将彻底移除（离线时自动排队待删）。
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-slate-400">
                    此笔记尚未同步到 Zotero，删除后不可恢复。
                  </p>
                )}
              </div>
            </div>

            {deleteNoteTarget.attachmentKey && (
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteLinkedAttChecked}
                  onChange={(e) => setDeleteLinkedAttChecked(e.target.checked)}
                  className="rounded border-slate-300 text-rose-600"
                />
                <span>
                  同时删除关联的 Zotero / WebDAV 附件《{deleteNoteTarget.attachmentFilename || '.md'}》
                </span>
              </label>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deletingNote}
                onClick={() => setDeleteNoteTarget(null)}
                className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 font-medium text-slate-600 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deletingNote}
                onClick={() => void handleConfirmDeleteNote(false)}
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
              >
                仅删除本地
              </button>
              {(deleteNoteTarget.zoteroKey || deleteNoteTarget.attachmentKey) && (
                <button
                  type="button"
                  disabled={deletingNote}
                  onClick={() => void handleConfirmDeleteNote(true)}
                  className="inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3.5 py-2 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {deletingNote && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>同时删除 Zotero 端</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* HTTP 412 Note Sync Conflict Resolution Modal */}
      {noteConflict && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
          onClick={() => !resolvingConflict && setNoteConflict(null)}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-5 py-3.5">
              <div className="flex items-center gap-2 text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <div>
                  <h3 className="text-sm font-bold">{noteConflict.attachmentFilename ? '核对 Markdown 附件' : '核对 Zotero 笔记版本'}</h3>
                  <p className="text-[11px] text-amber-800/80">
                    {noteConflict.attachmentFilename ? '附件与本机笔记的版本不同，请核对后选择保留方式。' : '对比本机和 Zotero 中的内容，选择保留方式。'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={resolvingConflict}
                onClick={() => setNoteConflict(null)}
                className="rounded-lg p-1 text-amber-700 hover:bg-amber-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 overflow-y-auto p-4 thin-scroll">
              <div className="flex flex-col rounded-2xl border border-blue-200 bg-blue-50/30 p-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-bold text-blue-800">本机修改版本</span>
                  <span className="text-[10px] text-slate-500">
                    {noteConflict.note.markdown.length} 字
                  </span>
                </div>
                <div className="mb-1 font-semibold text-slate-800 truncate">
                  {noteConflict.note.title}
                </div>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-white p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 border border-slate-200/70 thin-scroll">
                  {noteConflict.note.markdown}
                </pre>
              </div>

              <div className="flex flex-col rounded-2xl border border-emerald-200 bg-emerald-50/30 p-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-bold text-emerald-800">
                    Zotero 远端版本 (v{noteConflict.remoteVersion})
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {noteConflict.remoteMarkdown.length} 字
                  </span>
                </div>
                <div className="mb-1 font-semibold text-slate-800 truncate">
                  {noteConflict.remoteTitle}
                </div>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-white p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 border border-slate-200/70 thin-scroll">
                  {noteConflict.remoteMarkdown}
                </pre>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                disabled={resolvingConflict}
                onClick={() => void handleResolveNoteConflict('pull_remote')}
                className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
              >
                拉取远端（放弃本地修改）
              </button>
              <button
                type="button"
                disabled={resolvingConflict}
                onClick={() => void handleResolveNoteConflict('overwrite_remote')}
                className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              >
                覆盖远端（保留本机修改）
              </button>
              <button
                type="button"
                disabled={resolvingConflict}
                onClick={() => void handleResolveNoteConflict('save_as_new')}
                className="inline-flex items-center gap-1 rounded-xl bg-blue-600 px-3.5 py-2 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {resolvingConflict && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{noteConflict.attachmentFilename ? '另存为新附件' : '另存为新笔记'}（两边都保留）</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Figure Zoom Lightbox */}
      {zoomedFigure && zoomedFigure.previewDataUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 p-4 backdrop-blur-sm"
          onClick={() => setZoomedFigure(null)}
        >
          <div
            className="flex max-h-[92vh] max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
              <span className="text-xs font-bold text-slate-800">
                {zoomedFigure.label}（第 {zoomedFigure.pageNumber} 页）
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    onJumpToPage(zoomedFigure.pageNumber);
                    setZoomedFigure(null);
                  }}
                  className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                >
                  跳转至正文该页
                </button>
                <button
                  onClick={() => setZoomedFigure(null)}
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="overflow-auto bg-slate-100 p-3">
              <img
                src={zoomedFigure.previewDataUrl}
                alt={zoomedFigure.label}
                className="mx-auto max-h-[72vh] object-contain bg-white rounded shadow"
              />
              <p className="mt-2 text-xs text-slate-700 leading-relaxed">{zoomedFigure.caption}</p>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
