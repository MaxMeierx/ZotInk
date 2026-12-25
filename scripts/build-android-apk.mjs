#!/usr/bin/env node
/**
 * ZotInk One-Click Android APK Builder (Windows & Linux/WSL)
 * Features:
 * 1. Checks Node.js, npm dependencies, JDK 17, and Android SDK 34
 * 2. Auto-downloads portable JDK 17 (Tsinghua Mirror) & Android cmdline-tools if missing
 * 3. Auto-installs Android SDK platform 34, build-tools 34.0.0, platform-tools & accepts licenses
 * 4. Runs TypeScript check, Vite build, and Capacitor Android sync
 * 5. Configures fast China Gradle/Maven mirrors, non-ASCII path support, and AndroidManifest permissions
 * 6. Compiles and exports `ZotInk-debug.apk` to project root
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const isWin = process.platform === 'win32';
const rootDir = process.cwd();
const toolsDir = path.join(rootDir, '.tools');
const androidDir = path.join(rootDir, 'android');

const JDK_TSINGHUA_BASE = isWin
  ? 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium/17/jdk/x64/windows/'
  : 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium/17/jdk/x64/linux/';
const CMDLINE_TOOLS_URL = isWin
  ? 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip'
  : 'https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip';

function logStep(title) {
  console.log(`\n========================================\n▶ ${title}\n========================================`);
}

function runCommand(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: options.stdinText !== undefined ? ['pipe', 'inherit', 'inherit'] : ['ignore', 'inherit', 'inherit'],
      cwd: options.cwd || rootDir,
      env: options.env || process.env,
      shell: false,
    });
    if (options.stdinText !== undefined && child.stdin) {
      child.stdin.write(options.stdinText);
      child.stdin.end();
    }
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`命令失败 (${cmd} ${args.join(' ')})，退出码：${code}`));
    });
    child.on('error', reject);
  });
}

async function downloadFile(url, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  console.log(`正在下载：${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`下载失败（HTTP ${res.status}）：${url}`);
  }
  const total = Number(res.headers.get('content-length') || 0);
  let loaded = 0;
  let lastPct = -1;
  const reader = res.body.getReader();
  const out = fs.createWriteStream(destPath);
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out.write(Buffer.from(value));
    loaded += value.byteLength;
    if (total > 0) {
      const pct = Math.floor((loaded / total) * 100);
      if (pct >= lastPct + 20) {
        lastPct = pct;
        console.log(`  进度：${pct}% (${(loaded / 1048576).toFixed(1)} MB)`);
      }
    }
  }
  await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  console.log(`下载完成：${path.basename(destPath)} (${(loaded / 1048576).toFixed(1)} MB)`);
}

async function extractArchive(archivePath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (archivePath.endsWith('.tar.gz')) {
    await runCommand('tar', ['-xzf', archivePath, '-C', destDir]);
    return;
  }
  if (isWin) {
    await runCommand('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
    ]);
  } else {
    await runCommand('python3', [
      '-c',
      `import zipfile; zipfile.ZipFile(${JSON.stringify(archivePath)}).extractall(${JSON.stringify(destDir)})`,
    ]);
  }
}

function findExistingJdk17() {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(process.env.JAVA_HOME);
  const localJdkRoot = path.join(toolsDir, 'jdk17');
  if (fs.existsSync(localJdkRoot)) {
    for (const d of fs.readdirSync(localJdkRoot)) {
      const full = path.join(localJdkRoot, d);
      if (fs.statSync(full).isDirectory()) candidates.push(full);
    }
  }
  const javaBin = isWin ? 'java.exe' : 'java';
  for (const dir of candidates) {
    const exe = path.join(dir, 'bin', javaBin);
    if (!fs.existsSync(exe)) continue;
    const probe = spawnSync(exe, ['-version'], { encoding: 'utf8' });
    const out = `${probe.stdout || ''}${probe.stderr || ''}`;
    if (/version "17\.|version "21\./.test(out)) {
      return dir;
    }
  }
  return null;
}

async function ensureJdk17() {
  const existing = findExistingJdk17();
  if (existing) {
    console.log(`✓ 已检测到 JDK：${existing}`);
    return existing;
  }
  console.log('未检测到 JDK 17，正在从清华镜像自动下载便携版 Temurin JDK 17...');
  const indexHtml = await (await fetch(JDK_TSINGHUA_BASE)).text();
  const ext = isWin ? '\\.zip' : '\\.tar\\.gz';
  const re = new RegExp(`href="(OpenJDK17U-jdk_x64_[^"]+${ext})"`, 'g');
  const matches = [...indexHtml.matchAll(re)].map((m) => m[1]);
  const filename = matches[matches.length - 1];
  if (!filename) throw new Error('无法从清华镜像解析 JDK 17 下载地址');

  const archivePath = path.join(toolsDir, filename);
  await downloadFile(`${JDK_TSINGHUA_BASE}${filename}`, archivePath);
  const jdkRoot = path.join(toolsDir, 'jdk17');
  await extractArchive(archivePath, jdkRoot);
  fs.rmSync(archivePath, { force: true });

  const found = findExistingJdk17();
  if (!found) throw new Error('JDK 17 解压后未找到 bin/java');
  console.log(`✓ 便携版 JDK 17 就绪：${found}`);
  return found;
}

async function ensureAndroidSdk(javaHome) {
  const envSdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const defaultSdk = path.join(toolsDir, 'android-sdk');
  const sdkDir =
    envSdk && fs.existsSync(path.join(envSdk, 'platforms', 'android-34')) ? envSdk : defaultSdk;
  const androidUserHome = path.join(toolsDir, 'android-user-home');
  fs.mkdirSync(sdkDir, { recursive: true });
  fs.mkdirSync(androidUserHome, { recursive: true });

  const sdkManagerBin = isWin
    ? path.join(sdkDir, 'cmdline-tools', 'latest', 'bin', 'sdkmanager.bat')
    : path.join(sdkDir, 'cmdline-tools', 'latest', 'bin', 'sdkmanager');

  if (!fs.existsSync(sdkManagerBin)) {
    console.log('未检测到 Android Command-Line Tools，正在自动下载...');
    const zipPath = path.join(toolsDir, 'cmdline-tools.zip');
    await downloadFile(CMDLINE_TOOLS_URL, zipPath);
    const tmpDir = path.join(toolsDir, 'tmp-cmdline');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await extractArchive(zipPath, tmpDir);
    const latestDir = path.join(sdkDir, 'cmdline-tools', 'latest');
    fs.rmSync(latestDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(latestDir), { recursive: true });
    fs.renameSync(path.join(tmpDir, 'cmdline-tools'), latestDir);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });
  }

  const requiredChecks = [
    { pkg: 'platform-tools', checkPath: path.join(sdkDir, 'platform-tools', isWin ? 'adb.exe' : 'adb') },
    { pkg: 'platforms;android-34', checkPath: path.join(sdkDir, 'platforms', 'android-34', 'android.jar') },
    { pkg: 'build-tools;34.0.0', checkPath: path.join(sdkDir, 'build-tools', '34.0.0', isWin ? 'aapt2.exe' : 'aapt2') },
  ];
  const missing = requiredChecks.filter((c) => !fs.existsSync(c.checkPath)).map((c) => c.pkg);

  const sdkEnv = {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: sdkDir,
    ANDROID_SDK_ROOT: sdkDir,
    ANDROID_USER_HOME: androidUserHome,
    PATH: `${path.join(javaHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`,
  };

  if (missing.length > 0) {
    console.log(`正在安装缺失的 Android SDK 组件：${missing.join(', ')}`);
    const yesInput = Array(40).fill('y').join(os.EOL) + os.EOL;
    if (isWin) {
      await runCommand('cmd.exe', ['/c', sdkManagerBin, `--sdk_root=${sdkDir}`, ...missing], {
        env: sdkEnv,
        stdinText: yesInput,
      });
    } else {
      fs.chmodSync(sdkManagerBin, 0o755);
      await runCommand(sdkManagerBin, [`--sdk_root=${sdkDir}`, ...missing], {
        env: sdkEnv,
        stdinText: yesInput,
      });
    }
  } else {
    console.log(`✓ Android SDK 34、build-tools 34.0.0、platform-tools 均已就绪：${sdkDir}`);
  }

  return { sdkDir, androidUserHome };
}

function toJavaPropertiesValue(str) {
  let out = '';
  for (const ch of str) {
    const code = ch.charCodeAt(0);
    if (ch === '\\') out += '\\\\';
    else if (ch === ':') out += '\\:';
    else if (code > 127) out += `\\u${code.toString(16).padStart(4, '0')}`;
    else out += ch;
  }
  return out;
}

function patchAndroidConfig(sdkDir) {
  // 1. local.properties (ISO-8859-1 \uXXXX safe for Chinese folder paths)
  fs.writeFileSync(
    path.join(androidDir, 'local.properties'),
    `sdk.dir=${toJavaPropertiesValue(sdkDir)}\n`,
    'ascii',
  );

  // 2. gradle.properties (UTF-8 + non-ASCII path override + 2GB heap)
  const gradlePropsPath = path.join(androidDir, 'gradle.properties');
  let gradleProps = fs.existsSync(gradlePropsPath) ? fs.readFileSync(gradlePropsPath, 'utf8') : '';
  if (!gradleProps.includes('android.overridePathCheck=true')) {
    gradleProps += '\nandroid.overridePathCheck=true\n';
  }
  gradleProps = gradleProps.replace(
    /org\.gradle\.jvmargs=.*/,
    'org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8',
  );
  fs.writeFileSync(gradlePropsPath, gradleProps, 'utf8');

  // 3. Fast China Maven mirrors in android/build.gradle
  const buildGradlePath = path.join(androidDir, 'build.gradle');
  let buildGradle = fs.readFileSync(buildGradlePath, 'utf8');
  if (!buildGradle.includes('maven.aliyun.com')) {
    buildGradle = buildGradle.replace(
      /repositories\s*\{\s*google\(\)/g,
      `repositories {\n        maven { url 'https://maven.aliyun.com/repository/google' }\n        maven { url 'https://maven.aliyun.com/repository/public' }\n        maven { url 'https://maven.aliyun.com/repository/gradle-plugin' }\n        google()`,
    );
    fs.writeFileSync(buildGradlePath, buildGradle, 'utf8');
  }

  // 4. Fast Tencent Gradle wrapper mirror
  const wrapperPath = path.join(androidDir, 'gradle', 'wrapper', 'gradle-wrapper.properties');
  if (fs.existsSync(wrapperPath)) {
    let wrap = fs.readFileSync(wrapperPath, 'utf8');
    wrap = wrap.replace(
      'services.gradle.org/distributions/',
      'mirrors.cloud.tencent.com/gradle/',
    );
    fs.writeFileSync(wrapperPath, wrap, 'utf8');
  }

  // 5. AndroidManifest.xml (cleartext HTTP for LAN WebDAV/Ollama + largeHeap for big PDFs)
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    if (!manifest.includes('android:usesCleartextTraffic')) {
      manifest = manifest.replace(
        '<application',
        '<application\n        android:usesCleartextTraffic="true"\n        android:largeHeap="true"',
      );
      fs.writeFileSync(manifestPath, manifest, 'utf8');
    }
  }
}

async function main() {
  fs.mkdirSync(toolsDir, { recursive: true });

  logStep('1/5 检查 Node.js 与项目依赖');
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) throw new Error(`需要 Node.js 18+，当前版本：${process.versions.node}`);
  console.log(`✓ Node.js v${process.versions.node}`);

  if (!fs.existsSync(path.join(rootDir, 'node_modules'))) {
    console.log('未检测到 node_modules，正在执行 npm install...');
    await runCommand(isWin ? 'npm.cmd' : 'npm', ['install']);
  } else {
    console.log('✓ node_modules 已就绪');
  }

  logStep('2/5 构建 Web 前端产物与同步 Capacitor 安卓工程');
  await runCommand(process.execPath, [path.join(rootDir, 'node_modules/typescript/bin/tsc'), '--noEmit']);
  await runCommand(process.execPath, [path.join(rootDir, 'node_modules/vite/bin/vite.js'), 'build']);

  const capBin = path.join(rootDir, 'node_modules/@capacitor/cli/bin/capacitor');
  if (!fs.existsSync(androidDir)) {
    await runCommand(process.execPath, [capBin, 'add', 'android']);
  }
  await runCommand(process.execPath, [capBin, 'sync', 'android']);

  logStep('3/5 检查并配置 JDK 17 与 Android SDK 34');
  const javaHome = await ensureJdk17();
  const { sdkDir, androidUserHome } = await ensureAndroidSdk(javaHome);

  logStep('4/5 写入国内加速镜像与安卓清单配置');
  patchAndroidConfig(sdkDir);
  console.log('✓ 安卓构建配置完成');

  logStep('5/5 执行 Gradle 编译生成 APK');
  const gradleHome = path.join(toolsDir, 'gradle-home');
  fs.mkdirSync(gradleHome, { recursive: true });

  const buildEnv = {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: sdkDir,
    ANDROID_SDK_ROOT: sdkDir,
    ANDROID_USER_HOME: androidUserHome,
    GRADLE_USER_HOME: gradleHome,
    PATH: `${path.join(javaHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`,
  };

  if (isWin) {
    await runCommand('cmd.exe', ['/c', 'gradlew.bat', 'assembleDebug', '--no-daemon'], {
      cwd: androidDir,
      env: buildEnv,
    });
  } else {
    const gradlew = path.join(androidDir, 'gradlew');
    fs.chmodSync(gradlew, 0o755);
    await runCommand(gradlew, ['assembleDebug', '--no-daemon'], {
      cwd: androidDir,
      env: buildEnv,
    });
  }

  const apkSrc = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  const apkDest = path.join(rootDir, 'ZotInk-debug.apk');
  fs.copyFileSync(apkSrc, apkDest);
  const sizeMB = (fs.statSync(apkDest).size / (1024 * 1024)).toFixed(2);

  console.log('\n========================================');
  console.log(`🎉 APK 打包成功！`);
  console.log(`输出路径：${apkDest}`);
  console.log(`文件大小：${sizeMB} MB`);
  console.log('直接发送到安卓平板或手机（LocalSend / 微信 / QQ / 数据线）点击安装即可！');
  console.log('========================================\n');
}

main().catch((err) => {
  console.error('\n❌ APK 打包失败：', err.message || err);
  process.exit(1);
});
