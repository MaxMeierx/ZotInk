// npm run hap:build prepares www first. Keep Android's dist and Gradle project untouched.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync, copyFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = fileURLToPath(new URL('../', import.meta.url));
const tools = join(root, '.tools');
const source = join(root, 'harmony');
const useOpen = process.argv.includes('--openharmony');
const env = { ...process.env };
const windows = process.platform === 'win32';
const projectFiles = ['AppScope', 'hvigor/hvigor-config.json5', 'hvigorfile.ts', 'oh-package.json5',
  'entry/build-profile.json5', 'entry/hvigorfile.ts', 'entry/oh-package.json5', 'entry/src/main'];
const args = ['--mode', 'module', '-p', 'product=default', '-p', 'module=entry@default',
  '-p', 'buildMode=debug', 'assembleHap', '--no-daemon'];

function run(cmd, params, cwd) {
  const result = spawnSync(cmd, params, { cwd, env, stdio: 'inherit', shell: windows });
  if (result.error?.code === 'ENOENT') {
    throw new Error('未找到 ' + cmd + '，请安装华为 Command Line Tools 并设置 HARMONY_TOOLS。详见 docs/harmony.md');
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(cmd + ' 构建失败，请查看上方日志。');
}

function configureJava() {
  const jdk = join(tools, 'jdk17');
  if (!env.JAVA_HOME && existsSync(jdk)) {
    const home = [jdk, ...readdirSync(jdk).map(name => join(jdk, name))]
      .find(dir => existsSync(join(dir, 'bin', windows ? 'java.exe' : 'java')));
    if (home) env.JAVA_HOME = home;
  }
  if (env.JAVA_HOME) env.PATH = join(env.JAVA_HOME, 'bin') + delimiter + env.PATH;
}

function unsignedProfile() {
  const profile = JSON.parse(readFileSync(join(source, 'build-profile.json5'), 'utf8'));
  profile.app.signingConfigs = [];
  for (const product of profile.app.products) delete product.signingConfig;
  return profile;
}

async function archiveProject() {
  // Include the compiled web assets, never the IDE workspace, signing config or credentials.
  const zip = new JSZip();
  zip.file('harmony/build-profile.json5', JSON.stringify(unsignedProfile(), null, 2));
  function add(relative) {
    const path = join(source, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path)) add(relative + '/' + name);
    } else if (stat.isFile() && !/\.(p7b|p12|cer|csr|key|jks|keystore)$/i.test(path)) {
      zip.file('harmony/' + relative, readFileSync(path));
    }
  }
  for (const name of projectFiles) add(name);
  const target = join(root, 'ZotInk-DevEco.zip');
  writeFileSync(target, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  console.log('解压后用 DevEco Studio 打开 harmony 文件夹：' + target);
}

function openBuild(dir) {
  // Compile against public API 20 in a disposable copy. Never rewrite signing settings.
  const base = join(tools, 'oh-build');
  env.OHOS_BASE_SDK_HOME = resolve(env.OHOS_BASE_SDK_HOME || join(base, 'sdk'));
  const modules = join(base, 'node_modules');
  const cli = join(modules, '@ohos/hvigor/bin/hvigor.js');
  if (!existsSync(cli) || !existsSync(join(env.OHOS_BASE_SDK_HOME, '20/ets/oh-uni-package.json'))) {
    throw new Error('缺少 OpenHarmony API 20 SDK 或 Hvigor，详见 docs/harmony.md');
  }
  env.NODE_PATH = modules;
  env.HOME = base;
  // Hvigor rejects SDK paths containing Chinese characters.
  const sdkLink = join(dir, 'sdk');
  symlinkSync(env.OHOS_BASE_SDK_HOME, sdkLink, 'junction');
  env.OHOS_BASE_SDK_HOME = sdkLink;
  for (const name of projectFiles) {
    cpSync(join(source, name), join(dir, name), { recursive: true });
  }
  const profile = unsignedProfile();
  Object.assign(profile.app.products[0], {
    runtimeOS: 'OpenHarmony', compatibleSdkVersion: 20, compileSdkVersion: 20, targetSdkVersion: 20,
  });
  writeFileSync(join(dir, 'build-profile.json5'), JSON.stringify(profile));
  // The public SDK calls the phone capability set "default".
  const manifestPath = join(dir, 'entry/src/main/module.json5');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.module.deviceTypes = manifest.module.deviceTypes.map(type => type === 'phone' ? 'default' : type);
  writeFileSync(manifestPath, JSON.stringify(manifest));
  run(process.execPath, [cli, ...args], dir);
}

function harmonyBuild() {
  const home = env.HARMONY_TOOLS || join(tools, 'command-line-tools');
  if (existsSync(home)) {
    env.DEVECO_SDK_HOME = join(home, 'sdk');
    env.PATH = [join(home, 'bin'), join(home, 'ohpm/bin'), join(home, 'hvigor/bin'), env.PATH].join(delimiter);
  }
  run(windows ? 'ohpm.bat' : 'ohpm', ['install', '--all'], source);
  run(windows ? 'hvigorw.bat' : 'hvigorw', args, source);
}

async function exportHap(dir) {
  const out = join(dir, 'entry/build/default/outputs/default');
  const artifacts = readdirSync(out).filter(name => /^entry-default-(un)?signed\.hap$/.test(name));
  if (!artifacts.length) throw new Error('未找到 HAP，请检查 ' + out);
  for (const name of artifacts) {
    const input = join(out, name);
    const zip = await JSZip.loadAsync(readFileSync(input), { checkCRC32: true });
    const entries = Object.keys(zip.files);
    const required = ['module.json', 'ets/modules.abc', 'resources.index', 'resources/rawfile/www/index.html'];
    const missing = required.filter(file => !zip.file(file));
    if (missing.length || !entries.some(file => /\/assets\/pdf\.worker[^/]*\.mjs$/.test(file))) {
      throw new Error('HAP 内容不完整，检查 PDF Worker 及 ' + missing.join(', '));
    }
    const signed = name.endsWith('-signed.hap');
    const suffix = (useOpen ? 'OpenHarmony' : 'HarmonyOS') + (signed ? '-signed' : '-unsigned');
    const target = join(root, 'ZotInk-' + suffix + '.hap');
    copyFileSync(input, target);
    console.log('已检查并导出 ' + target);
    if (!signed) console.log('未签名包不能直接安装到鸿蒙真机。请按照 docs/harmony.md 配置真机签名。');
  }
}

if (process.argv.includes('--project')) {
  await archiveProject();
  process.exit(0);
}
configureJava();
const project = useOpen ? mkdtempSync(join(tmpdir(), 'zotink-hap-')) : source;
try {
  if (useOpen) openBuild(project);
  else harmonyBuild();
  await exportHap(project);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (useOpen) rmSync(project, { recursive: true, force: true });
}
