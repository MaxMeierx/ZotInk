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

/**
 * Uploads an attachment file to Zotero WebDAV as `<attachmentKey>.zip` + `<attachmentKey>.prop`.
 * Fully compatible with Zotero desktop's WebDAV sync format.
 */
export async function uploadAttachmentToWebDav(
  webdav: WebDavSettings,
  attachmentKey: string,
  filename: string,
  content: Uint8Array,
): Promise<{ md5: string; mtime: number }> {
  const base = normalizeZoteroWebDavBase(webdav.url);
  if (!base) {
    throw new Error('WebDAV 地址未配置');
  }

  const zip = new JSZip();
  zip.file(filename, content);
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  // Wrap as File so CapacitorHttp's native-bridge detects `body instanceof File`
  // and transfers raw binary ZIP bytes via Base64 (`bodyType: "file"`) without UTF-8 corruption.
  const zipPayload: BodyInit =
    typeof File !== 'undefined'
      ? new File([zipBlob], `${attachmentKey}.zip`, { type: 'application/zip' })
      : zipBlob;

  const exactBuffer = content.buffer.slice(
    content.byteOffset,
    content.byteOffset + content.byteLength,
  ) as ArrayBuffer;
  const md5 = SparkMD5.ArrayBuffer.hash(exactBuffer);
  const mtime = Date.now();
  const propXml = `<properties version="1"><mtime>${mtime}</mtime><hash>${md5}</hash></properties>`;

  const authHeaders = buildAuthHeader(webdav);

  const zipRes = await smartFetch(`${base}/${attachmentKey}.zip`, {
    method: 'PUT',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/zip',
    },
    body: zipPayload,
    useProxy: true,
  });

  if (!zipRes.ok && zipRes.status !== 201 && zipRes.status !== 204) {
    throw new Error(`上传 ${attachmentKey}.zip 到 WebDAV 失败（HTTP ${zipRes.status}）`);
  }

  const propRes = await smartFetch(`${base}/${attachmentKey}.prop`, {
    method: 'PUT',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/xml; charset=utf-8',
    },
    body: propXml,
    useProxy: true,
  });

  if (!propRes.ok && propRes.status !== 201 && propRes.status !== 204) {
    throw new Error(`上传 ${attachmentKey}.prop 到 WebDAV 失败（HTTP ${propRes.status}）`);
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
