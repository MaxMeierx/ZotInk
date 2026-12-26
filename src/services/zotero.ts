import { marked } from 'marked';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import type {
  AnnotationPosition,
  AppSettings,
  JournalBadge,
  JournalRankInfo,
  NoteContinuationRef,
  NoteSyncConflict,
  PaperAnnotation,
  PaperNote,
  ReadingProgress,
  ReadingStatus,
  ZoteroCollection,
  ZoteroCreator,
  ZoteroItem,
} from '../types';
import {
  cancelPendingDelete,
  deleteAnnotationLocal,
  deleteItemLocal,
  deleteTextAttachmentCache,
  getAllAnnotations,
  getAllItems,
  getAllNotes,
  putAnnotation,
  putItems,
  mergeNoteReceipt,
  updateStoredNote,
  getDb,
  getCachedTextAttachment,
  saveCachedTextAttachment,
} from './db';
import { smartFetch } from './http';
import { deleteAttachmentFromWebDav, downloadTextAttachmentFromWebDav, uploadAttachmentToWebDav } from './webdav';
import {
  compressEmbeddedImagesInContent,
  ZOTERO_NOTE_SAFE_CHAR_LIMIT,
} from '../utils/imageCompress';

const ZOTERO_API_BASE = 'https://api.zotero.org';

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
});

export function htmlToMarkdown(html: string): string {
  try {
    return turndown.turndown(html || '').trim();
  } catch {
    return html || '';
  }
}

export function markdownToZoteroHtml(md: string): string {
  const rendered = marked.parse(md || '', { async: false, gfm: true, breaks: true }) as string;
  const clean = DOMPurify.sanitize(rendered, {
    ADD_DATA_URI_TAGS: ['img'],
  });
  return `<div data-schema-version="9">${clean}</div>`;
}

function extractTitleTranslationFromExtra(extra: string): string | undefined {
  if (!extra) return undefined;
  const lines = extra.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^\s*(?:titleTranslation|Tex\.titleTranslation|翻译标题|中文标题)\s*[:=]\s*(.+)\s*$/i);
    if (m && m[1]?.trim()) {
      return m[1].trim();
    }
  }
  return undefined;
}

function upsertTitleTranslationInExtra(extra: string, translatedTitle: string): string {
  const cleanVal = translatedTitle.replace(/\r?\n/g, ' ').trim();
  const lines = (extra || '').split(/\r?\n/).filter((l) => l.length > 0);
  let replaced = false;
  const updated = lines.map((line) => {
    if (/^\s*(?:titleTranslation|Tex\.titleTranslation)\s*[:=]/i.test(line)) {
      replaced = true;
      return `titleTranslation: ${cleanVal}`;
    }
    return line;
  });
  if (!replaced) {
    updated.push(`titleTranslation: ${cleanVal}`);
  }
  return updated.join('\n');
}

export function formatDisplayTag(tag: string): string {
  return (tag || '').replace(/^#+/, '').trim();
}

export interface ParsedExtraReadingInfo {
  percent?: number;
  currentPage?: number;
  totalPages?: number;
  status?: ReadingStatus;
  statusDate?: number;
}

/**
 * Parses reading progress & reading status from a Zotero item's `extra` field.
 * Compatible with:
 * - ZotInk: `readingProgress: 65% (9/14)`
 * - zotero-reading-list: `Read_Status: Read | In Progress | To Read | New`
 * - Custom / third-party plugins: `Progress: 65%`, `Read-Progress: 65%`, `阅读进度: 65% (9/14)`
 */
export function parseReadingProgressFromExtra(extra?: string): ParsedExtraReadingInfo {
  if (!extra) return {};
  const info: ParsedExtraReadingInfo = {};
  const lines = extra.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1. ZotInk / generic progress with page numbers: `readingProgress: 65% (9/14)`
    const mFull = line.match(
      /^(?:readingProgress|readProgress|read[-_\s]?progress|progress|阅读进度)\s*[:=：]\s*(\d{1,3})\s*%?\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)/i,
    );
    if (mFull) {
      info.percent = Math.min(100, Math.max(0, Number(mFull[1])));
      info.currentPage = Math.max(0, Number(mFull[2]));
      info.totalPages = Math.max(0, Number(mFull[3]));
      continue;
    }

    // 2. Percentage-only progress: `readingProgress: 65%` or `Read-Progress: 65%`
    const mPct = line.match(
      /^(?:readingProgress|readProgress|read[-_\s]?progress|progress|阅读进度)\s*[:=：]\s*(\d{1,3})\s*%/i,
    );
    if (mPct && info.percent === undefined) {
      info.percent = Math.min(100, Math.max(0, Number(mPct[1])));
      continue;
    }

    // 3. zotero-reading-list: `Read_Status: Read | In Progress | To Read | New`
    const mStatus = line.match(/^(?:Read_Status|readStatus|readingStatus|阅读状态)\s*[:=：]\s*(.+)$/i);
    if (mStatus) {
      const val = mStatus[1].trim().toLowerCase();
      if (/^(read|finished|done|completed|已读|读完|完成)$/i.test(val)) {
        info.status = 'read';
      } else if (/^(in\s*progress|reading|partially\s*read|在读|阅读中|精读中)$/i.test(val)) {
        info.status = 'reading';
      } else if (/^(to\s*read|new|unread|not\s*reading|未读|待读)$/i.test(val)) {
        info.status = 'unread';
      }
      continue;
    }

    const mDate = line.match(/^Read_Status_Date\s*[:=：]\s*(.+)$/i);
    if (mDate) {
      const ts = Date.parse(mDate[1].trim());
      if (Number.isFinite(ts)) info.statusDate = ts;
    }
  }

  return info;
}

export function extractReadingStatusFromTags(tags?: string[]): ReadingStatus | undefined {
  if (!tags || tags.length === 0) return undefined;
  for (const raw of tags) {
    const clean = formatDisplayTag(raw).toLowerCase();
    if (/^(已读|读完|read|finished|done)$/i.test(clean)) return 'read';
  }
  for (const raw of tags) {
    const clean = formatDisplayTag(raw).toLowerCase();
    if (/^(在读|阅读中|reading|in\s*progress)$/i.test(clean)) return 'reading';
  }
  return undefined;
}

/**
 * Reconciles reading progress in IndexedDB from Zotero metadata (`extra`, `tags`)
 * AND synced Zotero PDF annotations so papers already read/annotated on Zotero Desktop
 * immediately display accurate reading progress instead of "未读".
 */
export async function reconcileReadingProgressFromZotero(
  providedItems?: ZoteroItem[],
  providedAnnotations?: PaperAnnotation[],
): Promise<ReadingProgress[]> {
  const db = await getDb();
  const [items, anns] = await Promise.all([
    providedItems ?? getAllItems(), providedAnnotations ?? getAllAnnotations(),
  ]);
  const tx = db.transaction('readingProgress', 'readwrite');
  const { records, changes } = mergeReadingProgress(items, anns, await tx.store.getAll());
  for (const record of changes) await tx.store.put(record);
  await tx.done;
  return records;
}

function mergeReadingProgress(allItems: ZoteroItem[], allAnns: PaperAnnotation[], existingList: ReadingProgress[]) {
  const existingByAtt = new Map<string, ReadingProgress>();
  for (const p of existingList) {
    existingByAtt.set(p.attachmentKey, p);
  }

  const pdfsByParent = new Map<string, ZoteroItem[]>();
  for (const it of allItems) {
    if (
      it.itemType === 'attachment' &&
      it.parentItem &&
      (it.contentType === 'application/pdf' || it.filename?.toLowerCase().endsWith('.pdf'))
    ) {
      const arr = pdfsByParent.get(it.parentItem) || [];
      arr.push(it);
      pdfsByParent.set(it.parentItem, arr);
    }
  }

  const annsByAtt = new Map<string, PaperAnnotation[]>();
  for (const ann of allAnns) {
    if (ann.syncStatus === 'pending_delete') continue;
    const arr = annsByAtt.get(ann.attachmentKey) || [];
    arr.push(ann);
    annsByAtt.set(ann.attachmentKey, arr);
  }

  const toSave: ReadingProgress[] = [];

  for (const item of allItems) {
    if (item.itemType === 'attachment' || item.itemType === 'note' || item.itemType === 'annotation') {
      continue;
    }

    const pdfs = item.isLocalOnly ? [item] : pdfsByParent.get(item.key) || [];
    if (pdfs.length === 0) continue;

    const extraInfo = parseReadingProgressFromExtra(item.extra);
    const tagStatus = extractReadingStatusFromTags(item.tags);
    const remoteStatus = extraInfo.status || tagStatus;
    const itemModifiedTs = item.dateModified ? Date.parse(item.dateModified) : 0;
    const remoteTs = extraInfo.statusDate || (Number.isFinite(itemModifiedTs) ? itemModifiedTs : 0);

    for (let i = 0; i < pdfs.length; i++) {
      const att = pdfs[i];
      const existing = existingByAtt.get(att.key);
      const attAnns = annsByAtt.get(att.key) || [];
      const annCount = attAnns.length;
      const maxAnnPage =
        annCount > 0 ? Math.max(...attAnns.map((a) => Math.max(0, a.pageIndex ?? 0) + 1)) : 0;

      let next: ReadingProgress | null = existing ? { ...existing } : null;
      // A title or abstract edit updates dateModified but says nothing about
      // when the user last changed a status tag.
      const newerStatus = (extraInfo.statusDate ?? 0) > (existing?.updatedAt ?? 0);
      const protectManual = existing?.source === 'manual_status' && !newerStatus;

      // 1. Apply exact progress from Zotero Extra onto primary PDF (or if no local progress yet)
      if (
        i === 0 && !protectManual &&
        (extraInfo.totalPages !== undefined || extraInfo.percent !== undefined)
      ) {
        const shouldImportExtra =
          !next ||
          (next.source !== 'local' && next.source !== 'manual_status') ||
          (remoteTs > next.updatedAt + 5000 &&
            (extraInfo.currentPage ?? 0) !== next.currentPage);
        if (shouldImportExtra) {
          const curPage = extraInfo.currentPage ?? next?.currentPage ?? 0;
          const totPages = extraInfo.totalPages ?? next?.totalPages ?? 0;
          const pct =
            extraInfo.percent ??
            (totPages > 0 && curPage > 0 ? Math.min(100, Math.max(1, Math.round((curPage / totPages) * 100))) : next?.percent ?? 0);
          next = {
            attachmentKey: att.key,
            paperKey: item.key,
            currentPage: curPage,
            totalPages: totPages,
            percent: pct,
            status: remoteStatus || (pct >= 98 ? 'read' : pct > 0 ? 'reading' : next?.status),
            source: 'zotero_extra',
            annotationCount: annCount || next?.annotationCount,
            updatedAt: remoteTs,
          };
        }
      }

      // Explicit status takes precedence over inferred activity. Preserve a
      // newer local decision until a later remote edit actually supersedes it.
      if (i === 0 && remoteStatus && !protectManual && (!next ||
          (next.source !== 'local' && next.source !== 'manual_status') || newerStatus)) {
        next = {
          attachmentKey: att.key,
          paperKey: item.key,
          currentPage: remoteStatus === 'unread' ? 0 : next?.currentPage || maxAnnPage,
          totalPages: next?.totalPages ?? 0,
          percent: remoteStatus === 'unread' ? 0 : remoteStatus === 'read' ? 100 : next?.percent ?? 0,
          status: remoteStatus,
          source: 'zotero_extra',
          annotationCount: annCount,
          updatedAt: remoteTs,
        };
      }

      // 3. Infer reading activity from synced Zotero PDF annotations if paper has no local progress yet
      if (annCount > 0) {
        if (!next) {
          next = {
            attachmentKey: att.key,
            paperKey: item.key,
            currentPage: maxAnnPage,
            totalPages: 0,
            percent: 0,
            status: 'reading',
            source: 'annotations',
            annotationCount: annCount,
            updatedAt: remoteTs,
          };
        } else {
          if (next.annotationCount !== annCount) {
            next = { ...next, annotationCount: annCount };
          }
          if (
            next.currentPage === 0 &&
            maxAnnPage > 0 &&
            next.source !== 'local' &&
            next.status !== 'unread'
          ) {
            next = {
              ...next,
              currentPage: maxAnnPage,
              status: next.status || 'reading',
            };
          }
        }
      }

      if (next && (!existing || JSON.stringify(existing) !== JSON.stringify(next))) {
        existingByAtt.set(att.key, next);
        toSave.push(next);
      }
    }
  }

  return { records: Array.from(existingByAtt.values()), changes: toSave };
}

/**
 * Extracts Impact Factor (IF), CAS/JCR Partition, CCF rank, and core journal indexes
 * from BOTH Zotero item fields (tags / extra / callNumber / archiveLocation) AND
 * cached EasyScholar publication rank data (sciif, sci, sciUp, sciUpTop, scif5, jci, eii, esi, etc.).
 */
export function extractJournalBadges(
  item: ZoteroItem,
  cachedRank?: JournalRankInfo,
): {
  badges: JournalBadge[];
  matchedRawTags: Set<string>;
  rankDetails: Record<string, string>;
} {
  const badges: JournalBadge[] = [];
  const seen = new Set<string>();
  const matchedRawTags = new Set<string>();
  const rankDetails: Record<string, string> = {};

  const addBadge = (label: string, kind: JournalBadge['kind']) => {
    const clean = label.trim();
    if (!clean) return;
    const key = clean.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    badges.push({ label: clean, kind });
  };

  // 0. Merge EasyScholar cached API rank if available
  if (cachedRank) {
    if (cachedRank.sciUp) {
      addBadge(cachedRank.sciUp, 'cas');
      rankDetails.sciUp = cachedRank.sciUp;
    } else if (cachedRank.sciBase) {
      addBadge(cachedRank.sciBase, 'cas');
      rankDetails.sciBase = cachedRank.sciBase;
    }
    if (cachedRank.sciUpTop) {
      addBadge(cachedRank.sciUpTop, 'cas');
      rankDetails.sciUpTop = cachedRank.sciUpTop;
    }
    if (cachedRank.sci) {
      addBadge(/^Q[1-4]$/i.test(cachedRank.sci) ? `JCR ${cachedRank.sci.toUpperCase()}` : cachedRank.sci, 'jcr');
      rankDetails.sci = cachedRank.sci;
    }
    if (cachedRank.sciif) {
      addBadge(`IF ${cachedRank.sciif}`, 'if');
      rankDetails.sciif = cachedRank.sciif;
    }
    if (cachedRank.scif5) rankDetails.scif5 = cachedRank.scif5;
    if (cachedRank.jci) rankDetails.jci = cachedRank.jci;
    if (cachedRank.sciUpSmall) rankDetails.sciUpSmall = cachedRank.sciUpSmall;
    if (cachedRank.ccf) {
      addBadge(/^CCF/i.test(cachedRank.ccf) ? cachedRank.ccf : `CCF-${cachedRank.ccf}`, 'ccf');
      rankDetails.ccf = cachedRank.ccf;
    }
    if (cachedRank.eii) {
      addBadge(cachedRank.eii, 'index');
      rankDetails.eii = cachedRank.eii;
    }
    if (cachedRank.esi) rankDetails.esi = cachedRank.esi;
    if (cachedRank.cpu) rankDetails.cpu = cachedRank.cpu;
    if (cachedRank.xr) rankDetails.xr = cachedRank.xr;
    if (cachedRank.xrTop) rankDetails.xrTop = cachedRank.xrTop;
    if (cachedRank.xrSmall) rankDetails.xrSmall = cachedRank.xrSmall;
    if (cachedRank.pku) {
      addBadge(cachedRank.pku, 'index');
      rankDetails.pku = cachedRank.pku;
    }
    if (cachedRank.cssci) {
      addBadge(cachedRank.cssci, 'index');
      rankDetails.cssci = cachedRank.cssci;
    }
    if (cachedRank.cscd) {
      addBadge(cachedRank.cscd, 'index');
      rankDetails.cscd = cachedRank.cscd;
    }
  }

  // 1. Inspect Zotero tags (supports EasyScholar / Ethereal Style / GreenFrog tags!)
  for (const rawTag of item.tags || []) {
    const t = formatDisplayTag(rawTag);
    if (!t) continue;

    // EasyScholar `key:value` tag format (e.g. sciif:18.0, sci:Q1, sciUp:医学1区, sciUpTop:医学TOP, eii:EI, jci:3.72, scif5:19.7)
    const kv = t.match(/^(sciif5?|scif5|sciUpTop|sciUpSmall|sciUp|sciBase|sci|jci|eii|esi|cpu|xrTop|xrSmall|xr|ccf|pku|cssci|cscd)\s*[:=：]+\s*(.+)$/i);
    if (kv) {
      const k = kv[1].toLowerCase();
      const v = kv[2].trim();
      if (v) {
        rankDetails[kv[1]] = v;
        if (k === 'sciif') addBadge(`IF ${v}`, 'if');
        else if (k === 'sci') addBadge(/^Q[1-4]$/i.test(v) ? `JCR ${v.toUpperCase()}` : v, 'jcr');
        else if (k === 'sciup' || k === 'scibase' || k === 'sciuptop' || k === 'xrtop') addBadge(v, 'cas');
        else if (k === 'ccf') addBadge(/^CCF/i.test(v) ? v : `CCF-${v}`, 'ccf');
        else if (k === 'eii' || k === 'pku' || k === 'cssci' || k === 'cscd') addBadge(v, 'index');
        matchedRawTags.add(rawTag);
        continue;
      }
    }

    // Impact Factor tag: IF:12.3 / IF=12.3 / IF 12.3 / 影响因子:12.3
    const ifMatch = t.match(/^(?:SCI\s*)?(?:IF|影响因子|sciif)\s*[:=：]?\s*(\d+(?:\.\d+)?)(?:\s*\(\d{4}\))?$/i);
    if (ifMatch) {
      addBadge(`IF ${ifMatch[1]}`, 'if');
      rankDetails.sciif = ifMatch[1];
      matchedRawTags.add(rawTag);
      continue;
    }

    // CCF rank: CCF-A / CCF A / CCF_B / CCF C
    const ccfMatch = t.match(/^CCF[\s\-_:]*(A|B|C)$/i);
    if (ccfMatch) {
      addBadge(`CCF-${ccfMatch[1].toUpperCase()}`, 'ccf');
      rankDetails.ccf = `CCF-${ccfMatch[1].toUpperCase()}`;
      matchedRawTags.add(rawTag);
      continue;
    }

    // CAS (中科院) partition: 医学1区 / 医学TOP / 中科院1区 / 中科院一区Top / SCI一区 / 1区Top
    const casMatch = t.match(
      /^(?:(?:中科院|CAS|SCI|升级版|基础版)[\s\-_:]*)?([\u4e00-\u9fa5]{0,8}?)([1-4一二三四])\s*区(?:[\s\-_]*(Top))?$/i,
    );
    if (casMatch) {
      const discipline = casMatch[1] || '';
      const zoneMap: Record<string, string> = { '1': '1', '2': '2', '3': '3', '4': '4', 一: '1', 二: '2', 三: '3', 四: '4' };
      const z = zoneMap[casMatch[2]] || casMatch[2];
      const top = casMatch[3] || /top/i.test(t) ? ' Top' : '';
      const label = discipline ? `${discipline}${z}区${top}` : `中科院${z}区${top}`;
      addBadge(label, 'cas');
      matchedRawTags.add(rawTag);
      continue;
    }

    // Discipline TOP tag like 医学TOP / 计算机TOP
    if (/^[\u4e00-\u9fa5]{2,8}TOP$/i.test(t)) {
      addBadge(t.toUpperCase(), 'cas');
      matchedRawTags.add(rawTag);
      continue;
    }

    // JCR Quartile: Q1 / JCR Q1 / JCR-Q2 / SCI Q1 / SSCI Q1
    const jcrMatch = t.match(/^(?:JCR|SCI|SSCI)?[\s\-_:]*(Q[1-4])$/i);
    if (jcrMatch) {
      addBadge(`JCR ${jcrMatch[1].toUpperCase()}`, 'jcr');
      rankDetails.sci = jcrMatch[1].toUpperCase();
      matchedRawTags.add(rawTag);
      continue;
    }

    // Core Indexes
    if (/^(SCI|SCIE|SSCI|EI|AHCI|CSSCI|CSCD|北大核心|南大核心|卓越期刊|Top)$/i.test(t)) {
      addBadge(t.toUpperCase() === 'TOP' ? 'Top' : t, 'index');
      matchedRawTags.add(rawTag);
    }
  }

  // 2. Inspect `extra`, `callNumber`, `archiveLocation`, `rights` fields
  const raw = item.rawData || {};
  const metaChunks = [
    item.extra || '',
    item.callNumber || (typeof raw.callNumber === 'string' ? raw.callNumber : ''),
    typeof raw.archiveLocation === 'string' ? raw.archiveLocation : '',
    typeof raw.rights === 'string' ? raw.rights : '',
  ].filter(Boolean);

  const combinedText = metaChunks.join('\n');
  if (combinedText) {
    const lines = combinedText.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.replace(/^[√✓•\-\s]+/, '').trim();
      if (!line) continue;

      const kv = line.match(
        /^(sciif5?|scif5|sciUpTop|sciUpSmall|sciUp|sciBase|sci|jci|eii|esi|cpu|xrTop|xrSmall|xr|ccf|pku|cssci|cscd)\s*[:=：]+\s*(.+)$/i,
      );
      if (kv) {
        const k = kv[1].toLowerCase();
        const v = kv[2].trim();
        if (v) {
          rankDetails[kv[1]] = v;
          if (k === 'sciif') addBadge(`IF ${v}`, 'if');
          else if (k === 'sci') addBadge(/^Q[1-4]$/i.test(v) ? `JCR ${v.toUpperCase()}` : v, 'jcr');
          else if (k === 'sciup' || k === 'scibase' || k === 'sciuptop' || k === 'xrtop') addBadge(v, 'cas');
          else if (k === 'ccf') addBadge(/^CCF/i.test(v) ? v : `CCF-${v}`, 'ccf');
          else if (k === 'eii' || k === 'pku' || k === 'cssci' || k === 'cscd') addBadge(v, 'index');
          continue;
        }
      }

      const mIf = line.match(/(?:^|\b)(?:IF|sciif|Impact\s*Factor|影响因子)\s*[:=：]\s*(\d+(?:\.\d+)?)/i);
      if (mIf) {
        addBadge(`IF ${mIf[1]}`, 'if');
        rankDetails.sciif = mIf[1];
      }

      const mCcf = line.match(/(?:^|\b)CCF\s*[:=\-：]?\s*(A|B|C)\b/i);
      if (mCcf) {
        addBadge(`CCF-${mCcf[1].toUpperCase()}`, 'ccf');
        rankDetails.ccf = `CCF-${mCcf[1].toUpperCase()}`;
      }

      const mCas = line.match(/(?:中科院|CAS|sciUp|sciBase)\s*[:=：]?\s*([\u4e00-\u9fa5]{0,8}?)([1-4一二三四])\s*区?(?:\s*(Top))?/i);
      if (mCas) {
        const zoneMap: Record<string, string> = { '1': '1', '2': '2', '3': '3', '4': '4', 一: '1', 二: '2', 三: '3', 四: '4' };
        const z = zoneMap[mCas[2]] || mCas[2];
        const disc = mCas[1] || '';
        const top = mCas[3] || /top/i.test(line) ? ' Top' : '';
        addBadge(disc ? `${disc}${z}区${top}` : `中科院${z}区${top}`, 'cas');
      }

      const mJcr = line.match(/(?:JCR|sci|ssci)\s*[:=\-：]?\s*(Q[1-4])\b/i);
      if (mJcr) {
        addBadge(`JCR ${mJcr[1].toUpperCase()}`, 'jcr');
        rankDetails.sci = mJcr[1].toUpperCase();
      }
    }
  }

  const order: Record<JournalBadge['kind'], number> = { cas: 0, ccf: 1, jcr: 2, if: 3, index: 4 };
  badges.sort((a, b) => order[a.kind] - order[b.kind]);

  return { badges, matchedRawTags, rankDetails };
}

function zoteroHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Zotero-API-Key': apiKey.trim(),
    'Zotero-API-Version': '3',
    ...extra,
  };
}

export async function verifyZoteroApiKey(
  apiKey: string,
): Promise<{ userId: string; username: string; writeAccess: boolean }> {
  const res = await smartFetch(`${ZOTERO_API_BASE}/keys/current`, {
    method: 'GET',
    headers: zoteroHeaders(apiKey),
    useProxy: true,
  });
  if (!res.ok) {
    throw new Error(`Zotero API Key 验证失败（HTTP ${res.status}），请检查 Key 是否正确`);
  }
  const data = (await res.json()) as {
    userID: number;
    username: string;
    access?: { user?: { library?: boolean; notes?: boolean; write?: boolean } };
  };
  return {
    userId: String(data.userID),
    username: data.username || String(data.userID),
    writeAccess: Boolean(data.access?.user?.write),
  };
}

function buildSortIndex(pageIndex: number, pos: AnnotationPosition): string {
  const p = String(Math.max(0, pageIndex)).padStart(5, '0');
  let yHint = 0;
  if (pos.rects && pos.rects.length > 0) {
    yHint = Math.max(0, Math.round(1000 - (pos.rects[0][1] || 0)));
  } else if (pos.paths && pos.paths.length > 0 && pos.paths[0].length >= 2) {
    yHint = Math.max(0, Math.round(1000 - (pos.paths[0][1] || 0)));
  }
  return `${p}|${String(yHint).padStart(6, '0')}|00000`;
}

interface ZoteroRawItem {
  key: string;
  version: number;
  data: Record<string, unknown>;
}

const SPLIT_TAG_REGEX = /^ZotInk-Split:([a-zA-Z0-9_-]+):(\d+)\/(\d+)$/;

function parseSplitTag(tags: string[]): { groupId: string; part: number; total: number } | null {
  for (const tag of tags) {
    const m = tag.match(SPLIT_TAG_REGEX);
    if (m) {
      return { groupId: m[1], part: Number(m[2]), total: Number(m[3]) };
    }
  }
  return null;
}

function stripContinuationHeaderHtml(html: string): string {
  return html.replace(/<p[^>]*data-zotink-part=["'][^"']*["'][^>]*>[\s\S]*?<\/p>/i, '').trim();
}

function stripContinuationHeaderMd(md: string): string {
  return md
    .replace(/^\s*_?\[ZotInk 续篇 \d+\/\d+[^\]]*\]_?\s*\n+/i, '')
    .trim();
}

/**
 * Splits a Markdown document into chunks such that each chunk's Zotero HTML
 * stays comfortably under Zotero Web API's 250,000-character hard limit.
 */
export function splitMarkdownIntoZoteroChunks(
  markdown: string,
  title: string,
  maxHtmlChars = ZOTERO_NOTE_SAFE_CHAR_LIMIT,
): Array<{ markdown: string; html: string }> {
  const fullHtml = markdownToZoteroHtml(markdown);
  if (fullHtml.length <= maxHtmlChars) {
    return [{ markdown, html: fullHtml }];
  }

  // Split into logical blocks while keeping fenced code blocks intact
  const lines = (markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) blocks.push(text);
    buf = [];
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence && line.trim() === '') {
      flush();
    } else {
      buf.push(line);
    }
  }
  flush();

  const rawChunks: string[] = [];
  let currentBlocks: string[] = [];

  const fitsLimit = (candidateMd: string, isContinuation: boolean): boolean => {
    const header = isContinuation
      ? `<p data-zotink-part="99/99"><em>[ZotInk 续篇 99/99 · 接前文《${title.slice(0, 40)}》]</em></p>`
      : '';
    return markdownToZoteroHtml(candidateMd).length + header.length <= maxHtmlChars;
  };

  for (const block of blocks) {
    const candidate = currentBlocks.length > 0 ? `${currentBlocks.join('\n\n')}\n\n${block}` : block;
    const isCont = rawChunks.length > 0;
    if (fitsLimit(candidate, isCont)) {
      currentBlocks.push(block);
    } else {
      if (currentBlocks.length > 0) {
        rawChunks.push(currentBlocks.join('\n\n'));
        currentBlocks = [];
      }
      // If a single block itself exceeds limit (e.g., giant plain-text paragraph), slice by chars
      if (!fitsLimit(block, rawChunks.length > 0)) {
        const safeSliceSize = Math.max(10_000, Math.floor(maxHtmlChars * 0.65));
        for (let offset = 0; offset < block.length; offset += safeSliceSize) {
          rawChunks.push(block.slice(offset, offset + safeSliceSize));
        }
      } else {
        currentBlocks = [block];
      }
    }
  }
  if (currentBlocks.length > 0) {
    rawChunks.push(currentBlocks.join('\n\n'));
  }

  const total = rawChunks.length;
  const safeTitle = (title || '阅读笔记').replace(/[<>&"]/g, '');

  return rawChunks.map((chunkMd, idx) => {
    let html = markdownToZoteroHtml(chunkMd);
    if (idx > 0 && total > 1) {
      const marker = `<p data-zotink-part="${idx + 1}/${total}"><em>[ZotInk 续篇 ${idx + 1}/${total} · 接前文《${safeTitle.slice(0, 40)}》]</em></p>`;
      html = html.replace(/^<div data-schema-version="9">/, `<div data-schema-version="9">${marker}`);
    }
    return { markdown: chunkMd, html };
  });
}

interface SplitGroupPart {
  raw: ZoteroRawItem;
  part: number;
  total: number;
  isAiNote: boolean;
  parentItem: string;
}

function hasAllParts(parts: SplitGroupPart[]): boolean {
  const total = parts[0]?.total;
  return total > 1 && parts.length === total &&
    new Set(parts.map(p => p.raw.key)).size === total &&
    parts.every((p, i) => p.total === total && p.part === i + 1 && typeof p.raw.data.note === 'string');
}

class IncompleteSplitGroupError extends Error {}

async function readSplitGroup(settings: AppSettings, parent: string, group: string) {
  const { userId, apiKey } = settings.zotero;
  const parts: SplitGroupPart[] = [];
  let version: string | null = null;
  let start = 0;
  while (true) {
    const res = await smartFetch(
      ZOTERO_API_BASE + '/users/' + userId + '/items/' + parent + '/children?itemType=note&limit=100&start=' + start,
      { headers: zoteroHeaders(apiKey), useProxy: true },
    );
    if (!res.ok) throw new Error('读取分卷笔记失败，请稍后重新同步');
    const current = res.headers.get('Last-Modified-Version');
    if (start && current !== version) throw new Error('分页期间分卷笔记发生变化，请重新同步');
    version = current;
    const batch: ZoteroRawItem[] = await res.json();
    for (const raw of batch) {
      if (raw.data.deleted || raw.data.parentItem !== parent) continue;
      const tags = readTags(raw.data).map(t => t.tag);
      const split = parseSplitTag(tags);
      if (split?.groupId === group) {
        parts.push({ raw, part: split.part, total: split.total,
          isAiNote: tags.includes('ZotInk-AI'), parentItem: parent });
      }
    }
    start += batch.length;
    if (!hasNextPage(res, start, batch.length)) break;
  }
  parts.sort((a, b) => a.part - b.part);
  if (!hasAllParts(parts)) throw new IncompleteSplitGroupError('分卷笔记缺失或重复，已保留本地内容。请核对 Zotero 端各卷后重试。');
  return parts;
}

function hasNextPage(res: Response, received: number, pageSize: number) {
  const total = res.headers.get('Total-Results');
  if (total === null) return pageSize === 100;
  const count = Number(total);
  if (!Number.isSafeInteger(count) || count < received || (!pageSize && count > received)) {
    throw new Error('Zotero 分页结果不完整，请重新同步');
  }
  return received < count;
}

function readTags(data: Record<string, unknown>): Array<{tag: string; type?: number}> {
  return Array.isArray(data.tags) ? data.tags.filter(t => typeof t?.tag === 'string') : [];
}

/**
 * Full or incremental library sync from Zotero Web API v3.
 * Syncs collections, papers, PDF attachments, native annotations, child notes
 * (including transparent reassembly of auto-split long notes), remote `/deleted` removals,
 * and bidirectional reading progress reconciliation.
 */
export async function syncZoteroLibrary(
  settings: AppSettings,
  onProgress?: (msg: string) => void,
  forceFull = false,
): Promise<{ itemCount: number; deletedCount: number; newVersion: number; warnings: string[] }> {
  const { apiKey } = settings.zotero;
  let { userId } = settings.zotero;
  if (!apiKey) {
    throw new Error('请先在设置中填写 Zotero API Key');
  }
  if (!userId) {
    onProgress?.('正在验证 Zotero 账号...');
    const info = await verifyZoteroApiKey(apiKey);
    userId = info.userId;
    settings.zotero.userId = info.userId;
    settings.zotero.username = info.username;
  }

  // 1. Sync collections
  onProgress?.('正在同步文献分类目录...');
  const collections: ZoteroCollection[] = [];
  const remoteCollectionKeys = new Set<string>();
  let colStart = 0;
  let collectionVersion: string | null = null;
  while (true) {
    const res = await smartFetch(
      `${ZOTERO_API_BASE}/users/${userId}/collections?limit=100&start=${colStart}`,
      {
        headers: zoteroHeaders(apiKey),
        useProxy: true,
      },
    );
    if (!res.ok) throw new Error(`同步目录失败（HTTP ${res.status}）`);
    const version = res.headers.get('Last-Modified-Version');
    if (colStart && version !== collectionVersion) throw new Error('分页期间目录发生变化，请重新同步');
    collectionVersion = version;
    const batch = (await res.json()) as Array<{
      key: string;
      version: number;
      data: { name?: string; parentCollection?: string | false };
    }>;
    for (const c of batch) {
      remoteCollectionKeys.add(c.key);
      collections.push({
        key: c.key,
        version: c.version,
        name: c.data.name || '未命名目录',
        parentCollection: c.data.parentCollection,
      });
    }
    colStart += batch.length;
    if (!hasNextPage(res, colStart, batch.length)) break;
  }

  // 2. Sync items (incremental using `since`)
  const since = forceFull ? 0 : settings.zotero.lastLibraryVersion || 0;
  let start = 0;
  let latestVersion = since;
  const fetchedRaw: ZoteroRawItem[] = [];

  while (true) {
    onProgress?.(`正在同步 Zotero 条目（已获取 ${fetchedRaw.length} 条）...`);
    const query = new URLSearchParams({
      limit: '100',
      start: String(start),
    });
    if (since > 0) {
      query.set('since', String(since));
    }

    const res = await smartFetch(
      `${ZOTERO_API_BASE}/users/${userId}/items?${query.toString()}`,
      {
        headers: zoteroHeaders(apiKey),
        useProxy: true,
      },
    );
    if (!res.ok) throw new Error(`同步文献条目失败（HTTP ${res.status}）`);

    const versionHeader = res.headers.get('Last-Modified-Version');
    if (!versionHeader?.trim()) throw new Error('无法确认文献库版本，请重新同步');
    const headerVer = Number(versionHeader);
    if (start && headerVer !== latestVersion) throw new Error('分页期间文献库发生变化，请重新同步');
    if (headerVer < since || !Number.isSafeInteger(headerVer)) throw new Error('无法确认文献库版本');
    latestVersion = headerVer;

    const batch = (await res.json()) as ZoteroRawItem[];
    fetchedRaw.push(...batch);
    start += batch.length;
    if (!hasNextPage(res, start, batch.length)) break;
  }

  // 3. Fetch remote `/deleted?since=...` during incremental sync
  const deletedItemKeys = new Set<string>();
  const deletedCollectionKeys = new Set<string>();
  if (since > 0) {
    onProgress?.('正在同步 Zotero 远端删除记录...');
    const delRes = await smartFetch(
      ZOTERO_API_BASE + '/users/' + userId + '/deleted?since=' + since,
      { headers: zoteroHeaders(apiKey), useProxy: true },
    );
    if (!delRes.ok) throw new Error('同步删除记录失败，已保留上次同步版本，请重试');
    const delJson = await delRes.json();
    if (!Array.isArray(delJson.collections) || !Array.isArray(delJson.items)) {
      throw new Error('Zotero 删除记录不完整，请重新同步');
    }
    // Only advance as far as both feeds have been read.
    const deletionVersion = Number(delRes.headers.get('Last-Modified-Version') ?? latestVersion);
    if (!Number.isSafeInteger(deletionVersion) || deletionVersion < since) {
      throw new Error('Zotero 删除记录版本异常，请重新同步');
    }
    latestVersion = Math.min(latestVersion, deletionVersion);
    for (const ck of delJson.collections) deletedCollectionKeys.add(ck);
    for (const ik of delJson.items) deletedItemKeys.add(ik);
  }

  // Process fetched child notes (supporting reassembly of ZotInk-Split multi-part notes)
  const splitGroups = new Map<string, SplitGroupPart[]>();
  const singleNoteRaws: ZoteroRawItem[] = [];

  for (const raw of fetchedRaw) {
    if (raw.data.deleted) { deletedItemKeys.add(raw.key); continue; }
    if (raw.data.itemType !== 'note') continue;
    const d = raw.data;
    const parentItem = String(d.parentItem || '');
    if (!parentItem) continue;
    const noteTags = Array.isArray(d.tags)
      ? (d.tags as Array<{ tag?: string }>).map((t) => t.tag || '')
      : [];
    const split = parseSplitTag(noteTags);
    if (split && split.total > 1) {
      const groupKey = `${parentItem}::${split.groupId}`;
      const list = splitGroups.get(groupKey) || [];
      list.push({
        raw,
        part: split.part,
        total: split.total,
        isAiNote: noteTags.includes('ZotInk-AI'),
        parentItem,
      });
      splitGroups.set(groupKey, list);
    } else {
      singleNoteRaws.push(raw);
    }
  }

  // Complete all network reads before taking the write lock. Incomplete
  // groups have their own retry list, independent of the library cursor.
  const singleKeys = new Set(singleNoteRaws.map(raw => raw.key));
  const pending = settings.zotero.pendingSplitGroups ?? [];
  const retryKeys = new Set(pending.map(entry => entry.parent + '::' + entry.group));
  if (deletedItemKeys.size || retryKeys.size) {
    for (const note of await getAllNotes()) {
      if (!note.splitGroupId || !note.zoteroKey) continue;
      const key = note.parentItemKey + '::' + note.splitGroupId;
      const keys = [note.zoteroKey, ...(note.continuationKeys ?? []).map(ref => ref.key)];
      if (singleKeys.has(note.zoteroKey) || keys.every(k => deletedItemKeys.has(k))) retryKeys.delete(key);
      else if (keys.some(k => deletedItemKeys.has(k))) retryKeys.add(key);
    }
  }
  for (const key of retryKeys) {
    if (!splitGroups.has(key) && !deletedItemKeys.has(key.split('::')[0])) splitGroups.set(key, []);
  }
  const pendingSplitGroups: NonNullable<AppSettings['zotero']['pendingSplitGroups']> = [];
  const warnings: string[] = [];
  for (const [key, parts] of splitGroups) {
    const [parent, group] = key.split('::');
    parts.sort((a, b) => a.part - b.part);
    if (hasAllParts(parts)) continue;
    try {
      splitGroups.set(key, await readSplitGroup(settings, parent, group));
    } catch (error) {
      if (!(error instanceof IncompleteSplitGroupError)) throw error;
      splitGroups.delete(key);
      pendingSplitGroups.push({ parent, group });
      warnings.push('文献 ' + parent + ' 的笔记 ' + group + ' 分卷缺失或重复，已保留本地内容，下次同步将重试');
    }
  }

  onProgress?.('正在保存文库、笔记和阅读进度...');
  const db = await getDb();
  const tx = db.transaction(['settings', 'items', 'collections', 'annotations', 'notes',
    'readingProgress', 'textAttachments'], 'readwrite');
  let deletedCount = 0;
  const receipt = { userId, username: settings.zotero.username, lastLibraryVersion: latestVersion,
    lastSyncedAt: Date.now(), pendingSplitGroups };
  try {
    const current = await tx.objectStore('settings').get('app') ?? settings;
    if (current.zotero.apiKey !== apiKey || (current.zotero.userId && current.zotero.userId !== userId) ||
        current.zotero.lastLibraryVersion !== settings.zotero.lastLibraryVersion ||
        current.zotero.lastSyncedAt !== settings.zotero.lastSyncedAt) {
      throw new Error('同步期间配置或文库已变化，请重新同步');
    }
    const colStore = tx.objectStore('collections');
    for (const key of await colStore.getAllKeys()) {
      if (!remoteCollectionKeys.has(key) || deletedCollectionKeys.has(key)) await colStore.delete(key);
    }
    for (const col of collections) if (!deletedCollectionKeys.has(col.key)) await colStore.put(col);

    const noteStore = tx.objectStore('notes');
    const [existingItems, existingAnns, existingAllNotes] = await Promise.all([
      tx.objectStore('items').getAll(), tx.objectStore('annotations').getAll(), noteStore.getAll(),
    ]);
    const itemMap = new Map<string, ZoteroItem>();
    for (const it of existingItems) {
      itemMap.set(it.key, it);
    }

    const annByZoteroKey = new Map<string, PaperAnnotation>();
    for (const a of existingAnns) {
      if (a.zoteroKey) annByZoteroKey.set(a.zoteroKey, a);
    }

    const remoteLiveKeys = new Set<string>();

    for (const raw of fetchedRaw) {
      const d = raw.data;
      const isTrashed = d.deleted === true || d.deleted === 1;
      if (isTrashed) {
        deletedItemKeys.add(raw.key);
        continue;
      }

      remoteLiveKeys.add(raw.key);
      const itemType = String(d.itemType || 'document');

      if (itemType === 'annotation') {
        const parentAttachment = String(d.parentItem || '');
        if (!parentAttachment) continue;

        const existing = annByZoteroKey.get(raw.key);
        // Do not overwrite unsynced local modifications
        if (existing && existing.syncStatus !== 'synced') continue;

        let pos: AnnotationPosition = { pageIndex: 0 };
        try {
          if (typeof d.annotationPosition === 'string' && d.annotationPosition) {
            pos = JSON.parse(d.annotationPosition) as AnnotationPosition;
          }
        } catch {
          pos = { pageIndex: 0 };
        }

        const annType = String(d.annotationType || 'highlight');
        const normalizedType: PaperAnnotation['type'] =
          annType === 'ink' ||
          annType === 'underline' ||
          annType === 'note' ||
          annType === 'text' ||
          annType === 'image'
            ? annType
            : 'highlight';

        const annRecord: PaperAnnotation = {
          id: existing?.id || `zot_${raw.key}`,
          zoteroKey: raw.key,
          zoteroVersion: raw.version,
          attachmentKey: parentAttachment,
          type: normalizedType,
          color: String(d.annotationColor || '#ffd400'),
          text: typeof d.annotationText === 'string' ? d.annotationText : undefined,
          comment: typeof d.annotationComment === 'string' ? d.annotationComment : undefined,
          pageIndex: pos.pageIndex ?? 0,
          pageLabel: String(d.annotationPageLabel || (pos.pageIndex ?? 0) + 1),
          position: pos,
          syncStatus: 'synced',
          updatedAt: Date.now(),
        };
        if (existing && (existing.zoteroVersion ?? 0) > raw.version) continue;
        await tx.objectStore('annotations').put(annRecord);
        annByZoteroKey.set(raw.key, annRecord);
        continue;
      }

      if (itemType === 'note') continue;
      const localItem = itemMap.get(raw.key);
      if (localItem && (localItem.isLocalOnly || localItem.version > raw.version)) continue;

      const tagsRaw = Array.isArray(d.tags) ? (d.tags as Array<{ tag?: string }>) : [];
      const creatorsRaw = Array.isArray(d.creators) ? (d.creators as ZoteroCreator[]) : [];
      const collectionsRaw = Array.isArray(d.collections) ? (d.collections as string[]) : [];
      const extraStr = typeof d.extra === 'string' ? d.extra : '';
      const titleTranslation =
        extractTitleTranslationFromExtra(extraStr) ||
        (typeof d.shortTitle === 'string' && /[\u4e00-\u9fa5]/.test(d.shortTitle)
          ? d.shortTitle
          : undefined);

      if (itemType === 'attachment' && itemMap.get(raw.key)?.version !== raw.version) {
        await tx.objectStore('textAttachments').delete(raw.key);
      }
      itemMap.set(raw.key, {
        key: raw.key,
        version: raw.version,
        itemType,
        parentItem: typeof d.parentItem === 'string' ? d.parentItem : undefined,
        title: String(d.title || d.filename || '无标题条目'),
        titleTranslation,
        creators: creatorsRaw,
        date: String(d.date || ''),
        publicationTitle: String(d.publicationTitle || d.proceedingsTitle || d.bookTitle || ''),
        journalAbbreviation:
          typeof d.journalAbbreviation === 'string' ? d.journalAbbreviation : undefined,
        volume: typeof d.volume === 'string' ? d.volume : undefined,
        issue: typeof d.issue === 'string' ? d.issue : undefined,
        pages: typeof d.pages === 'string' ? d.pages : undefined,
        doi: typeof d.DOI === 'string' ? d.DOI : undefined,
        url: typeof d.url === 'string' ? d.url : undefined,
        issn: typeof d.ISSN === 'string' ? d.ISSN : undefined,
        language: typeof d.language === 'string' ? d.language : undefined,
        callNumber: typeof d.callNumber === 'string' ? d.callNumber : undefined,
        extra: extraStr || undefined,
        abstractNote: String(d.abstractNote || ''),
        tags: tagsRaw.map((t) => t.tag || '').filter(Boolean),
        collections: collectionsRaw,
        filename: typeof d.filename === 'string' ? d.filename : undefined,
        contentType: typeof d.contentType === 'string' ? d.contentType : undefined,
        linkMode: typeof d.linkMode === 'string' ? d.linkMode : undefined,
        dateModified: typeof d.dateModified === 'string' ? d.dateModified : undefined,
        rawData: d,
      });
    }

    const notesByParent = new Map<string, PaperNote[]>();
    for (const existing of existingAllNotes) {
      const siblings = notesByParent.get(existing.parentItemKey) ?? [];
      siblings.push(existing);
      notesByParent.set(existing.parentItemKey, siblings);
    }
    const saveDownloadedNote = async (note: PaperNote) => {
      const current = await noteStore.get(note.id);
      if (current && (current.syncStatus !== 'synced' ||
          (current.zoteroVersion ?? 0) > (note.zoteroVersion ?? 0))) return;
      await noteStore.put({ ...current, ...note });
    };

    for (const raw of singleNoteRaws) {
      const d = raw.data;
      const parentItem = String(d.parentItem || '');
      const existingNotes = notesByParent.get(parentItem) ?? [];
      const matched = existingNotes.find((n) => n.zoteroKey === raw.key);
      if (!matched || matched.syncStatus === 'synced') {
        const html = String(d.note || '');
        const md = htmlToMarkdown(html);
        const firstLine = md.split('\n').find((l) => l.trim() && !l.trim().startsWith('![')) || 'Zotero 笔记';
        const noteTags = Array.isArray(d.tags)
          ? (d.tags as Array<{ tag?: string }>).map((t) => t.tag || '')
          : [];
        const isAiNote = noteTags.includes('ZotInk-AI');
        await saveDownloadedNote({
          ...(matched || {}),
          id: matched?.id || `note_${raw.key}`,
          zoteroKey: raw.key,
          zoteroVersion: raw.version,
          continuationKeys: undefined,
          splitGroupId: undefined,
          parentItemKey: parentItem,
          title: firstLine.replace(/^#+\s*/, '').slice(0, 60),
          markdown: md,
          html,
          authorType: matched?.authorType || (isAiNote ? 'ai' : 'user'),
          syncStatus: 'synced',
          updatedAt: Date.now(),
        });
      }
    }

    for (const [groupKey, parts] of splitGroups) {
      const [parentItem, groupId] = groupKey.split('::');
      const primary = parts[0];

      const existingNotes = notesByParent.get(parentItem) ?? [];
      const matched = existingNotes.find(
        (n) => n.splitGroupId === groupId || n.zoteroKey === primary.raw.key,
      );
      if (matched && matched.syncStatus !== 'synced') continue;

      // Parts are complete, unique and ordered before any local replacement.
      const htmlParts = parts.map((p, idx) => {
        const rawHtml = String(p.raw.data.note || '');
        return idx === 0 ? rawHtml : stripContinuationHeaderHtml(rawHtml);
      });
      const mdParts = parts.map((p, idx) => {
        const rawHtml = String(p.raw.data.note || '');
        const cleanHtml = idx === 0 ? rawHtml : stripContinuationHeaderHtml(rawHtml);
        return stripContinuationHeaderMd(htmlToMarkdown(cleanHtml));
      });

      const mergedHtml = htmlParts.join('\n');
      const mergedMd = mdParts.filter(Boolean).join('\n\n');
      const firstLine = mergedMd.split('\n').find((l) => l.trim() && !l.trim().startsWith('![')) || 'Zotero 笔记';
      const continuationKeys: NoteContinuationRef[] = parts.slice(1).map((p) => ({
        key: p.raw.key,
        version: p.raw.version,
      }));

      await saveDownloadedNote({
        ...(matched || {}),
        id: matched?.id || `note_${primary.raw.key}`,
        zoteroKey: primary.raw.key,
        zoteroVersion: primary.raw.version,
        continuationKeys: continuationKeys.length > 0 ? continuationKeys : undefined,
        splitGroupId: groupId,
        parentItemKey: parentItem,
        title: firstLine.replace(/^#+\s*/, '').slice(0, 60),
        markdown: mergedMd,
        html: mergedHtml,
        authorType: matched?.authorType || (primary.isAiNote ? 'ai' : 'user'),
        syncStatus: 'synced',
        updatedAt: Date.now(),
      });
    }

    // 4. Apply remote deletions (both `/deleted?since=...` and `forceFull` reconciliation)

    if (since === 0) {
      // A reset cursor also fetches the complete item list.
      for (const it of existingItems) {
        if (!it.isLocalOnly && !remoteLiveKeys.has(it.key)) {
          deletedItemKeys.add(it.key);
        }
      }
    }
    if (forceFull) {
      for (const a of existingAnns) {
        if (a.zoteroKey && a.syncStatus === 'synced' && !remoteLiveKeys.has(a.zoteroKey)) {
          deletedItemKeys.add(a.zoteroKey);
        }
      }
      for (const n of existingAllNotes) {
        if (n.zoteroKey && n.syncStatus === 'synced' && !remoteLiveKeys.has(n.zoteroKey)) {
          deletedItemKeys.add(n.zoteroKey);
        }
      }
    }

    if (deletedItemKeys.size > 0) {
      for (const delKey of deletedItemKeys) {
        const existingIt = itemMap.get(delKey);
        if (existingIt && !existingIt.isLocalOnly) {
          itemMap.delete(delKey);
          await tx.objectStore('items').delete(delKey);
          await tx.objectStore('textAttachments').delete(delKey);
          deletedCount++;
        }

        const existingAnn = annByZoteroKey.get(delKey);
        if (existingAnn && existingAnn.syncStatus === 'synced') {
          await tx.objectStore('annotations').delete(existingAnn.id);
          deletedCount++;
        }
      }

      for (const note of existingAllNotes) {
        if (pendingSplitGroups.some(p => p.parent === note.parentItemKey && p.group === note.splitGroupId)) continue;
        if (note.zoteroKey && deletedItemKeys.has(note.zoteroKey) && note.syncStatus === 'synced') {
          await noteStore.delete(note.id);
          deletedCount++;
        }
      }
    }

    // Link PDF attachments back onto parent items for fast library rendering
    const allItemsList = Array.from(itemMap.values());
    for (const it of allItemsList) {
      it.pdfAttachmentKey = undefined;
    }
    for (const it of allItemsList) {
      if (
        it.itemType === 'attachment' &&
        it.parentItem &&
        (it.contentType === 'application/pdf' || it.filename?.toLowerCase().endsWith('.pdf'))
      ) {
        const parent = itemMap.get(it.parentItem);
        if (parent && !parent.pdfAttachmentKey) {
          parent.pdfAttachmentKey = it.key;
        }
      }
    }

    for (const item of allItemsList) await tx.objectStore('items').put(item);
    const progress = tx.objectStore('readingProgress');
    const { changes } = mergeReadingProgress(allItemsList, await tx.objectStore('annotations').getAll(),
      await progress.getAll());
    for (const record of changes) await progress.put(record);
    await tx.objectStore('settings').put({ ...current, zotero: { ...current.zotero, ...receipt } }, 'app');
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted by IndexedDB */ }
    await tx.done.catch(() => {});
    throw error;
  }
  Object.assign(settings.zotero, receipt);
  // Remote mutations run only after a successful pull. They cannot be rolled
  // back by aborting an IndexedDB transaction.
  await pushPendingDeletedNotes(settings);
  onProgress?.(warnings[0] || '同步完成');
  return { itemCount: fetchedRaw.length, deletedCount, newVersion: latestVersion, warnings };
}

/**
 * Downloads PDF directly from Zotero Cloud Storage (fallback when WebDAV is not enabled).
 */
export async function downloadPdfFromZoteroStorage(
  settings: AppSettings,
  attachmentKey: string,
): Promise<ArrayBuffer> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero 账号');
  }
  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${userId}/items/${attachmentKey}/file`,
    {
      method: 'GET',
      headers: zoteroHeaders(apiKey),
      useProxy: true,
    },
  );
  if (!res.ok) {
    throw new Error(`从 Zotero 云存储下载 PDF 失败（HTTP ${res.status}），若使用 WebDAV 请在设置中开启 WebDAV`);
  }
  return res.arrayBuffer();
}

/**
 * Pushes local pending annotations (highlights, underlines, stylus ink, notes)
 * back to Zotero as native `itemType: "annotation"` child items.
 */
export async function pushPendingAnnotations(
  settings: AppSettings,
  attachmentKey?: string,
): Promise<{ created: number; updated: number; deleted: number; errors: string[] }> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero API Key 并同步一次');
  }

  const all = await getAllAnnotations();
  const pending = all.filter(
    (a) =>
      a.syncStatus !== 'synced' &&
      (!attachmentKey || a.attachmentKey === attachmentKey) &&
      !a.attachmentKey.startsWith('local_'),
  );

  let created = 0;
  let updated = 0;
  let deleted = 0;
  const errors: string[] = [];

  for (const ann of pending) {
    try {
      if (ann.syncStatus === 'pending_delete') {
        if (ann.deleteUserId !== userId) {
          await putAnnotation({ ...ann, syncStatus: 'synced', deleteUserId: undefined });
          errors.push('批注删除任务无法确认所属账号，已暂停，请重新核对');
          continue;
        }
        if (ann.zoteroKey) {
          const delRes = await smartFetch(
            `${ZOTERO_API_BASE}/users/${userId}/items/${ann.zoteroKey}`,
            {
              method: 'DELETE',
              headers: zoteroHeaders(apiKey, {
                'If-Unmodified-Since-Version': String(ann.zoteroVersion ?? 0),
              }),
              useProxy: true,
            },
          );
          if (!delRes.ok && delRes.status !== 404) {
            throw new Error(`删除批注 ${ann.zoteroKey} 失败（HTTP ${delRes.status}）`);
          }
        }
        await deleteAnnotationLocal(ann.id);
        deleted++;
        continue;
      }

      // Build strict Zotero Web API v3 compliant annotation payload.
      // CRITICAL: Zotero API v3 ONLY permits `annotationText` on 'highlight' and 'underline'!
      const cleanPosition: Record<string, unknown> = {
        pageIndex: ann.position.pageIndex,
      };
      if (ann.type === 'ink') {
        cleanPosition.paths = ann.position.paths || [];
        cleanPosition.width = ann.position.width || 2;
      } else {
        cleanPosition.rects = ann.position.rects || [];
        if (ann.type === 'text' && ann.position.fontSize) {
          cleanPosition.fontSize = ann.position.fontSize;
        }
      }

      const payload: Record<string, unknown> = {
        itemType: 'annotation',
        parentItem: ann.attachmentKey,
        annotationType: ann.type,
        annotationComment:
          ann.type === 'text' ? ann.text || ann.comment || '' : ann.comment || '',
        annotationColor: ann.color,
        annotationPageLabel: ann.pageLabel || String(ann.pageIndex + 1),
        annotationSortIndex: buildSortIndex(ann.pageIndex, ann.position),
        annotationPosition: JSON.stringify(cleanPosition),
        tags: [],
      };

      if (ann.type === 'highlight' || ann.type === 'underline') {
        payload.annotationText = ann.text || '';
      }

      if (ann.syncStatus === 'pending_create' || !ann.zoteroKey) {
        const res = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items`, {
          method: 'POST',
          headers: zoteroHeaders(apiKey, { 'Content-Type': 'application/json' }),
          body: JSON.stringify([payload]),
          useProxy: true,
        });
        if (!res.ok) {
          throw new Error(`上传批注失败（HTTP ${res.status}）`);
        }
        const json = (await res.json()) as {
          successful?: Record<string, { key: string; version: number }>;
          failed?: Record<string, { message?: string }>;
        };
        const okItem = json.successful?.['0'];
        if (!okItem) {
          throw new Error(json.failed?.['0']?.message || 'Zotero 拒绝了批注写入，请检查 API Key 是否勾选写权限');
        }
        await putAnnotation({
          ...ann,
          zoteroKey: okItem.key,
          zoteroVersion: okItem.version,
          syncStatus: 'synced',
          updatedAt: Date.now(),
        });
        created++;
      } else {
        const res = await smartFetch(
          `${ZOTERO_API_BASE}/users/${userId}/items/${ann.zoteroKey}`,
          {
            method: 'PATCH',
            headers: zoteroHeaders(apiKey, {
              'Content-Type': 'application/json',
              'If-Unmodified-Since-Version': String(ann.zoteroVersion ?? 0),
            }),
            body: JSON.stringify(payload),
            useProxy: true,
          },
        );
        if (!res.ok) {
          throw new Error(`更新批注失败（HTTP ${res.status}）`);
        }
        const newVer = Number(res.headers.get('Last-Modified-Version') || (ann.zoteroVersion || 0) + 1);
        await putAnnotation({
          ...ann,
          zoteroVersion: newVer,
          syncStatus: 'synced',
          updatedAt: Date.now(),
        });
        updated++;
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { created, updated, deleted, errors };
}

/**
 * Typed error thrown when Zotero returns HTTP 412 (remote note was modified on another device).
 */
export class NoteConflictError extends Error {
  conflict: NoteSyncConflict;

  constructor(conflict: NoteSyncConflict) {
    super('检测到 Zotero 端笔记已在其他设备修改（版本冲突 HTTP 412）');
    this.name = 'NoteConflictError';
    this.conflict = conflict;
  }
}

async function fetchRemoteItemRaw(
  settings: AppSettings,
  itemKey: string,
): Promise<ZoteroRawItem | null> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) throw new Error('请先配置 Zotero 账号');
  const res = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items/${itemKey}`, {
    method: 'GET',
    headers: zoteroHeaders(apiKey),
    useProxy: true,
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('读取 Zotero 条目失败（HTTP ' + res.status + '）');
  const raw = (await res.json()) as ZoteroRawItem;
  if (raw?.key !== itemKey || !Number.isSafeInteger(raw.version) || !raw.data) {
    throw new Error('Zotero 返回的条目不完整，请重新同步');
  }
  return raw;
}

export async function fetchRemoteNoteFromZotero(
  settings: AppSettings,
  zoteroKey: string,
): Promise<{
  key: string;
  version: number;
  html: string;
  markdown: string;
  title: string;
  groupId?: string;
  continuations?: NoteContinuationRef[];
  dateModified?: string;
}> {
  const raw = await fetchRemoteItemRaw(settings, zoteroKey);
  if (!raw) {
    throw new Error('无法获取 Zotero 远端笔记内容，可能已被远端删除');
  }
  const split = parseSplitTag(readTags(raw.data).map(t => t.tag));
  const parts = split ? await readSplitGroup(settings, String(raw.data.parentItem), split.groupId) : [];
  if (split && (parts[0].raw.key !== raw.key || parts[0].raw.version !== raw.version)) {
    throw new Error('远端分卷发生变化，请重新同步');
  }
  if (raw.data.itemType !== 'note' || typeof raw.data.note !== 'string' || raw.data.deleted) {
    throw new Error('远端笔记已删除或内容不完整，请核对后重试');
  }
  const html = split
    ? parts.map(p => stripContinuationHeaderHtml(String(p.raw.data.note))).join('\n')
    : raw.data.note;
  const markdown = htmlToMarkdown(html);
  const firstLine =
    markdown.split('\n').find((l) => l.trim() && !l.trim().startsWith('![')) || 'Zotero 笔记';
  return {
    key: raw.key,
    version: raw.version,
    groupId: split?.groupId,
    continuations: parts.slice(1).map(p => ({ key: p.raw.key, version: p.raw.version })),
    html,
    markdown,
    title: firstLine.replace(/^#+\s*/, '').slice(0, 60),
    dateModified: typeof raw.data.dateModified === 'string' ? raw.data.dateModified : undefined,
  };
}

export class DeleteConflictError extends Error {
  constructor() {
    super('远端版本或操作对象已变化，已停止后续删除。请核对内容后重新确认。');
  }
}

type ConfirmDelete = (key: string) => boolean;

async function checkedDeleteVersion(settings: AppSettings, key: string, version?: number, confirm?: ConfirmDelete) {
  const remote = await fetchRemoteItemRaw(settings, key);
  if (!remote) return null;
  if (remote.version !== version && !confirm?.(key)) throw new DeleteConflictError();
  return remote.version;
}

export async function deleteZoteroItem(
  settings: AppSettings,
  itemKey: string,
  version?: number,
): Promise<boolean> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) throw new Error('请先配置 Zotero 账号');
  if (version === undefined) throw new DeleteConflictError();
  const res = await smartFetch(ZOTERO_API_BASE + '/users/' + userId + '/items/' + itemKey, {
    method: 'DELETE',
    headers: zoteroHeaders(apiKey, { 'If-Unmodified-Since-Version': String(version) }),
    useProxy: true,
  });
  if (res.status === 412) throw new DeleteConflictError();
  if (!res.ok && res.status !== 404) {
    throw new Error('删除 Zotero 条目失败（HTTP ' + res.status + '）');
  }
  return res.ok;
}

/**
 * Deletes a note from Zotero (primary child note + all auto-split continuation parts +
 * optional linked `.md` attachment on Zotero/WebDAV) and removes it locally.
 */
export async function deleteNoteFromZotero(
  settings: AppSettings,
  note: PaperNote,
  options?: { deleteLinkedAttachment?: boolean; confirmChanged?: ConfirmDelete },
): Promise<void> {
  if (!settings.zotero.apiKey || !settings.zotero.userId) throw new Error('请先配置 Zotero 账号');
  // Preflight everything before asking once. A later 412 must stop the
  // operation before the attachment (the independent copy) is touched.
  const targets: NoteContinuationRef[] = [];
  const changed: string[] = [];
  const collect = (key: string) => { changed.push(key); return true; };
  for (const part of [...(note.continuationKeys ?? []),
    ...(note.zoteroKey ? [{ key: note.zoteroKey, version: note.zoteroVersion }] : [])]) {
    const version = await checkedDeleteVersion(settings, part.key, part.version, collect);
    if (version !== null) targets.push({ key: part.key, version });
  }
  const linked = options?.deleteLinkedAttachment ? note.attachmentKey : undefined;
  const linkedVersion = linked ? await checkedDeleteVersion(settings, linked, note.attachmentVersion, collect) : null;
  if (changed.length && !options?.confirmChanged?.(changed.join('、'))) throw new DeleteConflictError();

  if (note.syncStatus === 'pending_delete') {
    const db = await getDb();
    const current = await db.get('notes', note.id);
    const active = await db.get('settings', 'app');
    if (current?.syncStatus !== 'pending_delete' || current.updatedAt !== note.updatedAt ||
        current.deleteUserId !== settings.zotero.userId || active?.zotero.userId !== settings.zotero.userId ||
        active.zotero.apiKey !== settings.zotero.apiKey ||
        (linked && (active.webdav.url !== settings.webdav.url || active.webdav.username !== settings.webdav.username))) {
      throw new DeleteConflictError();
    }
  }
  for (const target of targets) await deleteZoteroItem(settings, target.key, target.version);
  if (linked) await deleteCheckedAttachment(settings, linked, linkedVersion);
  const tx = (await getDb()).transaction(['notes', 'settings'], 'readwrite');
  const current = await tx.objectStore('notes').get(note.id);
  const active = await tx.objectStore('settings').get('app');
  if (current && (current.updatedAt !== note.updatedAt || current.markdown !== note.markdown ||
      (active && active.zotero.userId !== settings.zotero.userId))) {
    throw new DeleteConflictError();
  }
  await tx.objectStore('notes').delete(note.id);
  await tx.done;
}

/**
 * Flushes any offline notes marked `pending_delete` to Zotero.
 */
export async function pushPendingDeletedNotes(settings: AppSettings): Promise<number> {
  if (!settings.zotero.apiKey || !settings.zotero.userId) return 0;
  const all = await getAllNotes();
  const pending = all.filter((n) => n.syncStatus === 'pending_delete');
  let count = 0;
  for (const n of pending) {
    try {
      if (n.deleteUserId !== settings.zotero.userId || (n.deleteLinkedAttachment && n.attachmentKey &&
          (n.deleteWebDav?.url !== settings.webdav.url || n.deleteWebDav.username !== settings.webdav.username))) {
        throw new DeleteConflictError();
      }
      await deleteNoteFromZotero(settings, n, { deleteLinkedAttachment: n.deleteLinkedAttachment });
      count++;
    } catch (error) {
      if (error instanceof DeleteConflictError) {
        await updateStoredNote(n.id, current =>
          current?.syncStatus === 'pending_delete' && current.updatedAt === n.updatedAt
            ? { ...cancelPendingDelete(current), updatedAt: Date.now() } : undefined);
      }
      // Network failures remain queued for the next sync.
    }
  }
  return count;
}

export interface SyncNoteOptions {
  remoteVersion?: number;
  saveAsNew?: boolean;
}

export interface SyncNoteResult {
  note: PaperNote;
  splitCount: number;
  compressedImages: number;
}

/**
 * Saves a Markdown note back to Zotero as a native Child Note (`itemType: "note"`).
 * Features:
 * - Detects HTTP 412 remote conflicts and throws `NoteConflictError` with remote snapshot.
 * - Automatically compresses embedded screenshots when HTML approaches Zotero's 250KB cap.
 * - Transparently auto-splits huge notes into linked continuation child notes (`ZotInk-Split`)
 *   so users are no longer blocked by Zotero's 250,000-character single-note server limit!
 */
export async function syncNoteToZotero(
  settings: AppSettings,
  note: PaperNote,
  options?: SyncNoteOptions,
): Promise<SyncNoteResult> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero 账号');
  }
  if (note.parentItemKey.startsWith('local_')) {
    throw new Error('当前为本地导入的 PDF，无法直接回传到 Zotero（仅 Zotero 同步文献支持）');
  }

  // 1. Compress embedded base64 screenshots if rendered HTML exceeds safe limit (keeps local markdown untouched!)
  const before = await (await getDb()).get('notes', note.id);
  let syncMarkdown = note.markdown;
  let compressedImages = 0;
  const initialHtml = markdownToZoteroHtml(syncMarkdown);
  if (initialHtml.length > ZOTERO_NOTE_SAFE_CHAR_LIMIT) {
    const comp = await compressEmbeddedImagesInContent(syncMarkdown, 210_000);
    syncMarkdown = comp.content;
    compressedImages = comp.compressedCount;
  }

  // 2. Break through Zotero's 250,000-char limit via transparent multi-part splitting if still oversized
  const chunks = splitMarkdownIntoZoteroChunks(syncMarkdown, note.title, ZOTERO_NOTE_SAFE_CHAR_LIMIT);
  const isSplit = chunks.length > 1;
  const splitGroupId = isSplit
    ? (!options?.saveAsNew && note.splitGroupId) || `sp_${Date.now().toString(36)}`
    : undefined;

  const baseTags =
    note.authorType === 'ai' ? [{ tag: 'ZotInk' }, { tag: 'ZotInk-AI' }] : [{ tag: 'ZotInk' }];

  const buildPartTags = (partIdx: number) =>
    isSplit && splitGroupId
      ? [...baseTags, { tag: `ZotInk-Split:${splitGroupId}:${partIdx + 1}/${chunks.length}` }]
      : baseTags;

  const createChildNote = async (html: string, tags: Array<{ tag: string }>) => {
    const res = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items`, {
      method: 'POST',
      headers: zoteroHeaders(apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify([
        {
          itemType: 'note',
          parentItem: note.parentItemKey,
          note: html,
          tags,
        },
      ]),
      useProxy: true,
    });
    if (!res.ok) {
      throw new Error(`创建 Zotero 笔记失败（HTTP ${res.status}）`);
    }
    const json = (await res.json()) as {
      successful?: Record<string, { key: string; version: number }>;
      failed?: Record<string, { message?: string }>;
    };
    const okItem = json.successful?.['0'];
    if (!okItem) {
      throw new Error(json.failed?.['0']?.message || '创建 Zotero 笔记失败，请确认 API Key 有写入权限');
    }
    return okItem;
  };

  const useExistingPrimary = Boolean(note.zoteroKey && !options?.saveAsNew);
  const prevContinuations = useExistingPrimary ? note.continuationKeys || [] : [];
  let primaryKey = note.zoteroKey;
  let primaryVersion = options?.remoteVersion ?? note.zoteroVersion ?? 0;
  const conflict = async (): Promise<never> => {
    const remote = await fetchRemoteNoteFromZotero(settings, note.zoteroKey!);
    const latest = await (await getDb()).get('notes', note.id);
    throw new NoteConflictError({
      note: latest ?? note, remoteKey: remote.key, remoteVersion: remote.version,
      remoteHtml: remote.html, remoteMarkdown: remote.markdown, remoteTitle: remote.title,
      remoteDateModified: remote.dateModified, remoteGroupId: remote.groupId,
      remoteContinuations: remote.continuations,
    });
  };

  // Preflight every affected part, including surplus parts, before modifying
  // the first one. Keep user tags and their automatic/manual type.
  const originalTags = new Map<string, ReturnType<typeof readTags>>();
  if (useExistingPrimary && (isSplit || note.splitGroupId || prevContinuations.length)) {
    for (const part of [{ key: primaryKey!, version: primaryVersion }, ...prevContinuations]) {
      const remote = await fetchRemoteItemRaw(settings, part.key);
      if (!remote || remote.version !== part.version) return conflict();
      originalTags.set(part.key, readTags(remote.data).filter(t => !SPLIT_TAG_REGEX.test(t.tag)));
    }
  }

  const patchChildNote = async (key: string, version: number, index: number) => {
    const tags = originalTags.get(key);
    if (tags) {
      for (const tag of buildPartTags(index)) {
        if (!tags.some(t => t.tag === tag.tag)) tags.push(tag);
      }
    }
    const res = await smartFetch(ZOTERO_API_BASE + '/users/' + userId + '/items/' + key, {
      method: 'PATCH',
      headers: zoteroHeaders(apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(version),
      }),
      body: JSON.stringify({ note: chunks[index].html, tags }),
      useProxy: true,
    });
    if (res.status === 412) return conflict();
    if (!res.ok) throw new Error('更新 Zotero 笔记失败（HTTP ' + res.status + '）');
    return Number(res.headers.get('Last-Modified-Version') || version + 1);
  };

  if (!useExistingPrimary) {
    const ok = await createChildNote(chunks[0].html, buildPartTags(0));
    primaryKey = ok.key;
    primaryVersion = ok.version;
  } else {
    primaryVersion = await patchChildNote(primaryKey!, primaryVersion, 0);
  }

  const nextContinuations: NoteContinuationRef[] = [];
  for (let i = 1; i < chunks.length; i++) {
    const part = prevContinuations[i - 1];
    const result = part
      ? { key: part.key, version: await patchChildNote(part.key, part.version, i) }
      : await createChildNote(chunks[i].html, buildPartTags(i));
    nextContinuations.push({ key: result.key, version: result.version });
  }
  for (const part of prevContinuations.slice(nextContinuations.length)) {
    await deleteZoteroItem(settings, part.key, part.version);
  }

  const saved: PaperNote = {
    ...note,
    id: options?.saveAsNew ? `note_${primaryKey}` : note.id,
    zoteroKey: primaryKey,
    zoteroVersion: primaryVersion,
    continuationKeys: nextContinuations.length > 0 ? nextContinuations : undefined,
    splitGroupId,
    html: chunks.map((c) => c.html).join('\n'),
    syncStatus: 'synced',
    updatedAt: Date.now(),
  };
  const latest = await updateStoredNote(saved.id, current => {
    if (options?.saveAsNew || (!current && !before)) return saved;
    if (!current) return undefined;
    return mergeNoteReceipt(current, note, saved);
  });
  if (!latest || latest.syncStatus === 'pending_delete') throw new Error('本地笔记已删除，请核对已上传的版本');
  return {
    note: latest,
    splitCount: chunks.length,
    compressedImages,
  };
}

function normalizeMdFilename(rawName: string): string {
  const base = (rawName || '阅读笔记')
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 70);
  return `${base || '阅读笔记'}.md`;
}

/**
 * Updates an existing `.md` file attachment in place:
 * overwrites its WebDAV `.zip`/`.prop` content, renames `title`/`filename` on Zotero via PATCH,
 * and updates local IndexedDB items & text attachment cache.
 */
export async function updateMarkdownAttachmentInZotero(
  settings: AppSettings,
  attachment: { key: string; version?: number; parentItem?: string; originalContent?: string; note?: PaperNote },
  newFilename: string,
  markdown: string,
): Promise<{ attachmentKey: string; attachmentVersion: number; filename: string }> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero API Key');
  }
  if (!settings.webdav.enabled || !settings.webdav.url) {
    throw new Error('更新 .md 文件附件需要先在设置中开启并配置 WebDAV');
  }

  const filename = normalizeMdFilename(newFilename);
  const bytes = new TextEncoder().encode(markdown);

  const remote = await fetchRemoteItemRaw(settings, attachment.key);
  if (!remote || remote.data.itemType !== 'attachment' || remote.data.deleted ||
      (attachment.parentItem && remote.data.parentItem !== attachment.parentItem)) {
    await deleteTextAttachmentCache(attachment.key);
    throw new Error('附件已变化或被删除，未覆盖 WebDAV 文件，请同步后重新打开');
  }
  const cached = await getCachedTextAttachment(attachment.key);
  const originalContent = attachment.originalContent ??
    (cached?.version === remote.version ? cached.content : undefined);
  const review = async (): Promise<never> => {
    await deleteTextAttachmentCache(attachment.key);
    if (!attachment.note) throw new Error('附件已变化，未覆盖 WebDAV 文件，请同步后重新打开');
    const file = await downloadTextAttachmentFromWebDav(settings.webdav, attachment.key);
    const attachmentFilename = String(remote.data.filename || file.filename);
    throw new NoteConflictError({
      note: attachment.note, remoteKey: attachment.key, remoteVersion: remote.version, attachmentFilename,
      remoteMarkdown: file.content, remoteTitle: attachmentFilename.replace(/\.md$/i, ''), remoteHtml: '',
    });
  };
  if (remote.version !== attachment.version ||
      (attachment.note?.attachmentNeedsReview && attachment.originalContent === undefined) ||
      (originalContent === undefined && !remote.data.md5)) return review();
  let nextVer = remote.version;
  let metadata: Record<string, unknown> = {};
  try {
    await uploadAttachmentToWebDav(settings.webdav, attachment.key, filename, bytes, {
      originalContent,
      originalHash: typeof remote.data.md5 === 'string' ? remote.data.md5 : undefined,
      async commit(md5, mtime) {
        metadata = { title: filename, filename, md5, mtime };
        const res = await smartFetch(ZOTERO_API_BASE + '/users/' + userId + '/items/' + attachment.key, {
          method: 'PATCH',
          headers: zoteroHeaders(apiKey, {
            'Content-Type': 'application/json',
            'If-Unmodified-Since-Version': String(remote.version),
          }),
          body: JSON.stringify(metadata),
          useProxy: true,
        });
        if (!res.ok) throw new Error('更新 Zotero 附件失败，已回滚 WebDAV 文件（HTTP ' + res.status + '）');
        nextVer = Number(res.headers.get('Last-Modified-Version') || remote.version + 1);
      },
    });
  } catch (error) {
    await deleteTextAttachmentCache(attachment.key);
    throw error;
  }
  const tx = (await getDb()).transaction(['items', 'textAttachments', 'notes', 'settings'], 'readwrite');
  const active = await tx.objectStore('settings').get('app');
  if (active && active.zotero.userId !== userId) throw new Error('账号已变化，附件已上传，请切回原账号同步');
  const item = await tx.objectStore('items').get(attachment.key);
  if (item && item.version > nextVer) throw new Error('保存后远端附件再次发生变化，请重新同步');
  if (item) await tx.objectStore('items').put({
    ...item, rawData: { ...remote.data, ...metadata, version: nextVer },
    version: nextVer, title: filename, filename, dateModified: new Date().toISOString(),
  });
  await tx.objectStore('textAttachments').put({
    attachmentKey: attachment.key, filename, content: markdown, version: nextVer, updatedAt: Date.now(),
  });
  const notes = tx.objectStore('notes');
  if (attachment.parentItem) {
    for (const note of await notes.index('by-parent').getAll(attachment.parentItem)) {
      if (note.attachmentKey !== attachment.key || note.syncStatus === 'pending_delete') continue;
      await notes.put({
        ...note, attachmentVersion: nextVer, attachmentFilename: filename,
        attachmentNeedsReview: note.id !== attachment.note?.id && note.markdown !== markdown,
      });
    }
  }
  await tx.done;

  return { attachmentKey: attachment.key, attachmentVersion: nextVer, filename };
}

/**
 * Deletes a `.md` file attachment from Zotero, WebDAV, and local caches.
 */
export async function deleteMarkdownAttachmentInZotero(
  settings: AppSettings,
  attachmentKey: string,
  version?: number,
  confirmChanged?: ConfirmDelete,
): Promise<void> {
  const checked = await checkedDeleteVersion(settings, attachmentKey, version, confirmChanged);
  await deleteCheckedAttachment(settings, attachmentKey, checked);
}

async function deleteCheckedAttachment(settings: AppSettings, attachmentKey: string, checked: number | null) {
  // A 404 cannot establish that files with the same key belong to this item.
  if (checked !== null) {
    const removed = await deleteZoteroItem(settings, attachmentKey, checked);
    if (removed && settings.webdav.enabled && settings.webdav.url) {
      await deleteAttachmentFromWebDav(settings.webdav, attachmentKey);
    }
  }
  await deleteItemLocal(attachmentKey);
  await deleteTextAttachmentCache(attachmentKey);
}

/**
 * Uploads a Markdown note as a real `.md` file attachment under the Zotero item.
 * If `existingAttachment` is provided, updates that attachment IN PLACE (content + filename)
 * instead of creating a duplicate attachment!
 */
export async function uploadMarkdownNoteAsAttachment(
  settings: AppSettings,
  parentItemKey: string,
  title: string,
  markdown: string,
  existingAttachment?: { key: string; version?: number; note?: PaperNote; originalContent?: string },
): Promise<{ attachmentKey: string; attachmentVersion: number; filename: string; updatedInPlace: boolean }> {
  if (existingAttachment?.key) {
    const res = await updateMarkdownAttachmentInZotero(
      settings,
      { ...existingAttachment, parentItem: parentItemKey },
      title,
      markdown,
    );
    return { ...res, updatedInPlace: true };
  }

  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero API Key');
  }
  if (!settings.webdav.enabled || !settings.webdav.url) {
    throw new Error('上传 .md 文件附件需要先在设置中开启并配置 WebDAV（否则请使用“同步为 Zotero 子笔记”）');
  }
  if (parentItemKey.startsWith('local_')) {
    throw new Error('本地导入的 PDF 没有对应的 Zotero 条目');
  }

  const filename = normalizeMdFilename(title);
  const bytes = new TextEncoder().encode(markdown);

  // 1. Create Zotero attachment item
  const createRes = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items`, {
    method: 'POST',
    headers: zoteroHeaders(apiKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify([
      {
        itemType: 'attachment',
        parentItem: parentItemKey,
        linkMode: 'imported_file',
        title: filename,
        contentType: 'text/markdown',
        filename,
        tags: [{ tag: 'ZotInk-Note' }],
      },
    ]),
    useProxy: true,
  });

  if (!createRes.ok) {
    throw new Error(`创建 Zotero 附件条目失败（HTTP ${createRes.status}）`);
  }
  const json = (await createRes.json()) as {
    successful?: Record<string, { key: string; version: number }>;
    failed?: Record<string, { message?: string }>;
  };
  const okItem = json.successful?.['0'];
  if (!okItem) {
    throw new Error(json.failed?.['0']?.message || 'Zotero 创建附件条目失败');
  }

  // 2. Upload zipped file + .prop to WebDAV
  let uploaded;
  try {
    uploaded = await uploadAttachmentToWebDav(settings.webdav, okItem.key, filename, bytes);
  } catch (error) {
    // Remove only the exact empty record just created. Never retry on a newer version.
    try {
      await deleteZoteroItem(settings, okItem.key, okItem.version);
    } catch {
      throw new Error('上传失败，未能清理新建的 Zotero 附件 ' + okItem.key + '，请核对后重试');
    }
    throw error;
  }
  const { md5, mtime } = uploaded;

  // Best-effort PATCH md5/mtime so Zotero desktop recognizes the WebDAV zip immediately
  let finalVer = okItem.version;
  try {
    const patchRes = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items/${okItem.key}`, {
      method: 'PATCH',
      headers: zoteroHeaders(apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(okItem.version),
      }),
      body: JSON.stringify({ md5, mtime }),
      useProxy: true,
    });
    if (patchRes.ok) {
      finalVer = Number(patchRes.headers.get('Last-Modified-Version') || okItem.version + 1);
    }
  } catch {
    // Non-fatal
  }

  // 3. Add newly created attachment into local IndexedDB so it appears immediately
  await saveCachedTextAttachment(okItem.key, filename, markdown, finalVer);
  await putItems([
    {
      key: okItem.key,
      version: finalVer,
      itemType: 'attachment',
      parentItem: parentItemKey,
      title: filename,
      creators: [],
      date: '',
      publicationTitle: '',
      abstractNote: '',
      tags: ['ZotInk-Note'],
      collections: [],
      filename,
      contentType: 'text/markdown',
      linkMode: 'imported_file',
      dateModified: new Date().toISOString(),
    },
  ]);

  return {
    attachmentKey: okItem.key,
    attachmentVersion: finalVer,
    filename,
    updatedInPlace: false,
  };
}

function upsertReadingStatusInExtra(extra: string, status: ReadingStatus): string {
  const statusMap: Record<ReadingStatus, string> = {
    unread: 'To Read',
    reading: 'In Progress',
    read: 'Read',
  };
  const lines = (extra || '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .filter(
      (l) =>
        !/^\s*(?:Read_Status|Read_Status_Date|readStatus|readingStatus|阅读状态)\s*[:=：]/i.test(l),
    );

  // If resetting explicitly to unread, also clear readingProgress line
  const cleaned =
    status === 'unread'
      ? lines.filter((l) => !/^\s*(?:readingProgress|readProgress|阅读进度)\s*[:=：]/i.test(l))
      : lines;

  cleaned.push(`Read_Status: ${statusMap[status]}`);
  cleaned.push(`Read_Status_Date: ${new Date().toISOString()}`);
  return cleaned.join('\n');
}

/**
 * Lightweight library write-back to Zotero: updates tags, collections, and/or reading status
 * (`Read_Status` in `extra`, compatible with `zotero-reading-list`) with automatic 412 retry.
 */
export async function updateItemMetadataInZotero(
  settings: AppSettings,
  item: ZoteroItem,
  patch: {
    tags?: string[];
    collections?: string[];
    readingStatus?: ReadingStatus;
  },
): Promise<ZoteroItem> {
  const nextTags = patch.tags !== undefined ? patch.tags : item.tags;
  const nextCollections = patch.collections !== undefined ? patch.collections : item.collections;
  const nextExtra =
    patch.readingStatus !== undefined
      ? upsertReadingStatusInExtra(item.extra || '', patch.readingStatus)
      : item.extra;

  const localUpdated: ZoteroItem = {
    ...item,
    tags: nextTags,
    collections: nextCollections,
    extra: nextExtra || undefined,
    dateModified: new Date().toISOString(),
  };

  if (item.isLocalOnly || !settings.zotero.apiKey || !settings.zotero.userId) {
    await putItems([localUpdated]);
    return localUpdated;
  }

  // Replay only the membership changes made here on the latest remote list.
  function mergeList(base: string[], edited: string[], latest: string[]) {
    const removed = new Set(base.filter(value => !edited.includes(value)));
    return [...new Set([...latest.filter(value => !removed.has(value)), ...edited.filter(value => !base.includes(value))])];
  }

  const typedTags = (data: Record<string, unknown>) => {
    const tags = readTags(data);
    return localUpdated.tags.map(tag => tags.find(t => t.tag === tag) ?? { tag });
  };
  const sendPatch = (v: number, data: Record<string, unknown>) => {
    const body: Record<string, unknown> = {};
    if (patch.tags !== undefined) body.tags = typedTags(data);
    if (patch.collections !== undefined) body.collections = localUpdated.collections;
    if (patch.readingStatus !== undefined) body.extra = localUpdated.extra;
    return smartFetch(ZOTERO_API_BASE + '/users/' + settings.zotero.userId + '/items/' + item.key, {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(v),
      }),
      body: JSON.stringify(body),
      useProxy: true,
    });
  };

  let version = item.version ?? 0;
  let res = await sendPatch(version, item.rawData ?? {});
  if (res.status === 412) {
    const remote = await fetchRemoteItemRaw(settings, item.key);
    if (!remote) throw new Error('Zotero 条目已被删除，请重新同步');
    const data = remote.data;
    version = remote.version;
    const { tags, collections, extra = '' } = rebaseItemMetadata(item, data);
    localUpdated.tags = patch.tags ? mergeList(item.tags, patch.tags, tags) : tags;
    localUpdated.collections = patch.collections
      ? mergeList(item.collections, patch.collections, collections) : collections;
    localUpdated.extra = patch.readingStatus ? upsertReadingStatusInExtra(extra, patch.readingStatus) : extra;
    localUpdated.rawData = data;
    res = await sendPatch(version, data);
  }
  if (!res.ok) throw new Error('回传 Zotero 失败，请重新同步后再试（HTTP ' + res.status + '）');
  const newVer = Number(res.headers.get('Last-Modified-Version') || version + 1);
  const synced = {
    ...localUpdated,
    version: newVer,
    rawData: {
      ...localUpdated.rawData,
      version: newVer,
      extra: localUpdated.extra,
      collections: localUpdated.collections,
      tags: typedTags(localUpdated.rawData ?? {}),
    },
  };
  await putItems([synced]);
  return synced;
}

/**
 * Backfills newly added metadata fields (titleTranslation, doi, extra, volume, etc.)
 * from `rawData` for items already cached in IndexedDB from earlier syncs.
 */
export function enrichItemFromRawData(item: ZoteroItem): ZoteroItem {
  const d = item.rawData;
  if (!d) return item;
  const extraStr = item.extra ?? (typeof d.extra === 'string' ? d.extra : '');
  const titleTranslation =
    item.titleTranslation ||
    extractTitleTranslationFromExtra(extraStr) ||
    (typeof d.shortTitle === 'string' && /[\u4e00-\u9fa5]/.test(d.shortTitle)
      ? d.shortTitle
      : undefined);

  return {
    ...item,
    titleTranslation,
    extra: extraStr || undefined,
    doi: item.doi || (typeof d.DOI === 'string' ? d.DOI : undefined),
    url: item.url || (typeof d.url === 'string' ? d.url : undefined),
    volume: item.volume || (typeof d.volume === 'string' ? d.volume : undefined),
    issue: item.issue || (typeof d.issue === 'string' ? d.issue : undefined),
    pages: item.pages || (typeof d.pages === 'string' ? d.pages : undefined),
    issn: item.issn || (typeof d.ISSN === 'string' ? d.ISSN : undefined),
    language: item.language || (typeof d.language === 'string' ? d.language : undefined),
    callNumber: item.callNumber || (typeof d.callNumber === 'string' ? d.callNumber : undefined),
    journalAbbreviation:
      item.journalAbbreviation ||
      (typeof d.journalAbbreviation === 'string' ? d.journalAbbreviation : undefined),
  };
}

// A response to a rebased Extra update must not pair the new version with
// old tag/collection lists, or a later edit can erase remote changes.
function rebaseItemMetadata(item: ZoteroItem, data: ZoteroRawItem['data']): ZoteroItem {
  return {
    ...item,
    rawData: data,
    tags: readTags(data).map(t => t.tag),
    collections: Array.isArray(data.collections) ? data.collections : [],
    extra: typeof data.extra === 'string' ? data.extra : '',
  };
}

/**
 * Writes `titleTranslation: ...` into the Zotero item's `extra` field,
 * matching the exact convention of `zotero-pdf-translate` on desktop.
 */
export async function updateItemTitleTranslationInZotero(
  settings: AppSettings,
  item: ZoteroItem,
  translatedTitle: string,
): Promise<ZoteroItem> {
  let updatedExtra = upsertTitleTranslationInExtra(item.extra || '', translatedTitle);
  const localUpdated: ZoteroItem = {
    ...item,
    titleTranslation: translatedTitle.trim(),
    extra: updatedExtra,
  };

  if (item.isLocalOnly || !settings.zotero.apiKey || !settings.zotero.userId) {
    await putItems([localUpdated]);
    return localUpdated;
  }

  let version = item.version;
  const send = () => smartFetch(
    ZOTERO_API_BASE + '/users/' + settings.zotero.userId + '/items/' + item.key,
    {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(version),
      }),
      body: JSON.stringify({ extra: updatedExtra }),
      useProxy: true,
    },
  );
  let res = await send();
  if (res.status === 412) {
    const remote = await fetchRemoteItemRaw(settings, item.key);
    if (!remote) throw new Error('Zotero 条目已被删除');
    version = remote.version;
    Object.assign(localUpdated, rebaseItemMetadata(localUpdated, remote.data));
    updatedExtra = upsertTitleTranslationInExtra(localUpdated.extra || '', translatedTitle);
    res = await send();
  }
  if (!res.ok) throw new Error('标题翻译回传 Zotero 失败（HTTP ' + res.status + '）');
  const newVer = Number(res.headers.get('Last-Modified-Version') || version + 1);
  const synced: ZoteroItem = {
    ...localUpdated, extra: updatedExtra,
    rawData: { ...localUpdated.rawData, extra: updatedExtra, version: newVer },
    version: newVer,
  };
  await putItems([synced]);
  return synced;
}

/**
 * Downloads a text/markdown attachment directly from Zotero Storage (fallback when WebDAV is off).
 */
export async function downloadTextAttachmentFromZoteroStorage(
  settings: AppSettings,
  attachmentKey: string,
): Promise<string> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) throw new Error('请先配置 Zotero 账号');
  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${userId}/items/${attachmentKey}/file`,
    {
      method: 'GET',
      headers: zoteroHeaders(apiKey),
      useProxy: true,
    },
  );
  if (!res.ok) {
    throw new Error(`下载文本附件失败（HTTP ${res.status}）`);
  }
  return res.text();
}

/**
 * Saves reading progress into Zotero's `extra` field (`readingProgress: 65% (9/14)`)
 * and keeps `Read_Status` updated for cross-device / plugin sync (with 412 retry).
 */
export async function syncReadingProgressToZoteroExtra(
  settings: AppSettings,
  item: ZoteroItem,
  progress: ReadingProgress,
): Promise<ZoteroItem | null> {
  if (
    !settings.zotero.syncReadingProgressToExtra ||
    item.isLocalOnly ||
    !settings.zotero.apiKey ||
    !settings.zotero.userId
  ) {
    return null;
  }

  const buildExtra = (baseExtra: string): string => {
    const tagLine = `readingProgress: ${progress.percent}% (${progress.currentPage}/${progress.totalPages})`;
    const lines = (baseExtra || '').split(/\r?\n/).filter((l) => l.length > 0);
    let replaced = false;
    const nextLines = lines.map((l) => {
      if (/^\s*readingProgress\s*[:=]/i.test(l)) {
        replaced = true;
        return tagLine;
      }
      return l;
    });
    if (!replaced) nextLines.push(tagLine);

    const statusLabel = progress.percent >= 98 || progress.status === 'read' ? 'Read' : 'In Progress';
    const hasReadStatus = nextLines.some((l) => /^\s*Read_Status\s*[:=]/i.test(l));
    const finalLines = hasReadStatus
      ? nextLines.map((l) =>
          /^\s*Read_Status\s*[:=]/i.test(l)
            ? `Read_Status: ${statusLabel}`
            : /^\s*Read_Status_Date\s*[:=]/i.test(l)
              ? `Read_Status_Date: ${new Date().toISOString()}`
              : l,
        )
      : [...nextLines, `Read_Status: ${statusLabel}`, `Read_Status_Date: ${new Date().toISOString()}`];
    return finalLines.join('\n');
  };

  let version = item.version ?? 0;
  let updatedExtra = buildExtra(item.extra || '');

  const sendPatch = (v: number, extraVal: string) =>
    smartFetch(`${ZOTERO_API_BASE}/users/${settings.zotero.userId}/items/${item.key}`, {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(v),
      }),
      body: JSON.stringify({ extra: extraVal }),
      useProxy: true,
    });

  let res = await sendPatch(version, updatedExtra);
  if (res.status === 412) {
    const remote = await fetchRemoteItemRaw(settings, item.key);
    if (remote) {
      version = remote.version;
      item = rebaseItemMetadata(item, remote.data);
      updatedExtra = buildExtra(item.extra || '');
      res = await sendPatch(version, updatedExtra);
    }
  }
  if (!res.ok) throw new Error('回传阅读进度失败（HTTP ' + res.status + '）');

  const newVer = Number(res.headers.get('Last-Modified-Version') || version + 1);
  const updated: ZoteroItem = {
    ...item,
    version: newVer,
    extra: updatedExtra,
    rawData: { ...item.rawData, extra: updatedExtra, version: newVer },
    dateModified: new Date().toISOString(),
  };
  await putItems([updated]);
  return updated;
}


