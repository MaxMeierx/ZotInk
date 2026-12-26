import React, { useMemo, useState } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  Edit3,
  Eye,
  FileCode2,
  Loader2,
  NotebookPen,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import { renderMarkdownWithMath } from '../utils/markdown';

interface MarkdownViewerModalProps {
  title: string;
  content: string;
  canSaveRemote?: boolean;
  onSave?: (nextFilename: string, nextContent: string) => Promise<void>;
  onImportToNotes?: (filename: string, content: string) => Promise<void>;
  onDelete?: () => Promise<void>;
  onJumpToPage?: (pageNumber: number) => void;
  onClose: () => void;
}

export const MarkdownViewerModal: React.FC<MarkdownViewerModalProps> = ({
  title,
  content,
  canSaveRemote = false,
  onSave,
  onImportToNotes,
  onDelete,
  onJumpToPage,
  onClose,
}) => {
  const [filename, setFilename] = useState(title);
  const [draft, setDraft] = useState(content);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const isDirty = filename.trim() !== title.trim() || draft !== content;

  const renderedHtml = useMemo(
    () => renderMarkdownWithMath(draft, { enablePageLinks: Boolean(onJumpToPage) }),
    [draft, onJumpToPage],
  );

  const handleSave = async () => {
    if (!onSave) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      await onSave(filename.trim() || title, draft);
      setStatusMsg({ ok: true, text: '已覆盖保存并同步文件名至 Zotero / WebDAV' });
      setRenaming(false);
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '保存 .md 附件失败',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete) return;
    setDeleting(true);
    setStatusMsg(null);
    try {
      await onDelete();
      onClose();
    } catch (err) {
      setStatusMsg({
        ok: false,
        text: err instanceof Error ? err.message : '删除 .md 附件失败',
      });
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const handleContentClick = (e: React.MouseEvent) => {
    if (!onJumpToPage) return;
    const el = (e.target as HTMLElement | null)?.closest?.('[data-jump-page]') as HTMLElement | null;
    if (!el) return;
    const p = Number(el.getAttribute('data-jump-page'));
    if (Number.isFinite(p) && p >= 1) {
      e.preventDefault();
      e.stopPropagation();
      onJumpToPage(p);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with Rename & Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5 bg-slate-50/80">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <FileCode2 className="h-4 w-4 shrink-0 text-indigo-600" />
            {renaming ? (
              <div className="flex items-center gap-1.5 flex-1 max-w-md">
                <input
                  type="text"
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setRenaming(false);
                    if (e.key === 'Escape') {
                      setFilename(title);
                      setRenaming(false);
                    }
                  }}
                  autoFocus
                  className="flex-1 rounded-lg border border-blue-400 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900 focus:outline-none"
                  placeholder="输入 .md 文件名"
                />
                <button
                  type="button"
                  onClick={() => setRenaming(false)}
                  className="rounded-lg bg-blue-600 p-1 text-white hover:bg-blue-700"
                  title="确认文件名"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="truncate text-sm font-bold text-slate-900">{filename}</h2>
                {isDirty && (
                  <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                    未保存
                  </span>
                )}
                {onSave && (
                  <button
                    type="button"
                    onClick={() => setRenaming(true)}
                    className="shrink-0 rounded-lg p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                    title="重命名 .md 附件"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {onSave && (
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  editing
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {editing ? <Eye className="h-3.5 w-3.5" /> : <Edit3 className="h-3.5 w-3.5" />}
                <span>{editing ? '渲染预览' : '原地编辑'}</span>
              </button>
            )}

            {onSave && (
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || (!isDirty && !canSaveRemote)}
                title={
                  canSaveRemote
                    ? '原地覆盖更新此 .md 附件内容与文件名至 Zotero / WebDAV'
                    : '需要开启 WebDAV 才能覆盖上传 .md 附件'
                }
                className="flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="h-3.5 w-3.5" />
                )}
                <span>保存更新</span>
              </button>
            )}

            {onImportToNotes && (
              <button
                type="button"
                onClick={async () => {
                  await onImportToNotes(filename, draft);
                  onClose();
                }}
                title="载入到右侧笔记栏（并关联此 .md 附件以便随时覆盖更新）"
                className="flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
              >
                <NotebookPen className="h-3.5 w-3.5" />
                <span>载入笔记栏</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(draft);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1800);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>{copied ? '已复制' : '复制'}</span>
            </button>

            {onDelete && !confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                title="删除此 Zotero .md 附件"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Status or Delete Confirmation Strip */}
        {confirmDelete && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-5 py-2.5 text-xs text-rose-800">
            <span>确认同时从 Zotero 条目及 WebDAV 中删除附件《{filename}》？此操作不可撤销。</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-slate-600 hover:bg-slate-100"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDelete()}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 font-medium text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>确认删除</span>
              </button>
            </div>
          </div>
        )}

        {statusMsg && (
          <div
            className={`border-b px-5 py-2 text-xs ${
              statusMsg.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            {statusMsg.text}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto thin-scroll p-6" onClick={handleContentClick}>
          {editing ? (
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="编辑 Markdown 内容（支持 LaTeX 数学公式 $...$ / $$...$$）..."
              className="h-[60vh] w-full resize-none rounded-xl border border-slate-200 bg-slate-50/40 p-3.5 font-mono text-xs leading-relaxed text-slate-800 focus:border-blue-400 focus:outline-none"
            />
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
