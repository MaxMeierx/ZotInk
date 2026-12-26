import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { figureLabel, matchCaptions, nearbyPages } from '../services/figureCaptions';
import type { ReadingIndex, ReadingPage } from '../services/readingIndex';
import type { ReadingImage, ReadingScope } from '../types';

interface Props {
  image: ReadingImage;
  index: ReadingIndex | null;
  scope: ReadingScope;
  disabled: boolean;
  formula: boolean;
  onChange: (image: ReadingImage) => void;
  onImageOnly: () => void;
  onRemove: () => void;
}

export default function ReadingImageAttachment({
  image, index, scope, disabled, formula, onChange, onImageOnly, onRemove,
}: Props) {
  const [pages, setPages] = useState<ReadingPage[]>();
  const canMatch = !!image.rect && scope !== 'selection';
  const samePage = scope === 'page';
  useEffect(() => {
    setPages(undefined);
    if (!canMatch || !index) return;
    let active = true;
    void nearbyPages(index, image.page, samePage).then(result => {
      if (active) setPages(result);
    });
    return () => { active = false; };
  }, [index, image.page, canMatch, samePage]);

  const { candidates, match } = useMemo(() => matchCaptions(pages || [], image, formula), [pages, image, formula]);
  const caption = image.figure ? candidates.find(c => c.label === image.figure) : match;
  const labels = [...new Set(candidates.map(c => c.label))];
  if (image.figure && !labels.includes(image.figure)) labels.unshift(image.figure);

  const change = (value: string) => {
    if (value === 'only') return onImageOnly();
    if (value === 'custom') {
      const entry = window.prompt('输入图表编号，例如 1、Fig. S2、表 3', image.figure || '')?.trim();
      if (!entry) return;
      const label = figureLabel(entry) || figureLabel('Fig. ' + entry);
      if (!label) return window.alert('无法识别编号，请输入如 Fig. 1 或 Table 2。');
      value = label;
    }
    onChange({ ...image, figure: value || undefined, matchedFigure: undefined });
  };

  return (
    <div className="mb-2 flex items-start gap-2 rounded-lg border p-1.5 text-xs">
      <img className="h-14 max-w-[30%] object-contain" alt={image.label} src={image.url}/>
      <div className="min-w-0 flex-1">
        <div className="text-slate-500">{image.label}</div>
        {canMatch && (
          <select
            aria-label="关联图号" value={image.figure || ''} disabled={disabled}
            className="mt-1 w-full rounded border border-slate-200 bg-white p-1"
            onChange={e => change(e.target.value)}
          >
            <option value="">自动 · {pages ? match?.label || '图号未确定' : '匹配中…'}</option>
            {labels.map(label => <option key={label} value={label}>{label}</option>)}
            <option value="custom">手动输入图号…</option>
            <option value="only">仅看截图</option>
          </select>
        )}
        {canMatch && caption && (
          <details className="mt-1 text-slate-600">
            <summary className="cursor-pointer text-blue-700">查看图注 · 第 {caption.page} 页</summary>
            <div className="mt-1 max-h-24 overflow-auto break-words">{caption.text}</div>
          </details>
        )}
      </div>
      <button type="button" disabled={disabled} onClick={onRemove} aria-label="移除图片" className="p-1">
        <X className="h-4 w-4"/>
      </button>
    </div>
  );
}
