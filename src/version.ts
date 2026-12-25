export const APP_VERSION = '1.0';
export const APP_VERSION_NAME = 'v1.0';
export const APP_RELEASE_DATE = '2026-12-20';

export interface VersionChangelogItem {
  version: string;
  date: string;
  title: string;
  highlights: string[];
}

export const VERSION_CHANGELOG: VersionChangelogItem[] = [
  {
    version: 'v1.0',
    date: APP_RELEASE_DATE,
    title: '首个完整正式版 · 安卓平板文献精读与 AI 助手',
    highlights: [
      'Zotero 文库嵌套集合同步、WebDAV 附件下载/上传、EasyScholar 影响因子与中科院/JCR/CCF 分区展示',
      '沉浸式全屏 PDF 阅读器：双指无移位缩放、双屏对照、护眼纸张着色、缩略图与大纲侧栏、原版/带批注 PDF 导出',
      '触控笔防误触手写引擎：钢笔（可调压感/笔锋/平滑/不透明度）、无压感中性笔、荧光笔、3 自定义色板与像素粗细',
      '划词翻译 1 秒静置防抖 + 可拖动大小浮窗 + 右侧可拖动「翻译」Tab（含截图 OCR 翻译，展示时自动免弹窗）',
      '多供应商多模型 AI 问答：在线拉取模型列表勾选、VL 视觉能力实测保存（OCR 严格仅用 VL 模型）、划词上下文勾选、原文页码追溯与 AI 沙箱自建笔记',
      '实时渲染 Markdown 笔记编辑、PDF 截图直插活跃笔记、Zotero 子笔记与 .md 附件同步',
    ],
  },
];
