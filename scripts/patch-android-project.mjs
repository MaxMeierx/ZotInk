#!/usr/bin/env node
/**
 * Shared Android native project patcher invoked by both:
 * - scripts/build-android-apk.mjs (local APK build)
 * - .github/workflows/build-android-apk.yml (CI APK build)
 *
 * Applies:
 * 1. AndroidManifest.xml: cleartext HTTP (LAN WebDAV/Ollama), largeHeap (big PDFs), adjustResize
 * 2. res/values/styles.xml: transparent system bars + launch-screen fullscreen
 * 3. MainActivity.java: true edge-to-edge immersive fullscreen (hides status & navigation bars
 *    with swipe-to-reveal, draws into cutout/landscape top edges with no blank strip, preserves IME resize)
 * 4. app/build.gradle: synchronizes versionName & monotonic versionCode from tag / package.json,
 *    and wires fixed signing keystore (if configured via env vars or .signing/signing.env)
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function findFileRecursive(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFileRecursive(full, targetName);
      if (found) return found;
    } else if (entry.name === targetName) {
      return full;
    }
  }
  return null;
}

function parseSimpleEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function escapeJavaProperty(val) {
  return String(val).replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

export function resolveSigningConfig(rootDir = process.cwd()) {
  const localEnv = parseSimpleEnvFile(path.join(rootDir, '.signing', 'signing.env'));
  const keystorePathRaw = (
    process.env.ZOTINK_KEYSTORE_PATH ||
    localEnv.ZOTINK_KEYSTORE_PATH ||
    ''
  ).trim();
  const storePassword = (
    process.env.ZOTINK_KEYSTORE_PASSWORD ||
    localEnv.ZOTINK_KEYSTORE_PASSWORD ||
    ''
  ).trim();
  const keyAlias = (process.env.ZOTINK_KEY_ALIAS || localEnv.ZOTINK_KEY_ALIAS || 'zotink').trim();
  const keyPassword = (
    process.env.ZOTINK_KEY_PASSWORD ||
    localEnv.ZOTINK_KEY_PASSWORD ||
    storePassword
  ).trim();

  if (!keystorePathRaw || !storePassword || !keyAlias) {
    return null;
  }
  const absPath = path.isAbsolute(keystorePathRaw)
    ? keystorePathRaw
    : path.resolve(rootDir, keystorePathRaw);
  if (!fs.existsSync(absPath)) {
    return null;
  }
  return {
    keystorePath: absPath,
    storePassword,
    keyAlias,
    keyPassword,
  };
}

export function resolveAndroidVersion(rootDir = process.cwd()) {
  let raw = (process.env.ZOTINK_VERSION || '').trim();
  if (!raw && process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME) {
    raw = process.env.GITHUB_REF_NAME.trim();
  }
  if (!raw) {
    const pkgPath = path.join(rootDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (typeof pkg.version === 'string' && pkg.version.trim()) {
          raw = pkg.version.trim();
        }
      } catch {
        // ignore
      }
    }
  }
  const versionName = (raw || '1.0.0').replace(/^v/i, '');
  const parts = versionName.split(/[^0-9]+/).filter(Boolean).map(Number);
  const major = Number.isFinite(parts[0]) ? parts[0] : 1;
  const minor = Number.isFinite(parts[1]) ? parts[1] : 0;
  const patch = Number.isFinite(parts[2]) ? parts[2] : 0;
  // Always strictly greater than Capacitor's template default versionCode 1
  const versionCode = Math.max(2, major * 10000 + minor * 100 + patch);
  return { versionName, versionCode };
}

export function patchAndroidAppProject(androidDir, rootDir = process.cwd()) {
  const { versionName, versionCode } = resolveAndroidVersion(rootDir);
  const signing = resolveSigningConfig(rootDir);

  // 1. AndroidManifest.xml
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifestPath)) {
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    if (!manifest.includes('android:usesCleartextTraffic')) {
      manifest = manifest.replace(
        '<application',
        '<application\n        android:usesCleartextTraffic="true"\n        android:largeHeap="true"',
      );
    }
    if (!manifest.includes('android:windowSoftInputMode')) {
      manifest = manifest.replace(
        'android:name=".MainActivity"',
        'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"',
      );
    }
    fs.writeFileSync(manifestPath, manifest, 'utf8');
  }

  // 2. styles.xml (transparent system bar backgrounds + launch-screen fullscreen)
  const stylesPath = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'styles.xml');
  if (fs.existsSync(stylesPath)) {
    let styles = fs.readFileSync(stylesPath, 'utf8');
    if (!styles.includes('android:windowDrawsSystemBarBackgrounds')) {
      styles = styles.replace(
        /(<style name="AppTheme\.NoActionBar"[^>]*>)/,
        '$1\n        <item name="android:statusBarColor">@android:color/transparent</item>\n        <item name="android:navigationBarColor">@android:color/transparent</item>\n        <item name="android:windowDrawsSystemBarBackgrounds">true</item>',
      );
    }
    if (!styles.includes('android:windowFullscreen')) {
      styles = styles.replace(
        /(<style name="AppTheme\.NoActionBarLaunch"[^>]*>)/,
        '$1\n        <item name="android:windowFullscreen">true</item>',
      );
    }
    fs.writeFileSync(stylesPath, styles, 'utf8');
  }

  // 3. app/build.gradle (sync versionCode & versionName + optional fixed signing config)
  const appDir = path.join(androidDir, 'app');
  const appBuildGradlePath = path.join(appDir, 'build.gradle');
  if (fs.existsSync(appBuildGradlePath)) {
    let gradle = fs.readFileSync(appBuildGradlePath, 'utf8');
    gradle = gradle.replace(/\bversionCode\s+\d+/, `versionCode ${versionCode}`);
    gradle = gradle.replace(/\bversionName\s+"[^"]*"/, `versionName "${versionName}"`);

    const appKeystoreDest = path.join(appDir, 'zotink-signing.keystore');
    const appKeystorePropsDest = path.join(appDir, 'keystore.properties');

    if (signing) {
      fs.copyFileSync(signing.keystorePath, appKeystoreDest);
      const propsContent = [
        `storeFile=zotink-signing.keystore`,
        `storePassword=${escapeJavaProperty(signing.storePassword)}`,
        `keyAlias=${escapeJavaProperty(signing.keyAlias)}`,
        `keyPassword=${escapeJavaProperty(signing.keyPassword)}`,
        '',
      ].join('\n');
      fs.writeFileSync(appKeystorePropsDest, propsContent, 'utf8');

      if (!gradle.includes('BEGIN ZOTINK SIGNING')) {
        const signingBlock = `    // BEGIN ZOTINK SIGNING
    signingConfigs {
        zotink {
            def ksPropsFile = file("keystore.properties")
            if (ksPropsFile.exists()) {
                def ksProps = new Properties()
                ksPropsFile.withInputStream { ksProps.load(it) }
                storeFile file(ksProps.getProperty("storeFile"))
                storePassword ksProps.getProperty("storePassword")
                keyAlias ksProps.getProperty("keyAlias")
                keyPassword ksProps.getProperty("keyPassword")
            }
        }
    }
    // END ZOTINK SIGNING
    buildTypes {
        debug {
            if (file("keystore.properties").exists()) {
                signingConfig signingConfigs.zotink
            }
        }
        release {
            if (file("keystore.properties").exists()) {
                signingConfig signingConfigs.zotink
            }`;
        gradle = gradle.replace(/\s*buildTypes\s*\{\s*release\s*\{/, `\n${signingBlock}`);
      }
    }
    fs.writeFileSync(appBuildGradlePath, gradle, 'utf8');
  }

  // 4. MainActivity.java (edge-to-edge + immersive fullscreen + IME-only bottom inset)
  const javaRoot = path.join(androidDir, 'app', 'src', 'main', 'java');
  const mainActivityPath = findFileRecursive(javaRoot, 'MainActivity.java');
  if (mainActivityPath) {
    const existing = fs.readFileSync(mainActivityPath, 'utf8');
    const pkgMatch = existing.match(/^\s*package\s+([^;]+);/m);
    const pkgName = pkgMatch ? pkgMatch[1].trim() : 'com.zotink.reader';
    const patchedJava = `package ${pkgName};

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import androidx.core.graphics.Insets;
import androidx.core.view.OnApplyWindowInsetsListener;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setupEdgeToEdgeInsets();
        applyImmersiveFullscreen();
    }

    @Override
    public void onResume() {
        super.onResume();
        applyImmersiveFullscreen();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyImmersiveFullscreen();
    }

    private void setupEdgeToEdgeInsets() {
        if (getWindow() == null) return;
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setStatusBarContrastEnforced(false);
            getWindow().setNavigationBarContrastEnforced(false);
        }

        View content = findViewById(android.R.id.content);
        if (content != null) {
            ViewCompat.setOnApplyWindowInsetsListener(content, new OnApplyWindowInsetsListener() {
                @Override
                public WindowInsetsCompat onApplyWindowInsets(View v, WindowInsetsCompat windowInsets) {
                    Insets imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                    v.setPadding(0, 0, 0, imeInsets.bottom);
                    return WindowInsetsCompat.CONSUMED;
                }
            });
            ViewCompat.requestApplyInsets(content);
        }
    }

    private void applyImmersiveFullscreen() {
        if (getWindow() == null) return;
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
            getWindow().setAttributes(lp);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setSystemBarsBehavior(
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            );
            controller.hide(WindowInsetsCompat.Type.systemBars());
        }
    }
}
`;
    fs.writeFileSync(mainActivityPath, patchedJava, 'utf8');
  }

  return { versionName, versionCode, signedWithFixedKey: Boolean(signing) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const androidDir = path.resolve(process.argv[2] || path.join(process.cwd(), 'android'));
  const { versionName, versionCode, signedWithFixedKey } = patchAndroidAppProject(androidDir);
  console.log(
    `✓ 已写入安卓清单、全屏边缘延伸与版本配置（v${versionName} / versionCode=${versionCode} / ${
      signedWithFixedKey ? '固定签名密钥已启用' : '使用默认调试签名'
    }）：${androidDir}`,
  );
}
