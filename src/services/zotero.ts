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
  deleteAnnotationLocal,
  deleteCollectionLocal,
  deleteItemLocal,
  deleteNoteLocal,
  deleteTextAttachmentCache,
  getAllAnnotations,
  getAllCollections,
  getAllItems,
  getAllNotes,
  getAllReadingProgress,
  getNotesByParent,
  putAnnotation,
  putCollections,
  putItems,
  putNote,
  saveCachedTextAttachment,
  saveReadingProgress,
  saveSettings,
} from './db';
import { smartFetch } from './http';
import { deleteAttachmentFromWebDav, uploadAttachmentToWebDav } from './webdav';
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
  const [allItems, allAnns, existingList] = await Promise.all([
    providedItems ? Promise.resolve(providedItems) : getAllItems(),
    providedAnnotations ? Promise.resolve(providedAnnotations) : getAllAnnotations(),
    getAllReadingProgress(),
  ]);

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
    const remoteTs =
      extraInfo.statusDate || (Number.isFinite(itemModifiedTs) && itemModifiedTs > 0 ? itemModifiedTs : Date.now());

    for (let i = 0; i < pdfs.length; i++) {
      const att = pdfs[i];
      const existing = existingByAtt.get(att.key);
      const attAnns = annsByAtt.get(att.key) || [];
      const annCount = attAnns.length;
      const maxAnnPage =
        annCount > 0 ? Math.max(...attAnns.map((a) => Math.max(0, a.pageIndex ?? 0) + 1)) : 0;

      let next: ReadingProgress | null = existing ? { ...existing } : null;

      // 1. Apply exact progress from Zotero Extra onto primary PDF (or if no local progress yet)
      if (
        i === 0 &&
        (extraInfo.totalPages !== undefined || extraInfo.percent !== undefined)
      ) {
        const shouldImportExtra =
          !next ||
          next.source !== 'local' ||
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

      // 2. Apply explicit Read_Status / reading tags from Zotero
      if (i === 0 && remoteStatus) {
        if (remoteStatus === 'read') {
          if (!next) {
            next = {
              attachmentKey: att.key,
              paperKey: item.key,
              currentPage: maxAnnPage,
              totalPages: 0,
              percent: 100,
              status: 'read',
              source: 'zotero_extra',
              annotationCount: annCount || undefined,
              updatedAt: remoteTs,
            };
          } else if (next.status !== 'read' && (next.source !== 'local' || remoteTs > next.updatedAt)) {
            next = {
              ...next,
              status: 'read',
              percent: next.totalPages > 0 ? Math.max(next.percent, 100) : 100,
            };
          }
        } else if (remoteStatus === 'reading') {
          if (!next) {
            next = {
              attachmentKey: att.key,
              paperKey: item.key,
              currentPage: maxAnnPage,
              totalPages: 0,
              percent: 0,
              status: 'reading',
              source: annCount > 0 ? 'annotations' : 'zotero_extra',
              annotationCount: annCount || undefined,
              updatedAt: remoteTs,
            };
          } else if (!next.status) {
            next = { ...next, status: 'reading' };
          }
        } else if (remoteStatus === 'unread' && next && next.source === 'zotero_extra') {
          next = { ...next, status: 'unread', percent: 0, currentPage: 0 };
        }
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
            !(next.source === 'manual_status' && next.status === 'unread')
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

  for (const rec of toSave) {
    await saveReadingProgress(rec);
  }

  return Array.from(existingByAtt.values());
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
): Promise<{ itemCount: number; deletedCount: number; newVersion: number }> {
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

  // 0. Best-effort push of offline pending-delete notes before pulling
  try {
    await pushPendingDeletedNotes(settings);
  } catch {
    // Non-fatal; will retry next sync
  }

  // 1. Sync collections
  onProgress?.('正在同步文献分类目录...');
  const collections: ZoteroCollection[] = [];
  const remoteCollectionKeys = new Set<string>();
  let colStart = 0;
  while (true) {
    const res = await smartFetch(
      `${ZOTERO_API_BASE}/users/${userId}/collections?limit=100&start=${colStart}`,
      {
        headers: zoteroHeaders(apiKey),
        useProxy: true,
      },
    );
    if (!res.ok) throw new Error(`同步目录失败（HTTP ${res.status}）`);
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
    const total = Number(res.headers.get('Total-Results') || 0);
    colStart += batch.length;
    if (batch.length === 0 || colStart >= total) break;
  }
  await putCollections(collections);

  // Remove collections deleted on Zotero (collections endpoint always returns the live full list)
  const existingCollections = await getAllCollections();
  for (const col of existingCollections) {
    if (!remoteCollectionKeys.has(col.key)) {
      await deleteCollectionLocal(col.key);
    }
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

    const headerVer = Number(res.headers.get('Last-Modified-Version') || 0);
    if (headerVer > latestVersion) latestVersion = headerVer;

    const batch = (await res.json()) as ZoteroRawItem[];
    fetchedRaw.push(...batch);
    const total = Number(res.headers.get('Total-Results') || 0);
    start += batch.length;
    if (batch.length === 0 || start >= total) break;
  }

  // 3. Fetch remote `/deleted?since=...` during incremental sync
  const deletedItemKeys = new Set<string>();
  const deletedCollectionKeys = new Set<string>();
  if (since > 0) {
    onProgress?.('正在同步 Zotero 远端删除记录...');
    try {
      const delRes = await smartFetch(
        `${ZOTERO_API_BASE}/users/${userId}/deleted?since=${since}`,
        {
          headers: zoteroHeaders(apiKey),
          useProxy: true,
        },
      );
      if (delRes.ok) {
        const delHeaderVer = Number(delRes.headers.get('Last-Modified-Version') || 0);
        if (delHeaderVer > latestVersion) latestVersion = delHeaderVer;
        const delJson = (await delRes.json()) as {
          collections?: string[];
          items?: string[];
        };
        for (const ck of delJson.collections || []) deletedCollectionKeys.add(ck);
        for (const ik of delJson.items || []) deletedItemKeys.add(ik);
      }
    } catch {
      // Non-fatal network glitch on /deleted; next sync will still catch up
    }
  }

  for (const ck of deletedCollectionKeys) {
    await deleteCollectionLocal(ck);
  }

  // Merge items, annotations, and notes
  const [existingItems, existingAnns, existingAllNotes] = await Promise.all([
    getAllItems(),
    getAllAnnotations(),
    getAllNotes(),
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
  const fetchedNoteRaws: ZoteroRawItem[] = [];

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
      await putAnnotation(annRecord);
      annByZoteroKey.set(raw.key, annRecord);
      continue;
    }

    if (itemType === 'note') {
      fetchedNoteRaws.push(raw);
      continue;
    }

    const tagsRaw = Array.isArray(d.tags) ? (d.tags as Array<{ tag?: string }>) : [];
    const creatorsRaw = Array.isArray(d.creators) ? (d.creators as ZoteroCreator[]) : [];
    const collectionsRaw = Array.isArray(d.collections) ? (d.collections as string[]) : [];
    const extraStr = typeof d.extra === 'string' ? d.extra : '';
    const titleTranslation =
      extractTitleTranslationFromExtra(extraStr) ||
      (typeof d.shortTitle === 'string' && /[\u4e00-\u9fa5]/.test(d.shortTitle)
        ? d.shortTitle
        : undefined);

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

  // Process fetched child notes (supporting reassembly of ZotInk-Split multi-part notes)
  interface SplitGroupPart {
    raw: ZoteroRawItem;
    part: number;
    total: number;
    isAiNote: boolean;
    parentItem: string;
  }
  const splitGroups = new Map<string, SplitGroupPart[]>();
  const singleNoteRaws: ZoteroRawItem[] = [];

  for (const raw of fetchedNoteRaws) {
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

  for (const raw of singleNoteRaws) {
    const d = raw.data;
    const parentItem = String(d.parentItem || '');
    const existingNotes = await getNotesByParent(parentItem);
    const matched = existingNotes.find((n) => n.zoteroKey === raw.key);
    if (!matched || matched.syncStatus === 'synced') {
      const html = String(d.note || '');
      const md = htmlToMarkdown(html);
      const firstLine = md.split('\n').find((l) => l.trim() && !l.trim().startsWith('![')) || 'Zotero 笔记';
      const noteTags = Array.isArray(d.tags)
        ? (d.tags as Array<{ tag?: string }>).map((t) => t.tag || '')
        : [];
      const isAiNote = noteTags.includes('ZotInk-AI');
      await putNote({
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

  for (const [groupKey, fetchedParts] of splitGroups.entries()) {
    const [parentItem, groupId] = groupKey.split('::');
    let parts = [...fetchedParts];

    // If incremental sync only returned a subset of a split group, fetch all children of the parent
    // paper so we always reassemble the complete multi-part note in exact order.
    const expectedTotal = Math.max(...parts.map((p) => p.total));
    if (parts.length < expectedTotal) {
      try {
        const childRes = await smartFetch(
          `${ZOTERO_API_BASE}/users/${userId}/items/${parentItem}/children?itemType=note&limit=100`,
          {
            headers: zoteroHeaders(apiKey),
            useProxy: true,
          },
        );
        if (childRes.ok) {
          const childRaws = (await childRes.json()) as ZoteroRawItem[];
          const completeParts: SplitGroupPart[] = [];
          for (const cr of childRaws) {
            const cTags = Array.isArray(cr.data.tags)
              ? (cr.data.tags as Array<{ tag?: string }>).map((t) => t.tag || '')
              : [];
            const sp = parseSplitTag(cTags);
            if (sp && sp.groupId === groupId) {
              completeParts.push({
                raw: cr,
                part: sp.part,
                total: sp.total,
                isAiNote: cTags.includes('ZotInk-AI'),
                parentItem,
              });
            }
          }
          if (completeParts.length > 0) {
            parts = completeParts;
          }
        }
      } catch {
        // Proceed with available parts
      }
    }

    parts.sort((a, b) => a.part - b.part);
    const primary = parts.find((p) => p.part === 1) || parts[0];
    if (!primary) continue;

    const existingNotes = await getNotesByParent(parentItem);
    const matched = existingNotes.find(
      (n) => n.splitGroupId === groupId || n.zoteroKey === primary.raw.key,
    );
    if (matched && matched.syncStatus !== 'synced') continue;

    // Only reassemble when we have part 1 (in incremental sync if only part 2 changed, merge safely if all present)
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

    await putNote({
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
  let deletedCount = 0;

  if (forceFull) {
    // Reconcile items removed on Zotero
    for (const it of existingItems) {
      if (!it.isLocalOnly && !remoteLiveKeys.has(it.key)) {
        deletedItemKeys.add(it.key);
      }
    }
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
        await deleteItemLocal(delKey);
        await deleteTextAttachmentCache(delKey);
        deletedCount++;
      }

      const existingAnn = annByZoteroKey.get(delKey);
      if (existingAnn && existingAnn.syncStatus === 'synced') {
        await deleteAnnotationLocal(existingAnn.id);
        deletedCount++;
      }
    }

    const latestNotes = await getAllNotes();
    for (const note of latestNotes) {
      if (note.zoteroKey && deletedItemKeys.has(note.zoteroKey) && note.syncStatus === 'synced') {
        await deleteNoteLocal(note.id);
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

  await putItems(allItemsList);

  // 5. Reconcile reading progress from Zotero Extra, Tags, and Synced PDF Annotations
  onProgress?.('正在同步阅读进度...');
  await reconcileReadingProgressFromZotero(allItemsList);

  settings.zotero.lastLibraryVersion = latestVersion;
  settings.zotero.lastSyncedAt = Date.now();
  await saveSettings(settings);

  onProgress?.(deletedCount > 0 ? `同步完成（已清理 ${deletedCount} 条远端删除项）` : '同步完成');
  return { itemCount: fetchedRaw.length, deletedCount, newVersion: latestVersion };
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
  if (!apiKey || !userId) return null;
  const res = await smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items/${itemKey}`, {
    method: 'GET',
    headers: zoteroHeaders(apiKey),
    useProxy: true,
  });
  if (!res.ok) return null;
  return (await res.json()) as ZoteroRawItem;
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
  dateModified?: string;
}> {
  const raw = await fetchRemoteItemRaw(settings, zoteroKey);
  if (!raw) {
    throw new Error('无法获取 Zotero 远端笔记内容，可能已被远端删除');
  }
  const html = String(raw.data.note || '');
  const markdown = htmlToMarkdown(html);
  const firstLine =
    markdown.split('\n').find((l) => l.trim() && !l.trim().startsWith('![')) || 'Zotero 笔记';
  return {
    key: raw.key,
    version: raw.version,
    html,
    markdown,
    title: firstLine.replace(/^#+\s*/, '').slice(0, 60),
    dateModified: typeof raw.data.dateModified === 'string' ? raw.data.dateModified : undefined,
  };
}

/**
 * Deletes any item on Zotero (note, attachment, etc.) with automatic 412 version retry.
 */
export async function deleteZoteroItem(
  settings: AppSettings,
  itemKey: string,
  version?: number,
): Promise<void> {
  const { apiKey, userId } = settings.zotero;
  if (!apiKey || !userId) {
    throw new Error('请先配置 Zotero 账号');
  }

  let ver = version;
  if (ver === undefined) {
    const remote = await fetchRemoteItemRaw(settings, itemKey);
    if (!remote) return; // Already gone
    ver = remote.version;
  }

  const doDelete = (v: number) =>
    smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items/${itemKey}`, {
      method: 'DELETE',
      headers: zoteroHeaders(apiKey, {
        'If-Unmodified-Since-Version': String(v),
      }),
      useProxy: true,
    });

  let res = await doDelete(ver);
  if (res.status === 412) {
    const remote = await fetchRemoteItemRaw(settings, itemKey);
    if (!remote) return;
    res = await doDelete(remote.version);
  }
  if (!res.ok && res.status !== 404 && res.status !== 204) {
    throw new Error(`删除 Zotero 条目 ${itemKey} 失败（HTTP ${res.status}）`);
  }
}

/**
 * Deletes a note from Zotero (primary child note + all auto-split continuation parts +
 * optional linked `.md` attachment on Zotero/WebDAV) and removes it locally.
 */
export async function deleteNoteFromZotero(
  settings: AppSettings,
  note: PaperNote,
  options?: { deleteLinkedAttachment?: boolean },
): Promise<void> {
  if (note.zoteroKey) {
    await deleteZoteroItem(settings, note.zoteroKey, note.zoteroVersion);
  }
  if (note.continuationKeys && note.continuationKeys.length > 0) {
    for (const part of note.continuationKeys) {
      await deleteZoteroItem(settings, part.key, part.version);
    }
  }
  if (options?.deleteLinkedAttachment && note.attachmentKey) {
    await deleteMarkdownAttachmentInZotero(settings, note.attachmentKey, note.attachmentVersion);
  }
  await deleteNoteLocal(note.id);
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
      await deleteNoteFromZotero(settings, n);
      count++;
    } catch {
      // Retry on next sync
    }
  }
  return count;
}

export interface SyncNoteOptions {
  forceOverwrite?: boolean;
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

  const patchChildNote = async (
    key: string,
    version: number,
    html: string,
    tags: Array<{ tag: string }>,
    allowConflictThrow: boolean,
  ): Promise<number> => {
    const sendPatch = (v: number) =>
      smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items/${key}`, {
        method: 'PATCH',
        headers: zoteroHeaders(apiKey, {
          'Content-Type': 'application/json',
          'If-Unmodified-Since-Version': String(v),
        }),
        body: JSON.stringify({ note: html, tags }),
        useProxy: true,
      });

    let res = await sendPatch(version);
    if (res.status === 412) {
      if (allowConflictThrow && !options?.forceOverwrite) {
        const remote = await fetchRemoteNoteFromZotero(settings, key);
        throw new NoteConflictError({
          note,
          remoteKey: remote.key,
          remoteVersion: remote.version,
          remoteHtml: remote.html,
          remoteMarkdown: remote.markdown,
          remoteTitle: remote.title,
          remoteDateModified: remote.dateModified,
        });
      }
      const remote = await fetchRemoteItemRaw(settings, key);
      if (!remote) {
        throw new Error('远端笔记已不存在（可能已在电脑端删除）');
      }
      res = await sendPatch(remote.version);
    }

    if (!res.ok) {
      throw new Error(`更新 Zotero 笔记失败（HTTP ${res.status}）`);
    }
    return Number(res.headers.get('Last-Modified-Version') || version + 1);
  };

  const useExistingPrimary = Boolean(note.zoteroKey && !options?.saveAsNew);
  let primaryKey = note.zoteroKey;
  let primaryVersion = options?.remoteVersion ?? note.zoteroVersion ?? 0;

  if (!useExistingPrimary) {
    const ok = await createChildNote(chunks[0].html, buildPartTags(0));
    primaryKey = ok.key;
    primaryVersion = ok.version;
  } else {
    primaryVersion = await patchChildNote(
      primaryKey!,
      primaryVersion,
      chunks[0].html,
      buildPartTags(0),
      true,
    );
  }

  // Sync continuation parts 2..N
  const prevContinuations = useExistingPrimary ? note.continuationKeys || [] : [];
  const nextContinuations: NoteContinuationRef[] = [];

  for (let i = 1; i < chunks.length; i++) {
    const existingPart = prevContinuations[i - 1];
    if (existingPart) {
      try {
        const nextVer = await patchChildNote(
          existingPart.key,
          existingPart.version,
          chunks[i].html,
          buildPartTags(i),
          false,
        );
        nextContinuations.push({ key: existingPart.key, version: nextVer });
      } catch {
        // Fallback: recreate continuation part if deleted remotely
        const ok = await createChildNote(chunks[i].html, buildPartTags(i));
        nextContinuations.push({ key: ok.key, version: ok.version });
      }
    } else {
      const ok = await createChildNote(chunks[i].html, buildPartTags(i));
      nextContinuations.push({ key: ok.key, version: ok.version });
    }
  }

  // Clean up surplus old continuation parts if the note shrank
  if (prevContinuations.length > nextContinuations.length) {
    for (let i = nextContinuations.length; i < prevContinuations.length; i++) {
      try {
        await deleteZoteroItem(settings, prevContinuations[i].key, prevContinuations[i].version);
      } catch {
        // Best-effort cleanup
      }
    }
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
  await putNote(saved);
  return {
    note: saved,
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
  attachment: { key: string; version?: number; parentItem?: string },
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

  // 1. Overwrite zipped file + .prop on WebDAV
  const { md5, mtime } = await uploadAttachmentToWebDav(
    settings.webdav,
    attachment.key,
    filename,
    bytes,
  );

  // 2. PATCH Zotero attachment metadata (title, filename, md5, mtime) with 412 retry
  let version = attachment.version;
  if (version === undefined) {
    const remote = await fetchRemoteItemRaw(settings, attachment.key);
    version = remote?.version ?? 0;
  }

  const sendPatch = (v: number) =>
    smartFetch(`${ZOTERO_API_BASE}/users/${userId}/items/${attachment.key}`, {
      method: 'PATCH',
      headers: zoteroHeaders(apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(v),
      }),
      body: JSON.stringify({
        title: filename,
        filename,
        md5,
        mtime,
      }),
      useProxy: true,
    });

  let patchRes = await sendPatch(version);
  if (patchRes.status === 412) {
    const remote = await fetchRemoteItemRaw(settings, attachment.key);
    if (remote) {
      version = remote.version;
      patchRes = await sendPatch(version);
    }
  }
  if (!patchRes.ok) {
    throw new Error(`更新 Zotero .md 附件元数据失败（HTTP ${patchRes.status}）`);
  }

  const nextVer = Number(patchRes.headers.get('Last-Modified-Version') || version + 1);

  // 3. Sync local IndexedDB cache & item metadata immediately
  await saveCachedTextAttachment(attachment.key, filename, markdown);
  const allItems = await getAllItems();
  const existingItem = allItems.find((it) => it.key === attachment.key);
  if (existingItem) {
    await putItems([
      {
        ...existingItem,
        version: nextVer,
        title: filename,
        filename,
        dateModified: new Date().toISOString(),
      },
    ]);
  }

  return { attachmentKey: attachment.key, attachmentVersion: nextVer, filename };
}

/**
 * Deletes a `.md` file attachment from Zotero, WebDAV, and local caches.
 */
export async function deleteMarkdownAttachmentInZotero(
  settings: AppSettings,
  attachmentKey: string,
  version?: number,
): Promise<void> {
  await deleteZoteroItem(settings, attachmentKey, version);
  if (settings.webdav.enabled && settings.webdav.url) {
    await deleteAttachmentFromWebDav(settings.webdav, attachmentKey);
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
  existingAttachment?: { key: string; version?: number },
): Promise<{ attachmentKey: string; attachmentVersion: number; filename: string; updatedInPlace: boolean }> {
  if (existingAttachment?.key) {
    const res = await updateMarkdownAttachmentInZotero(
      settings,
      { key: existingAttachment.key, version: existingAttachment.version, parentItem: parentItemKey },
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
  const { md5, mtime } = await uploadAttachmentToWebDav(settings.webdav, okItem.key, filename, bytes);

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
  await saveCachedTextAttachment(okItem.key, filename, markdown);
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

  const bodyPayload: Record<string, unknown> = {};
  if (patch.tags !== undefined) {
    bodyPayload.tags = nextTags.map((t) => ({ tag: t }));
  }
  if (patch.collections !== undefined) {
    bodyPayload.collections = nextCollections;
  }
  if (patch.readingStatus !== undefined) {
    bodyPayload.extra = nextExtra || '';
  }

  const sendPatch = (v: number) =>
    smartFetch(`${ZOTERO_API_BASE}/users/${settings.zotero.userId}/items/${item.key}`, {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(v),
      }),
      body: JSON.stringify(bodyPayload),
      useProxy: true,
    });

  let version = item.version ?? 0;
  let res = await sendPatch(version);
  if (res.status === 412) {
    const remote = await fetchRemoteItemRaw(settings, item.key);
    if (remote) {
      version = remote.version;
      res = await sendPatch(version);
    }
  }

  if (!res.ok) {
    await putItems([localUpdated]);
    throw new Error(`已保存到本机，但回传 Zotero 失败（HTTP ${res.status}）`);
  }

  const newVer = Number(res.headers.get('Last-Modified-Version') || version + 1);
  const synced: ZoteroItem = {
    ...localUpdated,
    version: newVer,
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

/**
 * Writes `titleTranslation: ...` into the Zotero item's `extra` field,
 * matching the exact convention of `zotero-pdf-translate` on desktop.
 */
export async function updateItemTitleTranslationInZotero(
  settings: AppSettings,
  item: ZoteroItem,
  translatedTitle: string,
): Promise<ZoteroItem> {
  const updatedExtra = upsertTitleTranslationInExtra(item.extra || '', translatedTitle);
  const localUpdated: ZoteroItem = {
    ...item,
    titleTranslation: translatedTitle.trim(),
    extra: updatedExtra,
  };

  if (item.isLocalOnly || !settings.zotero.apiKey || !settings.zotero.userId) {
    await putItems([localUpdated]);
    return localUpdated;
  }

  const res = await smartFetch(
    `${ZOTERO_API_BASE}/users/${settings.zotero.userId}/items/${item.key}`,
    {
      method: 'PATCH',
      headers: zoteroHeaders(settings.zotero.apiKey, {
        'Content-Type': 'application/json',
        'If-Unmodified-Since-Version': String(item.version ?? 0),
      }),
      body: JSON.stringify({ extra: updatedExtra }),
      useProxy: true,
    },
  );

  if (!res.ok) {
    // Still save locally so user sees the translation, then report error
    await putItems([localUpdated]);
    throw new Error(`标题翻译已保存到本机，但回传 Zotero 失败（HTTP ${res.status}）`);
  }

  const newVer = Number(res.headers.get('Last-Modified-Version') || (item.version || 0) + 1);
  const synced: ZoteroItem = {
    ...localUpdated,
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
      updatedExtra = buildExtra(typeof remote.data.extra === 'string' ? remote.data.extra : item.extra || '');
      res = await sendPatch(version, updatedExtra);
    }
  }
  if (!res.ok) return null;

  const newVer = Number(res.headers.get('Last-Modified-Version') || version + 1);
  const updated: ZoteroItem = {
    ...item,
    version: newVer,
    extra: updatedExtra,
    dateModified: new Date().toISOString(),
  };
  await putItems([updated]);
  return updated;
}


