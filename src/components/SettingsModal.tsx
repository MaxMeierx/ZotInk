import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  Bot,
  BoxSelect,
  Camera,
  Check,
  CheckCircle2,
  Cloud,
  Download,
  Eraser,
  Eye,
  Feather,
  HardDrive,
  HelpCircle,
  Highlighter,
  KeyRound,
  Languages,
  Loader2,
  MousePointer2,
  Palette,
  PenLine,
  PenTool,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Square,
  Star,
  StickyNote,
  Trash2,
  Type,
  Underline,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AiProviderConfig,
  AppSettings,
  ReasoningEffort,
  TranslatorEngine,
  UiAccentColor,
  UiThemeMode,
} from '../types';
import { verifyZoteroApiKey } from '../services/zotero';
import { testWebDavConnection } from '../services/webdav';
import {
  AI_PRESETS,
  REASONING_EFFORT_OPTIONS,
  fetchProviderModels,
  testModelVisionCapability,
} from '../services/ai';
import { TRANSLATOR_ENGINES, translateWithPlugin } from '../services/translator';
import { fetchEasyScholarRank } from '../services/easyscholar';
import {
  clearAllCachedPdfs,
  clearAllJournalRankCaches,
  clearAllTranslationCaches,
  exportLocalBackup,
  getLocalCacheStats,
  importLocalBackup,
  getRestoreSnapshot,
  hasRestoreSnapshot,
  loadSettings,
  type LocalCacheStats,
} from '../services/db';
import { isNativeApp } from '../services/http';
import { APP_RELEASE_DATE, APP_VERSION_NAME, VERSION_CHANGELOG } from '../version';

export type SettingsTab =
  | 'zotero'
  | 'webdav'
  | 'easyscholar'
  | 'translator'
  | 'ai'
  | 'appearance'
  | 'help';

interface SettingsModalProps {
  settings: AppSettings;
  initialTab?: SettingsTab;
  onSave: (next: AppSettings) => Promise<void>;
  syncing: boolean;
  onRestored: () => void;
  onCacheCleared: () => void;
  onClose: () => void;
}

const TABS: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
  { id: 'zotero', label: 'Zotero 同步', icon: <KeyRound className="h-4 w-4" /> },
  { id: 'webdav', label: 'WebDAV', icon: <Cloud className="h-4 w-4" /> },
  { id: 'easyscholar', label: '期刊分区', icon: <Award className="h-4 w-4" /> },
  { id: 'translator', label: '翻译插件', icon: <Languages className="h-4 w-4" /> },
  { id: 'ai', label: 'AI 模型', icon: <Bot className="h-4 w-4" /> },
  { id: 'appearance', label: '主题与缓存', icon: <Palette className="h-4 w-4" /> },
  { id: 'help', label: '帮助与版本', icon: <HelpCircle className="h-4 w-4" /> },
];

const PDF_TOOLBAR_LEGEND: Array<{
  icon: React.ReactNode;
  name: string;
  desc: string;
  colorClass: string;
}> = [
  { icon: <MousePointer2 className="h-4 w-4" />, name: '划词 / 浏览', desc: '选中 PDF 文本（静置 1 秒触发划词翻译，并自动同步为 AI 对话上下文选项）；单击已有批注可编辑', colorClass: 'text-blue-600 bg-blue-50' },
  { icon: <Highlighter className="h-4 w-4" />, name: '高亮标注', desc: '划选文字立即创建 Zotero 原生高亮批注，支持多色切换', colorClass: 'text-amber-600 bg-amber-50' },
  { icon: <Underline className="h-4 w-4" />, name: '下划线标注', desc: '划选文字立即创建 Zotero 原生下划线批注', colorClass: 'text-sky-600 bg-sky-50' },
  { icon: <PenTool className="h-4 w-4" />, name: '钢笔（压感手写）', desc: '支持压感动态笔锋、力度/出锋/防抖平滑/不透明度自定义，支持 3 个自定义色板与像素粗细', colorClass: 'text-rose-600 bg-rose-50' },
  { icon: <PenLine className="h-4 w-4" />, name: '中性笔（无压感）', desc: '粗细恒定无压感的顺滑圆润笔迹，适合精细圈画与公式批注', colorClass: 'text-blue-700 bg-blue-50' },
  { icon: <Feather className="h-4 w-4" />, name: '手绘荧光笔', desc: '半透明宽幅手绘涂抹标记，不遮挡底层文字', colorClass: 'text-yellow-600 bg-yellow-50' },
  { icon: <StickyNote className="h-4 w-4" />, name: '便签批注', desc: '轻点页面任意位置放置便签，支持双向同步为 Zotero 便签', colorClass: 'text-amber-700 bg-amber-50' },
  { icon: <Type className="h-4 w-4" />, name: '插入文本', desc: '点击页面空白处直接插入可调字号与颜色的自由文本批注', colorClass: 'text-indigo-600 bg-indigo-50' },
  { icon: <Square className="h-4 w-4" />, name: '矩形框', desc: '拖动绘制规整矩形框标注重点段落或图表', colorClass: 'text-emerald-600 bg-emerald-50' },
  { icon: <ArrowUpRight className="h-4 w-4" />, name: '箭头标注', desc: '拖动绘制带箭头的指向线，清晰串联公式或图文关系', colorClass: 'text-emerald-600 bg-emerald-50' },
  { icon: <BoxSelect className="h-4 w-4" />, name: '区域框选', desc: '框选 PDF 任意区域保存区域批注，并可一键计入图表列表、截图翻译或插入笔记', colorClass: 'text-violet-600 bg-violet-50' },
  { icon: <Eraser className="h-4 w-4" />, name: '橡皮擦', desc: '划过手写笔迹或批注即可擦除（亦支持直接按住触控笔侧键/尾端擦除）', colorClass: 'text-slate-700 bg-slate-100' },
  { icon: <Languages className="h-4 w-4" />, name: '截图翻译（保留文字）', desc: '框选任意区域，支持免费插件提取翻译与 VL 视觉大模型 OCR 识图翻译', colorClass: 'text-sky-700 bg-sky-50' },
  { icon: <Camera className="h-4 w-4" />, name: '截图记笔记（保留文字）', desc: '框选 PDF 图表/公式后自动高清裁剪并直接插入当前「活跃笔记」', colorClass: 'text-violet-700 bg-violet-50' },
  { icon: <Undo2 className="h-4 w-4" />, name: '撤销（保留文字）', desc: '一键撤销当前 PDF 最近添加的一条手写或批注', colorClass: 'text-slate-700 bg-slate-100' },
];

const UI_THEMES: Array<{ id: UiThemeMode; label: string; preview: string }> = [
  { id: 'light', label: '清爽浅色', preview: 'bg-white border-slate-300' },
  { id: 'warm', label: '暖纸护眼', preview: 'bg-[#f6f0e2] border-amber-300' },
  { id: 'dark', label: '深邃暗夜', preview: 'bg-slate-900 border-slate-600' },
];

const UI_ACCENTS: Array<{ id: UiAccentColor; label: string; dot: string }> = [
  { id: 'blue', label: '学术蓝', dot: 'bg-blue-600' },
  { id: 'indigo', label: '靛青紫', dot: 'bg-indigo-600' },
  { id: 'emerald', label: '松柏绿', dot: 'bg-emerald-600' },
  { id: 'amber', label: '琥珀金', dot: 'bg-amber-600' },
  { id: 'rose', label: '绯红', dot: 'bg-rose-600' },
  { id: 'slate', label: '石墨灰', dot: 'bg-slate-700' },
];

function formatMB(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  initialTab,
  onSave,
  syncing,
  onRestored,
  onCacheCleared,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab || 'zotero');
  const [draft, setDraft] = useState<AppSettings>(() => structuredClone(settings));

  const [saving, setSaving] = useState(false);
  const [zoteroTesting, setZoteroTesting] = useState(false);
  const [zoteroMsg, setZoteroMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [davTesting, setDavTesting] = useState(false);
  const [davMsg, setDavMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [esTesting, setEsTesting] = useState(false);
  const [esMsg, setEsMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [transTesting, setTransTesting] = useState(false);
  const [transMsg, setTransMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // AI multi-provider UI state + Remote model fetching + VL capability testing
  const [editingProviderId, setEditingProviderId] = useState<string>(
    () => draft.ai.defaultProviderId || draft.ai.providers[0]?.id || '',
  );
  const [newModelInput, setNewModelInput] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[] | null>(null);
  const [fetchedSelected, setFetchedSelected] = useState<Set<string>>(() => new Set());
  const [fetchedSearch, setFetchedSearch] = useState('');
  const [aiActionMsg, setAiActionMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingVlModel, setTestingVlModel] = useState<string | null>(null);
  const [batchTestingVl, setBatchTestingVl] = useState(false);

  const [cacheStats, setCacheStats] = useState<LocalCacheStats | null>(null);
  const [cacheMsg, setCacheMsg] = useState<string | null>(null);
  const [backupIncludeSecrets, setBackupIncludeSecrets] = useState(false);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'overwrite'>('merge');
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement>(null);

  const handleExportBackup = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const payload = await exportLocalBackup({ includeSecrets: backupIncludeSecrets });
      const jsonStr = JSON.stringify(payload, null, 2);
      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `zotink-backup-${stamp}.json`;

      if (isNativeApp()) {
        try {
          await Filesystem.writeFile({
            path: `ZotInk/${filename}`,
            data: jsonStr,
            directory: Directory.Documents,
            encoding: Encoding.UTF8,
            recursive: true,
          });
          setBackupMsg({
            ok: true,
            text: `已导出完整备份至 Documents/ZotInk/${filename}（含 ${payload.notes.length} 条笔记、${payload.annotations.length} 条批注、${payload.readingProgress.length} 条阅读进度、${payload.chatSessions.length} 组对话）`,
          });
          return;
        } catch {
          // Fall back to browser download if Documents permission is unavailable
        }
      }

      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setBackupMsg({
        ok: true,
        text: `已下载备份文件 ${filename}（含 ${payload.notes.length} 条笔记、${payload.annotations.length} 条批注、${payload.readingProgress.length} 条阅读进度、${payload.chatSessions.length} 组对话）`,
      });
    } catch (err) {
      setBackupMsg({
        ok: false,
        text: err instanceof Error ? err.message : '导出备份失败',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportBackupFile = async (file?: File) => {
    if (syncing || backupBusy) return;
    const mode = file ? restoreMode : 'overwrite';
    if (mode === 'overwrite' && !window.confirm(file
      ? '覆盖本机设置和笔记等数据？恢复前会自动保存一份本机快照。切换账号会清理远端文献和附件缓存。'
      : '恢复到上次覆盖前的本机快照？当前数据将成为新的快照。')) return;
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const parsed = file ? JSON.parse(await file.text()) : await getRestoreSnapshot();
      const res = await importLocalBackup(parsed, mode);
      if (mode === 'overwrite') setHasSnapshot(true);
      refreshCacheStats();
      setDraft(await loadSettings());
      onRestored();
      setBackupMsg({
        ok: true,
        text: `恢复成功（${mode === 'merge' ? '合并模式' : '覆盖模式'}）：${
          res.settingsRestored ? '已恢复配置，' : ''
        }笔记 ${res.notes} 条、批注 ${res.annotations} 条、阅读进度 ${res.readingProgress} 条、AI 对话 ${res.chatSessions} 组、自选图表 ${res.customFigures} 个`,
      });
    } catch (err) {
      setBackupMsg({
        ok: false,
        text: err instanceof Error ? err.message : '恢复备份失败，请确认 JSON 文件格式正确',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  // Clear remote fetched picker when switching provider
  useEffect(() => {
    setFetchedModels(null);
    setFetchedSearch('');
    setAiActionMsg(null);
  }, [editingProviderId]);

  const refreshCacheStats = () => {
    void getLocalCacheStats().then(setCacheStats);
  };

  useEffect(() => {
    refreshCacheStats();
    void hasRestoreSnapshot().then(setHasSnapshot);
  }, []);

  const handleTestZotero = async () => {
    if (!draft.zotero.apiKey.trim()) {
      setZoteroMsg({ ok: false, text: '请先粘贴 Zotero API Key' });
      return;
    }
    setZoteroTesting(true);
    setZoteroMsg(null);
    try {
      const info = await verifyZoteroApiKey(draft.zotero.apiKey);
      setDraft((prev) => ({
        ...prev,
        zotero: {
          ...prev.zotero,
          userId: info.userId,
          username: info.username,
        },
      }));
      setZoteroMsg({
        ok: true,
        text: `验证成功！用户：${info.username}（ID: ${info.userId}）${
          info.writeAccess
            ? ' · 已具备回传批注/笔记写权限'
            : ' · ⚠️ 未开启写入权限，请在 Zotero 网页勾选 Allow write access'
        }`,
      });
    } catch (err) {
      setZoteroMsg({ ok: false, text: err instanceof Error ? err.message : '验证失败' });
    } finally {
      setZoteroTesting(false);
    }
  };

  const handleTestWebDav = async () => {
    setDavTesting(true);
    setDavMsg(null);
    const res = await testWebDavConnection(draft.webdav);
    setDavMsg({ ok: res.ok, text: res.message });
    setDavTesting(false);
  };

  const handleTestEasyScholar = async () => {
    if (!draft.easyscholar.secretKey.trim()) {
      setEsMsg({ ok: false, text: '请先填写 EasyScholar SecretKey' });
      return;
    }
    setEsTesting(true);
    setEsMsg(null);
    try {
      const rank = await fetchEasyScholarRank(draft.easyscholar.secretKey, 'npj Digital Medicine');
      if (rank) {
        const summary = [
          rank.sciif ? `IF:${rank.sciif}` : '',
          rank.sci ? `JCR:${rank.sci}` : '',
          rank.sciUp || rank.sciBase || '',
          rank.sciUpTop || '',
        ]
          .filter(Boolean)
          .join(' · ');
        setEsMsg({ ok: true, text: `查询成功！npj Digital Medicine → ${summary || '已获取数据'}` });
        refreshCacheStats();
      } else {
        setEsMsg({ ok: false, text: '未查询到期刊信息' });
      }
    } catch (err) {
      setEsMsg({ ok: false, text: err instanceof Error ? err.message : 'EasyScholar 测试失败' });
    } finally {
      setEsTesting(false);
    }
  };

  const handleTestTranslator = async () => {
    setTransTesting(true);
    setTransMsg(null);
    try {
      const { translation } = await translateWithPlugin(draft, 'Attention Is All You Need', {
        mode: 'word',
      });
      setTransMsg({ ok: true, text: `翻译测试成功：“${translation}”` });
    } catch (err) {
      setTransMsg({ ok: false, text: err instanceof Error ? err.message : '翻译测试失败' });
    } finally {
      setTransTesting(false);
    }
  };

  // AI multi-provider helpers
  const editingProvider =
    draft.ai.providers.find((p) => p.id === editingProviderId) || draft.ai.providers[0];

  const updateProvider = (id: string, updater: (p: AiProviderConfig) => AiProviderConfig) => {
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        providers: prev.ai.providers.map((p) => (p.id === id ? updater(p) : p)),
      },
    }));
  };

  const handleAddProvider = (preset?: (typeof AI_PRESETS)[number]) => {
    const id = `prov_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const newProv: AiProviderConfig = preset
      ? {
          id,
          name: preset.name,
          baseUrl: preset.baseUrl,
          apiKey: '',
          models: [...preset.models],
        }
      : {
          id,
          name: '自定义供应商',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
          models: ['gpt-4o-mini'],
        };
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        providers: [...prev.ai.providers, newProv],
      },
    }));
    setEditingProviderId(id);
  };

  const handleDeleteProvider = (id: string) => {
    const remaining = draft.ai.providers.filter((p) => p.id !== id);
    const nextDefaultProv =
      draft.ai.defaultProviderId === id
        ? remaining[0]
        : remaining.find((p) => p.id === draft.ai.defaultProviderId) || remaining[0];
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        providers: remaining,
        defaultProviderId: nextDefaultProv?.id || '',
        defaultModel: nextDefaultProv
          ? nextDefaultProv.models.includes(prev.ai.defaultModel)
            ? prev.ai.defaultModel
            : nextDefaultProv.models[0] || ''
          : '',
      },
    }));
    setEditingProviderId(remaining[0]?.id || '');
  };

  const handleClearAllProviders = () => {
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        providers: [],
        defaultProviderId: '',
        defaultModel: '',
      },
    }));
    setEditingProviderId('');
  };

  const handleAddModelToEditingProvider = () => {
    if (!editingProvider) return;
    const modelName = newModelInput.trim();
    if (!modelName) return;
    if (!editingProvider.models.includes(modelName)) {
      setDraft((prev) => {
        const nextProviders = prev.ai.providers.map((p) =>
          p.id === editingProvider.id ? { ...p, models: [...p.models, modelName] } : p,
        );
        const shouldSetDefault = !prev.ai.defaultModel;
        return {
          ...prev,
          ai: {
            ...prev.ai,
            providers: nextProviders,
            defaultProviderId: shouldSetDefault ? editingProvider.id : prev.ai.defaultProviderId,
            defaultModel: shouldSetDefault ? modelName : prev.ai.defaultModel,
          },
        };
      });
    }
    setNewModelInput('');
  };

  const handleRemoveModel = (providerId: string, modelName: string) => {
    setDraft((prev) => {
      const nextProviders = prev.ai.providers.map((p) =>
        p.id === providerId
          ? {
              ...p,
              models: p.models.filter((m) => m !== modelName),
              visionModels: (p.visionModels || []).filter((m) => m !== modelName),
            }
          : p,
      );
      let nextDefaultModel = prev.ai.defaultModel;
      if (prev.ai.defaultProviderId === providerId && prev.ai.defaultModel === modelName) {
        const curProv = nextProviders.find((p) => p.id === providerId);
        nextDefaultModel = curProv?.models[0] || '';
      }
      return {
        ...prev,
        ai: {
          ...prev.ai,
          providers: nextProviders,
          defaultModel: nextDefaultModel,
        },
      };
    });
  };

  const handleClearProviderModels = (providerId: string) => {
    setDraft((prev) => ({
      ...prev,
      ai: {
        ...prev.ai,
        providers: prev.ai.providers.map((p) =>
          p.id === providerId ? { ...p, models: [], visionModels: [] } : p,
        ),
        defaultModel: prev.ai.defaultProviderId === providerId ? '' : prev.ai.defaultModel,
      },
    }));
  };

  const handleFetchProviderModels = async () => {
    if (!editingProvider) return;
    setFetchingModels(true);
    setAiActionMsg(null);
    try {
      const list = await fetchProviderModels(editingProvider);
      if (list.length === 0) {
        setAiActionMsg({ ok: false, text: '接口返回成功，但模型列表为空' });
        setFetchedModels(null);
      } else {
        setFetchedModels(list);
        // Pre-check models that are already saved under this provider
        setFetchedSelected(new Set(editingProvider.models.filter((m) => list.includes(m))));
        setFetchedSearch('');
        setAiActionMsg({
          ok: true,
          text: `已获取到 ${list.length} 个可用模型，请在下方勾选需要保留的模型并点击保存`,
        });
      }
    } catch (err) {
      setAiActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : '获取供应商模型列表失败',
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleApplyFetchedModels = () => {
    if (!editingProvider) return;
    const chosen = Array.from(fetchedSelected);
    setDraft((prev) => {
      const nextProviders = prev.ai.providers.map((p) => {
        if (p.id !== editingProvider.id) return p;
        const keptVl = (p.visionModels || []).filter((m) => chosen.includes(m));
        return { ...p, models: chosen, visionModels: keptVl };
      });
      let nextDefaultProviderId = prev.ai.defaultProviderId;
      let nextDefaultModel = prev.ai.defaultModel;
      if (!nextDefaultModel && chosen.length > 0) {
        nextDefaultProviderId = editingProvider.id;
        nextDefaultModel = chosen[0];
      } else if (
        prev.ai.defaultProviderId === editingProvider.id &&
        !chosen.includes(prev.ai.defaultModel)
      ) {
        nextDefaultModel = chosen[0] || '';
      }
      return {
        ...prev,
        ai: {
          ...prev.ai,
          providers: nextProviders,
          defaultProviderId: nextDefaultProviderId,
          defaultModel: nextDefaultModel,
        },
      };
    });
    setFetchedModels(null);
    setAiActionMsg({
      ok: true,
      text: `已保存 ${chosen.length} 个模型到「${editingProvider.name}」，可继续点击「测 VL」检测视觉识图能力`,
    });
  };

  const setModelVisionFlag = (providerId: string, modelName: string, supported: boolean) => {
    updateProvider(providerId, (p) => {
      const cur = new Set(p.visionModels || []);
      if (supported) cur.add(modelName);
      else cur.delete(modelName);
      return { ...p, visionModels: Array.from(cur) };
    });
  };

  const handleTestSingleModelVl = async (provider: AiProviderConfig, modelName: string) => {
    setTestingVlModel(modelName);
    setAiActionMsg(null);
    try {
      const res = await testModelVisionCapability(provider, modelName);
      setModelVisionFlag(provider.id, modelName, res.supported);
      setAiActionMsg({
        ok: res.supported,
        text: `${modelName}：${res.message}${res.supported ? '（已自动标记为 VL 可用）' : '（已取消 VL 标记）'}`,
      });
    } catch (err) {
      setAiActionMsg({
        ok: false,
        text: `${modelName} 测试失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setTestingVlModel(null);
    }
  };

  const handleBatchTestProviderVl = async () => {
    if (!editingProvider || editingProvider.models.length === 0) return;
    setBatchTestingVl(true);
    setAiActionMsg(null);
    const verified: string[] = [];
    const unsupported: string[] = [];
    try {
      for (const m of editingProvider.models) {
        setTestingVlModel(m);
        try {
          const res = await testModelVisionCapability(editingProvider, m);
          setModelVisionFlag(editingProvider.id, m, res.supported);
          if (res.supported) verified.push(m);
          else unsupported.push(m);
        } catch {
          unsupported.push(m);
        }
      }
      setAiActionMsg({
        ok: verified.length > 0,
        text: `VL 批量检测完成：${verified.length} 个支持视觉 OCR（${
          verified.join(', ') || '无'
        }），${unsupported.length} 个不支持。记得点底部「保存设置」持久化。`,
      });
    } finally {
      setTestingVlModel(null);
      setBatchTestingVl(false);
    }
  };

  const filteredFetchedModels = useMemo(() => {
    if (!fetchedModels) return [];
    const q = fetchedSearch.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter((m) => m.toLowerCase().includes(q));
  }, [fetchedModels, fetchedSearch]);

  const handleSaveFinal = async () => {
    if (backupBusy || syncing || saving || zoteroTesting) return;
    const defProv =
      draft.ai.providers.find((p) => p.id === draft.ai.defaultProviderId) || draft.ai.providers[0];
    const syncedDraft: AppSettings = {
      ...draft,
      ai: {
        ...draft.ai,
        baseUrl: defProv?.baseUrl || '',
        apiKey: defProv?.apiKey || '',
        model: defProv ? draft.ai.defaultModel || defProv.models[0] || '' : '',
      },
    };
    setSaving(true);
    try {
      syncedDraft.zotero = { ...draft.zotero };
      const z = syncedDraft.zotero;
      if (z.apiKey && z.apiKey !== settings.zotero.apiKey) {
        const info = await verifyZoteroApiKey(z.apiKey);
        z.userId = info.userId;
        z.username = info.username;
      } else if (!z.apiKey || settings.zotero.userId) {
        z.userId = settings.zotero.userId;
        z.username = settings.zotero.username;
      }
      if (z.userId === settings.zotero.userId) {
        z.lastLibraryVersion = settings.zotero.lastLibraryVersion;
        z.lastSyncedAt = settings.zotero.lastSyncedAt;
        z.pendingSplitGroups = settings.zotero.pendingSplitGroups;
      } else if (settings.zotero.userId) {
        if (!window.confirm('切换 Zotero 账号将收起原账号的笔记和批注，并清理远端文献缓存。切回原账号可恢复笔记和批注。继续吗？')) return;
        if (draft.webdav.url === settings.webdav.url && draft.webdav.username === settings.webdav.username) {
          syncedDraft.webdav = { ...draft.webdav, enabled: false, password: '' };
        }
      }
      await onSave(syncedDraft);
      onClose();
    } catch (err) {
      setActiveTab('zotero');
      setZoteroMsg({ ok: false, text: err instanceof Error ? err.message : '设置保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const activeEngineMeta = TRANSLATOR_ENGINES.find((e) => e.id === draft.translator.engine);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-2 sm:p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex h-[90dvh] max-h-[760px] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">应用设置</h2>
            <span className="rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-700">
              {APP_VERSION_NAME}
            </span>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabbed Body: Top horizontal tabs on narrow screens, Left vertical sidebar on tablet/desktop */}
        <div className="flex flex-1 flex-col sm:flex-row overflow-hidden">
          <nav className="flex sm:flex-col gap-1 overflow-x-auto sm:overflow-y-auto border-b sm:border-b-0 sm:border-r border-slate-200 bg-slate-50/80 p-2 sm:w-48 shrink-0 thin-scroll">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-medium whitespace-nowrap transition ${
                  activeTab === t.id
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                {t.icon}
                <span>{t.label}</span>
              </button>
            ))}
          </nav>

          {/* Right Tab Content Pane */}
          <div className="flex-1 overflow-y-auto thin-scroll p-4 sm:p-5 space-y-4">
            {/* === TAB 1: ZOTERO === */}
            {activeTab === 'zotero' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Zotero 账号与同步策略</h3>
                  <p className="mt-1 text-xs text-slate-500">
                    登录 Zotero 官网 → Settings → Security → Create new private key（勾选 Allow library access 和 Allow write access）。
                  </p>
                </div>

                <div className="flex gap-2">
                  <input
                    type="password"
                    value={draft.zotero.apiKey}
                    onChange={(e) =>
                      setDraft({ ...draft, zotero: { ...draft.zotero, apiKey: e.target.value } })
                    }
                    placeholder="粘贴 Zotero Private API Key"
                    className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    onClick={() => void handleTestZotero()}
                    disabled={zoteroTesting}
                    className="flex shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
                  >
                    {zoteroTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>验证账号</span>
                  </button>
                </div>

                {draft.zotero.userId && (
                  <p className="text-xs text-slate-500">
                    当前账号：<span className="font-semibold text-slate-800">{draft.zotero.username}</span>（User ID:{' '}
                    <span className="font-mono">{draft.zotero.userId}</span>）
                  </p>
                )}

                {zoteroMsg && (
                  <div
                    className={`flex items-start gap-1.5 rounded-xl p-2.5 text-xs ${
                      zoteroMsg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {zoteroMsg.ok ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    )}
                    <span>{zoteroMsg.text}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-xs">
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="font-semibold text-slate-700 mb-2">同步模式</div>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            zotero: { ...draft.zotero, syncMode: 'manual' },
                            reader: { ...draft.reader, autoSyncAnnotations: false },
                          })
                        }
                        className={`flex-1 rounded-xl py-2 font-medium transition ${
                          draft.zotero.syncMode === 'manual'
                            ? 'bg-blue-600 text-white shadow-sm'
                            : 'bg-white border border-slate-200 text-slate-600'
                        }`}
                      >
                        手动同步
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            zotero: { ...draft.zotero, syncMode: 'auto' },
                            reader: { ...draft.reader, autoSyncAnnotations: true },
                          })
                        }
                        className={`flex-1 rounded-xl py-2 font-medium transition ${
                          draft.zotero.syncMode === 'auto'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'bg-white border border-slate-200 text-slate-600'
                        }`}
                      >
                        自动同步
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] text-slate-400">
                      {draft.zotero.syncMode === 'auto'
                        ? '启动及每 5 分钟自动增量同步，批注/手写实时回传 Zotero'
                        : '仅在手动点击「同步」或「回传批注」时联网，省电可控'}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
                    <label className="flex items-start justify-between gap-2 cursor-pointer">
                      <div>
                        <div className="font-semibold text-slate-700">双向同步阅读进度与状态到 Zotero Extra</div>
                        <p className="mt-1 text-[11px] text-slate-400">
                          拉取 Zotero 时自动识别 Extra 中的 readingProgress / Read_Status（兼容 zotero-reading-list）及已有 PDF 批注；开启后阅读翻页也会自动回写到 Zotero 条目的 Extra 字段。
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={draft.zotero.syncReadingProgressToExtra}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            zotero: {
                              ...draft.zotero,
                              syncReadingProgressToExtra: e.target.checked,
                            },
                          })
                        }
                        className="mt-0.5 rounded border-slate-300 text-blue-600"
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* === TAB 2: WEBDAV === */}
            {activeTab === 'webdav' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">自定义 WebDAV 附件存储</h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      支持坚果云、群晖 NAS、Nextcloud、Alist 等（自动匹配 `/zotero/` 目录）。
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.webdav.enabled}
                      onChange={(e) =>
                        setDraft({ ...draft, webdav: { ...draft.webdav, enabled: e.target.checked } })
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>启用 WebDAV</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-medium text-slate-500">WebDAV 地址</label>
                    <input
                      type="url"
                      value={draft.webdav.url}
                      onChange={(e) =>
                        setDraft({ ...draft, webdav: { ...draft.webdav, url: e.target.value } })
                      }
                      placeholder="https://dav.jianguoyun.com/dav/"
                      className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-slate-500">用户名 / 邮箱</label>
                    <input
                      type="text"
                      value={draft.webdav.username}
                      onChange={(e) =>
                        setDraft({ ...draft, webdav: { ...draft.webdav, username: e.target.value } })
                      }
                      placeholder="WebDAV 账号"
                      className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-slate-500">密码 / 应用专用密码</label>
                    <input
                      type="password"
                      value={draft.webdav.password}
                      onChange={(e) =>
                        setDraft({ ...draft, webdav: { ...draft.webdav, password: e.target.value } })
                      }
                      placeholder="坚果云请填应用密码"
                      className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <button
                    onClick={() => void handleTestWebDav()}
                    disabled={davTesting}
                    className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {davTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>测试 WebDAV 连接</span>
                  </button>
                  <span className="text-[11px] text-slate-400">未开启时自动回退 Zotero 云存储</span>
                </div>

                {davMsg && (
                  <div
                    className={`rounded-xl p-2.5 text-xs ${
                      davMsg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {davMsg.text}
                  </div>
                )}
              </div>
            )}

            {/* === TAB 3: EASYSCHOLAR === */}
            {activeTab === 'easyscholar' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">
                      EasyScholar 期刊影响因子与分区（Publication Tags）
                    </h3>
                    <p className="mt-1 text-xs text-slate-500">
                      填入你在 easyscholar.cc 获取的免费 SecretKey（与电脑端 Zotero 期刊标签插件共用），即可自动拉取并永久缓存 `sciif / sci / sciUp / sciUpTop / scif5 / jci / eii / esi / ccf` 等完整指标。
                    </p>
                  </div>
                </div>

                <div className="flex gap-2">
                  <input
                    type="password"
                    value={draft.easyscholar.secretKey}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        easyscholar: { ...draft.easyscholar, secretKey: e.target.value },
                      })
                    }
                    placeholder="粘贴 EasyScholar SecretKey"
                    className="flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    onClick={() => void handleTestEasyScholar()}
                    disabled={esTesting}
                    className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {esTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>测试查询</span>
                  </button>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.easyscholar.autoQuery}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        easyscholar: { ...draft.easyscholar, autoQuery: e.target.checked },
                      })
                    }
                    className="rounded border-slate-300 text-blue-600"
                  />
                  <span>允许自动查询并缓存未命中的期刊分区</span>
                </label>

                {esMsg && (
                  <div
                    className={`rounded-xl p-2.5 text-xs ${
                      esMsg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {esMsg.text}
                  </div>
                )}
              </div>
            )}

            {/* === TAB 4: TRANSLATOR === */}
            {activeTab === 'translator' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">划词翻译插件引擎</h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      兼容 Zotero Translate 常用免费/专业引擎，划词即时出译文，同时与电脑端标题翻译字段互通。
                    </p>
                  </div>
                  <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={draft.translator.autoTranslateOnSelect}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          translator: {
                            ...draft.translator,
                            autoTranslateOnSelect: e.target.checked,
                          },
                        })
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>划词自动翻译</span>
                  </label>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-semibold text-slate-700">
                        划词触发翻译 / 弹窗间隔时间
                      </label>
                      <span className="rounded-md bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-700">
                        {((draft.translator.selectionTranslateDelayMs ?? 1000) / 1000).toFixed(1)} 秒
                        （{draft.translator.selectionTranslateDelayMs ?? 1000} ms）
                      </span>
                    </div>
                    <input
                      type="range"
                      min={200}
                      max={3000}
                      step={100}
                      value={draft.translator.selectionTranslateDelayMs ?? 1000}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          translator: {
                            ...draft.translator,
                            selectionTranslateDelayMs: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-blue-600 cursor-pointer"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[300, 600, 1000, 1500, 2000].map((ms) => {
                        const active = (draft.translator.selectionTranslateDelayMs ?? 1000) === ms;
                        return (
                          <button
                            key={ms}
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                translator: {
                                  ...draft.translator,
                                  selectionTranslateDelayMs: ms,
                                },
                              })
                            }
                            className={`rounded-lg border px-2 py-0.5 text-[11px] transition ${
                              active
                                ? 'border-blue-500 bg-blue-600 text-white font-medium'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300'
                            }`}
                          >
                            {(ms / 1000).toFixed(1)}s
                          </button>
                        );
                      })}
                    </div>
                    <p className="text-[11px] text-slate-400">
                      选中文段停止拖动后等待该时长再触发翻译及浮动弹窗（展开右侧「翻译」栏时仅更新侧栏，不会弹窗）。平板上若常需微调选区水滴，可适当调大。
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-semibold text-slate-700">
                        译文字号（仅调整翻译结果文本，侧边栏与弹窗同步）
                      </label>
                      <span className="rounded-md bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-700">
                        {draft.translator.resultFontSize ?? 13} px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={11}
                      max={24}
                      step={1}
                      value={draft.translator.resultFontSize ?? 13}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          translator: {
                            ...draft.translator,
                            resultFontSize: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-blue-600 cursor-pointer"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[12, 13, 15, 17, 20].map((sz) => {
                        const active = (draft.translator.resultFontSize ?? 13) === sz;
                        return (
                          <button
                            key={sz}
                            type="button"
                            onClick={() =>
                              setDraft({
                                ...draft,
                                translator: {
                                  ...draft.translator,
                                  resultFontSize: sz,
                                },
                              })
                            }
                            className={`rounded-lg border px-2 py-0.5 text-[11px] transition ${
                              active
                                ? 'border-blue-500 bg-blue-600 text-white font-medium'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300'
                            }`}
                          >
                            {sz}px
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-medium text-slate-500">默认翻译引擎</label>
                    <select
                      value={draft.translator.engine}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          translator: {
                            ...draft.translator,
                            engine: e.target.value as TranslatorEngine,
                          },
                        })
                      }
                      className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2"
                    >
                      {TRANSLATOR_ENGINES.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.name}
                        </option>
                      ))}
                    </select>
                    {activeEngineMeta && (
                      <p className="mt-1 text-[11px] text-slate-400">{activeEngineMeta.desc}</p>
                    )}
                  </div>

                  {draft.translator.engine === 'niutrans' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-500">小牛翻译 API Key</label>
                      <input
                        type="password"
                        value={draft.translator.niutransKey}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            translator: { ...draft.translator, niutransKey: e.target.value },
                          })
                        }
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                      />
                    </div>
                  )}

                  {draft.translator.engine === 'deepl' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[11px] font-medium text-slate-500">DeepL / DeepLX 地址</label>
                        <input
                          type="url"
                          value={draft.translator.deeplEndpoint}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              translator: { ...draft.translator, deeplEndpoint: e.target.value },
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-slate-500">DeepL Auth Key</label>
                        <input
                          type="password"
                          value={draft.translator.deeplKey}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              translator: { ...draft.translator, deeplKey: e.target.value },
                            })
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                        />
                      </div>
                    </div>
                  )}

                  {draft.translator.engine === 'caiyun' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-500">彩云小译 Token</label>
                      <input
                        type="password"
                        value={draft.translator.caiyunToken}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            translator: { ...draft.translator, caiyunToken: e.target.value },
                          })
                        }
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                      />
                    </div>
                  )}

                  {draft.translator.engine === 'custom' && (
                    <div>
                      <label className="text-[11px] font-medium text-slate-500">自定义翻译 POST 地址</label>
                      <input
                        type="url"
                        value={draft.translator.customUrl}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            translator: { ...draft.translator, customUrl: e.target.value },
                          })
                        }
                        placeholder="http://192.168.x.x:1188/translate"
                        className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2"
                      />
                    </div>
                  )}

                  <button
                    onClick={() => void handleTestTranslator()}
                    disabled={transTesting}
                    className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {transTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>测试翻译引擎</span>
                  </button>

                  {transMsg && (
                    <div
                      className={`rounded-xl p-2.5 text-xs ${
                        transMsg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {transMsg.text}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* === TAB 5: MULTI-PROVIDER & MULTI-MODEL AI === */}
            {activeTab === 'ai' && (
              <div className="space-y-4 text-xs">
                {/* Default Model & Reasoning Effort Summary */}
                <div className="rounded-2xl border border-blue-200/80 bg-blue-50/40 p-3.5 space-y-2.5">
                  <div className="font-bold text-slate-800">默认对话模型与思考强度</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] text-slate-500">默认供应商与模型</label>
                      <select
                        value={`${draft.ai.defaultProviderId}::${draft.ai.defaultModel}`}
                        onChange={(e) => {
                          const [pid, ...rest] = e.target.value.split('::');
                          const m = rest.join('::');
                          setDraft({
                            ...draft,
                            ai: { ...draft.ai, defaultProviderId: pid, defaultModel: m },
                          });
                        }}
                        className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        {draft.ai.providers.every((p) => p.models.length === 0) ? (
                          <option value="">暂无可用模型（请先在下方添加）</option>
                        ) : (
                          draft.ai.providers.map((p) =>
                            p.models.length > 0 ? (
                              <optgroup key={p.id} label={p.name}>
                                {p.models.map((m) => (
                                  <option key={`${p.id}::${m}`} value={`${p.id}::${m}`}>
                                    {p.name} / {m}
                                  </option>
                                ))}
                              </optgroup>
                            ) : null,
                          )
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500">默认思考强度</label>
                      <select
                        value={draft.ai.reasoningEffort || 'off'}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            ai: {
                              ...draft.ai,
                              reasoningEffort: e.target.value as ReasoningEffort,
                            },
                          })
                        }
                        className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        {REASONING_EFFORT_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}（{opt.desc}）
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <label className="block text-xs text-slate-600">
                  看图时的备用视觉模型
                  <select className="mt-1 w-full rounded-lg border bg-white p-2" value={draft.ai.preferredVision || ''}
                    onChange={(e) => setDraft({...draft, ai: {...draft.ai, preferredVision: e.target.value}})}>
                    <option value="">优先使用当前供应商的 VL 模型</option>
                    {draft.ai.providers.flatMap(p => p.models.filter(m => p.visionModels?.includes(m)).map(m =>
                      <option key={p.id + '::' + m} value={p.id + '::' + m}>{p.name} / {m}</option>
                    ))}
                  </select>
                </label>
                {/* Add Preset Provider */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      已配置供应商 ({draft.ai.providers.length})
                    </span>
                    <div className="flex items-center gap-1.5">
                      {draft.ai.providers.length > 0 && (
                        <button
                          type="button"
                          onClick={handleClearAllProviders}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-100"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>全清供应商</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleAddProvider()}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-900"
                      >
                        <Plus className="h-3 w-3" />
                        <span>自定义供应商</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 mb-2.5">
                    {AI_PRESETS.map((preset) => (
                      <button
                        key={preset.name}
                        type="button"
                        onClick={() => handleAddProvider(preset)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-600 hover:border-blue-300 hover:bg-blue-50"
                      >
                        + {preset.name}
                      </button>
                    ))}
                  </div>

                  {/* Provider Pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {draft.ai.providers.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setEditingProviderId(p.id)}
                        className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                          editingProvider?.id === p.id
                            ? 'border-blue-500 bg-blue-50 text-blue-700'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {draft.ai.defaultProviderId === p.id && (
                          <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                        )}
                        <span>{p.name}</span>
                        <span className="text-[10px] opacity-60">({p.models.length})</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Active Provider Editor (or empty state when all cleared) */}
                {editingProvider ? (
                  <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-800">编辑供应商：{editingProvider.name}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteProvider(editingProvider.id)}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>删除此供应商</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="text-[11px] text-slate-500">供应商名称</label>
                        <input
                          type="text"
                          value={editingProvider.name}
                          onChange={(e) =>
                            updateProvider(editingProvider.id, (p) => ({ ...p, name: e.target.value }))
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-500">API Key</label>
                        <input
                          type="password"
                          value={editingProvider.apiKey}
                          onChange={(e) =>
                            updateProvider(editingProvider.id, (p) => ({ ...p, apiKey: e.target.value }))
                          }
                          placeholder="sk-..."
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-[11px] text-slate-500">Base URL（OpenAI 兼容）</label>
                        <input
                          type="url"
                          value={editingProvider.baseUrl}
                          onChange={(e) =>
                            updateProvider(editingProvider.id, (p) => ({ ...p, baseUrl: e.target.value }))
                          }
                          className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-1.5"
                        />
                      </div>
                    </div>

                    {/* Multi-Model List + Remote Model Fetch + VL Vision Capability Testing */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-[11px] font-medium text-slate-500">
                          已保存模型 ({editingProvider.models.length}) · 窗口填模型支持的 token 数，留空按 32768 估算
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleFetchProviderModels()}
                            disabled={fetchingModels}
                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                          >
                            {fetchingModels ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            <span>获取模型列表</span>
                          </button>
                          {editingProvider.models.length > 0 && (
                            <button
                              type="button"
                              onClick={() => void handleBatchTestProviderVl()}
                              disabled={batchTestingVl || Boolean(testingVlModel)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                            >
                              {batchTestingVl ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Eye className="h-3 w-3" />
                              )}
                              <span>一键检测全部 VL</span>
                            </button>
                          )}
                          {editingProvider.models.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleClearProviderModels(editingProvider.id)}
                              className="inline-flex items-center gap-0.5 text-[11px] text-rose-600 hover:underline px-1"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>清空模型</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {aiActionMsg && (
                        <div
                          className={`rounded-xl px-3 py-2 text-[11px] ${
                            aiActionMsg.ok
                              ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border border-amber-200 bg-amber-50 text-amber-800'
                          }`}
                        >
                          {aiActionMsg.text}
                        </div>
                      )}

                      {/* Remote Fetched Models Multi-Select Picker */}
                      {fetchedModels && (
                        <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-blue-900">
                              勾选需要保存的模型（已选 {fetchedSelected.size} / {fetchedModels.length}）
                            </span>
                            <div className="flex items-center gap-2 text-[11px]">
                              <button
                                type="button"
                                onClick={() =>
                                  setFetchedSelected((prev) => {
                                    const next = new Set(prev);
                                    filteredFetchedModels.forEach((m) => next.add(m));
                                    return next;
                                  })
                                }
                                className="text-blue-700 hover:underline"
                              >
                                全选当前筛选
                              </button>
                              <button
                                type="button"
                                onClick={() => setFetchedSelected(new Set())}
                                className="text-slate-500 hover:underline"
                              >
                                全不选
                              </button>
                              <button
                                type="button"
                                onClick={() => setFetchedModels(null)}
                                className="text-slate-400 hover:text-slate-700"
                              >
                                收起
                              </button>
                            </div>
                          </div>

                          <div className="relative">
                            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                            <input
                              type="text"
                              value={fetchedSearch}
                              onChange={(e) => setFetchedSearch(e.target.value)}
                              placeholder="筛选模型名（如 vl / vision / gemini / gpt-4o / deepseek）..."
                              className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                            />
                          </div>

                          <div className="max-h-44 overflow-y-auto thin-scroll grid grid-cols-1 sm:grid-cols-2 gap-1 pr-1">
                            {filteredFetchedModels.map((m) => {
                              const checked = fetchedSelected.has(m);
                              return (
                                <label
                                  key={m}
                                  className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[11px] cursor-pointer transition ${
                                    checked
                                      ? 'border-blue-400 bg-blue-50 text-blue-900 font-medium'
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      setFetchedSelected((prev) => {
                                        const next = new Set(prev);
                                        if (e.target.checked) next.add(m);
                                        else next.delete(m);
                                        return next;
                                      });
                                    }}
                                    className="rounded border-slate-300 text-blue-600"
                                  />
                                  <span className="truncate font-mono" title={m}>
                                    {m}
                                  </span>
                                </label>
                              );
                            })}
                          </div>

                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setFetchedModels(null)}
                              className="rounded-lg px-3 py-1 text-xs text-slate-600 hover:bg-slate-200/70"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              onClick={handleApplyFetchedModels}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>保存选中模型 ({fetchedSelected.size})</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {editingProvider.models.length === 0 ? (
                          <span className="text-[11px] text-slate-400">
                            该供应商暂无模型，可点上方「获取模型列表」拉取勾选，或在下方手动添加模型 ID
                          </span>
                        ) : (
                          editingProvider.models.map((m) => {
                            const isDef =
                              draft.ai.defaultProviderId === editingProvider.id &&
                              draft.ai.defaultModel === m;
                            const isVl = (editingProvider.visionModels || []).includes(m);
                            const isTestingThis = testingVlModel === m;
                            return (
                              <div
                                key={m}
                                className={`inline-flex flex-wrap max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-[11px] ${
                                  isDef
                                    ? 'border-amber-300 bg-amber-50 text-amber-900 font-semibold'
                                    : 'border-slate-200 bg-slate-50 text-slate-700'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraft({
                                      ...draft,
                                      ai: {
                                        ...draft.ai,
                                        defaultProviderId: editingProvider.id,
                                        defaultModel: m,
                                      },
                                    })
                                  }
                                  title="设为默认模型"
                                >
                                  <Star
                                    className={`h-3 w-3 ${
                                      isDef ? 'fill-amber-400 text-amber-500' : 'text-slate-400 hover:text-amber-500'
                                    }`}
                                  />
                                </button>
                                <span className="font-mono">{m}</span>

                                <label className="inline-flex items-center gap-1" title="模型上下文窗口，单位为 token。留空按 32768 估算">
                                  窗口
                                  <input type="number" min="4096" step="1024" className="w-20 rounded border px-1"
                                    placeholder="32768" value={editingProvider.contextWindows?.[m] ?? ''}
                                    onChange={e => {
                                      const n = e.target.valueAsNumber;
                                      updateProvider(editingProvider.id, p => {
                                        const windows = {...p.contextWindows};
                                        if (Number.isFinite(n)) windows[m] = Math.floor(n);
                                        else delete windows[m];
                                        return {...p, contextWindows: windows};
                                      });
                                    }} />
                                </label>
                                {/* VL Capability Badge (toggleable) + Active Real Vision Test Button */}
                                <button
                                  type="button"
                                  onClick={() => setModelVisionFlag(editingProvider.id, m, !isVl)}
                                  title={
                                    isVl
                                      ? '已标记为 VL 视觉模型（可用于截图 OCR，点击可取消）'
                                      : '未启用 VL（点击可手动标记，或点右侧「测VL」自动检测）'
                                  }
                                  className={`rounded px-1 py-0.5 text-[10px] font-semibold transition ${
                                    isVl
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-slate-200/80 text-slate-500 hover:bg-slate-300'
                                  }`}
                                >
                                  VL
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(testingVlModel)}
                                  onClick={() => void handleTestSingleModelVl(editingProvider, m)}
                                  title="发送测试图片实测该模型是否具备 VL 视觉识图能力并保存结果"
                                  className="inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600 hover:border-emerald-300 hover:text-emerald-700 disabled:opacity-50"
                                >
                                  {isTestingThis ? (
                                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                  ) : (
                                    <Eye className="h-2.5 w-2.5" />
                                  )}
                                  <span>测VL</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleRemoveModel(editingProvider.id, m)}
                                  title="删除此模型"
                                  className="text-slate-400 hover:text-rose-600"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>

                      <div className="mt-2 flex gap-2">
                        <input
                          type="text"
                          value={newModelInput}
                          onChange={(e) => setNewModelInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddModelToEditingProvider();
                            }
                          }}
                          placeholder="手动输入模型 ID（如 deepseek-reasoner / gemini-2.5-pro）"
                          className="flex-1 rounded-xl border border-slate-200 px-3 py-1.5 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={handleAddModelToEditingProvider}
                          className="rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                        >
                          添加模型
                        </button>
                      </div>
                      <p className="text-[10px] text-slate-400">
                        提示：截图 OCR 识图翻译严格只允许调用已带绿色 <strong className="text-emerald-700">VL</strong> 标记的模型。请点击「测VL」或「一键检测全部 VL」实测后点底部「保存设置」。
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center text-xs text-slate-500">
                    已清空全部 AI 供应商。可点击上方快捷预设或「自定义供应商」按需添加。
                  </div>
                )}

                {/* System Prompt */}
                <div>
                  <label className="text-[11px] font-medium text-slate-500">系统提示词（System Prompt）</label>
                  <textarea
                    value={draft.ai.systemPrompt}
                    onChange={(e) =>
                      setDraft({ ...draft, ai: { ...draft.ai, systemPrompt: e.target.value } })
                    }
                    rows={3}
                    className="mt-1 w-full rounded-xl border border-slate-200 p-2.5 text-xs"
                  />
                </div>
              </div>
            )}

            {/* === TAB 6: APPEARANCE, STYLUS & CACHE === */}
            {activeTab === 'appearance' && (
              <div className="space-y-5 text-xs">
                <section className="rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div className="font-bold text-slate-800">界面配色风格与强调色</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="text-[11px] text-slate-500 mb-1.5">界面主题</div>
                      <div className="flex gap-2">
                        {UI_THEMES.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() =>
                              setDraft({ ...draft, reader: { ...draft.reader, uiTheme: t.id } })
                            }
                            className={`flex flex-1 flex-col items-center gap-1 rounded-xl border p-2 transition ${
                              draft.reader.uiTheme === t.id
                                ? 'border-blue-500 bg-blue-50 font-semibold text-blue-700'
                                : 'border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            <span className={`h-4 w-8 rounded-full border ${t.preview}`} />
                            <span>{t.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 mb-1.5">主题强调色调</div>
                      <div className="flex flex-wrap gap-1.5">
                        {UI_ACCENTS.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() =>
                              setDraft({ ...draft, reader: { ...draft.reader, uiAccent: a.id } })
                            }
                            className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 transition ${
                              draft.reader.uiAccent === a.id
                                ? 'border-slate-900 bg-slate-100 font-semibold text-slate-900'
                                : 'border-slate-200 bg-white text-slate-600'
                            }`}
                          >
                            <span className={`h-3.5 w-3.5 rounded-full ${a.dot}`} />
                            <span>{a.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div className="font-bold text-slate-800">平板手写与钢笔详细参数</div>
                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="font-medium text-slate-800">手笔分离防误触（仅触控笔书写）</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        开启后，钢笔、中性笔、荧光笔、矩形、箭头、擦除仅接收手写笔信号；手指触摸仅用于滚动翻页和双指缩放，不会误留笔迹。支持手写笔侧键/尾端橡皮擦。
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={draft.reader.penOnlyInk}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          reader: { ...draft.reader, penOnlyInk: e.target.checked },
                        })
                      }
                      className="mt-0.5 rounded border-slate-300 text-blue-600"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>钢笔压感动态笔锋（中性笔固定无压感）</span>
                    <input
                      type="checkbox"
                      checked={draft.reader.pressureSensitivity}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          reader: { ...draft.reader, pressureSensitivity: e.target.checked },
                        })
                      }
                      className="rounded border-slate-300 text-blue-600"
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600">
                        <span>钢笔压感力度</span>
                        <span className="font-mono">
                          {Math.round(draft.reader.penConfig.pressureStrength * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={1.8}
                        step={0.05}
                        value={draft.reader.penConfig.pressureStrength}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            reader: {
                              ...draft.reader,
                              penConfig: {
                                ...draft.reader.penConfig,
                                pressureStrength: Number(e.target.value),
                              },
                            },
                          })
                        }
                        className="w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600">
                        <span>起笔/收笔笔锋</span>
                        <span className="font-mono">
                          {Math.round(draft.reader.penConfig.taper * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={draft.reader.penConfig.taper}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            reader: {
                              ...draft.reader,
                              penConfig: {
                                ...draft.reader.penConfig,
                                taper: Number(e.target.value),
                              },
                            },
                          })
                        }
                        className="w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600">
                        <span>防手抖平滑度</span>
                        <span className="font-mono">
                          {Math.round(draft.reader.penConfig.smoothing * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={0.9}
                        step={0.05}
                        value={draft.reader.penConfig.smoothing}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            reader: {
                              ...draft.reader,
                              penConfig: {
                                ...draft.reader.penConfig,
                                smoothing: Number(e.target.value),
                              },
                            },
                          })
                        }
                        className="w-full accent-blue-600"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600">
                        <span>墨水不透明度</span>
                        <span className="font-mono">
                          {Math.round(draft.reader.penConfig.opacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.3}
                        max={1}
                        step={0.05}
                        value={draft.reader.penConfig.opacity}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            reader: {
                              ...draft.reader,
                              penConfig: {
                                ...draft.reader.penConfig,
                                opacity: Number(e.target.value),
                              },
                            },
                          })
                        }
                        className="w-full accent-blue-600"
                      />
                    </div>
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800">
                    <HardDrive className="h-4 w-4 text-amber-600" />
                    <span>本地离线缓存管理</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    清理缓存仅释放本机空间，不会删除 Zotero 云端条目、笔记与批注。
                  </p>
                  {cacheStats && (
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                        <div className="font-bold text-slate-800">{cacheStats.pdfCount} 篇</div>
                        <div className="text-[10px] text-slate-500">
                          离线 PDF ({formatMB(cacheStats.pdfTotalBytes)})
                        </div>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                        <div className="font-bold text-slate-800">{cacheStats.textCacheCount} 个</div>
                        <div className="text-[10px] text-slate-500">MD 附件缓存</div>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                        <div className="font-bold text-slate-800">{cacheStats.journalRankCount} 本</div>
                        <div className="text-[10px] text-slate-500">期刊分区缓存</div>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await clearAllCachedPdfs();
                        refreshCacheStats();
                        onCacheCleared();
                        setCacheMsg('已清理全部离线 PDF 缓存');
                      }}
                      className="flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>清理全部离线 PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await clearAllTranslationCaches();
                        refreshCacheStats();
                        onCacheCleared();
                        setCacheMsg('已清理文本与译文缓存');
                      }}
                      className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
                    >
                      清理文本缓存
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await clearAllJournalRankCaches();
                        refreshCacheStats();
                        onCacheCleared();
                        setCacheMsg('已清理期刊分区缓存');
                      }}
                      className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-100"
                    >
                      清理期刊缓存
                    </button>
                  </div>
                  {cacheMsg && <p className="text-emerald-700">{cacheMsg}</p>}
                </section>

                {/* Local Config & Data Backup / Restore */}
                <section className="rounded-2xl border border-blue-200/80 bg-blue-50/30 p-4 space-y-3">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800">
                    <Save className="h-4 w-4 text-blue-600" />
                    <span>本地配置与数据备份 / 恢复</span>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    一键导出/恢复本机所有设置（Zotero、WebDAV、AI 供应商与模型、翻译与画笔偏好）、本地笔记、批注、阅读进度、AI 对话历史及自定义图表，方便重装 APK 或换机迁移（不含大体积离线 PDF 缓存）。恢复后将返回文库，下次同步会重新拉取文献。备份中待删除的笔记和批注会恢复可见，需要删除时请重新确认。
                  </p>

                  <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={backupIncludeSecrets}
                      onChange={(e) => setBackupIncludeSecrets(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>在 JSON 中明文保存 API Key 与 WebDAV 密码</span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={backupBusy}
                      onClick={() => void handleExportBackup()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      {backupBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span>导出完整备份 (JSON)</span>
                    </button>

                    <div className="flex items-center rounded-xl border border-slate-200 bg-white p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setRestoreMode('merge')}
                        className={`rounded-lg px-2 py-1 font-medium ${
                          restoreMode === 'merge'
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        合并恢复
                      </button>
                      <button
                        type="button"
                        onClick={() => setRestoreMode('overwrite')}
                        className={`rounded-lg px-2 py-1 font-medium ${
                          restoreMode === 'overwrite'
                            ? 'bg-amber-600 text-white'
                            : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        覆盖恢复
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={backupBusy || syncing}
                      onClick={() => backupFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>{syncing ? '同步结束后可恢复' : '从备份恢复'}</span>
                    </button>

                    {hasSnapshot && (
                      <button type="button" disabled={backupBusy || syncing} onClick={() => void handleImportBackupFile()}
                        className="rounded-xl border bg-white px-3 py-2 text-xs text-blue-700">
                        恢复上次覆盖前的快照
                      </button>
                    )}
                    <input
                      ref={backupFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          void handleImportBackupFile(file);
                        }
                        e.target.value = '';
                      }}
                    />
                  </div>

                  {backupMsg && (
                    <div
                      className={`rounded-xl p-2.5 text-[11px] ${
                        backupMsg.ok
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                      }`}
                    >
                      {backupMsg.text}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* === TAB 7: HELP & VERSION === */}
            {activeTab === 'help' && (
              <div className="space-y-4 text-xs">
                {/* Version Card */}
                <section className="rounded-2xl border border-blue-200/80 bg-gradient-to-br from-blue-50/80 to-indigo-50/50 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-blue-600" />
                      <h3 className="text-sm font-bold text-slate-900">
                        ZotInk 文献手写与 AI 阅读器
                      </h3>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-full bg-blue-600 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-white">
                        {APP_VERSION_NAME}
                      </span>
                      <span className="text-[11px] text-slate-500">{APP_RELEASE_DATE}</span>
                    </div>
                  </div>
                  {VERSION_CHANGELOG.map((rel) => (
                    <div key={rel.version} className="space-y-1.5 pt-1">
                      <div className="font-semibold text-slate-800">
                        {rel.version} · {rel.title}
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-[11px] text-slate-600 leading-relaxed">
                        {rel.highlights.map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>

                {/* PDF Editing Toolbar Icon Legend */}
                <section className="rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-800">PDF 编辑菜单栏图标说明</h3>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      为在平板屏幕上保留最大阅读空间，常用编辑工具采用纯图标展示，仅「截图翻译」「截图记笔记」「撤销」保留文字标签：
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {PDF_TOOLBAR_LEGEND.map((item) => (
                      <div
                        key={item.name}
                        className="flex items-start gap-2.5 rounded-xl border border-slate-100 bg-slate-50/70 p-2.5"
                      >
                        <div
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${item.colorClass}`}
                        >
                          {item.icon}
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800">{item.name}</div>
                          <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                            {item.desc}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Practical Usage Guide */}
                <section className="rounded-2xl border border-slate-200 p-4 space-y-3">
                  <h3 className="text-sm font-bold text-slate-800">快速上手与实用技巧</h3>
                  <div className="space-y-2.5 text-[11px] leading-relaxed text-slate-600">
                    <div className="rounded-xl bg-slate-50 p-3 space-y-1">
                      <div className="font-semibold text-slate-800">1. 手写笔防误触与双指缩放</div>
                      <p>
                        • 默认开启「手笔分离防误触」：选中钢笔/中性笔/荧光笔/矩形/箭头/擦除时，仅触控笔可写，手指/手掌可自由上下滑页或双指捏合缩放，不会留下误触笔迹。可在阅读页「偏好」气泡或「主题与缓存」中切换。
                      </p>
                      <p>
                        • 支持触控笔侧键/尾端硬件橡皮擦直接擦除笔迹；钢笔支持 3 个自定义色板、像素粗细以及压感力度/出锋/防手抖参数调节。
                      </p>
                    </div>

                    <div className="rounded-xl bg-slate-50 p-3 space-y-1">
                      <div className="font-semibold text-slate-800">2. 划词翻译、停靠翻译栏与自由缩放窗口</div>
                      <p>
                        • 划选 PDF 原文后，松手静置 1 秒无操作才会触发翻译（自动忽略换行符与英文断词连字符），方便在平板上从容拖动蓝色选词手柄。
                      </p>
                      <p>
                        • 划词浮窗右下角可按住拖动调整大小；切换到右侧边栏的「翻译」Tab 后，划词与截图翻译会直接停靠在右侧栏展示，<strong>不再弹出遮挡窗口</strong>。右侧边栏左边缘也可左右拖动自由调节宽度。
                      </p>
                    </div>

                    <div className="rounded-xl bg-slate-50 p-3 space-y-1">
                      <div className="font-semibold text-slate-800">3. 截图 OCR 翻译与 VL 视觉模型配置</div>
                      <p>
                        • 截图翻译同时支持「插件翻译（框内文本）」与「AI 视觉识图 OCR」。其中视觉识图 OCR 严格限定仅使用具备 <strong>VL</strong> 能力的模型。
                      </p>
                      <p>
                        • 请前往「设置 → AI 模型」点击「获取模型列表」勾选模型，再点击「测VL」或「一键检测全部 VL」实测保存；测试通过带绿色 VL 徽章的模型即可用于公式、表格、扫描版 PDF 的精准 OCR 翻译。
                      </p>
                    </div>

                    <div className="rounded-xl bg-slate-50 p-3 space-y-1">
                      <div className="font-semibold text-slate-800">4. AI 精读上下文、原文追溯与沙箱笔记</div>
                      <p>
                        • 在 PDF 中划词后，AI 对话输入框上方会自动出现「带入划词上下文」复选框（即便关闭划词翻译弹窗也会生效），勾选后即可针对该段落深入追问。
                      </p>
                      <p>
                        • 开启「原文追溯」后可展开回答下方的引文，再点「定位原文」。引文匹配只表示原文存在，结论仍需核对。自动写入仅限 AI 自建笔记。
                      </p>
                    </div>

                    <div className="rounded-xl bg-slate-50 p-3 space-y-1">
                      <div className="font-semibold text-slate-800">5. Zotero 与 WebDAV 同步</div>
                      <p>
                        • Zotero 同步负责文献条目、集合树、标签、批注与子笔记；WebDAV 负责大容量 PDF 与 Markdown 附件文件（兼容坚果云、群晖、Alist 等）。
                      </p>
                      <p>
                        • 在安卓全屏沉浸模式下，从屏幕上边缘或下边缘向内轻滑即可临时唤出系统状态栏与导航栏。
                      </p>
                    </div>
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200"
          >
            取消
          </button>
          <button
            disabled={backupBusy || syncing || saving || zoteroTesting}
            onClick={handleSaveFinal}
            className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <Save className="h-4 w-4" />
            <span>{syncing ? '同步完成后可保存' : saving ? '正在保存…' : '保存设置'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
