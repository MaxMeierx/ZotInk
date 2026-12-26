export const APP_VERSION = '1.2.1';
export const APP_VERSION_NAME = 'v1.2.1';
export const APP_RELEASE_DATE = '2026-12-26';

export interface VersionChangelogItem {
  version: string;
  date: string;
  title: string;
  highlights: string[];
}

export const VERSION_CHANGELOG: VersionChangelogItem[] = [
  {
    version: 'v1.2.1',
    date: APP_RELEASE_DATE,
    title: '安卓全屏边缘延伸修复 & 安装包版本号自动同步',
    highlights: [
      '修复安卓端隐藏状态栏后顶部仍留空白条的问题（启用 Edge-to-Edge 无缝延伸、横屏长边挖孔铺满并保留软键盘避让）',
      '安卓 APK 的 versionName 与 versionCode 现自动与发布版本保持同步，应用内版本号同步更新',
    ],
  },
  {
    version: 'v1.2.0',
    date: '2026-12-26',
    title: 'AI 多会话、停止键修复与翻译交互优化',
    highlights: [
      'AI 对话新增多会话（Session）管理与紧凑顶部交互，支持新建、切换、重命名、删除与旧记录无缝迁移',
      '修复安卓端 AI 对话停止键无反应问题，支持即时中断请求与流式读取',
      'AI 回答导出到笔记自动彻底清理「〔出处未匹配〕」、孤立角标与原始引文标签',
      '翻译设置支持自定义划词静置触发间隔（0.2s ~ 3.0s），修复切换页签/折叠侧栏重复触发上次截图翻译的问题',
    ],
  },
  {
    version: 'v1.1',
    date: '2026-12-25',
    title: '单篇论文省 Token 智能阅读助手',
    highlights: [
      '本地按页分块索引与中英双语检索，支持「按需 / 仅选区 / 当前页 / 全文」范围控制与结构化精读',
      '新增框选图表与公式问答、真随机验证码 VL 视觉测试与原文引文坐标核验定位',
    ],
  },
  {
    version: 'v1.0',
    date: '2026-12-20',
    title: '首个完整正式版 · 安卓平板文献精读与 AI 助手',
    highlights: [
      'Zotero 文库嵌套集合同步、WebDAV 附件下载/上传、EasyScholar 影响因子与中科院/JCR/CCF 分区展示',
      '沉浸式全屏 PDF 阅读器：双指无移位缩放、双屏对照、护眼纸张着色、缩略图与大纲侧栏、原版/带批注 PDF 导出',
      '触控笔防误触手写引擎：钢笔（可调压感/笔锋/平滑/不透明度）、无压感中性笔、荧光笔、3 自定义色板与像素粗细',
      '划词翻译静置防抖 + 可拖动大小浮窗 + 右侧可拖动「翻译」Tab（含截图 OCR 翻译，展示时自动免弹窗）',
      '多供应商多模型 AI 问答：在线拉取模型列表勾选、VL 视觉能力实测保存（OCR 严格仅用 VL 模型）、划词上下文勾选、原文页码追溯与 AI 沙箱自建笔记',
      '实时渲染 Markdown 笔记编辑、PDF 截图直插活跃笔记、Zotero 子笔记与 .md 附件同步',
    ],
  },
];
