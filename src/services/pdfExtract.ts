import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { BilingualParagraph, PdfFigureItem } from '../types';

interface RawSpan {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TextLine {
  x: number;
  y: number;
  maxX: number;
  h: number;
  text: string;
}

function groupSpansIntoLines(spans: RawSpan[]): TextLine[] {
  if (spans.length === 0) return [];
  // Sort top-to-bottom (higher y first in PDF coords), then left-to-right
  const sorted = [...spans].sort((a, b) => {
    const tol = Math.max(a.h, b.h, 6) * 0.45;
    if (Math.abs(a.y - b.y) > tol) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: TextLine[] = [];
  for (const s of sorted) {
    const last = lines[lines.length - 1];
    const lineTol = Math.max(s.h, last?.h || 8) * 0.5;
    if (last && Math.abs(last.y - s.y) <= lineTol) {
      const gap = s.x - last.maxX;
      const needsSpace = gap > Math.max(1.5, s.h * 0.16) && !last.text.endsWith(' ') && !s.str.startsWith(' ');
      last.text += (needsSpace ? ' ' : '') + s.str;
      last.maxX = Math.max(last.maxX, s.x + s.w);
      last.h = Math.max(last.h, s.h);
    } else {
      lines.push({
        x: s.x,
        y: s.y,
        maxX: s.x + s.w,
        h: s.h || 10,
        text: s.str,
      });
    }
  }
  return lines;
}

function mergeLinesIntoParagraphs(lines: TextLine[]): string[] {
  if (lines.length === 0) return [];

  // Estimate median line spacing
  const gaps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    const dy = lines[i - 1].y - lines[i].y;
    if (dy > 0 && dy < 60) gaps.push(dy);
  }
  gaps.sort((a, b) => a - b);
  const typicalGap = gaps.length > 0 ? gaps[Math.floor(gaps.length * 0.5)] : 14;

  const paragraphs: string[] = [];
  let current = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text.trim();
    if (!text) continue;

    if (!current) {
      current = text;
      continue;
    }

    const prev = lines[i - 1];
    const dy = prev.y - line.y;
    const isParagraphBreak =
      dy > typicalGap * 1.48 ||
      (dy > typicalGap * 1.15 && line.x - prev.x > 12) ||
      /^(Abstract|Introduction|Related Work|Method|Methodology|Experiments|Results|Discussion|Conclusion|References|\d+(\.\d+)*\s+[A-Z])/i.test(
        text,
      );

    if (isParagraphBreak) {
      paragraphs.push(current.trim());
      current = text;
    } else if (current.endsWith('-') && /^[a-z]/.test(text)) {
      // De-hyphenate wrapped English words
      current = current.slice(0, -1) + text;
    } else {
      current += ` ${text}`;
    }
  }

  if (current.trim()) {
    paragraphs.push(current.trim());
  }

  return paragraphs.filter((p) => p.length >= 2);
}

/**
 * Extracts readable paragraphs from a PDF page with heuristic two-column detection
 * so double-column academic papers read left column -> right column cleanly.
 */
export async function extractPageParagraphs(
  page: PDFPageProxy,
  pageIndex: number,
): Promise<BilingualParagraph[]> {
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();

  const spans: RawSpan[] = [];
  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const str = item.str;
    if (!str || !str.trim()) continue;
    const tx = item.transform;
    const x = tx[4];
    const y = tx[5];
    const h = Math.hypot(tx[2], tx[3]) || item.height || 10;
    const w = item.width || str.length * h * 0.5;
    spans.push({ str, x, y, w, h });
  }

  if (spans.length === 0) return [];

  const midX = viewport.width / 2;
  const margin = viewport.width * 0.04;

  // Detect two-column layout: check how many spans stay strictly left or strictly right of center
  let leftOnly = 0;
  let rightOnly = 0;
  let crossing = 0;
  for (const s of spans) {
    if (s.x + s.w < midX + margin * 0.4) leftOnly++;
    else if (s.x > midX - margin * 0.4) rightOnly++;
    else crossing++;
  }

  const isTwoColumn =
    leftOnly >= 10 &&
    rightOnly >= 10 &&
    crossing / Math.max(1, spans.length) < 0.18;

  let orderedParagraphs: string[];

  if (isTwoColumn) {
    // Separate full-width header/title/abstract spans (above or crossing center) from two columns
    const topCrossing: RawSpan[] = [];
    const leftSpans: RawSpan[] = [];
    const rightSpans: RawSpan[] = [];

    for (const s of spans) {
      if (s.x < midX - margin && s.x + s.w > midX + margin) {
        topCrossing.push(s);
      } else if (s.x + s.w * 0.5 < midX) {
        leftSpans.push(s);
      } else {
        rightSpans.push(s);
      }
    }

    const headerParas = mergeLinesIntoParagraphs(groupSpansIntoLines(topCrossing));
    const leftParas = mergeLinesIntoParagraphs(groupSpansIntoLines(leftSpans));
    const rightParas = mergeLinesIntoParagraphs(groupSpansIntoLines(rightSpans));
    orderedParagraphs = [...headerParas, ...leftParas, ...rightParas];
  } else {
    orderedParagraphs = mergeLinesIntoParagraphs(groupSpansIntoLines(spans));
  }

  return orderedParagraphs.map((original, idx) => ({
    id: `p${pageIndex}_para${idx}`,
    pageIndex,
    original,
  }));
}

/**
 * Extracts text across the entire PDF for full-paper AI Q&A context.
 */
export async function extractFullPaperText(
  pdfDoc: PDFDocumentProxy,
  maxChars = 48000,
): Promise<string> {
  const parts: string[] = [];
  let totalLen = 0;

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const paras = await extractPageParagraphs(page, p - 1);
    const pageBlock = `[第 ${p} 页]\n${paras.map((x) => x.original).join('\n\n')}`;
    if (totalLen + pageBlock.length > maxChars) {
      const remaining = maxChars - totalLen;
      if (remaining > 200) {
        parts.push(pageBlock.slice(0, remaining) + '\n...(后续页面因长度限制已截断)');
      }
      break;
    }
    parts.push(pageBlock);
    totalLen += pageBlock.length;
  }

  return parts.join('\n\n');
}

/**
 * Extracts Figure and Table captions across the PDF document along with page numbers
 * and vertical positions so users can browse/jump to any Figure or Table directly.
 */
export async function extractDocumentFiguresAndTables(
  pdfDoc: PDFDocumentProxy,
): Promise<PdfFigureItem[]> {
  const results: PdfFigureItem[] = [];
  const seenKeys = new Set<string>();

  const figRegex = /^(?:Figure|Fig\.?|FIG\.?|图)\s*([A-Z]?\d+(?:\.\d+)?|[IVX]+)(?:\s*[:.：\-—|\s]\s*(.*))?$/i;
  const tabRegex = /^(?:Table|Tab\.?|TABLE|表)\s*([A-Z]?\d+(?:\.\d+)?|[IVX]+)(?:\s*[:.：\-—|\s]\s*(.*))?$/i;

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const page = await pdfDoc.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent();

    const spans: RawSpan[] = [];
    for (const item of textContent.items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const tx = item.transform;
      const h = Math.hypot(tx[2], tx[3]) || item.height || 10;
      const w = item.width || item.str.length * h * 0.5;
      spans.push({ str: item.str, x: tx[4], y: tx[5], w, h });
    }

    const lines = groupSpansIntoLines(spans);
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i].text.trim();
      const figMatch = lineText.match(figRegex);
      const tabMatch = !figMatch ? lineText.match(tabRegex) : null;
      const match = figMatch || tabMatch;
      if (!match) continue;

      const kind: 'figure' | 'table' = figMatch ? 'figure' : 'table';
      const numStr = match[1].toUpperCase();
      const dedupeKey = `${kind}_${numStr}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      // Grab 1-2 continuation lines for a fuller caption
      let caption = lineText;
      for (let k = i + 1; k < Math.min(lines.length, i + 3); k++) {
        const dy = lines[k - 1].y - lines[k].y;
        if (dy > 0 && dy < lines[k - 1].h * 1.9 && Math.abs(lines[k].x - lines[i].x) < 40) {
          caption += ' ' + lines[k].text.trim();
        } else {
          break;
        }
      }

      const yRatio = Math.max(0, Math.min(1, 1 - lines[i].y / Math.max(1, vp.height)));
      results.push({
        id: `${dedupeKey}_p${p}`,
        kind,
        label: kind === 'figure' ? `Fig. ${numStr}` : `Table ${numStr}`,
        caption: caption.slice(0, 260),
        pageNumber: p,
        yRatio,
      });
    }
  }

  return results;
}

/**
 * Renders a cropped preview image of a Figure or Table from its PDF page.
 */
export async function renderFigureSnapshot(
  pdfDoc: PDFDocumentProxy,
  item: PdfFigureItem,
): Promise<string> {
  const page = await pdfDoc.getPage(item.pageNumber);
  const vp = page.getViewport({ scale: 1.25 });

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = Math.floor(vp.width);
  fullCanvas.height = Math.floor(vp.height);
  const ctx = fullCanvas.getContext('2d', { alpha: false });
  if (!ctx) return '';

  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  // Crop region: Figures usually sit ABOVE their caption; Tables usually sit BELOW their caption
  const h = fullCanvas.height;
  const captionY = Math.floor(item.yRatio * h);
  let cropTop = 0;
  let cropBottom = h;

  if (item.kind === 'figure') {
    cropTop = Math.max(0, captionY - Math.floor(h * 0.44));
    cropBottom = Math.min(h, captionY + Math.floor(h * 0.08));
  } else {
    cropTop = Math.max(0, captionY - Math.floor(h * 0.05));
    cropBottom = Math.min(h, captionY + Math.floor(h * 0.38));
  }

  const cropH = Math.max(120, cropBottom - cropTop);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = fullCanvas.width;
  outCanvas.height = cropH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return '';

  outCtx.drawImage(fullCanvas, 0, cropTop, fullCanvas.width, cropH, 0, 0, fullCanvas.width, cropH);
  return outCanvas.toDataURL('image/jpeg', 0.86);
}
