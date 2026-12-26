import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type BilingualParagraph,
  type ChatMessage,
  type ChatSession,
  type JournalRankInfo,
  type PaperAnnotation,
  type PaperNote,
  type PdfFigureItem,
  type ReadingProgress,
  type ZotInkBackupPayload,
  type ZoteroCollection,
  type ZoteroItem,
} from '../types';
import { APP_VERSION_NAME } from '../version';

interface PdfBlobRecord {
  attachmentKey: string;
  filename: string;
  data: ArrayBuffer;
  updatedAt: number;
}

interface TextAttachmentRecord {
  attachmentKey: string;
  filename: string;
  content: string;
  updatedAt: number;
}

interface ChatRecord {
  paperKey: string;
  messages: ChatMessage[];
  updatedAt: number;
}

interface ChatSessionStoreRecord {
  historyKey: string;
  activeSessionId: string;
  sessions: ChatSession[];
  updatedAt: number;
}

interface TranslationRecord {
  cacheKey: string;
  paperKey: string;
  pageIndex: number;
  paragraphs: BilingualParagraph[];
  updatedAt: number;
}

interface ZotInkDB extends DBSchema {
  readingIndexes: {
    key: string;
    value: { version: string; pages: import('./readingIndex').ReadingPage[] };
  };
  settings: {
    key: string;
    value: AppSettings;
  };
  collections: {
    key: string;
    value: ZoteroCollection;
  };
  items: {
    key: string;
    value: ZoteroItem;
    indexes: { 'by-parent': string; 'by-type': string };
  };
  pdfBlobs: {
    key: string;
    value: PdfBlobRecord;
  };
  annotations: {
    key: string;
    value: PaperAnnotation;
    indexes: { 'by-attachment': string };
  };
  notes: {
    key: string;
    value: PaperNote;
    indexes: { 'by-parent': string };
  };
  chats: {
    key: string;
    value: ChatRecord;
  };
  chatSessions: {
    key: string;
    value: ChatSessionStoreRecord;
  };
  translations: {
    key: string;
    value: TranslationRecord;
    indexes: { 'by-paper': string };
  };
  readingProgress: {
    key: string;
    value: ReadingProgress;
  };
  textAttachments: {
    key: string;
    value: TextAttachmentRecord;
  };
  journalRanks: {
    key: string;
    value: JournalRankInfo;
  };
  customFigures: {
    key: string;
    value: PdfFigureItem;
    indexes: { 'by-attachment': string };
  };
}

let dbPromise: Promise<IDBPDatabase<ZotInkDB>> | null = null;

export function getDb(): Promise<IDBPDatabase<ZotInkDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ZotInkDB>('zotink-reader-db', 5, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('readingIndexes')) db.createObjectStore('readingIndexes');
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
        if (!db.objectStoreNames.contains('collections')) {
          db.createObjectStore('collections', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('items')) {
          const itemStore = db.createObjectStore('items', { keyPath: 'key' });
          itemStore.createIndex('by-parent', 'parentItem');
          itemStore.createIndex('by-type', 'itemType');
        }
        if (!db.objectStoreNames.contains('pdfBlobs')) {
          db.createObjectStore('pdfBlobs', { keyPath: 'attachmentKey' });
        }
        if (!db.objectStoreNames.contains('annotations')) {
          const annStore = db.createObjectStore('annotations', { keyPath: 'id' });
          annStore.createIndex('by-attachment', 'attachmentKey');
        }
        if (!db.objectStoreNames.contains('notes')) {
          const noteStore = db.createObjectStore('notes', { keyPath: 'id' });
          noteStore.createIndex('by-parent', 'parentItemKey');
        }
        if (!db.objectStoreNames.contains('chats')) {
          db.createObjectStore('chats', { keyPath: 'paperKey' });
        }
        if (!db.objectStoreNames.contains('chatSessions')) {
          db.createObjectStore('chatSessions', { keyPath: 'historyKey' });
        }
        if (!db.objectStoreNames.contains('translations')) {
          const transStore = db.createObjectStore('translations', { keyPath: 'cacheKey' });
          transStore.createIndex('by-paper', 'paperKey');
        }
        if (!db.objectStoreNames.contains('readingProgress')) {
          db.createObjectStore('readingProgress', { keyPath: 'attachmentKey' });
        }
        if (!db.objectStoreNames.contains('textAttachments')) {
          db.createObjectStore('textAttachments', { keyPath: 'attachmentKey' });
        }
        if (!db.objectStoreNames.contains('journalRanks')) {
          db.createObjectStore('journalRanks', { keyPath: 'publicationName' });
        }
        if (!db.objectStoreNames.contains('customFigures')) {
          const figStore = db.createObjectStore('customFigures', { keyPath: 'id' });
          figStore.createIndex('by-attachment', 'attachmentKey');
        }
      },
    });
  }
  return dbPromise;
}

export async function loadSettings(): Promise<AppSettings> {
  const db = await getDb();
  const saved = await db.get('settings', 'app');
  if (!saved) return structuredClone(DEFAULT_SETTINGS);
  const mergedAi = { ...DEFAULT_SETTINGS.ai, ...saved.ai };
  // Smoothly migrate ONLY truly legacy settings that predate `providers` array;
  // an explicit empty `providers: []` (user cleared all) must be preserved!
  if (!Array.isArray(saved.ai?.providers)) {
    const legacyUrl = saved.ai?.baseUrl || DEFAULT_SETTINGS.ai.baseUrl;
    const legacyKey = saved.ai?.apiKey || '';
    const legacyModel = saved.ai?.model || DEFAULT_SETTINGS.ai.model;
    const migratedProviders = structuredClone(DEFAULT_SETTINGS.ai.providers);
    const matched = migratedProviders.find((p) => p.baseUrl === legacyUrl);
    if (matched) {
      if (legacyKey) matched.apiKey = legacyKey;
      if (legacyModel && !matched.models.includes(legacyModel)) {
        matched.models.unshift(legacyModel);
      }
      mergedAi.providers = migratedProviders;
      mergedAi.defaultProviderId = matched.id;
      mergedAi.defaultModel = legacyModel || matched.models[0];
    } else if (legacyUrl) {
      const customId = 'custom_migrated';
      mergedAi.providers = [
        {
          id: customId,
          name: '默认供应商',
          baseUrl: legacyUrl,
          apiKey: legacyKey,
          models: [legacyModel || 'gpt-4o-mini'],
        },
        ...migratedProviders,
      ];
      mergedAi.defaultProviderId = customId;
      mergedAi.defaultModel = legacyModel || 'gpt-4o-mini';
    }
  }

  const rawDelay = Number(saved.translator?.selectionTranslateDelayMs);
  const safeDelay =
    Number.isFinite(rawDelay) && rawDelay >= 150 && rawDelay <= 5000
      ? Math.round(rawDelay)
      : DEFAULT_SETTINGS.translator.selectionTranslateDelayMs;

  const rawTransFontSize = Number(saved.translator?.resultFontSize);
  const safeTransFontSize =
    Number.isFinite(rawTransFontSize) && rawTransFontSize >= 11 && rawTransFontSize <= 24
      ? Math.round(rawTransFontSize)
      : DEFAULT_SETTINGS.translator.resultFontSize;

  return {
    zotero: { ...DEFAULT_SETTINGS.zotero, ...saved.zotero },
    webdav: { ...DEFAULT_SETTINGS.webdav, ...saved.webdav },
    easyscholar: { ...DEFAULT_SETTINGS.easyscholar, ...saved.easyscholar },
    translator: {
      ...DEFAULT_SETTINGS.translator,
      ...saved.translator,
      selectionTranslateDelayMs: safeDelay,
      resultFontSize: safeTransFontSize,
    },
    ai: mergedAi,
    reader: {
      ...DEFAULT_SETTINGS.reader,
      ...saved.reader,
      penConfig: {
        ...DEFAULT_SETTINGS.reader.penConfig,
        ...(saved.reader?.penConfig || {}),
      },
      customInkColors: Array.isArray(saved.reader?.customInkColors)
        ? saved.reader.customInkColors.slice(0, 3)
        : [],
    },
  };
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const db = await getDb();
  await db.put('settings', settings, 'app');
}

export async function getAllCollections(): Promise<ZoteroCollection[]> {
  const db = await getDb();
  return db.getAll('collections');
}

export async function putCollections(cols: ZoteroCollection[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('collections', 'readwrite');
  for (const col of cols) {
    await tx.store.put(col);
  }
  await tx.done;
}

export async function deleteCollectionLocal(key: string): Promise<void> {
  const db = await getDb();
  await db.delete('collections', key);
}

export async function getAllItems(): Promise<ZoteroItem[]> {
  const db = await getDb();
  return db.getAll('items');
}

export async function putItems(items: ZoteroItem[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('items', 'readwrite');
  for (const item of items) {
    await tx.store.put(item);
  }
  await tx.done;
}

export async function deleteItemLocal(key: string): Promise<void> {
  const db = await getDb();
  await db.delete('items', key);
}

export async function getCachedPdf(attachmentKey: string): Promise<PdfBlobRecord | undefined> {
  const db = await getDb();
  return db.get('pdfBlobs', attachmentKey);
}

export async function saveCachedPdf(
  attachmentKey: string,
  filename: string,
  data: ArrayBuffer,
): Promise<void> {
  const db = await getDb();
  await db.put('pdfBlobs', {
    attachmentKey,
    filename,
    data,
    updatedAt: Date.now(),
  });
}

export async function listCachedPdfKeys(): Promise<Set<string>> {
  const db = await getDb();
  const keys = await db.getAllKeys('pdfBlobs');
  return new Set(keys);
}

export async function getAnnotationsByAttachment(attachmentKey: string): Promise<PaperAnnotation[]> {
  const db = await getDb();
  return db.getAllFromIndex('annotations', 'by-attachment', attachmentKey);
}

export async function getAllAnnotations(): Promise<PaperAnnotation[]> {
  const db = await getDb();
  return db.getAll('annotations');
}

export async function putAnnotation(annotation: PaperAnnotation): Promise<void> {
  const db = await getDb();
  await db.put('annotations', annotation);
}

export async function deleteAnnotationLocal(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('annotations', id);
}

export async function getAllNotes(): Promise<PaperNote[]> {
  const db = await getDb();
  const list = await db.getAll('notes');
  return list.map((n) => ({
    ...n,
    authorType: n.authorType === 'ai' ? 'ai' : 'user',
  }));
}

export async function getNotesByParent(parentItemKey: string): Promise<PaperNote[]> {
  const db = await getDb();
  const list = await db.getAllFromIndex('notes', 'by-parent', parentItemKey);
  return list.map((n) => ({
    ...n,
    authorType: n.authorType === 'ai' ? 'ai' : 'user',
  }));
}

export async function putNote(note: PaperNote): Promise<void> {
  const db = await getDb();
  await db.put('notes', note);
}

export async function deleteNoteLocal(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('notes', id);
}

export async function getChatHistory(paperKey: string): Promise<ChatMessage[]> {
  const db = await getDb();
  const rec = await db.get('chats', paperKey);
  return rec?.messages || [];
}

export async function saveChatHistory(paperKey: string, messages: ChatMessage[]): Promise<void> {
  const db = await getDb();
  await db.put('chats', {
    paperKey,
    messages,
    updatedAt: Date.now(),
  });
}

export function createEmptyChatSession(title = '新对话'): ChatSession {
  const now = Date.now();
  return {
    id: `sess_${now}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function deriveSessionTitle(messages: ChatMessage[], fallback = '新对话'): string {
  const firstUser = messages.find((m) => m.role === 'user');
  if (!firstUser) return fallback;
  const raw = (firstUser.content || firstUser.quote || firstUser.image?.label || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return fallback;
  return raw.length > 18 ? `${raw.slice(0, 18)}…` : raw;
}

export async function getChatSessions(
  historyKey: string,
): Promise<{ sessions: ChatSession[]; activeSessionId: string }> {
  const db = await getDb();
  const existing = await db.get('chatSessions', historyKey);
  if (existing && Array.isArray(existing.sessions) && existing.sessions.length > 0) {
    const validActive = existing.sessions.some((s) => s.id === existing.activeSessionId)
      ? existing.activeSessionId
      : existing.sessions[0].id;
    return { sessions: existing.sessions, activeSessionId: validActive };
  }

  // Smoothly migrate previous single-thread chat history for this PDF version into Session 1
  const legacy = await db.get('chats', historyKey);
  if (legacy && Array.isArray(legacy.messages) && legacy.messages.length > 0) {
    const migrated: ChatSession = {
      id: `sess_migrated_${legacy.updatedAt || Date.now()}`,
      title: deriveSessionTitle(legacy.messages, '默认对话'),
      messages: legacy.messages,
      createdAt: legacy.messages[0]?.createdAt || legacy.updatedAt || Date.now(),
      updatedAt: legacy.updatedAt || Date.now(),
    };
    await db.put('chatSessions', {
      historyKey,
      activeSessionId: migrated.id,
      sessions: [migrated],
      updatedAt: Date.now(),
    });
    return { sessions: [migrated], activeSessionId: migrated.id };
  }

  const fresh = createEmptyChatSession('新对话');
  return { sessions: [fresh], activeSessionId: fresh.id };
}

export async function saveChatSessions(
  historyKey: string,
  sessions: ChatSession[],
  activeSessionId: string,
): Promise<void> {
  const db = await getDb();
  const safeSessions = sessions.length > 0 ? sessions : [createEmptyChatSession('新对话')];
  const validActive = safeSessions.some((s) => s.id === activeSessionId)
    ? activeSessionId
    : safeSessions[0].id;
  await db.put('chatSessions', {
    historyKey,
    activeSessionId: validActive,
    sessions: safeSessions,
    updatedAt: Date.now(),
  });
}

export async function getPageTranslationCache(
  paperKey: string,
  pageIndex: number,
): Promise<BilingualParagraph[] | undefined> {
  const db = await getDb();
  const rec = await db.get('translations', `${paperKey}_p${pageIndex}`);
  return rec?.paragraphs;
}

export async function savePageTranslationCache(
  paperKey: string,
  pageIndex: number,
  paragraphs: BilingualParagraph[],
): Promise<void> {
  const db = await getDb();
  await db.put('translations', {
    cacheKey: `${paperKey}_p${pageIndex}`,
    paperKey,
    pageIndex,
    paragraphs,
    updatedAt: Date.now(),
  });
}

export async function getAllReadingProgress(): Promise<ReadingProgress[]> {
  const db = await getDb();
  return db.getAll('readingProgress');
}

export async function getReadingProgress(attachmentKey: string): Promise<ReadingProgress | undefined> {
  const db = await getDb();
  return db.get('readingProgress', attachmentKey);
}

export async function saveReadingProgress(progress: ReadingProgress): Promise<void> {
  const db = await getDb();
  await db.put('readingProgress', progress);
}

export async function getCachedTextAttachment(
  attachmentKey: string,
): Promise<TextAttachmentRecord | undefined> {
  const db = await getDb();
  return db.get('textAttachments', attachmentKey);
}

export async function saveCachedTextAttachment(
  attachmentKey: string,
  filename: string,
  content: string,
): Promise<void> {
  const db = await getDb();
  await db.put('textAttachments', {
    attachmentKey,
    filename,
    content,
    updatedAt: Date.now(),
  });
}

export async function deleteTextAttachmentCache(attachmentKey: string): Promise<void> {
  const db = await getDb();
  await db.delete('textAttachments', attachmentKey);
}

// === Individual & Global Cache Management ===

export async function deleteCachedPdf(attachmentKey: string): Promise<void> {
  const db = await getDb();
  await db.delete('pdfBlobs', attachmentKey);
  await db.delete('readingIndexes', attachmentKey);
}

export async function clearAllCachedPdfs(): Promise<void> {
  const db = await getDb();
  await db.clear('pdfBlobs');
  await db.clear('readingIndexes');
}

export async function clearAllTranslationCaches(): Promise<void> {
  const db = await getDb();
  await db.clear('translations');
  await db.clear('textAttachments');
}

export async function clearAllJournalRankCaches(): Promise<void> {
  const db = await getDb();
  await db.clear('journalRanks');
}

export interface LocalCacheStats {
  pdfCount: number;
  pdfTotalBytes: number;
  translationCount: number;
  textCacheCount: number;
  journalRankCount: number;
}

export async function getLocalCacheStats(): Promise<LocalCacheStats> {
  const db = await getDb();
  const [pdfs, transKeys, textKeys, rankKeys] = await Promise.all([
    db.getAll('pdfBlobs'),
    db.getAllKeys('translations'),
    db.getAllKeys('textAttachments'),
    db.getAllKeys('journalRanks'),
  ]);
  let pdfTotalBytes = 0;
  for (const p of pdfs) {
    pdfTotalBytes += p.data?.byteLength || 0;
  }
  return {
    pdfCount: pdfs.length,
    pdfTotalBytes,
    translationCount: transKeys.length,
    textCacheCount: textKeys.length,
    journalRankCount: rankKeys.length,
  };
}

// === EasyScholar Journal Rank Cache ===

export async function getAllJournalRanks(): Promise<JournalRankInfo[]> {
  const db = await getDb();
  return db.getAll('journalRanks');
}

export async function putJournalRank(rank: JournalRankInfo): Promise<void> {
  const db = await getDb();
  await db.put('journalRanks', rank);
}

// === Custom Manually-Captured Figures & Tables ===

export async function getCustomFiguresByAttachment(
  attachmentKey: string,
): Promise<PdfFigureItem[]> {
  const db = await getDb();
  return db.getAllFromIndex('customFigures', 'by-attachment', attachmentKey);
}

export async function putCustomFigure(fig: PdfFigureItem): Promise<void> {
  const db = await getDb();
  await db.put('customFigures', fig);
}

export async function deleteCustomFigure(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('customFigures', id);
}

export async function clearZoteroCache(): Promise<void> {
  const db = await getDb();
  const items = await db.getAll('items');
  const tx = db.transaction(['collections', 'items', 'annotations', 'notes'], 'readwrite');
  await tx.objectStore('collections').clear();
  for (const item of items) {
    if (!item.isLocalOnly) {
      await tx.objectStore('items').delete(item.key);
    }
  }
  await tx.done;
}

// === Full Local Configuration & Data Backup / Restore ===

function stripSecretsFromSettings(settings: AppSettings): AppSettings {
  const copy = structuredClone(settings);
  copy.zotero.apiKey = '';
  copy.webdav.password = '';
  copy.easyscholar.secretKey = '';
  copy.translator.niutransKey = '';
  copy.translator.deeplKey = '';
  copy.translator.caiyunToken = '';
  copy.ai.apiKey = '';
  copy.ai.providers = copy.ai.providers.map((p) => ({ ...p, apiKey: '' }));
  return copy;
}

export async function exportLocalBackup(options?: {
  includeSecrets?: boolean;
}): Promise<ZotInkBackupPayload> {
  const includeSecrets = options?.includeSecrets !== false;
  const db = await getDb();
  const [
    rawSettings,
    notes,
    annotations,
    readingProgress,
    chatSessions,
    customFigures,
    allItems,
    journalRanks,
  ] = await Promise.all([
    loadSettings(),
    getAllNotes(),
    db.getAll('annotations'),
    db.getAll('readingProgress'),
    db.getAll('chatSessions'),
    db.getAll('customFigures'),
    db.getAll('items'),
    db.getAll('journalRanks'),
  ]);

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    appVersion: APP_VERSION_NAME,
    includesSecrets: includeSecrets,
    settings: includeSecrets ? rawSettings : stripSecretsFromSettings(rawSettings),
    notes,
    annotations,
    readingProgress,
    chatSessions,
    customFigures,
    localItems: allItems.filter((it) => Boolean(it.isLocalOnly)),
    journalRanks,
  };
}

export interface BackupRestoreResult {
  settingsRestored: boolean;
  notes: number;
  annotations: number;
  readingProgress: number;
  chatSessions: number;
  customFigures: number;
  localItems: number;
  journalRanks: number;
}

export async function importLocalBackup(
  payload: unknown,
  mode: 'merge' | 'overwrite' = 'merge',
): Promise<BackupRestoreResult> {
  if (!payload || typeof payload !== 'object') {
    throw new Error('备份文件格式无效：不是合法的 JSON 对象');
  }
  const data = payload as Partial<ZotInkBackupPayload>;
  if (data.schemaVersion !== 1) {
    throw new Error('不支持的备份文件版本（仅支持 schemaVersion: 1）');
  }

  const db = await getDb();
  let settingsRestored = false;

  if (data.settings && typeof data.settings === 'object') {
    if (mode === 'merge' && data.includesSecrets === false) {
      // Preserve existing local secrets when importing a sanitized backup in merge mode
      const cur = await loadSettings();
      const next = structuredClone(data.settings);
      if (!next.zotero.apiKey) next.zotero.apiKey = cur.zotero.apiKey;
      if (!next.webdav.password) next.webdav.password = cur.webdav.password;
      if (!next.easyscholar.secretKey) next.easyscholar.secretKey = cur.easyscholar.secretKey;
      if (!next.translator.niutransKey) next.translator.niutransKey = cur.translator.niutransKey;
      if (!next.translator.deeplKey) next.translator.deeplKey = cur.translator.deeplKey;
      if (!next.translator.caiyunToken) next.translator.caiyunToken = cur.translator.caiyunToken;
      if (!next.ai.apiKey) next.ai.apiKey = cur.ai.apiKey;
      const curProvKeys = new Map(cur.ai.providers.map((p) => [p.id, p.apiKey]));
      next.ai.providers = (next.ai.providers || []).map((p) => ({
        ...p,
        apiKey: p.apiKey || curProvKeys.get(p.id) || '',
      }));
      await saveSettings(next);
    } else {
      await saveSettings(data.settings);
    }
    settingsRestored = true;
  }

  const tx = db.transaction(
    ['notes', 'annotations', 'readingProgress', 'chatSessions', 'customFigures', 'items', 'journalRanks'],
    'readwrite',
  );

  if (mode === 'overwrite') {
    await Promise.all([
      tx.objectStore('notes').clear(),
      tx.objectStore('annotations').clear(),
      tx.objectStore('readingProgress').clear(),
      tx.objectStore('chatSessions').clear(),
      tx.objectStore('customFigures').clear(),
      tx.objectStore('journalRanks').clear(),
    ]);
  }

  const notesArr = Array.isArray(data.notes) ? data.notes : [];
  for (const n of notesArr) {
    if (n && n.id && n.parentItemKey) await tx.objectStore('notes').put(n);
  }

  const annsArr = Array.isArray(data.annotations) ? data.annotations : [];
  for (const a of annsArr) {
    if (a && a.id && a.attachmentKey) await tx.objectStore('annotations').put(a);
  }

  const progArr = Array.isArray(data.readingProgress) ? data.readingProgress : [];
  for (const p of progArr) {
    if (p && p.attachmentKey) await tx.objectStore('readingProgress').put(p);
  }

  const chatsArr = Array.isArray(data.chatSessions) ? data.chatSessions : [];
  for (const c of chatsArr) {
    if (c && c.historyKey && Array.isArray(c.sessions)) await tx.objectStore('chatSessions').put(c);
  }

  const figsArr = Array.isArray(data.customFigures) ? data.customFigures : [];
  for (const f of figsArr) {
    if (f && f.id) await tx.objectStore('customFigures').put(f);
  }

  const localItemsArr = Array.isArray(data.localItems) ? data.localItems : [];
  for (const it of localItemsArr) {
    if (it && it.key) await tx.objectStore('items').put(it);
  }

  const ranksArr = Array.isArray(data.journalRanks) ? data.journalRanks : [];
  for (const r of ranksArr) {
    if (r && r.publicationName) await tx.objectStore('journalRanks').put(r);
  }

  await tx.done;

  return {
    settingsRestored,
    notes: notesArr.length,
    annotations: annsArr.length,
    readingProgress: progArr.length,
    chatSessions: chatsArr.length,
    customFigures: figsArr.length,
    localItems: localItemsArr.length,
    journalRanks: ranksArr.length,
  };
}
