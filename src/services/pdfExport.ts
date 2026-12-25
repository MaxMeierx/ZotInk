import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { PaperAnnotation } from '../types';
import { isNativeApp } from './http';
import { buildPressureStrokePath, type StrokeSample } from '../utils/strokeMath';
import { mergeLineRects } from '../utils/rectMerge';

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function dataUrlToUint8(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Pure-TypeScript zero-dependency PDF 1.4 builder that embeds per-page high-DPI JPEG
 * images at exact PDF page dimensions (preserving highlights, pressure ink, Chinese text, notes).
 */
function buildPdfFromJpegPages(
  pages: Array<{ jpegBytes: Uint8Array; pixelW: number; pixelH: number; ptW: number; ptH: number }>,
): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // 1-indexed object table
  let bytePos = 0;

  const pushStr = (s: string) => {
    const b = encoder.encode(s);
    chunks.push(b);
    bytePos += b.length;
  };
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    bytePos += b.length;
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object 1: Catalog, Object 2: Pages
  // For each page i (0..N-1):
  //   pageObj = 3 + i*3
  //   imgObj  = 4 + i*3
  //   cntObj  = 5 + i*3
  const n = pages.length;
  const pageIds = Array.from({ length: n }, (_, i) => `${3 + i * 3} 0 R`).join(' ');

  // Obj 1: Catalog
  offsets.push(bytePos);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  offsets.push(bytePos);
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageIds}] /Count ${n} >>\nendobj\n`);

  for (let i = 0; i < n; i++) {
    const p = pages[i];
    const pageId = 3 + i * 3;
    const imgId = 4 + i * 3;
    const cntId = 5 + i * 3;
    const w = p.ptW.toFixed(2);
    const h = p.ptH.toFixed(2);

    // Page object
    offsets.push(bytePos);
    pushStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`,
    );

    // Image XObject
    offsets.push(bytePos);
    pushStr(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.pixelW} /Height ${p.pixelH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.length} >>\nstream\n`,
    );
    pushBytes(p.jpegBytes);
    pushStr('\nendstream\nendobj\n');

    // Content stream drawing the image across the full page
    const streamContent = `q\n${w} 0 0 ${h} 0 0 cm\n/Im0 Do\nQ\n`;
    const streamBytes = encoder.encode(streamContent);
    offsets.push(bytePos);
    pushStr(`${cntId} 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('endstream\nendobj\n');
  }

  const xrefOffset = bytePos;
  const totalObjs = 2 + n * 3;
  pushStr(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  return result;
}

/**
 * Saves binary PDF bytes either via Capacitor Filesystem (Android Documents/ZotInk/)
 * or browser download anchor.
 */
export async function savePdfBytesToDevice(
  bytes: Uint8Array,
  filename: string,
): Promise<string> {
  const safeName = filename.replace(/[\\/:*?"<>|]/g, '_');
  const finalName = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;

  if (isNativeApp()) {
    const path = `ZotInk/${finalName}`;
    const base64Data = uint8ToBase64(bytes);
    try {
      await Filesystem.writeFile({
        path,
        data: base64Data,
        directory: Directory.Documents,
        recursive: true,
      });
      return `已保存至平板「文档/${path}」`;
    } catch {
      // Fallback to app external/data directory if scoped storage restricts Documents on some Android ROMs
      await Filesystem.writeFile({
        path,
        data: base64Data,
        directory: Directory.External,
        recursive: true,
      });
      return `已保存至应用目录「${path}」`;
    }
  }

  const exactBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([exactBuf], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = finalName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  return `已开始下载：${finalName}`;
}

export async function exportOriginalPdf(pdfData: ArrayBuffer, title: string): Promise<string> {
  return savePdfBytesToDevice(new Uint8Array(pdfData.slice(0)), `${title}.pdf`);
}

/**
 * Renders every PDF page + all ZotInk annotations (highlights, underlines, pressure ink,
 * markers, sticky notes, inserted free text, area boxes) into a flattened high-DPI PDF.
 */
export async function exportAnnotatedPdf(
  pdfDoc: PDFDocumentProxy,
  annotations: PaperAnnotation[],
  title: string,
  onProgress?: (page: number, total: number) => void,
): Promise<string> {
  const activeByPage = new Map<number, PaperAnnotation[]>();
  for (const ann of annotations) {
    if (ann.syncStatus === 'pending_delete') continue;
    const list = activeByPage.get(ann.pageIndex) || [];
    list.push(ann);
    activeByPage.set(ann.pageIndex, list);
  }

  const renderScale = 1.85;
  const pagesOut: Array<{
    jpegBytes: Uint8Array;
    pixelW: number;
    pixelH: number;
    ptW: number;
    ptH: number;
  }> = [];

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    onProgress?.(p, pdfDoc.numPages);
    const page = await pdfDoc.getPage(p);
    const baseVp = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: renderScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    const pageAnns = activeByPage.get(p - 1) || [];
    for (const ann of pageAnns) {
      ctx.save();
      if (ann.type === 'highlight' && ann.position.rects) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = ann.color || '#ffd400';
        ctx.globalAlpha = 0.36;
        for (const r of mergeLineRects(ann.position.rects)) {
          const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
          const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
          ctx.fillRect(Math.min(vx1, vx2), Math.min(vy1, vy2), Math.abs(vx2 - vx1), Math.abs(vy2 - vy1));
        }
      } else if (ann.type === 'underline' && ann.position.rects) {
        ctx.strokeStyle = ann.color || '#2ea8e5';
        ctx.lineWidth = Math.max(2, 2.0 * renderScale);
        for (const r of mergeLineRects(ann.position.rects)) {
          const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
          const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
          const bottomY = Math.max(vy1, vy2);
          ctx.beginPath();
          ctx.moveTo(Math.min(vx1, vx2), bottomY);
          ctx.lineTo(Math.max(vx1, vx2), bottomY);
          ctx.stroke();
        }
      } else if (ann.type === 'ink' && ann.position.paths) {
        const opacity = ann.position.opacity ?? 0.94;
        ctx.globalAlpha = opacity;
        if (opacity < 0.7) ctx.globalCompositeOperation = 'multiply';
        const baseW = (ann.position.width || 2) * renderScale;

        for (let idx = 0; idx < ann.position.paths.length; idx++) {
          const flat = ann.position.paths[idx];
          if (flat.length < 4) continue;
          const pArr = ann.position.pressures?.[idx];
          if (pArr && pArr.length * 2 === flat.length) {
            const samples: StrokeSample[] = [];
            for (let i = 0; i + 1 < flat.length; i += 2) {
              const [vx, vy] = vp.convertToViewportPoint(flat[i], flat[i + 1]);
              samples.push({ x: vx, y: vy, pressure: pArr[i / 2] ?? 0.5 });
            }
            const pathStr = buildPressureStrokePath(samples, baseW, true, {
              pressureStrength: ann.position.pressureStrength ?? 1.0,
              taper: ann.position.taper ?? 0.55,
            });
            if (pathStr) {
              ctx.fillStyle = ann.color || '#dc2626';
              ctx.fill(new Path2D(pathStr));
            }
          } else {
            ctx.strokeStyle = ann.color || '#dc2626';
            ctx.lineWidth = baseW;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            for (let i = 0; i + 1 < flat.length; i += 2) {
              const [vx, vy] = vp.convertToViewportPoint(flat[i], flat[i + 1]);
              if (i === 0) ctx.moveTo(vx, vy);
              else ctx.lineTo(vx, vy);
            }
            ctx.stroke();
          }
        }
      } else if (ann.type === 'image' && ann.position.rects?.[0]) {
        const r = ann.position.rects[0];
        const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
        const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
        const x = Math.min(vx1, vx2);
        const y = Math.min(vy1, vy2);
        const w = Math.abs(vx2 - vx1);
        const h = Math.abs(vy2 - vy1);
        ctx.fillStyle = ann.color || '#ffd400';
        ctx.globalAlpha = 0.14;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = ann.color || '#ffd400';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(x, y, w, h);
      } else if (ann.type === 'note' && ann.position.rects?.[0]) {
        const r = ann.position.rects[0];
        const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
        const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
        const cx = (vx1 + vx2) / 2;
        const cy = (vy1 + vy2) / 2;
        ctx.fillStyle = ann.color || '#ffd400';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.fillRect(cx - 14, cy - 14, 28, 28);
        ctx.strokeRect(cx - 14, cy - 14, 28, 28);
        if (ann.comment) {
          const fontSize = Math.round(11 * renderScale);
          ctx.font = `500 ${fontSize}px system-ui, sans-serif`;
          const lines = ann.comment.split('\n').slice(0, 4);
          const maxW = Math.min(360, Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16);
          const boxH = lines.length * (fontSize * 1.35) + 12;
          ctx.fillStyle = 'rgba(255, 251, 235, 0.95)';
          ctx.strokeStyle = ann.color || '#eab308';
          ctx.fillRect(cx + 18, cy - 14, maxW, boxH);
          ctx.strokeRect(cx + 18, cy - 14, maxW, boxH);
          ctx.fillStyle = '#1e293b';
          lines.forEach((line, idx) => {
            ctx.fillText(line, cx + 26, cy - 14 + fontSize + 4 + idx * fontSize * 1.35, maxW - 14);
          });
        }
      } else if (ann.type === 'text' && ann.position.rects?.[0]) {
        const r = ann.position.rects[0];
        const [vx1, vy1] = vp.convertToViewportPoint(r[0], r[1]);
        const [vx2, vy2] = vp.convertToViewportPoint(r[2], r[3]);
        const x = Math.min(vx1, vx2);
        const y = Math.min(vy1, vy2);
        const fontSize = Math.round((ann.position.fontSize || 12) * renderScale);
        ctx.fillStyle = ann.color || '#dc2626';
        ctx.font = `500 ${fontSize}px system-ui, -apple-system, sans-serif`;
        const lines = (ann.text || ann.comment || '').split('\n');
        lines.forEach((line, idx) => {
          ctx.fillText(line, x, y + fontSize + idx * fontSize * 1.35);
        });
      }
      ctx.restore();
    }

    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    pagesOut.push({
      jpegBytes: dataUrlToUint8(dataUrl),
      pixelW: canvas.width,
      pixelH: canvas.height,
      ptW: baseVp.width,
      ptH: baseVp.height,
    });
  }

  const pdfBytes = buildPdfFromJpegPages(pagesOut);
  return savePdfBytesToDevice(pdfBytes, `${title}_带批注.pdf`);
}
