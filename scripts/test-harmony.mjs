// Exercise the actual packaged web resources without an HTTP server or real accounts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';

const origin = 'https://zotink.invalid';
const path = 'resources/rawfile/www';
const hap = process.argv[2] && await JSZip.loadAsync(readFileSync(process.argv[2]), { checkCRC32: true });
const contentTypes = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json',
};
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  const failures = [];
  const requests = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || !contentTypes[extname(url.pathname)]) {
      failures.push(url.href);
      return route.abort();
    }
    const file = path + url.pathname;
    requests.push(file);
    const body = hap ? await hap.file(file).async('nodebuffer') :
      readFileSync(join('harmony/entry/src/main', file));
    return route.fulfill({ body, contentType: contentTypes[extname(file)] });
  });
  await page.setContent('<p>ZotInk local PDF test</p>');
  const buffer = await page.pdf();
  await page.goto(origin + '/index.html');
  await page.getByText('鸿蒙测试版').waitFor();
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: '导入一篇本地 PDF' }).click(),
  ]);
  await picker.setFiles({ name: 'ZotInkSmoke.pdf', mimeType: 'application/pdf', buffer });
  await page.locator('.zotink-text-layer').getByText('ZotInk local PDF test').waitFor();
  assert(requests.some(path => path.includes('/pdf.worker.') && path.endsWith('.mjs')));
  console.log('PASS 本地 PDF 导入、Worker 加载与文字渲染');
  await page.getByRole('button', { name: '钢笔（压感）' }).click();
  await page.locator('canvas.absolute').first().evaluate(canvas => {
    const rect = canvas.getBoundingClientRect();
    for (let i = 0; i < 12; i++) {
      const type = i === 0 ? 'pointerdown' : i === 11 ? 'pointerup' : 'pointermove';
      canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 4, pointerType: 'pen', pressure: 0.2 + i * 0.05,
        clientX: rect.x + 35 + i * 5, clientY: rect.y + 150 + i, buttons: i === 11 ? 0 : 1,
      }));
    }
  });
  const persisted = () => new Promise((resolve, reject) => {
    const open = indexedDB.open('zotink-reader-db');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['pdfBlobs', 'annotations']);
      const pdfs = tx.objectStore('pdfBlobs').count();
      const notes = tx.objectStore('annotations').getAll();
      tx.oncomplete = () => {
        db.close();
        resolve(pdfs.result === 1 && notes.result.some(note => note.type === 'ink' && note.position.paths?.length));
      };
    };
  });
  await page.waitForFunction(persisted);
  await page.goBack();
  await page.getByText('ZotInkSmoke', { exact: true }).first().waitFor();
  await page.reload();
  await page.getByText('ZotInkSmoke', { exact: true }).first().waitFor();
  assert(await page.evaluate(persisted));
  assert.deepEqual(failures, []);
  console.log('PASS 模拟笔迹、本地保存、返回文库与重载后读取');
} finally {
  await browser.close();
}
