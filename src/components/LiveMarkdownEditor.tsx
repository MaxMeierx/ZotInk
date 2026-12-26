import React, { useMemo, useState } from 'react';
import {
  Camera,
  Code2,
  Heading2,
  List,
  MapPin,
  Plus,
  Quote,
  Sigma,
  Trash2,
} from 'lucide-react';
import { extractPageFromMarkdownBlock, renderMarkdownWithMath } from '../utils/markdown';

interface LiveMarkdownEditorProps {
  markdown: string;
  editing: boolean;
  onChange: (nextMarkdown: string) => void;
  onRequestPdfScreenshot: () => void;
  onJumpToPage?: (pageNumber: number) => void;
}

/**
 * Splits a Markdown document into logical editable blocks while keeping fenced code blocks
 * and display math (`$$...$$`) blocks intact.
 */
function splitMarkdownBlocks(md: string): string[] {
  const normalized = (md || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];
  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let buf: string[] = [];
  let inFence = false;
  let inMathFence = false;

  const flush = () => {
    const joined = buf.join('\n').trim();
    if (joined) blocks.push(joined);
    buf = [];
  };

  for (const line of lines) {
    if (!inMathFence && /^\s*```/.test(line)) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence && /^\s*\$\$\s*$/.test(line)) {
      inMathFence = !inMathFence;
      buf.push(line);
      continue;
    }
    if (!inFence && !inMathFence && line.trim() === '') {
      flush();
    } else {
      buf.push(line);
    }
  }
  flush();
  return blocks;
}

export const LiveMarkdownEditor: React.FC<LiveMarkdownEditorProps> = ({
  markdown,
  editing,
  onChange,
  onRequestPdfScreenshot,
  onJumpToPage,
}) => {
  const [rawSourceMode, setRawSourceMode] = useState(false);
  const [focusedBlockIdx, setFocusedBlockIdx] = useState<number | null>(null);
  const [newBlockDraft, setNewBlockDraft] = useState('');

  const blocks = useMemo(() => splitMarkdownBlocks(markdown), [markdown]);

  const renderedReadHtml = useMemo(
    () =>
      !editing
        ? renderMarkdownWithMath(markdown, { enablePageLinks: Boolean(onJumpToPage) })
        : '',
    [editing, markdown, onJumpToPage],
  );

  const handleRenderedClick = (e: React.MouseEvent): boolean => {
    if (!onJumpToPage) return false;
    const el = (e.target as HTMLElement | null)?.closest?.('[data-jump-page]') as HTMLElement | null;
    if (!el) return false;
    const pageNum = Number(el.getAttribute('data-jump-page'));
    if (Number.isFinite(pageNum) && pageNum >= 1) {
      e.preventDefault();
      e.stopPropagation();
      onJumpToPage(pageNum);
      return true;
    }
    return false;
  };

  const updateBlock = (index: number, nextText: string) => {
    const copy = [...blocks];
    copy[index] = nextText;
    onChange(copy.filter((b) => b.trim().length > 0).join('\n\n'));
  };

  const deleteBlock = (index: number) => {
    const copy = blocks.filter((_, idx) => idx !== index);
    onChange(copy.join('\n\n'));
    setFocusedBlockIdx(null);
  };

  const appendBlock = (content: string) => {
    const trimmed = content.trim();
    if (!trimmed) return;
    const next = blocks.length > 0 ? `${blocks.join('\n\n')}\n\n${trimmed}` : trimmed;
    onChange(next);
  };

  // Pure Rendered Read Mode (safe from accidental edits while scrolling; supports KaTeX & page jump!)
  if (!editing) {
    return (
      <div
        className="flex-1 overflow-y-auto thin-scroll p-3.5"
        onClick={(e) => {
          handleRenderedClick(e);
        }}
      >
        {markdown.trim() ? (
          <div
            className="md-prose text-xs text-slate-800"
            dangerouslySetInnerHTML={{ __html: renderedReadHtml }}
          />
        ) : (
          <p className="py-10 text-center text-xs text-slate-400">
            笔记暂无内容，点击上方「编辑」即可书写、插入 LaTeX 公式或 PDF 截图。
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Compact Format, Math & PDF Screenshot Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-100 bg-slate-50/70 px-2.5 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => {
              appendBlock('## 新小节标题');
              setFocusedBlockIdx(blocks.length);
            }}
            title="插入二级标题"
            className="flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
          >
            <Heading2 className="h-3.5 w-3.5" />
            <span>标题</span>
          </button>
          <button
            type="button"
            onClick={() => {
              appendBlock('- 要点 1\n- 要点 2');
              setFocusedBlockIdx(blocks.length);
            }}
            title="插入要点列表"
            className="flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
          >
            <List className="h-3.5 w-3.5" />
            <span>列表</span>
          </button>
          <button
            type="button"
            onClick={() => {
              appendBlock('> 引用内容');
              setFocusedBlockIdx(blocks.length);
            }}
            title="插入引用块"
            className="flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
          >
            <Quote className="h-3.5 w-3.5" />
            <span>引用</span>
          </button>
          <button
            type="button"
            onClick={() => {
              appendBlock('$$\nE = mc^2\n$$');
              setFocusedBlockIdx(blocks.length);
            }}
            title="插入 LaTeX 数学公式块（KaTeX 实时渲染）"
            className="flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100"
          >
            <Sigma className="h-3.5 w-3.5" />
            <span>公式</span>
          </button>
          <button
            type="button"
            onClick={onRequestPdfScreenshot}
            title="在左侧 PDF 框选区域并把截图直接插入笔记"
            className="flex items-center gap-1 rounded-lg bg-violet-50 border border-violet-200 px-2 py-1 font-medium text-violet-700 hover:bg-violet-100"
          >
            <Camera className="h-3.5 w-3.5" />
            <span>PDF 截图</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setRawSourceMode((v) => !v)}
          className={`flex items-center gap-1 rounded-lg px-2 py-1 transition ${
            rawSourceMode
              ? 'bg-slate-800 text-white'
              : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
          }`}
          title="在实时渲染编辑与全文 Markdown 源码之间切换"
        >
          <Code2 className="h-3.5 w-3.5" />
          <span>{rawSourceMode ? '返回实时渲染' : '全文源码'}</span>
        </button>
      </div>

      {/* Editor Body */}
      {rawSourceMode ? (
        <div className="flex-1 overflow-y-auto thin-scroll p-3">
          <textarea
            value={markdown}
            onChange={(e) => onChange(e.target.value)}
            placeholder="在此编辑完整 Markdown / LaTeX 源码..."
            className="h-full min-h-[260px] w-full resize-none border-0 bg-transparent font-mono text-xs leading-relaxed text-slate-800 focus:outline-none"
          />
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto thin-scroll p-3 space-y-2">
          <p className="text-[10px] text-slate-400">
            实时渲染编辑：轻点段落修改，支持 $LaTeX$ 公式；点击蓝底页码标签（如 p.5）可直接回跳 PDF。
          </p>

          {blocks.map((block, idx) => {
            const isEditingBlock = focusedBlockIdx === idx;
            const isImageOnly = /^!\[[^\]]*\]\(data:image\/[^)]+\)$/.test(block.trim());
            const imgPageNum = isImageOnly ? extractPageFromMarkdownBlock(block) : null;

            if (isEditingBlock) {
              return (
                <div
                  key={idx}
                  className="rounded-xl border-2 border-blue-400 bg-blue-50/30 p-2 space-y-1.5"
                >
                  {isImageOnly ? (
                    <div className="space-y-2">
                      <div
                        className="md-prose"
                        dangerouslySetInnerHTML={{
                          __html: renderMarkdownWithMath(block, { enablePageLinks: false }),
                        }}
                      />
                      <div className="flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-2">
                          <span className="text-slate-500">PDF 截图块</span>
                          {imgPageNum && onJumpToPage && (
                            <button
                              type="button"
                              onClick={() => onJumpToPage(imgPageNum)}
                              className="inline-flex items-center gap-0.5 rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-600 hover:bg-blue-100"
                            >
                              <MapPin className="h-3 w-3" />
                              <span>跳至第 {imgPageNum} 页</span>
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => deleteBlock(idx)}
                            className="inline-flex items-center gap-1 text-rose-600 hover:underline"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>删除截图</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setFocusedBlockIdx(null)}
                            className="rounded bg-blue-600 px-2 py-0.5 text-white"
                          >
                            完成
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <textarea
                        value={block}
                        onChange={(e) => updateBlock(idx, e.target.value)}
                        onBlur={() => setFocusedBlockIdx(null)}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                            setFocusedBlockIdx(null);
                          }
                        }}
                        rows={Math.min(10, Math.max(2, block.split('\n').length + 1))}
                        autoFocus
                        className="w-full resize-y bg-transparent font-mono text-xs leading-relaxed text-slate-900 focus:outline-none"
                      />
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>Ctrl+Enter 或点外部立即渲染</span>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            deleteBlock(idx);
                          }}
                          className="inline-flex items-center gap-0.5 text-rose-500 hover:underline"
                        >
                          <Trash2 className="h-3 w-3" />
                          <span>删此段</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            }

            return (
              <div
                key={idx}
                onClick={(e) => {
                  if (handleRenderedClick(e)) return;
                  setFocusedBlockIdx(idx);
                }}
                className="group relative cursor-text rounded-xl border border-transparent px-2 py-1 hover:border-blue-200 hover:bg-blue-50/30 transition"
              >
                <div
                  className="md-prose text-xs text-slate-800"
                  dangerouslySetInnerHTML={{
                    __html: renderMarkdownWithMath(block, {
                      enablePageLinks: Boolean(onJumpToPage),
                    }),
                  }}
                />
                {isImageOnly && imgPageNum && onJumpToPage && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onJumpToPage(imgPageNum);
                    }}
                    className="mt-1 inline-flex items-center gap-0.5 rounded-md border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-600 hover:bg-blue-100"
                  >
                    <MapPin className="h-3 w-3" />
                    <span>来源：第 {imgPageNum} 页</span>
                  </button>
                )}
              </div>
            );
          })}

          {/* Quick Add New Paragraph Box */}
          <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-2">
            <textarea
              value={newBlockDraft}
              onChange={(e) => setNewBlockDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && newBlockDraft.trim()) {
                  e.preventDefault();
                  appendBlock(newBlockDraft);
                  setNewBlockDraft('');
                }
              }}
              placeholder="输入新段落（支持 # 标题、**粗体**、$公式$、- 列表、> 引用、[p.5] 页码跳转）..."
              rows={2}
              className="w-full resize-none bg-transparent text-xs text-slate-800 focus:outline-none"
            />
            <div className="mt-1.5 flex items-center justify-between">
              <span className="text-[10px] text-slate-400">Ctrl+Enter 快速添加</span>
              <button
                type="button"
                disabled={!newBlockDraft.trim()}
                onClick={() => {
                  appendBlock(newBlockDraft);
                  setNewBlockDraft('');
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-40"
              >
                <Plus className="h-3 w-3" />
                <span>添加段落</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
