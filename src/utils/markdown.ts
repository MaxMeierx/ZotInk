import { marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';

export interface RenderMarkdownOptions {
  /** Convert [p.5](#page=5), (p.5), 第 5 页 into clickable PDF page-jump pills */
  enablePageLinks?: boolean;
}

function renderKatexSafe(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return expr;
  }
}

/**
 * Enhances sanitized HTML by turning `#page=N` links and plain page markers
 * like `(p.5)`, `[p.5]`, `第 5 页` into clickable `[data-jump-page]` elements,
 * skipping inside HTML tags, `<a>`, `<code>`, `<pre>`, and math tokens.
 */
function injectPageJumpLinks(html: string): string {
  // 1. Upgrade explicit markdown links like <a href="#page=5">p.5</a>
  const withExplicit = html.replace(
    /<a\s+([^>]*?)href=(["'])#page=(\d+)\2([^>]*)>([\s\S]*?)<\/a>/gi,
    (_m, _pre, _q, pageStr, _post, inner) => {
      const p = Number(pageStr);
      if (!Number.isFinite(p) || p < 1) return _m;
      return `<button type="button" data-jump-page="${p}" class="zotink-page-jump" title="跳转到 PDF 第 ${p} 页">${inner}</button>`;
    },
  );

  // 2. Walk HTML tokens and enhance plain text outside <a>, <code>, <pre>, <button>
  const tokens = withExplicit.split(/(<[^>]+>)/g);
  let skipDepth = 0;

  const enhanced = tokens.map((tok) => {
    if (!tok) return tok;
    if (tok.startsWith('<')) {
      const openMatch = tok.match(/^<(a|code|pre|button|script|style)\b/i);
      const closeMatch = tok.match(/^<\/(a|code|pre|button|script|style)\s*>/i);
      if (openMatch && !tok.endsWith('/>')) {
        skipDepth++;
      } else if (closeMatch && skipDepth > 0) {
        skipDepth--;
      }
      return tok;
    }
    if (skipDepth > 0) return tok;

    // Match (p.5), [p. 12], 第 5 页, 第5页 (avoid touching placeholders)
    return tok.replace(
      /(\(\s*[pP]\.?\s*(\d{1,4})\s*\)|\[\s*[pP]\.?\s*(\d{1,4})\s*\]|第\s*(\d{1,4})\s*页)/g,
      (full, _g1, p1, p2, p3) => {
        const num = Number(p1 || p2 || p3);
        if (!Number.isFinite(num) || num < 1 || num > 9999) return full;
        return `<button type="button" data-jump-page="${num}" class="zotink-page-jump" title="跳转到 PDF 第 ${num} 页">${full}</button>`;
      },
    );
  });

  return enhanced.join('');
}

/**
 * Renders Markdown + LaTeX math (KaTeX) safely to HTML.
 * Supports:
 * - Display math: `$$ ... $$` and `\[ ... \]`
 * - Inline math: `$ ... $` and `\( ... \)`
 * - GFM tables, lists, task lists, images (including data:image/... URIs)
 * - Optional clickable PDF page-jump pills (`data-jump-page="N"`)
 */
export function renderMarkdownWithMath(
  md: string,
  options?: RenderMarkdownOptions,
): string {
  const src = (md || '').replace(/\r\n/g, '\n');
  if (!src.trim()) return '';

  const codeTokens: string[] = [];
  const mathTokens: string[] = [];

  // 1. Protect fenced code blocks (``` or ~~~)
  let work = src.replace(/(^|\n)(```[\s\S]*?```|~~~[\s\S]*?~~~)/g, (_m, lead, block) => {
    const idx = codeTokens.push(block) - 1;
    return `${lead}ZOTINKCODEBLOCK${idx}ENDTOKEN`;
  });

  // 2. Protect inline code (`...`)
  work = work.replace(/(`+[^`\n]+?`+)/g, (code) => {
    const idx = codeTokens.push(code) - 1;
    return `ZOTINKCODEBLOCK${idx}ENDTOKEN`;
  });

  // 3. Extract display math: $$...$$ and \[...\]
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => {
    const idx = mathTokens.push(renderKatexSafe(expr, true)) - 1;
    return `\nZOTINKMATHBLOCK${idx}ENDTOKEN\n`;
  });
  work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => {
    const idx = mathTokens.push(renderKatexSafe(expr, true)) - 1;
    return `\nZOTINKMATHBLOCK${idx}ENDTOKEN\n`;
  });

  // 4. Extract inline math: \(...\) and $...$
  work = work.replace(/\\\((.+?)\\\)/g, (_m, expr) => {
    const idx = mathTokens.push(renderKatexSafe(expr, false)) - 1;
    return `ZOTINKMATHINLINE${idx}ENDTOKEN`;
  });

  // Careful inline $...$: must not start/end with whitespace, no line break, not preceded by \ and not followed by digit
  work = work.replace(
    /(^|[^\\$])\$(?!\s)((?:\\.|[^$\n])+?)(?<!\s)\$(?!\d)/g,
    (full, lead, expr) => {
      const trimmed = String(expr).trim();
      if (!trimmed) return full;
      // Avoid accidental currency match like "$10 and $20" or bare punctuation
      if (/^\d[\d,.\s]*$/.test(trimmed)) return full;
      const idx = mathTokens.push(renderKatexSafe(trimmed, false)) - 1;
      return `${lead}ZOTINKMATHINLINE${idx}ENDTOKEN`;
    },
  );

  // 5. Restore code blocks so marked renders them with proper <pre>/<code> tags
  work = work.replace(/ZOTINKCODEBLOCK(\d+)ENDTOKEN/g, (_m, i) => codeTokens[Number(i)] || '');

  // 6. Parse Markdown & sanitize user/AI HTML BEFORE re-inserting trusted KaTeX markup
  const rawHtml = marked.parse(work, { async: false, gfm: true, breaks: true }) as string;
  let safeHtml = DOMPurify.sanitize(rawHtml, {
    ADD_DATA_URI_TAGS: ['img'],
    ADD_ATTR: ['data-jump-page'],
  });

  // 7. Optional page-jump links
  if (options?.enablePageLinks) {
    safeHtml = injectPageJumpLinks(safeHtml);
  }

  // 8. Re-insert KaTeX rendered HTML (generated with trust: false)
  safeHtml = safeHtml.replace(
    /<p>\s*ZOTINKMATHBLOCK(\d+)ENDTOKEN\s*<\/p>/g,
    (_m, i) => `<div class="zotink-math-block">${mathTokens[Number(i)] || ''}</div>`,
  );
  safeHtml = safeHtml.replace(
    /ZOTINKMATHBLOCK(\d+)ENDTOKEN/g,
    (_m, i) => `<div class="zotink-math-block">${mathTokens[Number(i)] || ''}</div>`,
  );
  safeHtml = safeHtml.replace(
    /ZOTINKMATHINLINE(\d+)ENDTOKEN/g,
    (_m, i) => mathTokens[Number(i)] || '',
  );

  return safeHtml;
}

/**
 * Extracts a PDF page number from a markdown screenshot alt text like `![PDF 第 5 页截图](...)`
 * or `![Figure 3 (p.5)](...)`.
 */
export function extractPageFromMarkdownBlock(block: string): number | null {
  const m = block.match(/第\s*(\d{1,4})\s*页|\(\s*[pP]\.?\s*(\d{1,4})\s*\)|\[\s*[pP]\.?\s*(\d{1,4})\s*\]|#page=(\d{1,4})/);
  if (!m) return null;
  const n = Number(m[1] || m[2] || m[3] || m[4]);
  return Number.isFinite(n) && n >= 1 ? n : null;
}
