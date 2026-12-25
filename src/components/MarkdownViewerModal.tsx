import React, { useMemo, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { Code2, Copy, Eye, FileCode2, X } from 'lucide-react';

interface MarkdownViewerModalProps {
  title: string;
  content: string;
  onClose: () => void;
}

export const MarkdownViewerModal: React.FC<MarkdownViewerModalProps> = ({
  title,
  content,
  onClose,
}) => {
  const [rawMode, setRawMode] = useState(false);
  const [copied, setCopied] = useState(false);

  const renderedHtml = useMemo(() => {
    const html = marked.parse(content || '', { async: false, gfm: true, breaks: true }) as string;
    return DOMPurify.sanitize(html);
  }, [content]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5 bg-slate-50/80">
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="h-4 w-4 shrink-0 text-indigo-600" />
            <h2 className="truncate text-sm font-bold text-slate-900">{title}</h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => setRawMode((v) => !v)}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              {rawMode ? <Eye className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
              <span>{rawMode ? '渲染预览' : '查看源码'}</span>
            </button>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(content);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1800);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto thin-scroll p-6">
          {rawMode ? (
            <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-700">
              {content}
            </pre>
          ) : (
            <article
              className="md-prose text-sm text-slate-800 max-w-none"
              dangerouslySetInnerHTML={{ __html: renderedHtml }}
            />
          )}
        </div>
      </div>
    </div>
  );
};
