#!/usr/bin/env node
/**
 * Shared Android native project patcher invoked by both:
 * - scripts/build-android-apk.mjs (local APK build)
 * - .github/workflows/build-android-apk.yml (CI APK build)
 *
 * Applies:
 * 1. AndroidManifest.xml: cleartext HTTP (LAN WebDAV/Ollama), largeHeap (big PDFs), adjustResize
 * 2. res/values/styles.xml: launch-screen fullscreen to avoid status bar flash
 * 3. MainActivity.java: immersive fullscreen hiding status + navigation bars
 *    (BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE + display cutout shortEdges)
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

export function patchAndroidAppProject(androidDir) {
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

  // 2. styles.xml (avoid status bar flash during splash launch)
  const stylesPath = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'styles.xml');
  if (fs.existsSync(stylesPath)) {
    let styles = fs.readFileSync(stylesPath, 'utf8');
    if (!styles.includes('android:windowFullscreen')) {
      styles = styles.replace(
        /(<style name="AppTheme\.NoActionBarLaunch"[^>]*>)/,
        '$1\n        <item name="android:windowFullscreen">true</item>',
      );
      fs.writeFileSync(stylesPath, styles, 'utf8');
    }
  }

  // 3. MainActivity.java (true immersive fullscreen: hide status & navigation bars, swipe to reveal)
  const javaRoot = path.join(androidDir, 'app', 'src', 'main', 'java');
  const mainActivityPath = findFileRecursive(javaRoot, 'MainActivity.java');
  if (mainActivityPath) {
    const existing = fs.readFileSync(mainActivityPath, 'utf8');
    const pkgMatch = existing.match(/^\s*package\s+([^;]+);/m);
    const pkgName = pkgMatch ? pkgMatch[1].trim() : 'com.zotink.reader';
    const patchedJava = `package ${pkgName};

import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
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

    private void applyImmersiveFullscreen() {
        if (getWindow() == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const androidDir = path.resolve(process.argv[2] || path.join(process.cwd(), 'android'));
  patchAndroidAppProject(androidDir);
  console.log(`✓ 已写入安卓清单与沉浸式全屏配置：${androidDir}`);
}
