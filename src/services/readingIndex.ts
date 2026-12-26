import type { PDFDocumentProxy } from 'pdfjs-dist';
import { extractPageParagraphs, type TextLine } from './pdfExtract';
import { getDb } from './db';

export interface Block {
  id: string;
  page: number;
  text: string;
}
export interface ReadingPage {
  page: number;
  blocks: Block[];
  lines: TextLine[];
  bounds?: number[];
}

export function documentVersion(doc: PDFDocumentProxy) {
  return [doc.numPages, ...doc.fingerprints].join('.');
}

// Keep stable paragraph IDs, including for a page loaded before the rest of the paper.
export function splitPage(page: number, paragraphs: string[]): Block[] {
  const blocks: Block[] = [];
  for (let text of paragraphs) {
    while (text.length) {
      let end = Math.min(680, text.length);
      if (end < text.length) {
        const breakAt = Math.max(...['. ', '。', '；', ' '].map((c) => text.lastIndexOf(c, end - 1)));
        if (breakAt > 320) end = breakAt + 1;
        if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      }
      const part = text.slice(0, end).trim();
      if (part) blocks.push({ id: page + '.' + (blocks.length + 1), page, text: part });
      text = text.slice(end);
    }
  }
  return blocks;
}

export class ReadingIndex {
  private pages = new Map<number, Promise<ReadingPage>>();
  private saved = false;
  private loaded: Promise<void>;

  constructor(
    readonly doc: PDFDocumentProxy,
    private key: string,
  ) {
    this.loaded = this.restore().catch(() => {});
  }

  private async restore() {
    const cached = await (await getDb()).get('readingIndexes', this.key);
    if (cached?.version === documentVersion(this.doc) && cached.pages.every(p => p.bounds)) {
      for (const page of cached.pages) this.pages.set(page.page, Promise.resolve(page));
      this.saved = true;
    }
  }

  async page(n: number) {
    await this.loaded;
    if (n < 1 || n > this.doc.numPages) throw new Error('页码超出文档范围');
    let job = this.pages.get(n);
    if (!job) {
      job = this.doc
        .getPage(n)
        .then(async (page) => {
          const lines: TextLine[] = [];
          const paragraphs = await extractPageParagraphs(page, n - 1, lines);
          return {
            page: n,
            bounds: page.view,
            lines,
            blocks: splitPage(
              n,
              paragraphs.map((p) => p.original),
            ),
          };
        })
        .catch((err) => {
          this.pages.delete(n);
          throw err;
        });
      this.pages.set(n, job);
    }
    return job;
  }

  async all(signal: AbortSignal, progress?: (msg: string) => void) {
    const result: ReadingPage[] = [];
    let failed = false;
    for (let n = 1; n <= this.doc.numPages; n++) {
      signal.throwIfAborted();
      if (!this.pages.has(n)) progress?.('本地解析第 ' + n + ' / ' + this.doc.numPages + ' 页');
      try {
        result.push(await this.page(n));
      } catch {
        failed = true;
        result.push({ page: n, blocks: [], lines: [] });
      }
    }
    signal.throwIfAborted();
    if (!failed && !this.saved) {
      this.saved = true;
      void getDb()
        .then((db) =>
          db.put(
            'readingIndexes',
            {
              version: documentVersion(this.doc),
              pages: result,
            },
            this.key,
          ),
        )
        .catch(() => {
          this.saved = false;
        });
    }
    return result;
  }
}

// Local lexical retrieval. Include bilingual aliases for common academic section headings.
const aliases = [
  ['方法', 'method approach'],
  ['局限', 'limitations'],
  ['数据集', 'dataset'],
  ['消融', 'ablation'],
  ['参数', 'parameter hyperparameter'],
  ['实验', 'experiment'],
  ['结果', 'results'],
  ['基线', 'baseline'],
  ['结论', 'conclusion'],
  ['附录', 'appendix'],
  ['准确率', 'accuracy'],
  ['召回率', 'recall'],
  ['损失', 'loss'],
  ['训练', 'training'],
  ['样本', 'sample'],
  ['对照', 'control'],
  ['显著', 'significant'],
  ['定义', 'defined'],
];
function terms(text: string) {
  const tokens: string[] = [];
  for (const word of text.toLowerCase().match(/[a-z0-9]+|[\u3400-\u9fff]+/g) || []) {
    if (/^[\u3400-\u9fff]/.test(word)) {
      for (let i = 0; i < word.length - 1; i++) tokens.push(word.slice(i, i + 2));
    } else if (
      !/^(the|and|are|what|how|why|this|that|was|for|with|does|from|paper|is|of|in|a|to|on|at)$/.test(
        word,
      )
    ) {
      tokens.push(word);
    }
  }
  return tokens;
}

const frequencies = new WeakMap<Block, Map<string, number>>();
export function retrieve(blocks: Block[], query: string, limit = 5) {
  const words = new Set(
    terms(
      query +
        ' ' +
        aliases
          .filter(([k]) => query.includes(k))
          .map((a) => a[1])
          .join(' '),
    ),
  );
  const df = new Map<string, number>();
  let total = 0;
  const docs = blocks.map((block) => {
    let counts = frequencies.get(block);
    if (!counts) {
      counts = new Map();
      for (const word of terms(block.text)) counts.set(word, (counts.get(word) || 0) + 1);
      frequencies.set(block, counts);
    }
    for (const w of words) if (counts.has(w)) df.set(w, (df.get(w) || 0) + 1);
    total += block.text.length;
    return { block, counts };
  });
  const avg = total / blocks.length || 1;
  const ranked = docs
    .map(({ block, counts }) => {
      let score = 0;
      for (const w of words) {
        const tf = counts.get(w) || 0;
        if (!tf) continue;
        const idf = Math.log((blocks.length + 1) / (df.get(w)! + 0.5));
        score += (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * block.text.length) / avg));
      }
      return { block, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  return ranked
    .filter(({ block, score }) => {
      if (score < ranked[0].score * 0.18 || seen.has(block.text)) return false;
      seen.add(block.text);
      return true;
    })
    .slice(0, limit)
    .map((r) => r.block);
}

export const normalizeQuote = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[\s\u00ad]/g, '')
    .toLowerCase();

// Locate only an unambiguous consecutive passage. Keep mathematical minus signs intact.
export function locate(lines: TextLine[], quote: string) {
  let page = '';
  const spans = lines.map((line, i) => {
    const start = page.length;
    const dehyphenate = /[a-z]-$/i.test(line.text) && /^[a-z]/.test(lines[i + 1]?.text || '');
    page += normalizeQuote(dehyphenate ? line.text.slice(0, -1) : line.text);
    return { start, end: page.length, line };
  });
  const target = normalizeQuote(quote);
  const start = page.indexOf(target);
  if (start < 0 || page.lastIndexOf(target) !== start) return undefined;
  return spans
    .filter((s) => s.end > start && s.start < start + target.length)
    .map(({ line: l }) => [l.x, l.y - l.h * 0.2, l.maxX, l.y + l.h]);
}
