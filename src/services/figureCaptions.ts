import type { ReadingImage } from '../types';
import type { TextLine } from './pdfExtract';
import type { Block, ReadingIndex, ReadingPage } from './readingIndex';

const labelPattern = /^(figure|fig\.?|图|table|tab\.?|表)\s*([a-z]?\d+(?:\.\d+)?|[ivx]+)(?![a-z\d])/i;
const refPattern = /(?:\bfig(?:ure)?\.?|\btab(?:le)?\.?|图|表)\s*(?:[a-z]?\d+(?:\.\d+)?|[ivx]+(?![a-z]))[a-z]?(?![a-z\d])/gi;

export function figureLabel(value: string) {
  const match = value.trim().match(labelPattern);
  if (!match || match[2].length > 12 || match[0].length !== value.trim().length) return;
  const prefix = /^(tab|表)/i.test(match[1]) ? 'Table ' : 'Fig. ';
  return prefix + match[2].toUpperCase();
}

export function isFormulaQuestion(question: string) {
  return /公式|方程|equation|\beq\.\s*\d/i.test(question) && !/图片或公式/.test(question);
}

// A mention in running prose (including a wrapped line beginning "Fig. 2g")
// cannot anchor a caption. Preserve punctuation such as Nature's vertical bar.
export function captionHeading(line: string) {
  const text = line.trim();
  const match = text.match(labelPattern);
  if (!match) return;
  const rest = text.slice(match[0].length);
  if (rest && !/^(?:\s*[|｜:：.。—–-]|\s+\S)/.test(rest)) return;
  const strong = /^\s*[|｜:：.。—–-]/.test(rest);
  if (!strong) {
    const title = rest.trimStart();
    if (/^[（(,，;；]|^(?:[b-z]|was|is|and|in|for|of|we|as|see|has|can|also|below|above)\b/i.test(title)) return;
    if (/^(?:show|illustrate|depict|indicate|present|summari[sz]e|contain|demonstrate|provide|reveal|compare)s?\b/i.test(title)) return;
    if (/^(?:所示|中|显示|展示|可见|说明|给出|为|的|和|与|见)/.test(title)) return;
  }
  const label = figureLabel(match[0]);
  if (label) return { label, strong };
}

export interface Caption extends Block {
  label: string;
  line: TextLine;
  strong: boolean;
}

export function pageCaptions(page: ReadingPage): Caption[] {
  const captions: Caption[] = [];
  for (const [i, line] of page.lines.entries()) {
    const heading = captionHeading(line.text);
    if (!heading) continue;
    let text = line.text.trim();
    if (!referencesOnly(text, heading.label)) continue;
    for (let j = i + 1; j < page.lines.length && text.length < 480; j++) {
      const next = page.lines[j];
      const gap = page.lines[j - 1].y - next.y;
      if (gap <= 0 || gap > line.h * 1.8 || Math.abs(line.x - next.x) > line.h * 2 ||
          next.h > line.h * 1.2 || captionHeading(next.text)) break;
      const extended = text + ' ' + next.text.trim();
      if (!referencesOnly(extended, heading.label)) break;
      text = extended;
    }
    captions.push({ ...heading, page: page.page, id: page.page + '.c' + (i + 1), line, text });
  }
  return captions;
}

function sharedLabels(inside: string, caption: string) {
  // Axis labels, abbreviations and panel letters can survive PDF text extraction.
  const words = new Set(inside.match(/\b(?:[A-Z][A-Z0-9-]{1,}|[a-z])\b/g));
  return new Set((caption.match(/\b(?:[A-Z][A-Z0-9-]{1,}|[a-z])\b/g) || [])
    .filter(word => word !== 'a' && word !== 'I' && words.has(word))).size;
}

function scoreCaption(c: Caption, page: ReadingPage, image: ReadingImage, inside: string) {
  if (!image.rect || !page.bounds) return 0;
  const [left, bottom, right, top] = image.rect;
  const [, y0, , y1] = page.bounds;
  const height = y1 - y0;
  const { x, maxX, y, h } = c.line;
  const overlap = Math.min(right, maxX) - Math.max(left, x);
  const shared = Math.min(3, sharedLabels(inside, c.text));
  const bonus = (c.strong ? 2 : 0) + shared;
  if (c.page === image.page) {
    if (overlap <= 0) return 0;
    if (y >= bottom && y <= top) return 12 + bonus;
    const distance = y < bottom ? bottom - y : y - top;
    const expectedSide = c.label.startsWith('Fig.') ? y < bottom : y > top;
    if (distance > height * 0.38) return 0;
    return (expectedSide ? 8 : 5) + bonus - Math.min(5, distance / Math.max(1, h * 4));
  }
  // A caption on another page must be near the page break. Small crops need
  // independent evidence before inheriting a neighbouring figure's identity.
  if (Math.abs(c.page - image.page) !== 1) return 0;
  const next = c.page === image.page + 1;
  const edge = next ? y1 - y : y - y0;
  if (edge > height * 0.24 || (top - bottom < height * 0.2 && shared < 2)) return 0;
  return 5 + bonus;
}

export function matchCaptions(pages: ReadingPage[], image: ReadingImage, formula = false) {
  const current = pages.find(p => p.page === image.page);
  const rect = image.rect;
  const inside = current && rect ? current.lines
    .filter(l => l.y >= rect[1] && l.y <= rect[3] && l.maxX > rect[0] && l.x < rect[2])
    .map(l => l.text).join(' ') : '';
  const ranked = pages.flatMap(page => pageCaptions(page).map(caption => ({
    caption, score: scoreCaption(caption, page, image, inside),
  }))).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const confident = best && best.score >= 7 && best.score - (ranked[1]?.score ?? 0) >= 2;
  return {
    candidates: ranked.map(entry => entry.caption),
    match: confident && !formula ? best.caption : undefined,
  };
}

export async function nearbyPages(index: ReadingIndex, n: number, samePage = false) {
  const numbers = (samePage ? [n] : [n, n - 1, n + 1]).filter(p => p > 0 && p <= index.doc.numPages);
  const results = await Promise.allSettled(numbers.map(p => index.page(p)));
  return results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
}

export function hasFigureReference(text: string) {
  return !!text.match(refPattern);
}

// Exclude comparisons with other figures, including supplementary material.
export function referencesOnly(text: string, label: string) {
  if (/supplementary\s+fig|extended data\s+fig|补充图/i.test(text)) return false;
  const refs = text.match(refPattern);
  return !!refs && refs.every(ref => figureLabel(ref.replace(/(\d)[a-z]$/i, '$1')) === label);
}
