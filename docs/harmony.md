# ZotInk 鸿蒙 6.0 测试指南

工程位于 `harmony/`，使用 Stage 模型、ArkTS 和 ArkWeb，最低版本为 HarmonyOS 6.0.0（API 20）。默认包名为 `com.zotink.reader`。Android 工程、签名和 `npm run apk:build` 继续独立使用。

## 第一次在华为平板上运行

1. 如果拿到的是 `ZotInk-DevEco.zip`，解压到英文路径，例如 `D:\ZotInk`。压缩包已经包含编译后的网页，无需另装前端依赖。如果直接使用仓库，在项目根目录安装 Node.js 22 和 npm，运行 `npm ci` 和 `npm run hap:web`。
2. 在安装了 [DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/) 和 HarmonyOS 6.0 或更高版本 SDK 的电脑上，选择 **Open**，打开包含 `AppScope`、`entry` 和 `build-profile.json5` 的 **harmony** 目录。等待工程同步完成。
3. 平板在「设置 → 关于本机」连续点击版本号打开开发者模式，按系统提示重启。在「系统和更新 → 开发人员选项」打开 USB 调试。用数据线连接电脑，在设备上允许本次调试，确认 IDE 的设备列表已显示平板。
4. 进入 **File → Project Structure → Project → Signing Configs**。登录有调试权限的华为开发者账号，勾选 **Automatically generate signature**，如有 **Support HarmonyOS** 也勾选，应用并确认。保持目标设备连接。若提示包名已被占用，修改 `AppScope/app.json5` 的 `bundleName` 为自己可用的唯一包名，重新配置签名。切换包名会使用独立的本地数据库。
5. 选择 **entry** 和目标设备，点击绿色 **Run** 即可编译、安装和启动。只需导出时用 **Build → Build Hap(s)/APP(s) → Build Hap(s)**，查看 `entry/build/default/outputs/default/entry-default-signed.hap`。若仅有 `unsigned.hap`，请先完成第 4 步。调试签名只适用于对应的调试设备。

请在工程副本上配置签名。不要把签名后的 `build-profile.json5`、证书、密钥、密码或 Profile 提交到 Git。参考[华为真机运行指南](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/start-with-ets-stage/)。

## Linux 命令行构建 HarmonyOS HAP

从[华为下载中心](https://developer.huawei.com/consumer/cn/download/command-line-tools-for-hmos)登录获取 **Linux x64 Command Line Tools**，核对下载页的 SHA-256。以下以 6.0.x 工具、JDK 17 和 Node.js 22 为例。SDK 和工具目录建议使用英文路径。项目如已有 `.tools/jdk17/` 下的 JDK，脚本会自动使用。

```bash
# 在仓库根目录执行。将下载文件名改为实际版本
mkdir -p "$HOME/huawei"
unzip "$HOME/Downloads/commandline-tools-linux-x64-6.0.2.642.zip" -d "$HOME/huawei"
export HARMONY_TOOLS="$HOME/huawei/command-line-tools"
# HARMONY_TOOLS 下应直接包含 sdk 和 bin
npm ci
npm run hap:build
```

构建会先将前端打入 `harmony/entry/src/main/resources/rawfile/www`，然后调用 ohpm 和 Hvigor。在仓库根目录查看 `ZotInk-HarmonyOS-unsigned.hap` 或 `ZotInk-HarmonyOS-signed.hap`。如果 SDK 提示目录含非法字符，使用上方工程压缩包解压到纯英文路径。若仅安装了命令行工具且没有签名材料，建议按第一节用 DevEco Studio 自动签名。已有调试签名时可用以下命令安装。

```bash
export PATH="$HARMONY_TOOLS/sdk/default/openharmony/toolchains:$PATH"
hdc list targets
hdc install -r ZotInk-HarmonyOS-signed.hap
```

[华为命令行构建说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-command-line-building-app/)

## OpenHarmony 编译验证

没有华为商用 SDK 时，可以用 [OpenHarmony 6.0 Release 的公开 SDK](https://gitee.com/openharmony/docs/blob/master/en/release-notes/OpenHarmony-v6.0-release.md) 检查 ArkTS、资源和打包流程。由此产生的 `ZotInk-OpenHarmony-unsigned.hap` 是 OpenHarmony API 20 产物，不能直接安装到华为鸿蒙真机。真机请从同一份源码按第一节重新构建和签名。

在本机已装好公开 SDK 和 Hvigor 的情况下，运行 `npm run hap:open`。在新 Linux 环境中，先准备 JDK 17、Node.js、项目 npm 依赖，再执行以下命令。需要约 2.5 GB 下载量和额外的解压空间。

```bash
mkdir -p .tools/oh-build/sdk/20
(
  set -e
  cd .tools/oh-build
  test -f package.json || echo '{"private":true}' > package.json
  test -f .npmrc || printf '@ohos:registry=https://repo.harmonyos.com/npm/\n@baize:registry=https://repo.harmonyos.com/npm/\n' > .npmrc
  npm install --ignore-scripts --save-exact @ohos/hvigor@6.20.0 @ohos/hvigor-ohos-plugin@6.20.0
  curl -fLO https://repo.huaweicloud.com/openharmony/os/6.0-Release/ohos-sdk-windows_linux-public.tar.gz
  echo 'a315834ac133625efc912bd078f3e2b2550868d04aef1b5aa4f9679c8b3c9d8e  ohos-sdk-windows_linux-public.tar.gz' | sha256sum -c -
  tar -xzf ohos-sdk-windows_linux-public.tar.gz linux
  for file in linux/*.zip; do unzip -qo "$file" -d sdk/20; done
)
npm run hap:open
npm run test:harmony -- ZotInk-OpenHarmony-unsigned.hap
```

## 测试范围

- 先用非敏感 PDF，测试导入、翻页、缩放、双栏、钢笔和橡皮擦。返回文库，彻底关闭后重开，检查 PDF 和笔迹是否保留。卸载或清除应用数据会影响本地缓存。
- 使用 M-Pencil 对比轻重笔画，开启仅笔模式，用手指滑动并让手掌接触屏幕。桌面模拟笔事件无法验证压感、延迟或防误触。
- 第一版使用 ArkWeb 直接发起网络请求。只支持允许该来源跨域访问的服务。Zotero、WebDAV、翻译、AI 与 PDF/备份导出尚未在真机上验证。浏览器下载提示不能保证文件已写入鸿蒙文档目录，暂时不要用唯一一份重要资料做测试。
- 改动 React 后重新运行 `npm run hap:web` 再在 IDE 中构建，或运行 `npm run hap:project` 重新导出完整工程。运行 `npm run test:harmony` 可在 Chromium 中测试编译后的网页资源，可通过 `CHROMIUM_PATH` 指定浏览器。
