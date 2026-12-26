/**
 * Merges fragmented PDF text-selection rects (e.g. per-word or per-kerning-span DOMRects
 * from PDF.js TextLayer) into clean, continuous per-line rectangles in PDF point space.
 *
 * Key properties:
 * - Strips degenerate/tiny rects and accidental multi-line wrapper/container rects.
 * - Merges words and kerning fragments on the same visual line into a single smooth bar.
 * - Absorbs inline superscripts/subscripts (e.g. citations, math exponents) without bloating line height.
 * - Preserves multi-column gutters so two-column academic papers never bridge across columns.
 */

interface NormRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  w: number;
  h: number;
  cy: number;
}

interface LineBucket {
  /** Representative vertical bounds of the main text line (excluding tiny super/subscripts) */
  coreY1: number;
  coreY2: number;
  coreH: number;
  coreCy: number;
  rects: NormRect[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isWrapperRect(candidate: NormRect, all: NormRect[], selfIdx: number): boolean {
  // A rect that strictly encloses 2+ vertically separated smaller rects is a container/wrapper artifact
  const enclosed: NormRect[] = [];
  for (let i = 0; i < all.length; i++) {
    if (i === selfIdx) continue;
    const other = all[i];
    if (other.h >= candidate.h * 0.72) continue;
    if (
      other.x1 >= candidate.x1 - 1.5 &&
      other.x2 <= candidate.x2 + 1.5 &&
      other.y1 >= candidate.y1 - 1.5 &&
      other.y2 <= candidate.y2 + 1.5
    ) {
      enclosed.push(other);
    }
  }
  if (enclosed.length < 2) return false;

  // Check if at least two enclosed rects are on distinct vertical lines
  let minCy = Infinity;
  let maxCy = -Infinity;
  let avgH = 0;
  for (const r of enclosed) {
    minCy = Math.min(minCy, r.cy);
    maxCy = Math.max(maxCy, r.cy);
    avgH += r.h;
  }
  avgH /= enclosed.length;
  return maxCy - minCy > Math.max(4, avgH * 0.8);
}

export function mergeLineRects(rawPdfRects: number[][]): number[][] {
  if (!rawPdfRects || rawPdfRects.length === 0) return [];

  // 1. Normalize & drop degenerate rects
  const normalized: NormRect[] = [];
  for (const r of rawPdfRects) {
    if (!r || r.length < 4) continue;
    const x1 = Math.min(r[0], r[2]);
    const y1 = Math.min(r[1], r[3]);
    const x2 = Math.max(r[0], r[2]);
    const y2 = Math.max(r[1], r[3]);
    const w = x2 - x1;
    const h = y2 - y1;
    if (!Number.isFinite(w) || !Number.isFinite(h)) continue;
    if (w < 0.8 || h < 1.2) continue;
    normalized.push({ x1, y1, x2, y2, w, h, cy: (y1 + y2) / 2 });
  }

  if (normalized.length <= 1) {
    return normalized.map((r) => [round2(r.x1), round2(r.y1), round2(r.x2), round2(r.y2)]);
  }

  // 2. Remove any accidental multi-line wrapper rects
  const filtered = normalized.filter((r, idx) => !isWrapperRect(r, normalized, idx));
  const working = filtered.length > 0 ? filtered : normalized;

  // Compute median height to distinguish main text runs from tiny super/subscripts
  const sortedH = working.map((r) => r.h).sort((a, b) => a - b);
  const medianH = sortedH[Math.floor(sortedH.length / 2)] || 10;

  // Sort main-height rects first (top-to-bottom in PDF space = higher y2 first),
  // then attach smaller inline rects (superscripts/subscripts) to existing lines
  const mainRects: NormRect[] = [];
  const smallRects: NormRect[] = [];
  for (const r of working) {
    if (r.h < medianH * 0.68) {
      smallRects.push(r);
    } else {
      mainRects.push(r);
    }
  }

  mainRects.sort((a, b) => {
    if (Math.abs(b.cy - a.cy) > 1.5) return b.cy - a.cy;
    return a.x1 - b.x1;
  });

  const buckets: LineBucket[] = [];

  for (const r of mainRects) {
    let bestBucket: LineBucket | null = null;
    let bestScore = Infinity;

    for (const b of buckets) {
      const ovY = Math.min(r.y2, b.coreY2) - Math.max(r.y1, b.coreY1);
      const minH = Math.min(r.h, b.coreH);
      const maxH = Math.max(r.h, b.coreH);
      const cyDiff = Math.abs(r.cy - b.coreCy);

      if (ovY >= minH * 0.42 && cyDiff <= maxH * 0.48) {
        if (cyDiff < bestScore) {
          bestScore = cyDiff;
          bestBucket = b;
        }
      }
    }

    if (bestBucket) {
      bestBucket.rects.push(r);
      // Gently update representative bounds without letting an outlier spike the line
      if (r.h <= bestBucket.coreH * 1.45) {
        const n = bestBucket.rects.length;
        bestBucket.coreY1 = (bestBucket.coreY1 * (n - 1) + r.y1) / n;
        bestBucket.coreY2 = (bestBucket.coreY2 * (n - 1) + r.y2) / n;
        bestBucket.coreH = bestBucket.coreY2 - bestBucket.coreY1;
        bestBucket.coreCy = (bestBucket.coreY1 + bestBucket.coreY2) / 2;
      }
    } else {
      buckets.push({
        coreY1: r.y1,
        coreY2: r.y2,
        coreH: r.h,
        coreCy: r.cy,
        rects: [r],
      });
    }
  }

  // Attach small rects (superscripts, subscripts, small punctuation) to their host line
  for (const r of smallRects) {
    let bestBucket: LineBucket | null = null;
    let bestDist = Infinity;

    for (const b of buckets) {
      const inVerticalBand =
        r.y1 >= b.coreY1 - b.coreH * 0.35 && r.y2 <= b.coreY2 + b.coreH * 0.42;
      if (!inVerticalBand) continue;

      // Must also be horizontally close to at least one rect on this line (respects 2-column gutter!)
      const maxAttachGap = Math.max(15, Math.min(24, b.coreH * 1.6));
      let minHorizDist = Infinity;
      for (const br of b.rects) {
        const dx = r.x1 > br.x2 ? r.x1 - br.x2 : br.x1 > r.x2 ? br.x1 - r.x2 : 0;
        if (dx < minHorizDist) minHorizDist = dx;
      }
      if (minHorizDist <= maxAttachGap) {
        const dist = Math.abs(r.cy - b.coreCy) + minHorizDist * 0.5;
        if (dist < bestDist) {
          bestDist = dist;
          bestBucket = b;
        }
      }
    }

    if (bestBucket) {
      bestBucket.rects.push(r);
    } else {
      buckets.push({
        coreY1: r.y1,
        coreY2: r.y2,
        coreH: r.h,
        coreCy: r.cy,
        rects: [r],
      });
    }
  }

  // 3. Within each visual line, sort left-to-right and merge segments within normal word spacing
  const merged: number[][] = [];

  for (const b of buckets) {
    const lineRects = b.rects.slice().sort((a, c) => a.x1 - c.x1);
    const maxWordGap = Math.max(15, Math.min(24, b.coreH * 1.6));

    let segX1 = lineRects[0].x1;
    let segX2 = lineRects[0].x2;
    let segY1 = lineRects[0].y1;
    let segY2 = lineRects[0].y2;
    let segHasMain = lineRects[0].h >= b.coreH * 0.68;

    const flushSegment = () => {
      // Clamp extreme vertical spikes against core line height for uniform highlights
      const finalY1 = segHasMain ? Math.max(segY1, b.coreY1 - b.coreH * 0.18) : segY1;
      const finalY2 = segHasMain ? Math.min(segY2, b.coreY2 + b.coreH * 0.18) : segY2;
      merged.push([round2(segX1), round2(finalY1), round2(segX2), round2(finalY2)]);
    };

    for (let i = 1; i < lineRects.length; i++) {
      const next = lineRects[i];
      const gap = next.x1 - segX2;
      const nextIsMain = next.h >= b.coreH * 0.68;

      if (gap <= maxWordGap) {
        segX2 = Math.max(segX2, next.x2);
        if (nextIsMain) {
          if (!segHasMain) {
            segY1 = next.y1;
            segY2 = next.y2;
            segHasMain = true;
          } else {
            segY1 = Math.min(segY1, next.y1);
            segY2 = Math.max(segY2, next.y2);
          }
        }
      } else {
        flushSegment();
        segX1 = next.x1;
        segX2 = next.x2;
        segY1 = next.y1;
        segY2 = next.y2;
        segHasMain = nextIsMain;
      }
    }
    flushSegment();
  }

  // 4. Sort merged rects top-to-bottom (higher y2 first), then left-to-right
  merged.sort((a, b) => {
    const cyA = (a[1] + a[3]) / 2;
    const cyB = (b[1] + b[3]) / 2;
    if (Math.abs(cyB - cyA) > 2) return cyB - cyA;
    return a[0] - b[0];
  });

  return merged;
}
