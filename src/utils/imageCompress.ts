/**
 * Utilities for capping PDF screenshot dimensions and adaptively compressing
 * embedded base64 images when syncing notes to Zotero Web API v3.
 */

export const ZOTERO_NOTE_SAFE_CHAR_LIMIT = 235_000;

/**
 * Crops a region from a source PDF canvas while capping the output's max dimension
 * (default 1280px) so embedded note screenshots remain sharp yet compact in size.
 */
export function compressCanvasScreenshot(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxDimension = 1280,
  quality = 0.82,
): string {
  const safeSw = Math.max(10, Math.floor(sw));
  const safeSh = Math.max(10, Math.floor(sh));
  const ratio = Math.min(1, maxDimension / Math.max(safeSw, safeSh));
  const targetW = Math.max(10, Math.round(safeSw * ratio));
  const targetH = Math.max(10, Math.round(safeSh * ratio));

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = targetW;
  cropCanvas.height = targetH;
  const ctx = cropCanvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, sx, sy, safeSw, safeSh, 0, 0, targetW, targetH);

  let dataUrl = cropCanvas.toDataURL('image/jpeg', quality);
  // If a single high-detail crop is still > 140KB (~185K base64 chars), step down quality once
  if (dataUrl.length > 185_000 && quality > 0.65) {
    dataUrl = cropCanvas.toDataURL('image/jpeg', 0.68);
  }
  return dataUrl;
}

/**
 * Re-encodes an existing `data:image/...` URI down to a target max width and JPEG quality.
 * Returns original URI if running outside a DOM environment or decoding fails.
 */
export function compressDataUrlImage(
  dataUrl: string,
  maxWidth: number,
  quality: number,
): Promise<string> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(dataUrl);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const origW = img.naturalWidth || img.width;
        const origH = img.naturalHeight || img.height;
        if (!origW || !origH) {
          resolve(dataUrl);
          return;
        }
        const ratio = Math.min(1, maxWidth / Math.max(origW, origH));
        const targetW = Math.max(10, Math.round(origW * ratio));
        const targetH = Math.max(10, Math.round(origH * ratio));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const compressed = canvas.toDataURL('image/jpeg', quality);
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

const DATA_IMAGE_URI_REGEX = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g;

/**
 * Progressively compresses embedded base64 images inside an HTML or Markdown string
 * to fit under Zotero's 250,000-char single-note ceiling without losing text content.
 */
export async function compressEmbeddedImagesInContent(
  content: string,
  targetMaxLength = ZOTERO_NOTE_SAFE_CHAR_LIMIT,
): Promise<{ content: string; compressedCount: number; stillExceeds: boolean }> {
  if (content.length <= targetMaxLength) {
    return { content, compressedCount: 0, stillExceeds: false };
  }

  const matches = content.match(DATA_IMAGE_URI_REGEX);
  if (!matches || matches.length === 0) {
    return { content, compressedCount: 0, stillExceeds: content.length > targetMaxLength };
  }

  const passes: Array<{ maxWidth: number; quality: number }> = [
    { maxWidth: 960, quality: 0.72 },
    { maxWidth: 760, quality: 0.58 },
    { maxWidth: 600, quality: 0.45 },
    { maxWidth: 460, quality: 0.36 },
  ];

  let current = content;
  let totalCompressed = 0;

  for (const pass of passes) {
    if (current.length <= targetMaxLength) break;
    const uniqueUris = Array.from(new Set(current.match(DATA_IMAGE_URI_REGEX) || []));
    const replacements = new Map<string, string>();

    for (const uri of uniqueUris) {
      // Skip tiny images (< 12KB)
      if (uri.length < 16_000) continue;
      const nextUri = await compressDataUrlImage(uri, pass.maxWidth, pass.quality);
      if (nextUri.length < uri.length) {
        replacements.set(uri, nextUri);
      }
    }

    if (replacements.size > 0) {
      totalCompressed = Math.max(totalCompressed, replacements.size);
      current = current.replace(DATA_IMAGE_URI_REGEX, (m) => replacements.get(m) || m);
    }
  }

  return {
    content: current,
    compressedCount: totalCompressed,
    stillExceeds: current.length > targetMaxLength,
  };
}
