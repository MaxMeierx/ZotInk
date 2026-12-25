# ZotInk · 安卓平板文献手写与 AI 阅读器

专为安卓平板与触控笔打造的个人文献阅读 App，基于 **React + TypeScript + PDF.js + Capacitor** 构建，支持电脑浏览器调试、局域网平板直连体验，以及一键打包为离线安卓 APK。

## 核心功能

1. **Zotero 同步 + 自定义 WebDAV**
   - 使用 Zotero Private API Key 一键识别账号并增量同步分类目录、文献条目、子笔记与原生批注。
   - 支持配置坚果云、群晖 NAS、Alist 等任意自定义 WebDAV（自动兼容 Zotero 的 `/zotero/<key>.zip` 与 `.prop` 格式），PDF 下载后缓存在本地 IndexedDB 支持离线打开。
2. **手写笔批注 + 高亮回传 Zotero**
   - 基于与 Zotero 桌面端同源的 PDF.js 渲染与坐标体系。
   - 支持触控笔 **手笔分离防误触**（仅笔书写、手指自由滑动缩放）、压感平滑笔迹、5 色高亮、批注备注与橡皮擦。
   - 修改后的高亮、备注和手写墨水（`ink`）可直接按 Zotero 原生 `annotation` 格式回传云端，与电脑端 Zotero 6/7 双向互通。
3. **自定义 Markdown 笔记回传 Zotero**
   - 内置 Markdown 编辑器与实时预览，支持从划词翻译或 AI 对话一键摘录到笔记。
   - 支持两种回传方式：**同步为 Zotero 原生子笔记（HTML）**，或 **打包为 `.md` 文件附件上传至 Zotero + WebDAV**。
4. **AI 智能伴读与翻译**
   - 支持任意 OpenAI 兼容接口（内置 DeepSeek、硅基流动、Gemini、OpenAI、本地 Ollama 快捷预设）。
   - 支持 **划词即时翻译**、**选中文段带上下文提问**、**双栏论文启发式排版解析与逐段双语对照翻译**，以及 **全文上下文问答**。

---

## 快速运行（电脑 + 安卓平板局域网直连）

1. 在电脑上安装 [Node.js LTS（v22+）](https://nodejs.org/)。
2. 在项目目录打开终端，执行：
   ```bash
   npm install
   npm run dev
   ```
3. 终端会显示局域网地址（例如 `http://192.168.x.x:18080`）：
   - 电脑浏览器打开即可调试；
   - **安卓平板连同一个 Wi-Fi**，用浏览器打开该局域网地址，即可直接真机测试触控笔手写防误触、双栏阅读、WebDAV 和 AI 对话（内置本地代理已自动解决跨域问题）。

---

## 一键本地打包安卓 APK（免装 Android Studio，自动检测配置环境）

项目内置了全自动打包脚本 [scripts/build-android-apk.mjs](scripts/build-android-apk.mjs) 和 Windows 一键入口 [build-apk.bat](build-apk.bat)：

- **方式 A（推荐，Windows 最省事）**：直接双击项目根目录的 `build-apk.bat`，或运行：
  ```powershell
  npm run apk:build
  ```
  脚本会自动检测并补齐便携版 JDK 17 与 Android 34 SDK（走国内清华/腾讯/阿里云加速镜像），编译完成后在项目根目录生成 **`ZotInk-debug.apk`**，直接传到安卓平板即可安装！

- **方式 B（GitHub 云端自动打包）**：推送到你的个人 GitHub 仓库后，在 **Actions** 页面等待 [build-android-apk.yml](.github/workflows/build-android-apk.yml) 运行完成，下载 `ZotInk-Android-APK` 即可。
