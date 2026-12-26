// PDF.js places individual runs of text at absolute positions. Android's native
// selection handles hit-test those boxes, including the empty space between them.
interface Run {
  span: HTMLSpanElement;
  left: number;
  right: number;
  center: number;
  height: number;
  scaleX: number;
  space: boolean;
  index: number;
}

interface Row {
  center: number;
  height: number;
  runs: Run[];
}

function groupRows(runs: Run[]): Row[] {
  const rows: Row[] = [];
  for (const run of runs.sort((a, b) => a.center - b.center)) {
    let row = rows.at(-1);
    if (!row || run.center - row.center > Math.max(row.height, run.height) * 0.5) {
      row = { center: run.center, height: run.height, runs: [] };
      rows.push(row);
    }
    row.runs.push(run);
    if (run.height > row.height) {
      row.center = run.center;
      row.height = run.height;
    }
  }
  for (const row of rows) row.runs.sort((a, b) => a.left - b.left);
  return rows;
}

// Find a vertical strip of whitespace supported by many lines on both sides.
// Ignore PDF.js's synthetic spaces and allow for offset margins and headings.
function findGutter(rows: Row[], bounds: DOMRect): number | null {
  let best: number | null = null;
  let bestScore = 0;
  for (let step = -32; step <= 32; step++) {
    const x = bounds.left + bounds.width * (0.5 + step / 200);
    let left = 0;
    let right = 0;
    let pairs = 0;
    let clearance = 0;
    for (const row of rows) {
      let end = -Infinity;
      let start = Infinity;
      for (const run of row.runs) {
        if (run.space) continue;
        if (run.left < x) end = Math.max(end, run.right);
        else start = Math.min(start, run.left);
      }
      const distance = Math.min(x - end, start - x) / row.height;
      if (distance < 0.32) continue;
      const hasLeft = end - row.runs[0].left > bounds.width * 0.1;
      const hasRight = row.runs[row.runs.length - 1].right - start > bounds.width * 0.1;
      if (hasLeft) left++;
      if (hasRight) right++;
      if (hasLeft && hasRight) pairs++;
      if (hasLeft || hasRight) clearance += Math.min(distance, 1.5);
    }
    if (Math.min(left, right) < 3) continue;
    const score = 3 * Math.min(left, right) + pairs + clearance / 2 - Math.abs(step) / 32;
    if (score > bestScore) {
      best = x;
      bestScore = score;
    }
  }
  return best;
}

interface ColumnPosition {
  block: Row[];
  column: Row[];
  row: Row;
}

const positions = new WeakMap<Node, ColumnPosition>();

function positionOf(node?: Node) {
  if (!node) return undefined;
  return positions.get(node instanceof Text ? node.parentNode ?? node : node);
}

// Only move spans belonging to this block. A rotated chart label or an
// unrelated footer must neither disable column sorting nor be discarded.
function orderBlock(block: Row[], gutter: number | null): Row[] {
  if (!block.length) return [];
  const runs = block.flatMap(row => row.runs);
  let lines = block;
  if (gutter !== null) {
    const left = groupRows(runs.filter(run => run.left < gutter));
    const right = groupRows(runs.filter(run => run.left >= gutter));
    if (left.length && right.length) {
      lines = [...left, ...right];
      for (const column of [left, right]) {
        for (const row of column) {
          for (const run of row.runs) {
            positions.set(run.span, { block, column, row });
          }
        }
      }
    }
  }

  const original = runs.sort((a, b) => a.index - b.index);
  // Without a reliable gutter never interleave a column-major PDF by y.
  const hasBackwardJump = original.some((run, i) => {
    const prev = original[i - 1];
    return prev && prev.center - run.center > Math.max(prev.height, run.height) &&
      run.left < prev.right && run.right > prev.left;
  });
  if (lines === block && !hasBackwardJump) return lines;
  if (lines.flatMap(row => row.runs).every((run, i) => run === original[i])) return lines;

  const marker = document.createComment('');
  original[0].span.before(marker);
  const content = document.createDocumentFragment();
  for (const row of lines) {
    for (const { span } of row.runs) {
      if (span.nextSibling instanceof HTMLBRElement) span.nextSibling.remove();
      content.append(span);
    }
    const br = document.createElement('br');
    br.setAttribute('role', 'presentation');
    content.append(br);
  }
  marker.replaceWith(content);
  return lines;
}

// A small horizontal overshoot at the gutter can select the rest of one
// column and the beginning of the other. Snap to the edge of the original
// column on that visual line. Keep bottom-left to top-right reading possible.
export function constrainColumnSelection(
  sel: Selection,
  previous: Range | null,
  origin?: Node,
): Range {
  const range = sel.getRangeAt(0);
  const start = positionOf(range.startContainer);
  const end = positionOf(range.endContainer);
  if (!start || !end || start.block !== end.block || start.column === end.column) return range;
  if (start.row.center - end.row.center > 2 * Math.max(start.row.height, end.row.height)) return range;

  // WebView may reverse anchor/focus when the leading handle moves.
  const previousColumn = positionOf(previous?.startContainer)?.column ?? positionOf(origin)?.column;
  const fixedEnd =
    previousColumn === end.column ||
    (previousColumn !== start.column && sel.anchorNode === range.endContainer);
  const fixed = fixedEnd ? end : start;
  const target = fixedEnd ? start.row : end.row;
  const nearest = fixed.column.reduce((best, row) =>
    Math.abs(row.center - target.center) < Math.abs(best.center - target.center) ? row : best,
  );
  const words = nearest.runs.filter(run => !run.space);
  const edge = fixedEnd ? words[0] : words[words.length - 1];
  const text = edge?.span.firstChild;
  if (text instanceof Text) {
    sel.setBaseAndExtent(
      fixedEnd ? range.endContainer : range.startContainer,
      fixedEnd ? range.endOffset : range.startOffset,
      text, fixedEnd ? 0 : text.length,
    );
  }
  return sel.getRangeAt(0);
}

export function prepareTextSelection(layer: HTMLElement) {
  const bounds = layer.getBoundingClientRect();
  if (!bounds.width || Number(layer.dataset.mainRotation)) return;
  const runs: Run[] = [];
  for (const span of layer.querySelectorAll<HTMLSpanElement>(':scope > span')) {
    if (span.dir !== 'ltr' || span.style.transform.includes('rotate')) continue;
    const { left, right, top, width, height } = span.getBoundingClientRect();
    if (!width || !height) continue;
    const scaleX = width / (parseFloat(getComputedStyle(span).width) || width);
    runs.push({
      span, left, right, center: top + height / 2, height, scaleX,
      space: !span.textContent?.trim(), index: runs.length,
    });
  }

  const rows = groupRows(runs);
  const gutter = findGutter(rows, bounds);
  const lines: Row[] = [];
  let block: Row[] = [];
  for (const row of rows) {
    if (gutter !== null && row.runs.some(r => !r.space && r.left < gutter && r.right > gutter)) {
      lines.push(...orderBlock(block, gutter), row);
      block = [];
    } else {
      block.push(row);
    }
  }
  lines.push(...orderBlock(block, gutter));

  for (const [i, row] of lines.entries()) {
    const above = row.center - (lines[i - 1]?.center ?? -Infinity);
    const below = (lines[i + 1]?.center ?? Infinity) - row.center;
    const gap = Math.min(above > 0 ? above : Infinity, below > 0 ? below : Infinity);
    for (const [j, run] of row.runs.entries()) {
      const { height, left, right, scaleX, span } = run;
      // Expand the line box symmetrically so the glyphs stay put. Vertical
      // padding alone makes Chromium snap to the first/last character.
      const extra = Math.max(0, Math.min(height * 0.35, (gap - height) / 2));
      const before = left - (row.runs[j - 1]?.right ?? -Infinity);
      const after = (row.runs[j + 1]?.left ?? Infinity) - right;
      // Never extend a column edge across the gutter into the other column.
      const padLeft = Math.min(
        height * 1.5, Math.max(0, before / 2), gutter !== null && left > gutter ? left - gutter : Infinity,
      );
      const padRight = Math.min(
        height * 1.5, Math.max(0, after / 2), gutter !== null && right < gutter ? gutter - right : Infinity,
      );
      span.style.lineHeight = String(1 + 2 * extra / height);
      span.style.marginTop = `-${extra}px`;
      // PDF.js applies scaleX to the padding but not to the layout margin.
      span.style.marginLeft = `-${padLeft}px`;
      span.style.paddingLeft = `${padLeft / scaleX}px`;
      span.style.paddingRight = `${padRight / scaleX}px`;
      span.style.width = 'max-content';
    }
  }
}

// Range.getClientRects() also includes the boxes of fully selected elements,
// including padded spans and PDF.js's page-sized endOfContent. Only measure
// the actual text, for both the live preview and the saved annotation.
export function selectedTextRects(range: Range, layer: HTMLElement): DOMRect[] {
  const rects: DOMRect[] = [];
  const part = document.createRange();
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  if (range.startContainer.nodeType === Node.TEXT_NODE) walker.currentNode = range.startContainer;
  else if (!walker.nextNode()) return rects;
  do {
    const node = walker.currentNode as Text;
    if (!range.intersectsNode(node)) {
      if (rects.length) break;
      continue;
    }
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end > start) {
      part.setStart(node, start);
      part.setEnd(node, end);
      rects.push(...part.getClientRects());
    }
    if (node === range.endContainer) break;
  } while (walker.nextNode());
  return rects;
}
