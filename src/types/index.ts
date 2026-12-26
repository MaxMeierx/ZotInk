export interface ZoteroSettings {
  apiKey: string;
  userId: string;
  username: string;
  syncMode: 'manual' | 'auto';
  syncReadingProgressToExtra: boolean;
  lastLibraryVersion: number;
  lastSyncedAt?: number;
  pendingSplitGroups?: { parent: string; group: string }[];
}

export interface WebDavSettings {
  enabled: boolean;
  url: string;
  username: string;
  password: string;
}

export type TranslatorEngine =
  | 'bing'
  | 'google'
  | 'niutrans'
  | 'deepl'
  | 'caiyun'
  | 'custom'
  | 'ai';

export interface TranslatorSettings {
  engine: TranslatorEngine;
  autoTranslateOnSelect: boolean;
  /** Idle delay (ms) after selecting text before triggering translation & floating popup */
  selectionTranslateDelayMs: number;
  /** Shared font size (px) for translated output text in both sidebar and floating popups */
  resultFontSize: number;
  targetLang: string;
  niutransKey: string;
  deeplKey: string;
  deeplEndpoint: string;
  caiyunToken: string;
  customUrl: string;
}

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high';

export interface AiProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
  /** Models verified or marked as VL (vision/multimodal) capable — required for screenshot OCR */
  visionModels?: string[];
  contextWindows?: Record<string, number>;
}

export interface AiSettings {
  providers: AiProviderConfig[];
  defaultProviderId: string;
  defaultModel: string;
  reasoningEffort: ReasoningEffort;
  /** Legacy fields kept optional for smooth migration */
  baseUrl: string;
  apiKey: string;
  model: string;
  targetLang: string;
  systemPrompt: string;
  preferredVision?: string;
}

export type ReadingTheme = 'light' | 'sepia' | 'green' | 'dark';

export interface EasyScholarSettings {
  secretKey: string;
  autoQuery: boolean;
}

export interface JournalRankInfo {
  publicationName: string;
  sciif?: string;
  scif5?: string;
  sci?: string;
  sciUp?: string;
  sciUpTop?: string;
  sciUpSmall?: string;
  sciBase?: string;
  jci?: string;
  eii?: string;
  esi?: string;
  cpu?: string;
  ccf?: string;
  pku?: string;
  cssci?: string;
  cscd?: string;
  xr?: string;
  xrTop?: string;
  xrSmall?: string;
  raw?: Record<string, string>;
  updatedAt: number;
}

export type UiThemeMode = 'light' | 'warm' | 'dark';
export type UiAccentColor = 'blue' | 'indigo' | 'emerald' | 'amber' | 'rose' | 'slate';

export interface PenPressureConfig {
  /** Pressure thickness contrast multiplier (0.2 ~ 1.8) */
  pressureStrength: number;
  /** Stroke jitter smoothing factor (0.0 ~ 0.9) */
  smoothing: number;
  /** Start/end stroke taper intensity (0.0 ~ 1.0) */
  taper: number;
  /** Ink opacity (0.3 ~ 1.0) */
  opacity: number;
}

export interface ReaderSettings {
  penOnlyInk: boolean;
  pressureSensitivity: boolean;
  penConfig: PenPressureConfig;
  defaultScale: number;
  autoSyncAnnotations: boolean;
  theme: ReadingTheme;
  uiTheme: UiThemeMode;
  uiAccent: UiAccentColor;
  inkColor: string;
  /** Up to 3 user-defined custom ink hex colors */
  customInkColors: string[];
  inkWidth: number;
  /** Optional user-defined custom stroke width (px at 100% zoom / PDF pt) */
  customInkWidth: number;
  markerColor: string;
  markerWidth: number;
  highlightColor: string;
  noteColor: string;
  textColor: string;
  textFontSize: number;
}

export interface AppSettings {
  zotero: ZoteroSettings;
  webdav: WebDavSettings;
  easyscholar: EasyScholarSettings;
  translator: TranslatorSettings;
  ai: AiSettings;
  reader: ReaderSettings;
}

export interface ZoteroCollection {
  key: string;
  name: string;
  parentCollection?: string | false;
  version: number;
}

export interface ZoteroCreator {
  creatorType?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
}

export interface JournalBadge {
  label: string;
  kind: 'if' | 'cas' | 'jcr' | 'ccf' | 'index';
}

export type ReadingStatus = 'unread' | 'reading' | 'read';

export interface ReadingProgress {
  attachmentKey: string;
  paperKey: string;
  currentPage: number; // 1-based (0 if only status known)
  totalPages: number; // 0 if unknown (e.g. inferred from Zotero annotations before opening PDF)
  percent: number; // 0..100
  status?: ReadingStatus;
  source?: 'local' | 'zotero_extra' | 'annotations' | 'manual_status';
  annotationCount?: number;
  updatedAt: number;
}

export type FigureKind = 'figure' | 'table' | 'excerpt' | 'custom';

export interface PdfFigureItem {
  id: string;
  attachmentKey?: string;
  kind: FigureKind;
  /** Supports multiple categories simultaneously (e.g. ['figure', 'excerpt']) */
  kinds?: FigureKind[];
  label: string;
  caption: string;
  pageNumber: number; // 1-based
  /** Normalized Y (0=top, 1=bottom) for cropping preview */
  yRatio: number;
  previewDataUrl?: string;
  isManual?: boolean;
  createdAt?: number;
}

export interface ZoteroItem {
  key: string;
  version: number;
  itemType: string;
  parentItem?: string;
  title: string;
  titleTranslation?: string;
  creators: ZoteroCreator[];
  date: string;
  publicationTitle: string;
  journalAbbreviation?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  doi?: string;
  url?: string;
  issn?: string;
  language?: string;
  callNumber?: string;
  extra?: string;
  abstractNote: string;
  tags: string[];
  collections: string[];
  filename?: string;
  contentType?: string;
  linkMode?: string;
  note?: string;
  pdfAttachmentKey?: string;
  isLocalOnly?: boolean;
  dateModified?: string;
  rawData?: Record<string, unknown>;
}

export interface AnnotationPosition {
  pageIndex: number;
  /** PDF coordinate rects: [x1, y1, x2, y2] with origin at bottom-left */
  rects?: number[][];
  /** Zotero 7 ink paths: each path is flat [x1, y1, x2, y2, ...] in PDF points */
  paths?: number[][];
  /** Per-point pressure values (0.1 ~ 1.0) matching each path for calligraphic rendering */
  pressures?: number[][];
  /** Optional saved pen rendering parameters for faithful replay */
  pressureStrength?: number;
  taper?: number;
  /** Stroke width in PDF points (1 pt ≈ 1 px at 100% zoom) */
  width?: number;
  /** Optional stroke opacity (e.g. 0.36 for freehand highlighter marker) */
  opacity?: number;
  /** Optional font size in PDF points for inserted text annotations */
  fontSize?: number;
}

export type AnnotationType = 'highlight' | 'underline' | 'ink' | 'note' | 'text' | 'image';
export type SyncStatus = 'synced' | 'pending_create' | 'pending_update' | 'pending_delete';

export interface PaperAnnotation {
  deleteUserId?: string;
  id: string;
  zoteroKey?: string;
  zoteroVersion?: number;
  attachmentKey: string;
  type: AnnotationType;
  color: string;
  text?: string;
  comment?: string;
  pageIndex: number;
  pageLabel: string;
  position: AnnotationPosition;
  syncStatus: SyncStatus;
  updatedAt: number;
}

export interface NoteContinuationRef {
  key: string;
  version: number;
}

export interface PaperNote {
  id: string;
  zoteroKey?: string;
  zoteroVersion?: number;
  /** Continuation Zotero child note keys when a long note auto-splits beyond Zotero's 250KB single-note cap */
  continuationKeys?: NoteContinuationRef[];
  deleteLinkedAttachment?: boolean;
  deleteUserId?: string;
  deleteWebDav?: { url: string; username: string };
  deleteConflict?: boolean;
  /** Shared group ID for reassembling multi-part Zotero child notes */
  splitGroupId?: string;
  /** Optional linked Zotero `.md` file attachment key for in-place update & rename */
  attachmentKey?: string;
  attachmentVersion?: number;
  attachmentNeedsReview?: boolean;
  attachmentFilename?: string;
  parentItemKey: string;
  title: string;
  markdown: string;
  html: string;
  /** Strict ownership boundary: AI may ONLY create/modify notes where authorType === 'ai' */
  authorType: 'user' | 'ai';
  syncStatus: SyncStatus;
  updatedAt: number;
}

export interface NoteSyncConflict {
  attachmentFilename?: string;
  note: PaperNote;
  remoteKey: string;
  remoteVersion: number;
  remoteHtml: string;
  remoteMarkdown: string;
  remoteTitle: string;
  remoteDateModified?: string;
  remoteGroupId?: string;
  remoteContinuations?: NoteContinuationRef[];
}

export interface ZotInkBackupPayload {
  schemaVersion: 1;
  exportedAt: string;
  appVersion: string;
  includesSecrets: boolean;
  settings: AppSettings;
  notes: PaperNote[];
  annotations: PaperAnnotation[];
  readingProgress: ReadingProgress[];
  chatSessions: Array<{
    historyKey: string;
    activeSessionId: string;
    sessions: ChatSession[];
    updatedAt: number;
  }>;
  customFigures: PdfFigureItem[];
  localItems: ZoteroItem[];
  journalRanks: JournalRankInfo[];
}

export type ReadingScope = 'auto' | 'selection' | 'page' | 'full';

export interface ReadingImage {
  page: number;
  label: string;
  url: string;
  rect?: number[];
  /** Manual override and the resolved label saved with a sent attachment. */
  figure?: string;
  matchedFigure?: string;
}

export interface ReadingCitation {
  page: number;
  quote: string;
  image?: boolean;
  rects?: number[][];
  rect?: number[];
  caution?: string;
}

export interface ChatMessage {
  image?: ReadingImage;
  sources?: ReadingCitation[];
  materials?: string;
  deepRead?: boolean;
  topic?: string;
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  quote?: string;
  pageIndex?: number;
  modelLabel?: string;
  aiNoteActionSummary?: string;
  createdAt: number;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface BilingualParagraph {
  id: string;
  pageIndex: number;
  original: string;
  translation?: string;
  translating?: boolean;
  error?: string;
}

export type ToolMode =
  | 'select'
  | 'highlight'
  | 'underline'
  | 'pen'
  | 'gelPen'
  | 'marker'
  | 'note'
  | 'text'
  | 'rect'
  | 'arrow'
  | 'area'
  | 'eraser';

export const ZOTERO_COLORS = [
  { name: '黄色', hex: '#ffd400' },
  { name: '红色', hex: '#ff6666' },
  { name: '绿色', hex: '#5fb236' },
  { name: '蓝色', hex: '#2ea8e5' },
  { name: '紫色', hex: '#a28ae5' },
  { name: '橙色', hex: '#f19837' },
] as const;

export const INK_COLORS = [
  { name: '墨黑', hex: '#1e293b' },
  { name: '批注红', hex: '#dc2626' },
  { name: '学术蓝', hex: '#2563eb' },
  { name: '森林绿', hex: '#16a34a' },
  { name: '紫罗兰', hex: '#7c3aed' },
  { name: '荧光黄', hex: '#eab308' },
] as const;

export const ITEM_TYPE_LABELS: Record<string, string> = {
  journalArticle: '期刊论文',
  conferencePaper: '会议论文',
  preprint: '预印本',
  book: '书籍',
  bookSection: '书籍章节',
  thesis: '学位论文',
  report: '技术报告',
  webpage: '网页',
  patent: '专利',
  document: '文档',
  attachment: '附件',
};

export const DEFAULT_SETTINGS: AppSettings = {
  zotero: {
    apiKey: '',
    userId: '',
    username: '',
    syncMode: 'manual',
    syncReadingProgressToExtra: true,
    lastLibraryVersion: 0,
  },
  webdav: {
    enabled: false,
    url: 'https://dav.jianguoyun.com/dav/',
    username: '',
    password: '',
  },
  easyscholar: {
    secretKey: '',
    autoQuery: true,
  },
  translator: {
    engine: 'bing',
    autoTranslateOnSelect: true,
    selectionTranslateDelayMs: 1000,
    resultFontSize: 13,
    targetLang: 'zh-CN',
    niutransKey: '',
    deeplKey: '',
    deeplEndpoint: 'https://api-free.deepl.com/v2/translate',
    caiyunToken: '',
    customUrl: '',
  },
  ai: {
    providers: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        models: ['deepseek-chat', 'deepseek-reasoner'],
      },
      {
        id: 'gemini',
        name: 'Gemini (OpenAI 兼容)',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKey: '',
        models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
      },
      {
        id: 'siliconflow',
        name: '硅基流动 (SiliconFlow)',
        baseUrl: 'https://api.siliconflow.cn/v1',
        apiKey: '',
        models: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-R1'],
      },
    ],
    defaultProviderId: 'deepseek',
    defaultModel: 'deepseek-chat',
    reasoningEffort: 'off',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    targetLang: '简体中文',
    systemPrompt:
      '你是一位严谨、专业的学术文献阅读助手。请结合用户提供的论文内容与上下文，用清晰、结构化的简体中文解答问题。遇到数学公式时解释符号含义，避免编造论文中未提及的数据。',
  },
  reader: {
    penOnlyInk: true,
    pressureSensitivity: true,
    penConfig: {
      pressureStrength: 1.0,
      smoothing: 0.45,
      taper: 0.55,
      opacity: 0.95,
    },
    defaultScale: 1.25,
    autoSyncAnnotations: false,
    theme: 'light',
    uiTheme: 'light',
    uiAccent: 'blue',
    inkColor: '#dc2626',
    customInkColors: [],
    inkWidth: 2.2,
    customInkWidth: 3.0,
    markerColor: '#ffd400',
    markerWidth: 12,
    highlightColor: '#ffd400',
    noteColor: '#ffd400',
    textColor: '#dc2626',
    textFontSize: 12,
  },
};
