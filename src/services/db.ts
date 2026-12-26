import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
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
  version?: number;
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
  recovery: { key: string; value: ZotInkBackupPayload };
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
    dbPromise = openDB<ZotInkDB>('zotink-reader-db', 6, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('recovery')) db.createObjectStore('recovery');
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
  return normalizeSettings(saved);
}

function normalizeSettings(saved?: AppSettings): AppSettings {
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
  const current = await db.get('settings', 'app');
  if (current?.zotero.userId && settings.zotero.userId !== current.zotero.userId) {
    await switchAccount(normalizeSettings(current), settings);
    return;
  }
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

// Apply only the upload receipt to the latest draft. An editor can keep
// changing content (or delete the note) while a network request is pending.
export function mergeNoteReceipt(current: PaperNote, sent: PaperNote, saved: PaperNote): PaperNote {
  if (current.syncStatus === 'pending_delete') return current;
  const changed = current.markdown !== sent.markdown || current.title !== sent.title;
  return {
    ...current,
    zoteroKey: saved.zoteroKey,
    zoteroVersion: saved.zoteroVersion,
    splitGroupId: saved.splitGroupId,
    continuationKeys: saved.continuationKeys,
    html: saved.html,
    deleteConflict: undefined,
    syncStatus: changed ? 'pending_update' : 'synced',
    updatedAt: changed ? current.updatedAt : saved.updatedAt,
  };
}

export async function updateStoredNote(
  id: string,
  update: (current: PaperNote | undefined) => PaperNote | undefined,
) {
  const db = await getDb();
  const tx = db.transaction('notes', 'readwrite');
  const next = update(await tx.store.get(id));
  if (next) await tx.store.put(next);
  await tx.done;
  return next;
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
  version?: number,
): Promise<void> {
  const db = await getDb();
  await db.put('textAttachments', {
    attachmentKey,
    filename,
    version,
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
  const includeSecrets = options?.includeSecrets === true;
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

function matchesShape(value: unknown, template: unknown, allowMissing = false): boolean {
  if (Array.isArray(template)) return Array.isArray(value);
  if (template && typeof template === 'object') {
    return !!value && typeof value === 'object' && !Array.isArray(value) && Object.entries(template).every(
      ([key, example]) => (allowMissing && !(key in value)) || matchesShape(Reflect.get(value, key), example, allowMissing),
    );
  }
  return typeof value === typeof template && (typeof value !== 'number' || Number.isFinite(value));
}

function validateBackup(payload: unknown): asserts payload is ZotInkBackupPayload {
  const data = payload as ZotInkBackupPayload;
  if (data?.schemaVersion !== 1 || typeof data.includesSecrets !== 'boolean' ||
      !Number.isFinite(Date.parse(data.exportedAt)) || typeof data.appVersion !== 'string' ||
      !data.settings?.zotero || !data.settings.reader || !Object.keys(data.settings.zotero).length ||
      !matchesShape(data.settings, DEFAULT_SETTINGS, true) ||
      (data.settings.ai?.providers && !data.settings.ai.providers.every(p =>
        matchesShape(p, DEFAULT_SETTINGS.ai.providers[0]) && p.models.every(model => typeof model === 'string'))) ||
      (data.settings.reader.customInkColors && !data.settings.reader.customInkColors.every(c => typeof c === 'string'))) {
    throw new Error('备份版本或设置无效，请选择完整的 ZotInk JSON 备份');
  }
  function check<T>(name: string, rows: T[], key: keyof T, valid: (row: T) => boolean) {
    if (!Array.isArray(rows)) throw new Error('备份缺少数据表 ' + name);
    const seen = new Set<unknown>();
    for (const row of rows) {
      const id = row?.[key];
      if (typeof id !== 'string' || !id.trim() || seen.has(id) || !valid(row)) {
        throw new Error('备份中有无效或重复记录，所在表为 ' + name);
      }
      seen.add(id);
    }
  }
  const hasText = (v: unknown) => typeof v === 'string' && !!v.trim();
  const validSync = (row: PaperNote | PaperAnnotation) =>
    ['pending_create', 'pending_update', 'pending_delete', 'synced'].includes(row.syncStatus)
    && Number.isFinite(row.updatedAt);
  check('notes', data.notes, 'id', n => validSync(n) && hasText(n.parentItemKey)
    && typeof n.markdown === 'string' && typeof n.title === 'string'
    && (!n.continuationKeys || (Array.isArray(n.continuationKeys)
      && n.continuationKeys.every(part => hasText(part?.key) && Number.isInteger(part.version)))));
  check('annotations', data.annotations, 'id', a => validSync(a) && hasText(a.attachmentKey)
    && Number.isInteger(a.position?.pageIndex) && Number.isInteger(a.pageIndex) && hasText(a.type));
  check('readingProgress', data.readingProgress, 'attachmentKey', r =>
    hasText(r.paperKey) && Number.isFinite(r.percent) && Number.isInteger(r.currentPage)
    && Number.isInteger(r.totalPages) && Number.isFinite(r.updatedAt));
  check('chatSessions', data.chatSessions, 'historyKey', c => Array.isArray(c.sessions)
    && c.sessions.every(s => hasText(s?.id) && Array.isArray(s.messages)
      && s.messages.every(m => typeof m?.content === 'string')));
  check('customFigures', data.customFigures, 'id', f => Number.isInteger(f.pageNumber) && hasText(f.kind));
  check('localItems', data.localItems, 'key', i => i.isLocalOnly === true && hasText(i.itemType)
    && typeof i.title === 'string' && Array.isArray(i.collections) && Array.isArray(i.tags));
  check('journalRanks', data.journalRanks, 'publicationName', r => Number.isFinite(r.updatedAt));
}

const dataStores = ['notes', 'annotations', 'readingProgress', 'chatSessions', 'customFigures', 'journalRanks'] as const;
const restoreStores = [...dataStores, 'items', 'collections', 'textAttachments', 'pdfBlobs', 'readingIndexes',
  'translations', 'chats', 'settings', 'recovery'] as const;
type RestoreTransaction = IDBPTransaction<ZotInkDB, typeof restoreStores, 'readwrite'>;

async function clearRemoteCache(tx: RestoreTransaction, accountChanged: boolean) {
  const items = tx.objectStore('items');
  for (const item of await items.getAll()) {
    if (!item.isLocalOnly) await items.delete(item.key);
  }
  await tx.objectStore('collections').clear();
  await tx.objectStore('textAttachments').clear();
  if (accountChanged) {
    for (const name of ['pdfBlobs', 'readingIndexes', 'translations'] as const) {
      const store = tx.objectStore(name);
      for (const key of await store.getAllKeys()) {
        if (!key.startsWith('local_')) await store.delete(key);
      }
    }
  }
}

function resetCursor(settings: AppSettings) {
  settings.zotero.lastLibraryVersion = 0;
  delete settings.zotero.lastSyncedAt;
  delete settings.zotero.pendingSplitGroups;
}

// Restoring a file must never authorize a future DELETE, even for the same account.
export function cancelPendingDelete(note: PaperNote): PaperNote {
  return { ...note, syncStatus: note.zoteroKey ? 'pending_update' : 'pending_create',
    deleteConflict: true, deleteLinkedAttachment: undefined, deleteUserId: undefined, deleteWebDav: undefined };
}

function pauseRestoredDeletes(data: ZotInkBackupPayload) {
  data.notes = data.notes.map(note => note.syncStatus === 'pending_delete' ? cancelPendingDelete(note) : note);
  for (const ann of data.annotations) {
    if (ann.syncStatus === 'pending_delete') {
      ann.syncStatus = 'synced';
      delete ann.deleteUserId;
    }
  }
}

async function snapshot(tx: RestoreTransaction, settings: AppSettings): Promise<ZotInkBackupPayload> {
  return {
    schemaVersion: 1, appVersion: APP_VERSION_NAME, exportedAt: new Date().toISOString(),
    includesSecrets: true, settings,
    localItems: (await tx.objectStore('items').getAll()).filter(item => item.isLocalOnly),
    notes: await tx.objectStore('notes').getAll(),
    annotations: await tx.objectStore('annotations').getAll(),
    readingProgress: await tx.objectStore('readingProgress').getAll(),
    chatSessions: await tx.objectStore('chatSessions').getAll(),
    customFigures: await tx.objectStore('customFigures').getAll(),
    journalRanks: await tx.objectStore('journalRanks').getAll(),
  };
}

// Keep drafts for each account while sharing locally imported PDFs and their notes.
async function switchAccount(current: AppSettings, next: AppSettings) {
  const tx = (await getDb()).transaction(restoreStores, 'readwrite');
  try {
    const saved = await tx.objectStore('settings').get('app');
    if (saved?.zotero.userId !== current.zotero.userId) throw new Error('账号已变化，请重新打开设置');
    const archive = await snapshot(tx, stripSecretsFromSettings(current));
    archive.includesSecrets = false;
    archive.localItems = [];
    archive.journalRanks = [];
    archive.notes = archive.notes.filter(n => !n.parentItemKey.startsWith('local_'));
    archive.annotations = archive.annotations.filter(a => !a.attachmentKey.startsWith('local_'));
    archive.readingProgress = archive.readingProgress.filter(r => !r.paperKey.startsWith('local_'));
    archive.chatSessions = archive.chatSessions.filter(c => !c.historyKey.startsWith('local_'));
    archive.customFigures = archive.customFigures.filter(f => !f.attachmentKey?.startsWith('local_'));
    const recovery = tx.objectStore('recovery');
    await recovery.put(archive, 'account:' + current.zotero.userId);
    const incoming = await recovery.get('account:' + next.zotero.userId);
    if (incoming) {
      pauseRestoredDeletes(incoming);
      await recovery.delete('account:' + next.zotero.userId);
    }
    for (const name of dataStores) {
      const store = tx.objectStore(name);
      for (const record of archive[name]) await store.delete(String(Reflect.get(record, String(store.keyPath))));
      for (const record of incoming?.[name] ?? []) await store.put(record);
    }
    await clearRemoteCache(tx, true);
    resetCursor(next);
    await tx.objectStore('settings').put(next, 'app');
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => {});
    throw error;
  }
}

export async function importLocalBackup(
  payload: unknown,
  mode: 'merge' | 'overwrite' = 'merge',
): Promise<BackupRestoreResult> {
  validateBackup(payload);
  const data = structuredClone(payload);
  data.settings = normalizeSettings(data.settings);
  pauseRestoredDeletes(data);
  const db = await getDb();
  const current = await loadSettings();
  const next = data.includesSecrets ? data.settings : stripSecretsFromSettings(data.settings);
  const accountChanged = current.zotero.userId !== next.zotero.userId;
  if (mode === 'merge' && current.zotero.userId && accountChanged) {
    throw new Error('备份与本机 Zotero 账号不一致，不能合并。请切换至对应账号，或选择覆盖恢复并保留快照。');
  }
  // Backup files contain local items only. A cursor from another device would
  // skip all unchanged papers on the first download.
  resetCursor(next);
  if (mode === 'merge' && !data.includesSecrets) {
    if (next.zotero.userId === current.zotero.userId) {
      next.zotero.apiKey = current.zotero.apiKey;
    }
    if (next.webdav.url === current.webdav.url && next.webdav.username === current.webdav.username) {
      next.webdav.password = current.webdav.password;
    }
    next.easyscholar.secretKey = current.easyscholar.secretKey;
    next.translator.niutransKey = current.translator.niutransKey;
    if (next.translator.deeplEndpoint === current.translator.deeplEndpoint) {
      next.translator.deeplKey = current.translator.deeplKey;
    }
    next.translator.caiyunToken = current.translator.caiyunToken;
    if (next.ai.baseUrl === current.ai.baseUrl) next.ai.apiKey = current.ai.apiKey;
    for (const provider of next.ai.providers) {
      const local = current.ai.providers.find(p => p.id === provider.id && p.baseUrl === provider.baseUrl);
      provider.apiKey = local?.apiKey || '';
    }
  }

  const tx = db.transaction(restoreStores, 'readwrite');
  try {
    const items = tx.objectStore('items');
    const stored = normalizeSettings(await tx.objectStore('settings').get('app'));
    if (stored.zotero.userId !== current.zotero.userId || stored.zotero.apiKey !== current.zotero.apiKey) {
      throw new Error('恢复期间账号已变化，请重新核对');
    }
    if (mode === 'overwrite') {
      const recovery = await snapshot(tx, stored);
      await tx.objectStore('recovery').put(recovery, 'beforeRestore');
      for (const name of dataStores) await tx.objectStore(name).clear();
      for (const item of recovery.localItems) await items.delete(item.key);
      // Check collisions before removing the old remote metadata.
      for (const item of data.localItems) {
        if (await items.getKey(item.key)) throw new Error('本地条目与 Zotero 条目编号冲突');
      }
      await clearRemoteCache(tx, accountChanged);
    }
    await tx.objectStore('settings').put(next, 'app');
    for (const name of dataStores) {
      const store = tx.objectStore(name);
      for (const record of data[name]) {
        const key = String(Reflect.get(record, String(store.keyPath)));
        const local = mode === 'merge' ? await store.get(key) : undefined;
        if (local && 'syncStatus' in local && local.syncStatus !== 'synced') continue;
        if (local && 'updatedAt' in local && 'updatedAt' in record && local.updatedAt > record.updatedAt) continue;
        await store.put(record);
      }
    }
    for (const item of data.localItems) {
      const existing = await items.get(item.key);
      if (existing && !existing.isLocalOnly) throw new Error('本地条目与 Zotero 条目编号冲突');
      if (!existing) await items.put(item);
    }
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted by IndexedDB */ }
    await tx.done.catch(() => {});
    throw error;
  }
  return {
    settingsRestored: true,
    notes: data.notes.length, annotations: data.annotations.length,
    readingProgress: data.readingProgress.length, chatSessions: data.chatSessions.length,
    customFigures: data.customFigures.length, localItems: data.localItems.length,
    journalRanks: data.journalRanks.length,
  };
}

export async function hasRestoreSnapshot() {
  return (await getDb()).count('recovery', 'beforeRestore').then(count => count > 0);
}

export async function getRestoreSnapshot() {
  return (await getDb()).get('recovery', 'beforeRestore');
}
