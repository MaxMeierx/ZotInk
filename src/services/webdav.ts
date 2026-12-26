import JSZip from 'jszip';
import SparkMD5 from 'spark-md5';
import type { WebDavSettings } from '../types';
import { smartFetch, utf8ToBase64 } from './http';

/**
 * Normalizes a user-provided WebDAV URL into Zotero's `/zotero/` directory.
 * e.g. https://dav.jianguoyun.com/dav/ -> https://dav.jianguoyun.com/dav/zotero
 */
export function normalizeZoteroWebDavBase(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/\/zotero$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/zotero`;
}

function buildAuthHeader(webdav: WebDavSettings): Record<string, string> {
  const headers: Record<string, string> = {};
  if (webdav.username || webdav.password) {
    headers.Authorization = `Basic ${utf8ToBase64(`${webdav.username}:${webdav.password}`)}`;
  }
  return headers;
}

export async function testWebDavConnection(webdav: WebDavSettings): Promise<{ ok: boolean; message: string }> {
  const base = normalizeZoteroWebDavBase(webdav.url);
  if (!base) {
    return { ok: false, message: '请先填写 WebDAV 地址' };
  }

  const authHeaders = buildAuthHeader(webdav);

  try {
    // Use standard HTTP methods (OPTIONS / GET / HEAD) instead of PROPFIND / MKCOL,
    // because Android HttpURLConnection (CapacitorHttp) only allows standard HTTP verbs.
    const optRes = await smartFetch(`${base}/`, {
      method: 'OPTIONS',
      headers: authHeaders,
      useProxy: true,
    });

    if (optRes.status === 401 || optRes.status === 403) {
      return { ok: false, message: `认证失败（HTTP ${optRes.status}），请检查用户名或应用专用密码` };
    }
    if (optRes.status === 404) {
      return {
        ok: false,
        message: `未找到 /zotero/ 目录（HTTP 404），请确认 WebDAV 地址或在网盘根目录手动新建 zotero 文件夹`,
      };
    }

    // Secondary check: GET lastsync.txt (verifies auth even on servers that allow anonymous OPTIONS,
    // and confirms existing Zotero WebDAV library data)
    const syncCheck = await smartFetch(`${base}/lastsync.txt`, {
      method: 'GET',
      headers: authHeaders,
      useProxy: true,
    });

    if (syncCheck.status === 401 || syncCheck.status === 403) {
      return { ok: false, message: `认证失败（HTTP ${syncCheck.status}），请检查用户名或应用专用密码` };
    }
    if (syncCheck.ok) {
      return { ok: true, message: `连接成功！已检测到 Zotero 同步目录（${base}/）` };
    }

    // If lastsync.txt does not exist yet (HTTP 404), verify the /zotero/ directory itself via HEAD
    const headRes = await smartFetch(`${base}/`, {
      method: 'HEAD',
      headers: authHeaders,
      useProxy: true,
    });

    if (headRes.status === 401 || headRes.status === 403) {
      return { ok: false, message: `认证失败（HTTP ${headRes.status}），请检查用户名或应用专用密码` };
    }
    if (headRes.status === 404) {
      return {
        ok: false,
        message: `认证已通过，但未找到 /zotero/ 目录（HTTP 404），请先在网盘新建 zotero 文件夹或确认路径`,
      };
    }

    if (
      optRes.ok ||
      optRes.status === 204 ||
      headRes.ok ||
      headRes.status === 204 ||
      (syncCheck.status === 404 && (optRes.status === 200 || headRes.status === 405))
    ) {
      return { ok: true, message: `连接成功（目录：${base}/）` };
    }

    return { ok: false, message: `WebDAV 返回异常状态：HTTP ${optRes.status}` };
  } catch (err) {
    return { ok: false, message: `网络请求失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Downloads a Zotero attachment stored as `<itemKey>.zip` on WebDAV and extracts the PDF bytes.
 */
export async function downloadPdfFromWebDav(
  webdav: WebDavSettings,
  attachmentKey: string,
): Promise<{ data: ArrayBuffer; filename: string }> {
  const base = normalizeZoteroWebDavBase(webdav.url);
  if (!base) {
    throw new Error('WebDAV 地址未配置');
  }

  const zipUrl = `${base}/${attachmentKey}.zip`;
  const res = await smartFetch(zipUrl, {
    method: 'GET',
    headers: buildAuthHeader(webdav),
    useProxy: true,
  });

  if (!res.ok) {
    throw new Error(`从 WebDAV 下载 ${attachmentKey}.zip 失败（HTTP ${res.status}）`);
  }

  const zipBuffer = await res.arrayBuffer();
  const zip = await JSZip.loadAsync(zipBuffer);

  // Prefer .pdf file inside the archive, otherwise fall back to the first non-directory entry
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  const pdfEntry = entries.find((f) => f.name.toLowerCase().endsWith('.pdf')) || entries[0];

  if (!pdfEntry) {
    throw new Error(`WebDAV 压缩包 ${attachmentKey}.zip 中未找到 PDF 文件`);
  }

  const data = await pdfEntry.async('arraybuffer');
  let filename = pdfEntry.name;
  try {
    filename = decodeURIComponent(filename);
  } catch {
    // Keep raw filename if not percent-encoded
  }

  return { data, filename };
}

/**
 * Downloads a text/markdown Zotero attachment stored as `<itemKey>.zip` on WebDAV.
 */
export async function downloadTextAttachmentFromWebDav(
  webdav: WebDavSettings,
  attachmentKey: string,
): Promise<{ content: string; filename: string }> {
  const base = normalizeZoteroWebDavBase(webdav.url);
  if (!base) {
    throw new Error('WebDAV 地址未配置');
  }

  const zipUrl = `${base}/${attachmentKey}.zip`;
  const res = await smartFetch(zipUrl, {
    method: 'GET',
    headers: buildAuthHeader(webdav),
    useProxy: true,
  });

  if (!res.ok) {
    throw new Error(`从 WebDAV 下载 ${attachmentKey}.zip 失败（HTTP ${res.status}）`);
  }

  const zipBuffer = await res.arrayBuffer();
  const zip = await JSZip.loadAsync(zipBuffer);
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  const target =
    entries.find((f) => /\.(md|markdown|txt)$/i.test(f.name)) || entries[0];
  if (!target) {
    throw new Error(`压缩包 ${attachmentKey}.zip 中未找到文本文件`);
  }

  const content = await target.async('string');
  let filename = target.name;
  try {
    filename = decodeURIComponent(filename);
  } catch {
    // keep raw
  }
  return { content, filename };
}

interface DavSnapshot {
  data: Blob;
  condition: Record<string, string>;
}

async function readDavFile(url: string, headers: Record<string, string>): Promise<DavSnapshot> {
  const res = await smartFetch(url, { headers, useProxy: true });
  if (!res.ok) throw new Error('读取 WebDAV 原文件失败，已停止覆盖（HTTP ' + res.status + '）');
  const tag = res.headers.get('ETag');
  const modified = res.headers.get('Last-Modified');
  const condition: Record<string, string> = {};
  if (tag && !tag.startsWith('W/')) condition['If-Match'] = tag;
  else if (modified) condition['If-Unmodified-Since'] = modified;
  else throw new Error('WebDAV 未提供文件版本信息，无法安全覆盖，请另存为新附件');
  return { data: await res.blob(), condition };
}

interface AttachmentReplacement {
  originalContent?: string;
  originalHash?: string;
  commit: (md5: string, mtime: number) => Promise<void>;
}

export async function uploadAttachmentToWebDav(
  webdav: WebDavSettings,
  attachmentKey: string,
  filename: string,
  content: Uint8Array,
  replace?: AttachmentReplacement,
): Promise<{ md5: string; mtime: number }> {
  const base = normalizeZoteroWebDavBase(webdav.url);
  if (!base) throw new Error('WebDAV 地址未配置');
  const auth = buildAuthHeader(webdav);
  const zipUrl = base + '/' + attachmentKey + '.zip';
  const propUrl = base + '/' + attachmentKey + '.prop';
  const previous = replace ? await Promise.all([readDavFile(zipUrl, auth), readDavFile(propUrl, auth)]) : undefined;
  if (replace && previous) {
    const archive = await JSZip.loadAsync(await previous[0].data.arrayBuffer());
    const entries = Object.values(archive.files).filter(entry => !entry.dir);
    if (entries.length !== 1) throw new Error('附件包中包含多个文件或为空，已停止覆盖');
    const bytes = await entries[0].async('arraybuffer');
    const hash = SparkMD5.ArrayBuffer.hash(bytes);
    const propHash = (await previous[1].data.text()).match(/<hash>([a-f0-9]+)<\/hash>/i)?.[1];
    if ((propHash && hash !== propHash.toLowerCase()) ||
        (replace.originalHash && hash !== replace.originalHash.toLowerCase()) ||
        (replace.originalContent !== undefined && new TextDecoder().decode(bytes) !== replace.originalContent)) {
      throw new Error('WebDAV 文件已变化，已停止覆盖，请重新打开附件核对');
    }
  }

  const zip = new JSZip();
  zip.file(filename, content);
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const md5 = SparkMD5.ArrayBuffer.hash(content.slice().buffer);
  const mtime = Date.now();
  const prop = new Blob(['<properties version="1"><mtime>' + mtime + '</mtime><hash>' + md5 + '</hash></properties>']);

  async function put(url: string, data: Blob, condition: Record<string, string>) {
    const binary = url === zipUrl;
    const type = binary ? 'application/zip' : 'application/xml; charset=utf-8';
    const res = await smartFetch(url, {
      method: 'PUT', useProxy: true, headers: { ...auth, ...condition, 'Content-Type': type },
      // CapacitorHttp requires File for binary uploads.
      body: binary ? new File([data], attachmentKey + '.zip', { type }) : await data.text(),
    });
    if (!res.ok) throw new Error('写入 WebDAV 失败（HTTP ' + res.status + '）');
  }

  const undo: Array<() => Promise<void>> = [];
  async function write(url: string, data: Blob, old?: DavSnapshot) {
    await put(url, data, old?.condition ?? { 'If-None-Match': '*' });
    undo.push(async () => {
      const current = await readDavFile(url, auth);
      // Never revert another writer's subsequent changes.
      const actual = new Uint8Array(await current.data.arrayBuffer());
      const sent = new Uint8Array(await data.arrayBuffer());
      if (actual.length !== sent.length || !actual.every((value, i) => value === sent[i])) {
        throw new Error('文件已再次变化');
      }
      if (old) return put(url, old.data, current.condition);
      const res = await smartFetch(url, { method: 'DELETE', headers: { ...auth, ...current.condition }, useProxy: true });
      if (!res.ok) throw new Error('清理失败');
    });
  }
  try {
    await write(zipUrl, zipBlob, previous?.[0]);
    await write(propUrl, prop, previous?.[1]);
    await replace?.commit(md5, mtime);
  } catch (error) {
    const results = await Promise.allSettled(undo.map(revert => revert()));
    if (results.some(result => result.status === 'rejected')) {
      throw new Error('未能完整回滚 WebDAV 文件，请保留本地内容并核对远端附件');
    }
    throw error;
  }
  return { md5, mtime };
}

/**
 * Deletes `<attachmentKey>.zip` and `<attachmentKey>.prop` from Zotero WebDAV (ignores 404).
 */
export async function deleteAttachmentFromWebDav(
  webdav: WebDavSettings,
  attachmentKey: string,
): Promise<void> {
  const base = normalizeZoteroWebDavBase(webdav.url);
  if (!base || !webdav.enabled) return;
  const authHeaders = buildAuthHeader(webdav);

  for (const suffix of ['.zip', '.prop']) {
    try {
      const res = await smartFetch(`${base}/${attachmentKey}${suffix}`, {
        method: 'DELETE',
        headers: authHeaders,
        useProxy: true,
      });
      if (!res.ok && res.status !== 404 && res.status !== 204) {
        console.warn(`WebDAV DELETE ${attachmentKey}${suffix} returned HTTP ${res.status}`);
      }
    } catch {
      // Best-effort WebDAV cleanup; Zotero metadata deletion is authoritative
    }
  }
}
