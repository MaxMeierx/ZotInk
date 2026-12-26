import type { ReadingImage } from './types';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type JournalRankInfo,
  type PaperNote,
  type PdfFigureItem,
  type ReadingProgress,
  type ReadingStatus,
  type UiThemeMode,
  type ZoteroCollection,
  type ZoteroItem,
} from './types';
import {
  deleteCachedPdf,
  deleteNoteLocal,
  getAllCollections,
  getAllItems,
  getAllJournalRanks,
  getCachedPdf,
  getCachedTextAttachment,
  getNotesByParent,
  listCachedPdfKeys,
  loadSettings,
  putItems,
  putNote,
  updateStoredNote,
  saveCachedPdf,
  saveCachedTextAttachment,
  saveReadingProgress,
  saveSettings,
} from './services/db';
import {
  DeleteConflictError,
  deleteMarkdownAttachmentInZotero,
  deleteNoteFromZotero,
  downloadPdfFromZoteroStorage,
  downloadTextAttachmentFromZoteroStorage,
  enrichItemFromRawData,
  reconcileReadingProgressFromZotero,
  syncReadingProgressToZoteroExtra,
  syncZoteroLibrary,
  updateItemMetadataInZotero,
  updateItemTitleTranslationInZotero,
  updateMarkdownAttachmentInZotero,
} from './services/zotero';
import {
  downloadPdfFromWebDav,
  downloadTextAttachmentFromWebDav,
} from './services/webdav';
import { fetchEasyScholarRank, normalizePublicationName } from './services/easyscholar';
import { isNativeApp } from './services/http';
import { LibraryView } from './components/LibraryView';
import { PdfReaderView } from './components/PdfReaderView';
import {
  RightAssistantDrawer,
  type DockedScreenshotRequest,
  type DockedSelectionRequest,
  type DrawerTab,
} from './components/RightAssistantDrawer';
import { SecondaryPdfPane } from './components/SecondaryPdfPane';
import { DualPdfPickerModal } from './components/DualPdfPickerModal';
import { MarkdownViewerModal } from './components/MarkdownViewerModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';

interface ActiveReadingSession {
  paperKey: string;
  attachmentKey: string;
  pdfData: ArrayBuffer;
  initialPage?: number;
}

interface SecondaryPdfSession {
  title: string;
  attachmentKey: string;
  pdfData: ArrayBuffer;
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [collections, setCollections] = useState<ZoteroCollection[]>([]);
  const [items, setItems] = useState<ZoteroItem[]>([]);
  const [cachedPdfKeys, setCachedPdfKeys] = useState<Set<string>>(new Set());
  const [progressMap, setProgressMap] = useState<Map<string, ReadingProgress>>(new Map());
  const [journalRankMap, setJournalRankMap] = useState<Map<string, JournalRankInfo>>(new Map());
  const [queryingRanks, setQueryingRanks] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('zotero');
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [openingAttachmentKey, setOpeningAttachmentKey] = useState<string | null>(null);

  const openSettingsModal = useCallback((tab: SettingsTab = 'zotero') => {
    setSettingsInitialTab(tab);
    setSettingsOpen(true);
  }, []);

  // Active Primary Reader Session
  const [session, setSession] = useState<ActiveReadingSession | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('zotink_right_panel_width') || 380);
    return Number.isFinite(saved) && saved >= 260 && saved <= 760 ? saved : 380;
  });
  const [resizingRightPanel, setResizingRightPanel] = useState(false);
  const rightResizeRef = useRef<{ startX: number; startW: number } | null>(null);

  const [drawerTab, setDrawerTab] = useState<DrawerTab>('ai');
  const [jumpToPageRequest, setJumpToPageRequest] = useState<{
    pageNumber: number;
    rects?: number[][];
    nonce: number;
  } | null>(null);
  const [captureAiNonce, setCaptureAiNonce] = useState(0);
  const [pendingImage, setPendingImage] = useState<ReadingImage | null>(null);
  const [captureFigureNonce, setCaptureFigureNonce] = useState(0);
  const [captureNoteScreenshotNonce, setCaptureNoteScreenshotNonce] = useState(0);
  const [captureScreenshotTranslateNonce, setCaptureScreenshotTranslateNonce] = useState(0);
  const [dockedSelection, setDockedSelection] = useState<DockedSelectionRequest | null>(null);
  const [dockedScreenshot, setDockedScreenshot] = useState<DockedScreenshotRequest | null>(null);
  const [createTextMarkRequest, setCreateTextMarkRequest] = useState<{
    type: 'highlight' | 'underline';
    pageIndex: number;
    text: string;
    rects: number[][];
    color: string;
    nonce: number;
  } | null>(null);
  const [latestCustomFigure, setLatestCustomFigure] = useState<PdfFigureItem | null>(null);

  // Shared Notes & Active Target Note state for current reading paper
  const [paperNotes, setPaperNotes] = useState<PaperNote[]>([]);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);

  // Secondary Dual-PDF Split-Screen Session
  const [secondaryPdf, setSecondaryPdf] = useState<SecondaryPdfSession | null>(null);
  const [splitPickerOpen, setSplitPickerOpen] = useState(false);
  const [loadingSplitKey, setLoadingSplitKey] = useState<string | null>(null);

  // Markdown Attachment Viewer & In-Place Editor Modal
  const [mdViewer, setMdViewer] = useState<{
    paper: ZoteroItem;
    attachment: ZoteroItem;
    title: string;
    content: string;
  } | null>(null);

  const [pendingQuote, setPendingQuote] = useState<{
    text: string;
    pageIndex: number;
    promptPrefix?: string;
    nonce: number;
  } | null>(null);
  const [latestSelectionQuote, setLatestSelectionQuote] = useState<{
    text: string;
    pageIndex: number;
  } | null>(null);

  useEffect(() => {
    setPendingImage(null);
    setPendingQuote(null);
    setLatestSelectionQuote(null);
    setJumpToPageRequest(null);
    setDockedSelection(null);
    setDockedScreenshot(null);
    setCaptureAiNonce(0);
  }, [session?.attachmentKey]);

  const progressSyncTimerRef = useRef<number | null>(null);
  const progressSyncPaperRef = useRef<string | null>(null);
  const autoSyncInitRef = useRef(false);
  const syncInFlight = useRef(false);

  // Apply global UI surface theme & accent palette onto <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-ui-theme', settings.reader.uiTheme || 'light');
    root.setAttribute('data-ui-accent', settings.reader.uiAccent || 'blue');
    root.setAttribute('data-native-fullscreen', isNativeApp() ? 'true' : 'false');
  }, [settings.reader.uiTheme, settings.reader.uiAccent]);

  const reloadLocalLibrary = useCallback(async () => {
    const [s, cols, its, cached, ranks] = await Promise.all([
      loadSettings(),
      getAllCollections(),
      getAllItems(),
      listCachedPdfKeys(),
      getAllJournalRanks(),
    ]);
    const enrichedItems = its.map(enrichItemFromRawData);
    const progs = await reconcileReadingProgressFromZotero(enrichedItems);

    setSettings(s);
    setSettingsLoaded(true);
    setCollections(cols);
    setItems(enrichedItems);
    setCachedPdfKeys(cached);

    const pMap = new Map<string, ReadingProgress>();
    for (const p of progs) pMap.set(p.attachmentKey, p);
    setProgressMap(pMap);

    const rMap = new Map<string, JournalRankInfo>();
    for (const r of ranks) rMap.set(r.publicationName, r);
    setJournalRankMap(rMap);
  }, []);

  useEffect(() => {
    void reloadLocalLibrary();
  }, [reloadLocalLibrary]);

  const handleUpdateSettings = useCallback(async (next: AppSettings) => {
    const changed = settings.zotero.userId !== next.zotero.userId;
    if (changed && syncInFlight.current) throw new Error('同步完成后才能切换账号');
    await saveSettings(next);
    if (changed) {
      if (progressSyncTimerRef.current) window.clearTimeout(progressSyncTimerRef.current);
      setSession(null);
      setSecondaryPdf(null);
      setMdViewer(null);
      autoSyncInitRef.current = false;
      await reloadLocalLibrary();
    } else setSettings(next);
  }, [settings.zotero.userId, reloadLocalLibrary]);

  const handleCycleUiTheme = useCallback(() => {
    const order: UiThemeMode[] = ['light', 'warm', 'dark'];
    const cur = settings.reader.uiTheme || 'light';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    void handleUpdateSettings({
      ...settings,
      reader: { ...settings.reader, uiTheme: next },
    });
  }, [settings, handleUpdateSettings]);

  const handleQueryJournalRanks = useCallback(
    async (singlePublication?: string) => {
      const secretKey = settings.easyscholar.secretKey?.trim();
      if (!secretKey) {
        setSettingsOpen(true);
        return;
      }

      setQueryingRanks(true);
      setErrorBanner(null);

      try {
        const targets: string[] = [];
        if (singlePublication) {
          targets.push(singlePublication);
        } else {
          const seen = new Set<string>();
          for (const it of items) {
            if (!it.publicationTitle) continue;
            const norm = normalizePublicationName(it.publicationTitle);
            if (!norm || seen.has(norm) || journalRankMap.has(norm)) continue;
            seen.add(norm);
            targets.push(it.publicationTitle);
          }
        }

        // Batch query up to 25 uncached unique journals per click with gentle spacing
        const batch = targets.slice(0, 25);
        for (let i = 0; i < batch.length; i++) {
          const pub = batch[i];
          try {
            const rank = await fetchEasyScholarRank(secretKey, pub);
            if (rank) {
              setJournalRankMap((prev) => {
                const next = new Map(prev);
                next.set(rank.publicationName, rank);
                return next;
              });
            }
          } catch (err) {
            if (singlePublication) {
              setErrorBanner(err instanceof Error ? err.message : '期刊查询失败');
            }
          }
          if (i < batch.length - 1) {
            await new Promise((r) => window.setTimeout(r, 380));
          }
        }
      } finally {
        setQueryingRanks(false);
      }
    },
    [settings.easyscholar.secretKey, items, journalRankMap],
  );

  const handleSyncZotero = useCallback(
    async (forceFull = false, silent = false) => {
      if (!settings.zotero.apiKey) {
        if (!silent) setSettingsOpen(true);
        return;
      }
      if (syncInFlight.current) return;
      syncInFlight.current = true;
      setSyncing(true);
      if (!silent) setErrorBanner(null);
      setSyncProgress(forceFull ? '正在全量刷新 Zotero 文库...' : '正在同步 Zotero...');
      try {
        const draftSettings = structuredClone(settings);
        const result = await syncZoteroLibrary(draftSettings, setSyncProgress, forceFull);
        await reloadLocalLibrary();
        if (result.warnings.length) setErrorBanner(result.warnings.join('。'));
      } catch (err) {
        if (!silent) {
          setErrorBanner(err instanceof Error ? err.message : 'Zotero 同步失败');
        }
      } finally {
        syncInFlight.current = false;
        setSyncing(false);
        setSyncProgress('');
      }
    },
    [settings, reloadLocalLibrary],
  );

  // Auto-sync lifecycle when syncMode === 'auto'
  useEffect(() => {
    if (!settingsLoaded || settingsOpen) return;
    if (settings.zotero.syncMode !== 'auto' || !settings.zotero.apiKey) return;

    if (!autoSyncInitRef.current) {
      autoSyncInitRef.current = true;
      void handleSyncZotero(false, true);
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void handleSyncZotero(false, true);
      }
    }, 5 * 60 * 1000);

    return () => window.clearInterval(timer);
  }, [settingsLoaded, settingsOpen, settings.zotero.syncMode, settings.zotero.apiKey, handleSyncZotero]);

  const handleToggleSyncMode = useCallback(() => {
    const nextMode = settings.zotero.syncMode === 'auto' ? 'manual' : 'auto';
    void handleUpdateSettings({
      ...settings,
      zotero: { ...settings.zotero, syncMode: nextMode },
      reader: { ...settings.reader, autoSyncAnnotations: nextMode === 'auto' },
    });
  }, [settings, handleUpdateSettings]);

  const handleDeleteCachedPdf = useCallback(async (attachmentKey: string) => {
    await deleteCachedPdf(attachmentKey);
    setCachedPdfKeys((prev) => {
      const next = new Set(prev);
      next.delete(attachmentKey);
      return next;
    });
  }, []);

  const fetchPdfBuffer = useCallback(
    async (attachment: ZoteroItem): Promise<ArrayBuffer> => {
      const attKey = attachment.key;
      const cached = await getCachedPdf(attKey);
      if (cached) return cached.data;

      let pdfBuffer: ArrayBuffer;
      let filename = attachment.filename || `${attKey}.pdf`;

      if (settings.webdav.enabled && settings.webdav.url) {
        const res = await downloadPdfFromWebDav(settings.webdav, attKey);
        pdfBuffer = res.data;
        filename = res.filename;
      } else {
        pdfBuffer = await downloadPdfFromZoteroStorage(settings, attKey);
      }

      await saveCachedPdf(attKey, filename, pdfBuffer);
      setCachedPdfKeys((prev) => new Set(prev).add(attKey));
      return pdfBuffer;
    },
    [settings],
  );

  const handleImportLocalPdf = useCallback(async (file: File) => {
    setErrorBanner(null);
    const buffer = await file.arrayBuffer();
    const localKey = `local_${Date.now()}`;
    const cleanTitle = file.name.replace(/\.pdf$/i, '');

    const localItem: ZoteroItem = {
      key: localKey,
      version: 0,
      itemType: 'document',
      title: cleanTitle,
      creators: [{ name: '本机导入' }],
      date: new Date().toISOString().slice(0, 10),
      publicationTitle: file.name,
      abstractNote: '',
      tags: ['本地'],
      collections: [],
      filename: file.name,
      contentType: 'application/pdf',
      pdfAttachmentKey: localKey,
      isLocalOnly: true,
      dateModified: new Date().toISOString(),
    };

    await putItems([localItem]);
    await saveCachedPdf(localKey, file.name, buffer);

    setItems((prev) => [localItem, ...prev]);
    setCachedPdfKeys((prev) => new Set(prev).add(localKey));
    setPdfDoc(null);
    window.history.pushState({ zotinkReader: true }, '');
    setSession({
      paperKey: localKey,
      attachmentKey: localKey,
      pdfData: buffer,
      initialPage: 1,
    });
  }, []);

  const handleOpenAttachment = useCallback(
    async (paper: ZoteroItem, attachment: ZoteroItem) => {
      setErrorBanner(null);
      setOpeningAttachmentKey(attachment.key);

      try {
        const pdfBuffer = await fetchPdfBuffer(attachment);
        const savedProg = progressMap.get(attachment.key);
        setPdfDoc(null);
        window.history.pushState({ zotinkReader: true }, '');
        setSession({
          paperKey: paper.key,
          attachmentKey: attachment.key,
          pdfData: pdfBuffer,
          initialPage: savedProg?.currentPage || 1,
        });
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : '打开 PDF 失败');
      } finally {
        setOpeningAttachmentKey(null);
      }
    },
    [fetchPdfBuffer, progressMap],
  );

  // Android hardware back gesture / browser back button graceful navigation
  useEffect(() => {
    const onPopState = () => {
      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (splitPickerOpen) {
        setSplitPickerOpen(false);
        return;
      }
      if (mdViewer) {
        setMdViewer(null);
        return;
      }
      if (secondaryPdf) {
        setSecondaryPdf(null);
        return;
      }
      if (session) {
        setSession(null);
        setPdfDoc(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [settingsOpen, splitPickerOpen, mdViewer, secondaryPdf, session]);

  const handleOpenMarkdownAttachment = useCallback(
    async (paper: ZoteroItem, attachment: ZoteroItem) => {
      setErrorBanner(null);
      setOpeningAttachmentKey(attachment.key);
      try {
        const cached = await getCachedTextAttachment(attachment.key);
        if (cached && (attachment.isLocalOnly || cached.version === attachment.version)) {
          setMdViewer({
            paper,
            attachment,
            title: attachment.filename || cached.filename || attachment.title || 'note.md',
            content: cached.content,
          });
          return;
        }

        let content = '';
        let filename = attachment.filename || attachment.title || 'note.md';
        if (settings.webdav.enabled && settings.webdav.url) {
          const res = await downloadTextAttachmentFromWebDav(settings.webdav, attachment.key);
          content = res.content;
          filename = res.filename;
        } else {
          content = await downloadTextAttachmentFromZoteroStorage(settings, attachment.key);
        }

        await saveCachedTextAttachment(attachment.key, filename, content, attachment.version);
        setMdViewer({ paper, attachment, title: filename, content });
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : '打开 Markdown 附件失败');
      } finally {
        setOpeningAttachmentKey(null);
      }
    },
    [settings],
  );

  const handleOpenSecondaryAttachment = useCallback(
    async (title: string, attachment: ZoteroItem) => {
      setLoadingSplitKey(attachment.key);
      try {
        const buf = await fetchPdfBuffer(attachment);
        setSecondaryPdf({ title, attachmentKey: attachment.key, pdfData: buf });
        setSplitPickerOpen(false);
        if (window.innerWidth < 1360) {
          setRightPanelOpen(false);
        }
      } catch (err) {
        alert(err instanceof Error ? err.message : '加载同屏 PDF 失败');
      } finally {
        setLoadingSplitKey(null);
      }
    },
    [fetchPdfBuffer],
  );

  const handleUpdateTitleTranslation = useCallback(
    async (paper: ZoteroItem, translatedTitle: string) => {
      try {
        const updated = await updateItemTitleTranslationInZotero(settings, paper, translatedTitle);
        setItems((prev) => prev.map((it) => (it.key === updated.key ? updated : it)));
      } catch (err) {
        await reloadLocalLibrary();
        setErrorBanner(err instanceof Error ? err.message : '标题翻译回传 Zotero 失败');
      }
    },
    [settings, reloadLocalLibrary],
  );

  const handleUpdatePaperMetadata = useCallback(
    async (
      paper: ZoteroItem,
      patch: { tags?: string[]; collections?: string[]; readingStatus?: ReadingStatus },
    ) => {
      const updated = await updateItemMetadataInZotero(settings, paper, patch);
      setItems((prev) => prev.map((it) => (it.key === updated.key ? updated : it)));

      if (patch.readingStatus) {
        if (progressSyncTimerRef.current && progressSyncPaperRef.current === paper.key) {
          window.clearTimeout(progressSyncTimerRef.current);
        }
        const pdfAttKey =
          paper.pdfAttachmentKey ||
          (paper.isLocalOnly ? paper.key : items.find((it) => it.itemType === 'attachment' && it.parentItem === paper.key && (it.contentType === 'application/pdf' || it.filename?.toLowerCase().endsWith('.pdf')))?.key);
        if (pdfAttKey) {
          const existing = progressMap.get(pdfAttKey);
          const nextProg: ReadingProgress = {
            attachmentKey: pdfAttKey,
            paperKey: paper.key,
            currentPage:
              patch.readingStatus === 'unread'
                ? 0
                : existing?.currentPage || 0,
            totalPages:
              patch.readingStatus === 'unread'
                ? 0
                : existing?.totalPages || 0,
            percent:
              patch.readingStatus === 'read'
                ? 100
                : patch.readingStatus === 'unread'
                  ? 0
                  : existing?.percent || 0,
            status: patch.readingStatus,
            source: 'manual_status',
            annotationCount: existing?.annotationCount,
            updatedAt: Date.now(),
          };
          await saveReadingProgress(nextProg);
          setProgressMap((prev) => {
            const next = new Map(prev);
            next.set(pdfAttKey, nextProg);
            return next;
          });
        }
      }
    },
    [settings, items, progressMap],
  );

  const activePaper = useMemo(
    () => (session ? items.find((it) => it.key === session.paperKey) || null : null),
    [session, items],
  );

  // Load notes for active paper whenever active paper changes
  useEffect(() => {
    if (!activePaper) {
      setPaperNotes([]);
      setActiveNoteId(null);
      return;
    }
    let cancelled = false;
    getNotesByParent(activePaper.key).then((list) => {
      if (cancelled) return;
      const sorted = list
        .filter((n) => n.syncStatus !== 'pending_delete')
        .sort((a, b) => b.updatedAt - a.updatedAt);
      // The editor updates React before its IndexedDB write finishes.
      setPaperNotes(prev => {
        const drafts = new Map(prev.filter(n => n.parentItemKey === activePaper.key &&
          (n.syncStatus === 'pending_update' || n.syncStatus === 'pending_create')).map(n => [n.id, n]));
        return sorted.map(n => {
          const draft = drafts.get(n.id);
          return draft && draft.updatedAt >= n.updatedAt &&
            (draft.markdown !== n.markdown || draft.title !== n.title) ? draft : n;
        });
      });
      setActiveNoteId((prev) =>
        prev && sorted.some((n) => n.id === prev) ? prev : sorted[0]?.id || null,
      );
    });
    return () => { cancelled = true; };
  }, [activePaper?.key, settings.zotero.lastSyncedAt]);

  // Append text/screenshot/AI Q&A directly into the selected active note (auto-creates user note if none)
  const handleAppendToActiveNote = useCallback(
    async (snippet: string): Promise<string> => {
      if (!activePaper) return '';
      let target = paperNotes.find((n) => n.id === activeNoteId) || paperNotes[0];
      if (!target) {
        target = {
          id: `note_${Date.now()}`,
          parentItemKey: activePaper.key,
          title: `${activePaper.title.slice(0, 28)} · 我的笔记`,
          markdown: `# ${activePaper.title}\n`,
          html: '',
          authorType: 'user',
          syncStatus: 'pending_create',
          updatedAt: Date.now(),
        };
      }
      const updated = await updateStoredNote(target.id, current => {
        const base = current ?? target;
        if (base.syncStatus === 'pending_delete') return undefined;
        return {
          ...base, markdown: (base.markdown.trimEnd() + '\n\n' + snippet.trim()).trimStart(),
          syncStatus: base.zoteroKey ? 'pending_update' : 'pending_create',
          updatedAt: Date.now(),
        };
      });
      if (!updated) return '';
      setPaperNotes((prev) => {
        const exists = prev.some((x) => x.id === updated.id);
        return exists ? prev.map((x) => (x.id === updated.id ? updated : x)) : [updated, ...prev];
      });
      setActiveNoteId(updated.id);
      return updated.title;
    },
    [activePaper, paperNotes, activeNoteId],
  );

  const handleDeleteNote = useCallback(
    async (
      note: PaperNote,
      options?: { deleteRemote?: boolean; deleteLinkedAttachment?: boolean },
    ): Promise<string | void> => {
      const removeFromState = () => {
        setPaperNotes((prev) => {
          const next = prev.filter((x) => x.id !== note.id);
          setActiveNoteId((cur) => (cur === note.id ? next[0]?.id || null : cur));
          return next;
        });
      };

      if (
        options?.deleteRemote &&
        (note.zoteroKey || (options.deleteLinkedAttachment && note.attachmentKey))
      ) {
        try {
          await deleteNoteFromZotero(settings, note, {
            deleteLinkedAttachment: options.deleteLinkedAttachment,
            confirmChanged: keys => window.confirm('以下远端笔记或附件已有更新，仍要删除最新版本吗？\n' + keys),
          });
          removeFromState();
          if (options.deleteLinkedAttachment) {
            await reloadLocalLibrary();
          }
          return options.deleteLinkedAttachment && note.attachmentKey
            ? '已同时删除本地笔记、Zotero 子笔记及关联 .md 附件'
            : '已同时删除本地及 Zotero 端笔记';
        } catch (err) {
          if (err instanceof DeleteConflictError) return err.message;
          // Offline or API error: queue as pending_delete so next sync deletes remotely
          await putNote({ ...note, syncStatus: 'pending_delete',
            deleteUserId: settings.zotero.userId,
            deleteWebDav: { url: settings.webdav.url, username: settings.webdav.username },
            deleteLinkedAttachment: options.deleteLinkedAttachment, updatedAt: Date.now() });
          removeFromState();
          return '当前离线或同步受限：已从本地移除并加入 Zotero 待删队列，下次同步自动删除';
        }
      }

      await deleteNoteLocal(note.id);
      removeFromState();
      return '已删除该本地笔记';
    },
    [settings, reloadLocalLibrary],
  );

  const activePaperAttachments = useMemo(() => {
    if (!activePaper) return [];
    if (activePaper.isLocalOnly || activePaper.itemType === 'attachment') {
      return [activePaper];
    }
    return items.filter((it) => it.itemType === 'attachment' && it.parentItem === activePaper.key);
  }, [activePaper, items]);

  const activePaperPdfs = useMemo(
    () =>
      activePaperAttachments.filter(
        (att) =>
          att.contentType === 'application/pdf' ||
          Boolean(att.filename?.toLowerCase().endsWith('.pdf')) ||
          Boolean(att.isLocalOnly),
      ),
    [activePaperAttachments],
  );

  // Record reading progress locally + optionally sync to Zotero Extra
  const handleProgressChange = useCallback(
    (currentPage: number, totalPages: number) => {
      if (!session || !activePaper || totalPages <= 0) return;
      const percent = Math.min(100, Math.max(1, Math.round((currentPage / totalPages) * 100)));
      const existingProg = progressMap.get(session.attachmentKey);
      const preservedStatus: ReadingStatus =
        existingProg?.status === 'read' || percent >= 98 ? 'read' : 'reading';
      const record: ReadingProgress = {
        attachmentKey: session.attachmentKey,
        paperKey: activePaper.key,
        currentPage,
        totalPages,
        percent,
        status: preservedStatus,
        source: 'local',
        annotationCount: existingProg?.annotationCount,
        updatedAt: Date.now(),
      };

      setProgressMap((prev) => {
        const next = new Map(prev);
        next.set(record.attachmentKey, record);
        return next;
      });
      void saveReadingProgress(record);

      if (settings.zotero.syncReadingProgressToExtra && !activePaper.isLocalOnly) {
        if (progressSyncTimerRef.current) {
          window.clearTimeout(progressSyncTimerRef.current);
        }
        progressSyncPaperRef.current = activePaper.key;
        progressSyncTimerRef.current = window.setTimeout(() => {
          void syncReadingProgressToZoteroExtra(settings, activePaper, record).then((updated) => {
            if (updated) {
              setItems((prev) => prev.map((it) => (it.key === updated.key ? updated : it)));
            }
          }).catch(() => {
            setErrorBanner('阅读进度已保存在本机，暂时无法同步到 Zotero');
          });
        }, 4000);
      }
    },
    [session, activePaper, settings, progressMap],
  );

  const activeJournalRank = useMemo(() => {
    if (!activePaper?.publicationTitle) return undefined;
    return journalRankMap.get(normalizePublicationName(activePaper.publicationTitle));
  }, [activePaper, journalRankMap]);

  return (
    <div className="h-full w-full overflow-hidden bg-slate-50">
      {!session || !activePaper ? (
        <LibraryView
          settings={settings}
          collections={collections}
          items={items}
          cachedPdfKeys={cachedPdfKeys}
          progressMap={progressMap}
          journalRankMap={journalRankMap}
          queryingRanks={queryingRanks}
          syncing={syncing}
          syncProgress={syncProgress}
          openingAttachmentKey={openingAttachmentKey}
          errorBanner={errorBanner}
          onSync={(force) => void handleSyncZotero(force, false)}
          onToggleSyncMode={handleToggleSyncMode}
          onCycleUiTheme={handleCycleUiTheme}
          onQueryJournalRanks={(pub) => void handleQueryJournalRanks(pub)}
          onOpenAttachment={(p, att) => void handleOpenAttachment(p, att)}
          onOpenMarkdownAttachment={(p, att) => void handleOpenMarkdownAttachment(p, att)}
          onDeleteCachedPdf={(k) => void handleDeleteCachedPdf(k)}
          onImportLocalPdf={(f) => void handleImportLocalPdf(f)}
          onUpdateTitleTranslation={handleUpdateTitleTranslation}
          onUpdatePaperMetadata={handleUpdatePaperMetadata}
          onOpenSettings={(tab) => openSettingsModal(tab || 'zotero')}
        />
      ) : (
        <div className="flex h-full w-full overflow-hidden relative">
          {errorBanner && (
            <button type="button" onClick={() => setErrorBanner(null)} role="alert"
              className="absolute left-1/2 top-14 z-40 max-w-[90%] -translate-x-1/2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 shadow">
              {errorBanner} · 点击关闭
            </button>
          )}
          {/* Primary PDF Reader */}
          <div className="flex-1 min-w-0 h-full">
            <PdfReaderView
              paper={activePaper}
              attachmentKey={session.attachmentKey}
              pdfAttachments={activePaperPdfs}
              pdfData={session.pdfData}
              initialPage={session.initialPage}
              jumpToPageRequest={jumpToPageRequest}
              captureAiNonce={captureAiNonce}
              onAskImage={image => {
                setPendingImage(image);
                setDrawerTab('ai');
                setRightPanelOpen(true);
              }}
              captureFigureRequestNonce={captureFigureNonce}
              captureNoteScreenshotNonce={captureNoteScreenshotNonce}
              captureScreenshotTranslateNonce={captureScreenshotTranslateNonce}
              createTextMarkRequest={createTextMarkRequest}
              translateTabDocked={rightPanelOpen && drawerTab === 'translate'}
              onDockedSelection={(req) =>
                setDockedSelection({ ...req, nonce: Date.now() })
              }
              onDockedScreenshot={(req) =>
                setDockedScreenshot({ ...req, nonce: Date.now() })
              }
              onDockTranslateTab={() => {
                setRightPanelOpen(true);
                setDrawerTab('translate');
              }}
              onOpenSettings={(tab) => openSettingsModal(tab || 'zotero')}
              paperNotes={paperNotes}
              activeNoteId={activeNoteId}
              onSelectActiveNote={(id) => setActiveNoteId(id)}
              onOpenNotesTab={() => {
                setRightPanelOpen(true);
                setDrawerTab('notes');
              }}
              settings={settings}
              onUpdateSettings={(next) => void handleUpdateSettings(next)}
              onSwitchAttachment={(att) => void handleOpenAttachment(activePaper, att)}
              onOpenSplitPicker={() => setSplitPickerOpen(true)}
              splitActive={Boolean(secondaryPdf)}
              onBack={() => {
                setSession(null);
                setSecondaryPdf(null);
                setPdfDoc(null);
                setLatestSelectionQuote(null);
                setDockedSelection(null);
                setDockedScreenshot(null);
              }}
              rightPanelOpen={rightPanelOpen}
              onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
              onAskAiWithQuote={(quote, pageIndex, promptPrefix) => {
                setRightPanelOpen(true);
                setDrawerTab('ai');
                setLatestSelectionQuote({ text: quote, pageIndex });
                setPendingQuote({ text: quote, pageIndex, promptPrefix, nonce: Date.now() });
              }}
              onSelectionContextChange={(ctx) => {
                if (ctx && ctx.text.trim()) {
                  setLatestSelectionQuote(ctx);
                }
              }}
              onAppendToNote={(snippet) => {
                void handleAppendToActiveNote(snippet);
              }}
              onCustomFigureAdded={(fig) => {
                setLatestCustomFigure(fig);
                setRightPanelOpen(true);
                setDrawerTab('figures');
              }}
              onPdfDocReady={setPdfDoc}
              onCurrentPageChange={() => {}}
              onProgressChange={handleProgressChange}
            />
          </div>

          {/* Optional Dual-PDF Split-Screen Secondary Pane */}
          {secondaryPdf && (
            <div className="w-[45%] min-w-[280px] max-w-[52%] h-full shrink-0">
              <SecondaryPdfPane
                title={secondaryPdf.title}
                pdfData={secondaryPdf.pdfData}
                theme={settings.reader.theme || 'light'}
                onClose={() => setSecondaryPdf(null)}
              />
            </div>
          )}

          {/* Resizable Right Assistant Drawer (AI / 翻译 / 图表 / 笔记 / 条目) */}
          {/* Keep mounted while hidden so collapsing the drawer preserves tab state & avoids re-triggering translations */}
          <div
            className={
              rightPanelOpen
                ? 'fixed inset-y-0 right-0 z-30 shadow-2xl md:relative md:inset-auto md:z-auto md:shadow-none shrink-0 h-full'
                : 'hidden'
            }
            style={
              rightPanelOpen
                ? {
                    width: `${Math.max(
                      260,
                      Math.min(
                        rightPanelWidth,
                        typeof window !== 'undefined' ? window.innerWidth - 28 : rightPanelWidth,
                      ),
                    )}px`,
                  }
                : undefined
            }
          >
              {/* Draggable Left-Edge Resize Handle (Supports Touch, Stylus & Mouse) */}
              <div
                title="左右拖动调整右侧边栏宽度"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  rightResizeRef.current = { startX: e.clientX, startW: rightPanelWidth };
                  setResizingRightPanel(true);
                }}
                onPointerMove={(e) => {
                  const drag = rightResizeRef.current;
                  if (!drag) return;
                  const deltaX = drag.startX - e.clientX;
                  const maxW = Math.min(760, Math.max(320, window.innerWidth - 180));
                  const nextW = Math.max(260, Math.min(maxW, Math.round(drag.startW + deltaX)));
                  setRightPanelWidth(nextW);
                }}
                onPointerUp={(e) => {
                  if (rightResizeRef.current) {
                    try {
                      localStorage.setItem('zotink_right_panel_width', String(rightPanelWidth));
                    } catch {
                      // ignore
                    }
                  }
                  rightResizeRef.current = null;
                  setResizingRightPanel(false);
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {
                    // ignore
                  }
                }}
                onPointerCancel={() => {
                  rightResizeRef.current = null;
                  setResizingRightPanel(false);
                }}
                style={{ touchAction: 'none' }}
                className="group absolute inset-y-0 -left-2 z-40 flex w-4 cursor-col-resize items-center justify-center"
              >
                <div
                  className={`h-14 w-1.5 rounded-full transition-colors ${
                    resizingRightPanel
                      ? 'bg-blue-600 shadow'
                      : 'bg-slate-300/80 group-hover:bg-blue-500'
                  }`}
                />
              </div>

              <RightAssistantDrawer
                key={session.attachmentKey}
                pendingImage={pendingImage}
                onClearImage={() => setPendingImage(null)}
                onRequestAiCapture={() => {
                  setCaptureAiNonce(n=>n+1);
                  if (window.innerWidth < 768) setRightPanelOpen(false);
                }}
                paper={activePaper}
                allAttachments={activePaperAttachments}
                activeAttachmentKey={session.attachmentKey}
                journalRank={activeJournalRank}
                readingProgress={progressMap.get(session.attachmentKey)}
                latestCustomFigure={latestCustomFigure}
                paperNotes={paperNotes}
                activeNoteId={activeNoteId}
                onSelectActiveNote={(id) => setActiveNoteId(id)}
                onNotesChange={setPaperNotes}
                onDeleteNote={handleDeleteNote}
                onLibraryMutated={() => void reloadLocalLibrary()}
                onAppendToActiveNote={handleAppendToActiveNote}
                onSwitchAttachment={(att) => void handleOpenAttachment(activePaper, att)}
                onOpenMarkdownAttachment={(att) => void handleOpenMarkdownAttachment(activePaper, att)}
                onUpdateTitleTranslation={handleUpdateTitleTranslation}
                onRequestManualFigureCapture={() => {
                  setCaptureFigureNonce((n) => n + 1);
                  if (window.innerWidth < 768) setRightPanelOpen(false);
                }}
                onRequestNoteScreenshot={() => {
                  setCaptureNoteScreenshotNonce((n) => n + 1);
                  if (window.innerWidth < 768) setRightPanelOpen(false);
                }}
                onRequestScreenshotTranslate={() => {
                  setCaptureScreenshotTranslateNonce((n) => n + 1);
                  if (window.innerWidth < 768) setRightPanelOpen(false);
                }}
                onCreateTextMarkFromTranslate={(type, pageIndex, text, rects, color) => {
                  setCreateTextMarkRequest({
                    type,
                    pageIndex,
                    text,
                    rects,
                    color,
                    nonce: Date.now(),
                  });
                }}
                onJumpToPage={(pageNumber, rects) => {
                  setJumpToPageRequest({ pageNumber, rects, nonce: Date.now() });
                  if (window.innerWidth < 768) setRightPanelOpen(false);
                }}
                pdfDoc={pdfDoc}
                settings={settings}
                onUpdateSettings={(next) => void handleUpdateSettings(next)}
                activeTab={drawerTab}
                onTabChange={setDrawerTab}
                pendingQuote={pendingQuote}
                onClearPendingQuote={() => setPendingQuote(null)}
                latestSelectionQuote={latestSelectionQuote}
                onClearLatestSelectionQuote={() => setLatestSelectionQuote(null)}
                dockedSelection={dockedSelection}
                onClearDockedSelection={() => setDockedSelection(null)}
                dockedScreenshot={dockedScreenshot}
                onClearDockedScreenshot={() => setDockedScreenshot(null)}
                onOpenSettings={(tab) => openSettingsModal(tab || 'zotero')}
              />
            </div>
        </div>
      )}

      {/* Two-Block Dual-PDF Picker Modal (Current Paper Attachments + Library with Collection Tree) */}
      {splitPickerOpen && activePaper && session && (
        <DualPdfPickerModal
          currentPaper={activePaper}
          activeAttachmentKey={session.attachmentKey}
          currentPaperPdfs={activePaperPdfs}
          collections={collections}
          items={items}
          loadingKey={loadingSplitKey}
          onSelectAttachment={(title, att) => void handleOpenSecondaryAttachment(title, att)}
          onImportLocalFile={async (file) => {
            const buf = await file.arrayBuffer();
            setSecondaryPdf({
              title: file.name.replace(/\.pdf$/i, ''),
              attachmentKey: `split_local_${Date.now()}`,
              pdfData: buf,
            });
            setSplitPickerOpen(false);
          }}
          onClose={() => setSplitPickerOpen(false)}
        />
      )}

      {/* Markdown Attachment Viewer & In-Place Editor Modal */}
      {mdViewer && (
        <MarkdownViewerModal
          title={mdViewer.title}
          content={mdViewer.content}
          canSaveRemote={Boolean(
            settings.webdav.enabled && settings.webdav.url && !mdViewer.attachment.isLocalOnly,
          )}
          onSave={
            !mdViewer.attachment.isLocalOnly
              ? async (nextFilename, nextContent) => {
                  const res = await updateMarkdownAttachmentInZotero(
                    settings,
                    {
                      key: mdViewer.attachment.key,
                      version: mdViewer.attachment.version,
                      parentItem: mdViewer.paper.key,
                      originalContent: mdViewer.content,
                    },
                    nextFilename,
                    nextContent,
                  );
                  setPaperNotes(prev => prev.map(n =>
                    n.attachmentKey === res.attachmentKey ? {
                      ...n, attachmentVersion: res.attachmentVersion, attachmentFilename: res.filename,
                      attachmentNeedsReview: n.markdown !== nextContent,
                    } : n));
                  setMdViewer((prev) =>
                    prev && prev.attachment.key === res.attachmentKey
                      ? {
                          ...prev,
                          title: res.filename,
                          content: nextContent,
                          attachment: {
                            ...prev.attachment,
                            version: res.attachmentVersion,
                            title: res.filename,
                            filename: res.filename,
                          },
                        }
                      : null,
                  );
                  await reloadLocalLibrary();
                }
              : undefined
          }
          onImportToNotes={
            activePaper && activePaper.key === mdViewer.paper.key
              ? async (filename, content) => {
                  const cleanTitle = filename.replace(/\.md$/i, '').slice(0, 60);
                  const existing = paperNotes.find(
                    (n) => n.attachmentKey === mdViewer.attachment.key,
                  );
                  if (existing && existing.markdown !== content &&
                      !window.confirm('载入附件将替换同一篇本机笔记的内容，确定继续吗？')) return;
                  const noteObj: PaperNote = existing
                    ? {
                        ...existing,
                        attachmentNeedsReview: false,
                        title: cleanTitle,
                        markdown: content,
                        attachmentFilename: filename,
                        attachmentVersion: mdViewer.attachment.version,
                        syncStatus: existing.zoteroKey ? 'pending_update' : 'pending_create',
                        updatedAt: Date.now(),
                      }
                    : {
                        id: `note_att_${mdViewer.attachment.key}`,
                        parentItemKey: activePaper.key,
                        title: cleanTitle,
                        markdown: content,
                        html: '',
                        authorType: 'user',
                        syncStatus: 'pending_create',
                        attachmentKey: mdViewer.attachment.key,
                        attachmentVersion: mdViewer.attachment.version,
                        attachmentFilename: filename,
                        updatedAt: Date.now(),
                      };
                  await putNote(noteObj);
                  setPaperNotes((prev) => {
                    const exists = prev.some((x) => x.id === noteObj.id);
                    return exists
                      ? prev.map((x) => (x.id === noteObj.id ? noteObj : x))
                      : [noteObj, ...prev];
                  });
                  setActiveNoteId(noteObj.id);
                  setDrawerTab('notes');
                  setRightPanelOpen(true);
                }
              : undefined
          }
          onDelete={
            !mdViewer.attachment.isLocalOnly
              ? async () => {
                  await deleteMarkdownAttachmentInZotero(
                    settings,
                    mdViewer.attachment.key,
                    mdViewer.attachment.version,
                    () => window.confirm('远端附件已有更新，仍要删除最新版本吗？'),
                  );
                  await reloadLocalLibrary();
                }
              : undefined
          }
          onJumpToPage={
            session
              ? (pageNumber) => {
                  setJumpToPageRequest({ pageNumber, nonce: Date.now() });
                }
              : undefined
          }
          onClose={() => setMdViewer(null)}
        />
      )}

      {/* App Settings Modal */}
      {settingsOpen && (
        <SettingsModal
          settings={settings}
          initialTab={settingsInitialTab}
          onSave={handleUpdateSettings}
          syncing={syncing}
          onRestored={() => {
            if (progressSyncTimerRef.current) window.clearTimeout(progressSyncTimerRef.current);
            setSession(null);
            setSecondaryPdf(null);
            setMdViewer(null);
            autoSyncInitRef.current = false;
            void reloadLocalLibrary();
          }}
          onCacheCleared={() => void reloadLocalLibrary()}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}

export default App;
